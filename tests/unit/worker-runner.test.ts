import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConnectorRegistry,
  createDefaultConnectorRegistry,
} from '@/core/connectors/registry';
import { CreditService } from '@/core/credits/service';
import { QueueEngine } from '@/core/queue/engine';
import { QueueProcessor } from '@/core/queue/processor';
import { FakeClock } from '@/core/shared/clock';
import { ConflictError } from '@/core/shared/errors';
import { createId } from '@/core/shared/ids';
import { createLogger } from '@/core/shared/logger';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';
import { loadWorkerConfig, type WorkerConfig } from '@/worker/config';
import { WorkerRunner } from '@/worker/runner';

function makeConfig(overrides: Partial<WorkerConfig> = {}): WorkerConfig {
  return {
    workerId: 'test-worker-1',
    pollIntervalMs: 50,
    leaseDurationMs: 2_000,
    heartbeatIntervalMs: 50,
    jobMaxRuntimeMs: 200,
    shutdownGraceMs: 250,
    reservationSweepIntervalMs: 500,
    reclaimBatchSize: 20,
    ...overrides,
  };
}

function makeSilentLogger() {
  return createLogger({ level: 'error', sink: () => {} });
}

describe('WorkerRunner & Worker Config (TC-UNIT-12)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('parses worker config defaults and overrides from env', () => {
    const defaults = loadWorkerConfig({});
    expect(defaults.jobMaxRuntimeMs).toBe(30_000);
    expect(defaults.shutdownGraceMs).toBe(10_000);
    expect(defaults.workerId.startsWith('worker-')).toBe(true);

    const custom = loadWorkerConfig({
      WORKER_ID: 'worker-alpha',
      WORKER_POLL_INTERVAL_MS: '500',
      WORKER_LEASE_DURATION_MS: '15000',
      WORKER_HEARTBEAT_INTERVAL_MS: '4000',
      JOB_MAX_RUNTIME_MS: '25000',
      WORKER_SHUTDOWN_GRACE_MS: '7000',
    });
    expect(custom.workerId).toBe('worker-alpha');
    expect(custom.pollIntervalMs).toBe(500);
    expect(custom.leaseDurationMs).toBe(15_000);
    expect(custom.heartbeatIntervalMs).toBe(4_000);
    expect(custom.jobMaxRuntimeMs).toBe(25_000);
    expect(custom.shutdownGraceMs).toBe(7_000);
  });

  it('claims and processes jobs across multiple tenants and periodically sweeps expired reservations', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const engine = new QueueEngine({ storage, creditService, clock });
    const registry = createDefaultConnectorRegistry();

    const cpMonitor = (await storage.listMonitors(DEFAULT_TENANT_ID)).find(
      (m) => m.source === 'reddit',
    )!;
    const mfMonitor = (await storage.listMonitors(METRICFORGE_TENANT_ID)).find(
      (m) => m.source === 'github_issues',
    )!;

    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: cpMonitor.id,
      actorRole: 'Owner',
    });
    await engine.enqueueMonitorRunJob({
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: mfMonitor.id,
      actorRole: 'Owner',
    });

    // Seed an expired triage reservation to verify periodic sweep.
    const cpSignal = (await storage.listSignals(DEFAULT_TENANT_ID))[0]!;
    await creditService.reserve({
      tenantId: DEFAULT_TENANT_ID,
      actionType: 'ai_triage',
      amount: 2,
      actorRole: 'Owner',
      referenceType: 'ai_triage',
      referenceId: createId('treq'),
      targetSignalId: cpSignal.id,
      expiresAt: new Date(clock.now().getTime() - 5_000),
      reason: 'Expired reservation sweep test',
    });

    const runner = new WorkerRunner({
      storage,
      config: makeConfig({ reservationSweepIntervalMs: 1_000 }),
      engine,
      creditService,
      registry,
      clock,
      logger: makeSilentLogger(),
    });

    const tick1 = await runner.runOnce();
    expect(tick1.sweptReservationsCount).toBe(1);
    expect(tick1.claimedJobId).not.toBeNull();
    expect(tick1.jobResult?.outcome).toBe('completed');

    // Second tick within sweep interval processes the other tenant's job without re-sweeping.
    const tick2 = await runner.runOnce();
    expect(tick2.sweptReservationsCount).toBe(0);
    expect(tick2.claimedJobId).not.toBeNull();
    expect(tick2.jobResult?.outcome).toBe('completed');

    const processedTenants = new Set([
      tick1.jobResult!.job.tenantId,
      tick2.jobResult!.job.tenantId,
    ]);
    expect(processedTenants.has(DEFAULT_TENANT_ID)).toBe(true);
    expect(processedTenants.has(METRICFORGE_TENANT_ID)).toBe(true);

    // After interval elapses, sweep runs again.
    clock.advanceMs(1_500);
    const tick3 = await runner.runOnce();
    expect(tick3.claimedJobId).toBeNull();
    expect(tick3.sweptReservationsCount).toBe(0);
  });

  it('renews lease via heartbeat within JOB_MAX_RUNTIME_MS, then stops heartbeat and aborts on runtime cap', async () => {
    vi.useFakeTimers();
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const engine = new QueueEngine({ storage, clock });

    const extendSpy = vi.spyOn(engine, 'extendLease');
    let abortedByRuntimeCap = false;

    const registry = new ConnectorRegistry();
    registry.register({
      source: 'reddit',
      async fetchSignals(ctx) {
        return new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener(
            'abort',
            () => {
              abortedByRuntimeCap = true;
              reject(ctx.signal!.reason ?? new Error('Aborted'));
            },
            { once: true },
          );
        });
      },
    });

    const cpMonitor = (await storage.listMonitors(DEFAULT_TENANT_ID)).find(
      (m) => m.source === 'reddit',
    )!;
    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: cpMonitor.id,
      actorRole: 'Owner',
    });

    const runner = new WorkerRunner({
      storage,
      config: makeConfig({
        heartbeatIntervalMs: 50,
        jobMaxRuntimeMs: 180,
      }),
      engine,
      registry,
      clock,
      logger: makeSilentLogger(),
    });

    const tickPromise = runner.runOnce();

    // Advance past 2 heartbeats (< 180ms max runtime).
    await vi.advanceTimersByTimeAsync(110);
    clock.advanceMs(110);
    expect(extendSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(abortedByRuntimeCap).toBe(false);

    const callsBeforeCap = extendSpy.mock.calls.length;

    // Advance past JOB_MAX_RUNTIME_MS (180ms).
    clock.advanceMs(100);
    await vi.advanceTimersByTimeAsync(100);

    const result = await tickPromise;
    expect(abortedByRuntimeCap).toBe(true);
    expect(result.jobResult?.outcome).toBe('requeued');

    // No further heartbeat renewals after JOB_MAX_RUNTIME_MS fires.
    await vi.advanceTimersByTimeAsync(300);
    expect(extendSpy.mock.calls.length).toBe(callsBeforeCap);
  });

  it('aborts job immediately when extendLease returns STALE_LEASE_CONFLICT', async () => {
    vi.useFakeTimers();
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const engine = new QueueEngine({ storage, clock });

    vi.spyOn(engine, 'extendLease').mockRejectedValue(
      new ConflictError('STALE_LEASE_CONFLICT', 'Lease stolen by another worker'),
    );

    let abortedOnStaleLease = false;
    const registry = new ConnectorRegistry();
    registry.register({
      source: 'reddit',
      async fetchSignals(ctx) {
        return new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener(
            'abort',
            () => {
              abortedOnStaleLease = true;
              reject(ctx.signal!.reason);
            },
            { once: true },
          );
        });
      },
    });

    const cpMonitor = (await storage.listMonitors(DEFAULT_TENANT_ID)).find(
      (m) => m.source === 'reddit',
    )!;
    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: cpMonitor.id,
      actorRole: 'Owner',
    });

    const runner = new WorkerRunner({
      storage,
      config: makeConfig({
        heartbeatIntervalMs: 40,
        jobMaxRuntimeMs: 5_000,
      }),
      engine,
      processor: new QueueProcessor({ storage, engine, registry, clock }),
      clock,
      logger: makeSilentLogger(),
    });

    const tickPromise = runner.runOnce();
    await vi.advanceTimersByTimeAsync(60);

    const result = await tickPromise;
    expect(abortedOnStaleLease).toBe(true);
    expect(result.jobResult?.outcome).toBe('stale_lease');
  });

  it('stops claiming new jobs and drains in-flight job gracefully on stop()', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const engine = new QueueEngine({ storage, clock });

    let releaseJob!: () => void;
    let jobStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      jobStarted = resolve;
    });

    const registry = new ConnectorRegistry();
    registry.register({
      source: 'reddit',
      async fetchSignals() {
        jobStarted();
        await new Promise<void>((resolve) => {
          releaseJob = resolve;
        });
        return { items: [] };
      },
    });

    const cpMonitor = (await storage.listMonitors(DEFAULT_TENANT_ID)).find(
      (m) => m.source === 'reddit',
    )!;
    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: cpMonitor.id,
      actorRole: 'Owner',
    });
    // Second queued job must NOT be claimed after stop() begins.
    const second = await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: cpMonitor.id,
      actorRole: 'Owner',
    });

    const runner = new WorkerRunner({
      storage,
      config: makeConfig({
        pollIntervalMs: 20,
        heartbeatIntervalMs: 500,
        jobMaxRuntimeMs: 5_000,
        shutdownGraceMs: 2_000,
      }),
      engine,
      registry,
      clock,
      logger: makeSilentLogger(),
    });

    runner.start();
    await startedPromise;
    expect(runner.hasInFlightJob()).toBe(true);

    const stopPromise = runner.stop();
    // Finish the in-flight job within the grace window.
    releaseJob();

    const stopResult = await stopPromise;
    expect(stopResult.drainedGracefully).toBe(true);
    expect(stopResult.abortedInFlight).toBe(false);
    expect(runner.isRunning()).toBe(false);
    expect(runner.hasInFlightJob()).toBe(false);

    // Second job remains untouched in queued status.
    const secondJobAfter = await storage.getJobById(
      DEFAULT_TENANT_ID,
      second.job.id,
    );
    expect(secondJobAfter?.status).toBe('queued');
  });

  it('keeps pollTimer refd while running so the standalone daemon stays alive until stop() clears it', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const runner = new WorkerRunner({
      storage,
      config: makeConfig({ pollIntervalMs: 5_000 }),
      clock,
      logger: makeSilentLogger(),
    });

    const createdTimers: Array<ReturnType<typeof setTimeout>> = [];
    const realSetTimeout = globalThis.setTimeout;
    const setTimeoutSpy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((...args: Parameters<typeof setTimeout>) => {
        const handle = realSetTimeout(...args);
        createdTimers.push(handle);
        return handle;
      }) as typeof setTimeout);

    try {
      runner.start();
      expect(createdTimers.length).toBeGreaterThanOrEqual(1);
      const pollHandle = createdTimers[0]!;
      expect(typeof pollHandle.hasRef === 'function' ? pollHandle.hasRef() : true).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
      await runner.stop();
    }

    expect(runner.isRunning()).toBe(false);
    expect(runner.hasInFlightJob()).toBe(false);
  });

  it('waits for in-flight claimNextJob tick to settle when stop() is called before activeJob is assigned', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const engine = new QueueEngine({ storage, clock });
    const registry = createDefaultConnectorRegistry();

    const cpMonitor = (await storage.listMonitors(DEFAULT_TENANT_ID)).find(
      (m) => m.source === 'reddit',
    )!;
    const enqueued = await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: cpMonitor.id,
      actorRole: 'Owner',
    });

    let claimEntered!: () => void;
    let releaseClaim!: () => void;
    const claimEnteredPromise = new Promise<void>((resolve) => {
      claimEntered = resolve;
    });
    const releaseClaimPromise = new Promise<void>((resolve) => {
      releaseClaim = resolve;
    });

    const originalClaim = engine.claimNextJob.bind(engine);
    vi.spyOn(engine, 'claimNextJob').mockImplementation(async (input) => {
      claimEntered();
      await releaseClaimPromise;
      return originalClaim(input);
    });

    const runner = new WorkerRunner({
      storage,
      config: makeConfig({
        pollIntervalMs: 50,
        heartbeatIntervalMs: 500,
        jobMaxRuntimeMs: 5_000,
        shutdownGraceMs: 2_000,
      }),
      engine,
      registry,
      clock,
      logger: makeSilentLogger(),
    });

    runner.start();
    await claimEnteredPromise;
    expect(runner.hasInFlightJob()).toBe(false);

    let stopResolved = false;
    const stopPromise = runner.stop().then((res) => {
      stopResolved = true;
      return res;
    });

    // Give microtasks a chance to settle; stop() MUST still be waiting for the in-flight tick.
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(stopResolved).toBe(false);

    releaseClaim();
    const stopResult = await stopPromise;
    expect(stopResult.drainedGracefully).toBe(true);
    expect(stopResult.abortedInFlight).toBe(false);
    expect(runner.isRunning()).toBe(false);
    expect(runner.hasInFlightJob()).toBe(false);

    const jobAfter = await storage.getJobById(
      DEFAULT_TENANT_ID,
      enqueued.job.id,
    );
    expect(jobAfter?.status).toBe('completed');
  });

  it('FIX-08 regression: prunes expired idempotency_keys on the periodic maintenance tick in runOnce()', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });

    const pruneSpy = vi.spyOn(storage, 'pruneExpiredIdempotencyKeys');

    // Insert an expired key and an unexpired key
    await storage.tryClaimIdempotencyKey({
      tenantId: DEFAULT_TENANT_ID,
      scope: 'POST:/api/leads',
      key: 'worker-prune-expired',
      requestHash: 'hash-expired',
      createdAt: clock.now(),
      expiresAt: new Date(clock.now().getTime() + 5_000),
    });
    await storage.tryClaimIdempotencyKey({
      tenantId: DEFAULT_TENANT_ID,
      scope: 'POST:/api/leads',
      key: 'worker-prune-active',
      requestHash: 'hash-active',
      createdAt: clock.now(),
      expiresAt: new Date(clock.now().getTime() + 120_000),
    });

    clock.advanceMs(10_000);

    const runner = new WorkerRunner({
      storage,
      config: makeConfig({ reservationSweepIntervalMs: 30_000 }),
      clock,
      logger: makeSilentLogger(),
    });

    await runner.runOnce();

    expect(pruneSpy).toHaveBeenCalledTimes(1);
    const prunedCount = await pruneSpy.mock.results[0]!.value;
    expect(prunedCount).toBe(1);

    // Active key remains intact (claiming again returns claimed: false)
    const activeCheck = await storage.tryClaimIdempotencyKey({
      tenantId: DEFAULT_TENANT_ID,
      scope: 'POST:/api/leads',
      key: 'worker-prune-active',
      requestHash: 'hash-active',
      createdAt: clock.now(),
      expiresAt: new Date(clock.now().getTime() + 120_000),
    });
    expect(activeCheck.claimed).toBe(false);
  });
});
