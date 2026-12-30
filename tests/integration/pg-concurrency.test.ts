import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeIdempotent } from '@/core/credits/idempotency';
import { RateLimiter } from '@/core/credits/rate-limit';
import { CreditService } from '@/core/credits/service';
import { CrmService } from '@/core/crm/service';
import { canTransitionLeadStage } from '@/core/crm/state-machine';
import { QueueEngine } from '@/core/queue/engine';
import { FakeClock, formatUtcMonthPeriod } from '@/core/shared/clock';
import {
  ConflictError,
  InsufficientCreditsError,
  RateLimitedError,
  UnprocessableEntityError,
  ValidationError,
} from '@/core/shared/errors';
import { createId } from '@/core/shared/ids';
import { PostgresStorageAdapter } from '@/core/storage/postgres/adapter';
import {
  createPostgresDb,
  createPostgresPool,
  type NodeAppDatabase,
} from '@/core/storage/postgres/client';
import { runPostgresMigrations } from '@/core/storage/postgres/migrate';
import { resetPostgresDemoData } from '@/core/storage/postgres/seed';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';

const DATABASE_URL = process.env.DATABASE_URL?.trim();
const IS_CI = process.env.CI === 'true';

// Pre-approved local guard: auto-skip locally ONLY when DATABASE_URL is unset;
// hard-fail unconditionally in CI when DATABASE_URL is missing.
if (IS_CI && !DATABASE_URL) {
  throw new Error(
    'DATABASE_URL must be set in CI to run PostgreSQL concurrency integration tests (TC-INT-01, TC-INT-02).',
  );
}

const describePg = DATABASE_URL ? describe : describe.skip;

async function setTenantAccountBalanceWithReconciledLedger(
  adapter: PostgresStorageAdapter,
  tenantId: string,
  targetAvailable: number,
  targetMonthlySpent: number,
  now: Date,
): Promise<void> {
  await adapter.runInTransaction(async (tx) => {
    const account = await tx.lockCreditAccount(tenantId);
    if (!account) {
      throw new Error(`Missing credit account for ${tenantId}`);
    }
    const deltaAvailable = targetAvailable - account.availableBalance;
    await tx.updateCreditAccount(tenantId, {
      availableBalance: targetAvailable,
      reservedBalance: 0,
      monthlySpent: targetMonthlySpent,
      monthlyPeriod: formatUtcMonthPeriod(now),
      updatedAt: now,
    });
    if (deltaAvailable !== 0) {
      await tx.appendCreditLedgerEntry({
        id: createId('led'),
        tenantId,
        reservationId: null,
        entryType: 'adjustment',
        deltaAvailable,
        deltaReserved: 0,
        availableAfter: targetAvailable,
        reservedAfter: 0,
        actionType: 'integration_test_setup',
        actorRole: 'Owner',
        reason: 'PostgreSQL concurrency test balance adjustment',
        metadata: {},
        createdAt: now,
      });
    }
  });
}

describePg('PostgreSQL 16 Multi-Connection Concurrency Suite (TC-INT-01, TC-INT-02)', () => {
  let pool: Pool;
  let db: NodeAppDatabase;
  let adapter: PostgresStorageAdapter;
  const clock = new FakeClock('2026-12-30T12:00:00.000Z');

  beforeAll(async () => {
    pool = createPostgresPool(DATABASE_URL, { max: 20 });
    db = createPostgresDb(pool);
    await runPostgresMigrations(db, path.resolve(process.cwd(), 'drizzle'));
    adapter = new PostgresStorageAdapter(db);
  });

  beforeEach(async () => {
    clock.set('2026-12-30T12:00:00.000Z');
    await resetPostgresDemoData(db, clock);
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
  });

  it('TC-INT-01: FOR UPDATE SKIP LOCKED claims 4 distinct jobs concurrently across 4 pooled connections with zero duplicates', async () => {
    const engine = new QueueEngine({
      storage: adapter,
      clock,
    });

    // Enqueue 10 queued jobs
    for (let i = 0; i < 10; i += 1) {
      await engine.enqueueMonitorRunJob({
        tenantId: DEFAULT_TENANT_ID,
        monitorId: 'mon_cp_hn',
        actorRole: 'Owner',
        skipRateLimit: true,
      });
    }

    const claimed = await Promise.all([
      engine.claimNextJob({ workerId: 'pg-worker-1', tenantId: DEFAULT_TENANT_ID }),
      engine.claimNextJob({ workerId: 'pg-worker-2', tenantId: DEFAULT_TENANT_ID }),
      engine.claimNextJob({ workerId: 'pg-worker-3', tenantId: DEFAULT_TENANT_ID }),
      engine.claimNextJob({ workerId: 'pg-worker-4', tenantId: DEFAULT_TENANT_ID }),
    ]);

    const claimedIds = claimed
      .filter((job): job is NonNullable<typeof job> => job !== null)
      .map((job) => job.id);
    expect(claimedIds).toHaveLength(4);
    expect(new Set(claimedIds).size).toBe(4);

    const remainingQueued = await adapter.listJobs(DEFAULT_TENANT_ID, {
      status: 'queued',
    });
    expect(remainingQueued).toHaveLength(6);
    for (const job of remainingQueued) {
      expect(job.attempts).toBe(0);
    }
  });

  it('TC-INT-02: serializes balance/monthly-cap contention, 10x idempotency, 10x rate-limit burst, retry/cancel races, and concurrent stale-lease reclaim', async () => {
    const creditService = new CreditService(adapter, clock);
    const rateLimiter = new RateLimiter(adapter, clock, 60_000);
    const engine = new QueueEngine({
      storage: adapter,
      creditService,
      rateLimiter,
      clock,
    });

    // (1) 20x parallel reserve(3) against available_balance = 20
    await setTenantAccountBalanceWithReconciledLedger(
      adapter,
      DEFAULT_TENANT_ID,
      20,
      0,
      clock.now(),
    );
    const balRace = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'reddit',
          amount: 3,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: `pg_bal_race_${i}`,
          reason: `PG balance race #${i}`,
        }),
      ),
    );
    expect(balRace.filter((r) => r.status === 'fulfilled')).toHaveLength(6);
    const balRejects = balRace.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(balRejects).toHaveLength(14);
    for (const rej of balRejects) {
      expect(rej.reason).toBeInstanceOf(InsufficientCreditsError);
    }
    const accAfterBal = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!;
    expect(accAfterBal.availableBalance).toBe(2);
    const ledgerSummary = await adapter.getCreditLedgerSummary(DEFAULT_TENANT_ID);
    expect(ledgerSummary.sumDeltaAvailable).toBe(2);

    // (2) 20x parallel reserve(3) against available_balance = 250, monthly_credit_cap = 15
    await setTenantAccountBalanceWithReconciledLedger(
      adapter,
      METRICFORGE_TENANT_ID,
      250,
      0,
      clock.now(),
    );
    await adapter.updateTenantSettings(METRICFORGE_TENANT_ID, {
      perRunCreditCap: 15,
      monthlyCreditCap: 15,
      updatedByRole: 'Owner',
      updatedAt: clock.now(),
    });
    const capRace = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        creditService.reserve({
          tenantId: METRICFORGE_TENANT_ID,
          actionType: 'reddit',
          amount: 3,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: `pg_cap_race_${i}`,
          reason: `PG monthly cap race #${i}`,
        }),
      ),
    );
    expect(capRace.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    const capRejects = capRace.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(capRejects).toHaveLength(15);
    for (const rej of capRejects) {
      expect(rej.reason).toBeInstanceOf(UnprocessableEntityError);
      expect((rej.reason as UnprocessableEntityError).code).toBe(
        'MONTHLY_CAP_EXCEEDED',
      );
    }

    // (3) 10x parallel executeIdempotent sharing identical (tenantId, scope, key, requestHash)
    await setTenantAccountBalanceWithReconciledLedger(
      adapter,
      DEFAULT_TENANT_ID,
      250,
      0,
      clock.now(),
    );
    let idemExecuted = 0;
    const idemRace = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors/mon_cp_hn/run',
          key: 'pg-idem-10way-01',
          requestPayload: { monitorId: 'mon_cp_hn' },
          clock,
          execute: async (tx) => {
            idemExecuted += 1;
            const res = await creditService.reserveInTx(tx, {
              tenantId: DEFAULT_TENANT_ID,
              actionType: 'hacker_news',
              amount: 2,
              actorRole: 'Owner',
              referenceType: 'job',
              referenceId: createId('job'),
              reason: 'PG 10-way idempotency race',
            });
            return {
              status: 201,
              resourceId: res.reservation.id,
              body: { reservationId: res.reservation.id },
            };
          },
        }),
      ),
    );
    expect(idemExecuted).toBe(1);
    let fresh = 0;
    let replayedOrInProgress = 0;
    for (const r of idemRace) {
      if (r.status === 'fulfilled') {
        if (!r.value.replayed) fresh += 1;
        else replayedOrInProgress += 1;
      } else {
        expect(r.reason).toBeInstanceOf(ConflictError);
        expect((r.reason as ConflictError).code).toBe('IDEMPOTENCY_IN_PROGRESS');
        replayedOrInProgress += 1;
      }
    }
    expect(fresh).toBe(1);
    expect(replayedOrInProgress).toBe(9);

    // (4) 10x parallel rate-limit checks against rate_limit_per_minute = 3
    await adapter.updateTenantSettings(DEFAULT_TENANT_ID, {
      rateLimitPerMinute: 3,
      updatedByRole: 'Owner',
      updatedAt: clock.now(),
    });
    const rlRace = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        rateLimiter.checkAndConsume({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'pg_burst',
        }),
      ),
    );
    expect(rlRace.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    const rlRejects = rlRace.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(rlRejects).toHaveLength(7);
    for (const rej of rlRejects) {
      expect(rej.reason).toBeInstanceOf(RateLimitedError);
    }

    // (5a) Promise.all([retryJob, retryJob]) on dead_letter job_cp_05
    const [retry1, retry2] = await Promise.allSettled([
      engine.retryJob({
        tenantId: DEFAULT_TENANT_ID,
        jobId: 'job_cp_05',
        actorRole: 'Owner',
        skipRateLimit: true,
      }),
      engine.retryJob({
        tenantId: DEFAULT_TENANT_ID,
        jobId: 'job_cp_05',
        actorRole: 'Owner',
        skipRateLimit: true,
      }),
    ]);
    const retryFulfilled = [retry1, retry2].filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<QueueEngine['retryJob']>>> =>
        r.status === 'fulfilled',
    );
    expect(retryFulfilled).toHaveLength(1);
    const retryRej = [retry1, retry2].find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(retryRej?.reason).toMatchObject({
      code: 'JOB_NOT_RETRYABLE',
      statusCode: 409,
    });
    // Cancel the newly queued retry job so step (6) claims its own job deterministically
    await engine.cancelJob(
      DEFAULT_TENANT_ID,
      retryFulfilled[0]!.value.newJob.id,
      'Owner',
    );

    // (5b) Promise.all([cancelJob, claimNextJob]) on fresh queued job
    // Raise MetricForge monthly cap first so we can enqueue cleanly
    await adapter.updateTenantSettings(METRICFORGE_TENANT_ID, {
      perRunCreditCap: 25,
      monthlyCreditCap: 500,
      updatedByRole: 'Owner',
      updatedAt: clock.now(),
    });
    const mfEnq = await engine.enqueueMonitorRunJob({
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_hn',
      actorRole: 'Owner',
      skipRateLimit: true,
    });
    const [cancelRes, claimRes] = await Promise.allSettled([
      engine.cancelJob(METRICFORGE_TENANT_ID, mfEnq.job.id, 'Owner'),
      engine.claimNextJob({
        workerId: 'pg-race-worker',
        tenantId: METRICFORGE_TENANT_ID,
      }),
    ]);
    const finalRaceJob = (await adapter.getJobById(
      METRICFORGE_TENANT_ID,
      mfEnq.job.id,
    ))!;
    const finalRaceRes = (await adapter.getCreditReservation(
      METRICFORGE_TENANT_ID,
      mfEnq.reservation.id,
    ))!;
    if (cancelRes.status === 'fulfilled') {
      expect(finalRaceJob.status).toBe('canceled');
      expect(finalRaceRes.status).toBe('refunded');
      expect(
        claimRes.status === 'fulfilled' ? claimRes.value : 'unexpected',
      ).toBeNull();
    } else {
      expect(cancelRes.reason).toMatchObject({
        code: 'JOB_NOT_CANCELABLE',
        statusCode: 409,
      });
      expect(finalRaceJob.status).toBe('running');
      expect(finalRaceRes.status).toBe('reserved');
    }

    // (6) 2 concurrent reclaimExpiredLeases calls against expired final-attempt job
    const expEnq = await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_web',
      actorRole: 'Owner',
      maxAttempts: 1,
      skipRateLimit: true,
    });
    const expClaimed = await engine.claimNextJob({
      workerId: 'pg-stalled-worker',
      leaseDurationMs: 5_000,
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(expClaimed?.id).toBe(expEnq.job.id);

    const refundsBefore = (
      await adapter.listCreditLedger(DEFAULT_TENANT_ID, { entryType: 'refund' })
    ).length;

    clock.advanceMs(10_000);
    const [recA, recB] = await Promise.all([
      engine.reclaimExpiredLeases({ tenantId: DEFAULT_TENANT_ID }),
      engine.reclaimExpiredLeases({ tenantId: DEFAULT_TENANT_ID }),
    ]);

    expect(recA.reclaimedCount + recB.reclaimedCount).toBe(1);
    expect([...recA.deadLetteredJobIds, ...recB.deadLetteredJobIds]).toEqual([
      expEnq.job.id,
    ]);
    expect(recA.refundedCredits + recB.refundedCredits).toBe(4);

    const refundsAfter = (
      await adapter.listCreditLedger(DEFAULT_TENANT_ID, { entryType: 'refund' })
    ).length;
    expect(refundsAfter).toBe(refundsBefore + 1);

    // (7) FIX-01: Concurrent CrmService.updateLead row-lock race (Contacted -> Booked vs Contacted -> Qualified)
    const crmService = new CrmService(adapter, clock);
    const createdLead = await crmService.createManualLead(
      DEFAULT_TENANT_ID,
      'Owner',
      {
        companyOrHandle: 'LockRace Corp',
        title: 'Concurrent stage transition race target',
        stage: 'Contacted',
        estimatedValueUsd: 35_000,
      },
    );
    const [raceBooked, raceQualified] = await Promise.allSettled([
      crmService.updateLead(DEFAULT_TENANT_ID, createdLead.lead.id, 'Owner', {
        stage: 'Booked',
      }),
      crmService.updateLead(DEFAULT_TENANT_ID, createdLead.lead.id, 'Owner', {
        stage: 'Qualified',
      }),
    ]);

    const succeededUpdates = [raceBooked, raceQualified].filter(
      (r) => r.status === 'fulfilled',
    );
    const failedUpdates = [raceBooked, raceQualified].filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(succeededUpdates).toHaveLength(1);
    expect(failedUpdates).toHaveLength(1);
    expect(failedUpdates[0]?.reason).toBeInstanceOf(ValidationError);
    expect((failedUpdates[0]?.reason as ValidationError).statusCode).toBe(400);

    const finalLead = (await adapter.getLeadById(
      DEFAULT_TENANT_ID,
      createdLead.lead.id,
    ))!;
    expect(['Booked', 'Qualified']).toContain(finalLead.stage);

    const leadAuditLogs = await adapter.listAuditLogs(DEFAULT_TENANT_ID, {
      entityType: 'lead',
      entityId: createdLead.lead.id,
    });
    const stageChangeLogs = leadAuditLogs.filter(
      (log) => log.action === 'stage_changed',
    );
    expect(stageChangeLogs).toHaveLength(1);
    expect(stageChangeLogs[0]?.fromState).toBe('Contacted');
    expect(stageChangeLogs[0]?.toState).toBe(finalLead.stage);
    expect(
      canTransitionLeadStage(
        'Contacted',
        stageChangeLogs[0]!.toState as 'Booked' | 'Qualified',
      ),
    ).toBe(true);
  });
});
