import {
  createDefaultConnectorRegistry,
  type ConnectorRegistry,
} from '../core/connectors/registry';
import { CreditService } from '../core/credits/service';
import { QueueEngine } from '../core/queue/engine';
import {
  QueueProcessor,
  isStaleLeaseConflict,
  type ProcessJobResult,
} from '../core/queue/processor';
import { SystemClock, type Clock } from '../core/shared/clock';
import { ConflictError, UpstreamError } from '../core/shared/errors';
import { createLogger, type Logger } from '../core/shared/logger';
import type { JobRecord, StorageAdapter } from '../core/storage/types';
import type { WorkerConfig } from './config';

export interface WorkerTickResult {
  reclaimedCount: number;
  sweptReservationsCount: number;
  claimedJobId: string | null;
  jobResult: ProcessJobResult | null;
}

export interface WorkerStopResult {
  drainedGracefully: boolean;
  abortedInFlight: boolean;
}

export interface WorkerRunnerOptions {
  storage: StorageAdapter;
  config: WorkerConfig;
  engine?: QueueEngine;
  processor?: QueueProcessor;
  creditService?: CreditService;
  registry?: ConnectorRegistry;
  clock?: Clock;
  logger?: Logger;
}

interface ActiveJobExecution {
  job: JobRecord;
  abortController: AbortController;
  promise: Promise<ProcessJobResult>;
  stopHeartbeat: () => void;
}

export class WorkerRunner {
  private readonly storage: StorageAdapter;
  private readonly config: WorkerConfig;
  private readonly clock: Clock;
  private readonly creditService: CreditService;
  private readonly engine: QueueEngine;
  private readonly processor: QueueProcessor;
  private readonly logger: Logger;

  private running = false;
  private stopping = false;
  private shutdownAborted = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReservationSweepMs: number | null = null;
  private activeJob: ActiveJobExecution | null = null;
  private tickInProgress = false;
  private currentTickPromise: Promise<void> | null = null;

  constructor(options: WorkerRunnerOptions) {
    this.storage = options.storage;
    this.config = options.config;
    this.clock = options.clock ?? new SystemClock();
    this.creditService =
      options.creditService ?? new CreditService(this.storage, this.clock);
    this.engine =
      options.engine ??
      new QueueEngine({
        storage: this.storage,
        creditService: this.creditService,
        clock: this.clock,
        defaultLeaseDurationMs: this.config.leaseDurationMs,
      });
    this.processor =
      options.processor ??
      new QueueProcessor({
        storage: this.storage,
        engine: this.engine,
        registry: options.registry ?? createDefaultConnectorRegistry(),
        clock: this.clock,
      });
    this.logger = options.logger ?? createLogger({ component: 'worker' });
  }

  isRunning(): boolean {
    return this.running;
  }

  hasInFlightJob(): boolean {
    return this.activeJob !== null;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.stopping = false;
    this.shutdownAborted = false;
    this.logger.info('Worker runner started.', {
      workerId: this.config.workerId,
      pollIntervalMs: this.config.pollIntervalMs,
      leaseDurationMs: this.config.leaseDurationMs,
      heartbeatIntervalMs: this.config.heartbeatIntervalMs,
      jobMaxRuntimeMs: this.config.jobMaxRuntimeMs,
    });
    this.scheduleNextPoll(0);
  }

  private scheduleNextPoll(delayMs: number): void {
    if (!this.running || this.stopping) {
      return;
    }
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
    }
    // Keep pollTimer ref'd so the standalone worker daemon stays alive until
    // stop() explicitly clears it on SIGINT / SIGTERM.
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      void this.loopTick();
    }, delayMs);
  }

  private loopTick(): Promise<void> {
    if (!this.running || this.stopping || this.tickInProgress) {
      return this.currentTickPromise ?? Promise.resolve();
    }
    this.tickInProgress = true;
    let nextDelay = this.config.pollIntervalMs;

    const tickPromise = (async () => {
      try {
        const result = await this.runOnce();
        if (result.claimedJobId !== null && !this.stopping) {
          // Immediately check for additional queued work after finishing a job.
          nextDelay = 0;
        }
      } catch (error) {
        this.logger.error('Worker poll tick failed.', {
          workerId: this.config.workerId,
          error,
        });
      } finally {
        this.tickInProgress = false;
        this.currentTickPromise = null;
        this.scheduleNextPoll(nextDelay);
      }
    })();

    this.currentTickPromise = tickPromise;
    return tickPromise;
  }

  /**
   * Executes one cross-tenant maintenance + claim + process cycle:
   *  1. Reclaim expired running leases across all tenants.
   *  2. Periodically sweep expired credit reservations across all tenants.
   *  3. Claim the next queued job across all tenants (omitting `tenantId`).
   *  4. Run the job with lease heartbeat renewal, `JOB_MAX_RUNTIME_MS` timeout,
   *     and immediate abort on `STALE_LEASE_CONFLICT` or shutdown grace expiry.
   */
  async runOnce(): Promise<WorkerTickResult> {
    const reclaimed = await this.engine.reclaimExpiredLeases({
      batchSize: this.config.reclaimBatchSize,
    });

    let sweptReservationsCount = 0;
    const now = this.clock.now();
    const nowMs = now.getTime();
    if (
      !this.stopping &&
      (this.lastReservationSweepMs === null ||
        nowMs - this.lastReservationSweepMs >=
          this.config.reservationSweepIntervalMs)
    ) {
      const swept = await this.creditService.sweepExpiredReservations({});
      sweptReservationsCount = swept.refundedCount;
      await this.storage.pruneExpiredIdempotencyKeys({ now });
      this.lastReservationSweepMs = nowMs;
    }

    if (this.stopping) {
      return {
        reclaimedCount: reclaimed.reclaimedCount,
        sweptReservationsCount,
        claimedJobId: null,
        jobResult: null,
      };
    }

    // Explicitly omit tenantId so the standalone worker serves all tenants.
    const claimed = await this.engine.claimNextJob({
      workerId: this.config.workerId,
      leaseDurationMs: this.config.leaseDurationMs,
    });

    if (!claimed) {
      return {
        reclaimedCount: reclaimed.reclaimedCount,
        sweptReservationsCount,
        claimedJobId: null,
        jobResult: null,
      };
    }

    const jobResult = await this.executeClaimedJobWithGuards(claimed);
    return {
      reclaimedCount: reclaimed.reclaimedCount,
      sweptReservationsCount,
      claimedJobId: claimed.id,
      jobResult,
    };
  }

  private async executeClaimedJobWithGuards(
    job: JobRecord,
  ): Promise<ProcessJobResult> {
    const abortController = new AbortController();
    const startedAtMs = this.clock.now().getTime();
    let finalized = false;
    let heartbeatStopped = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let runtimeTimer: ReturnType<typeof setTimeout> | null = null;

    const stopHeartbeat = (): void => {
      heartbeatStopped = true;
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const stopRuntimeTimer = (): void => {
      if (runtimeTimer !== null) {
        clearTimeout(runtimeTimer);
        runtimeTimer = null;
      }
    };

    const abortForMaxRuntime = (): void => {
      if (finalized || abortController.signal.aborted) {
        stopHeartbeat();
        return;
      }
      stopHeartbeat();
      this.logger.warn('Job exceeded JOB_MAX_RUNTIME_MS; aborting execution.', {
        workerId: this.config.workerId,
        jobId: job.id,
        tenantId: job.tenantId,
        maxRuntimeMs: this.config.jobMaxRuntimeMs,
      });
      abortController.abort(
        new UpstreamError(
          `Job exceeded maximum runtime of ${this.config.jobMaxRuntimeMs}ms.`,
          {
            reason: 'JOB_MAX_RUNTIME_MS',
            maxRuntimeMs: this.config.jobMaxRuntimeMs,
          },
        ),
      );
    };

    runtimeTimer = setTimeout(abortForMaxRuntime, this.config.jobMaxRuntimeMs);
    if (typeof runtimeTimer.unref === 'function') {
      runtimeTimer.unref();
    }

    heartbeatTimer = setInterval(() => {
      if (finalized || heartbeatStopped || abortController.signal.aborted) {
        stopHeartbeat();
        return;
      }

      const elapsedMs = this.clock.now().getTime() - startedAtMs;
      if (elapsedMs >= this.config.jobMaxRuntimeMs) {
        abortForMaxRuntime();
        return;
      }

      void this.engine
        .extendLease({
          tenantId: job.tenantId,
          jobId: job.id,
          workerId: this.config.workerId,
          expectedAttempts: job.attempts,
          leaseDurationMs: this.config.leaseDurationMs,
        })
        .catch((error: unknown) => {
          if (finalized || heartbeatStopped) {
            return;
          }
          if (isStaleLeaseConflict(error)) {
            stopHeartbeat();
            stopRuntimeTimer();
            this.logger.warn(
              'Lease renewal hit STALE_LEASE_CONFLICT; aborting job immediately.',
              {
                workerId: this.config.workerId,
                jobId: job.id,
                tenantId: job.tenantId,
              },
            );
            abortController.abort(
              error instanceof ConflictError
                ? error
                : new ConflictError(
                    'STALE_LEASE_CONFLICT',
                    'Job lease was lost during heartbeat renewal.',
                  ),
            );
            return;
          }
          this.logger.warn('Heartbeat lease extension failed.', {
            workerId: this.config.workerId,
            jobId: job.id,
            error,
          });
        });
    }, this.config.heartbeatIntervalMs);
    if (typeof heartbeatTimer.unref === 'function') {
      heartbeatTimer.unref();
    }

    if (this.shutdownAborted) {
      abortController.abort(
        new UpstreamError('Worker shutdown grace window expired.', {
          reason: 'SHUTDOWN_GRACE_EXPIRED',
        }),
      );
    }

    const promise = this.processor
      .processClaimedJob(job, {
        workerId: this.config.workerId,
        signal: abortController.signal,
      })
      .finally(() => {
        finalized = true;
        stopHeartbeat();
        stopRuntimeTimer();
        if (this.activeJob?.job.id === job.id) {
          this.activeJob = null;
        }
      });

    this.activeJob = {
      job,
      abortController,
      promise,
      stopHeartbeat,
    };

    const result = await promise;
    this.logger.info('Processed job.', {
      workerId: this.config.workerId,
      jobId: job.id,
      tenantId: job.tenantId,
      outcome: result.outcome,
      insertedCount: result.insertedCount,
      deduplicatedCount: result.deduplicatedCount,
    });
    return result;
  }

  async stop(): Promise<WorkerStopResult> {
    this.stopping = true;
    this.running = false;
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }

    const inFlightTick = this.currentTickPromise;
    const inFlightJob = this.activeJob;
    if (!inFlightTick && !inFlightJob) {
      return { drainedGracefully: true, abortedInFlight: false };
    }

    const waitTarget = inFlightTick ?? inFlightJob!.promise.then(() => undefined);
    let abortedInFlight = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const graceExpired = new Promise<'timeout'>((resolve) => {
      graceTimer = setTimeout(() => resolve('timeout'), this.config.shutdownGraceMs);
      if (typeof graceTimer.unref === 'function') {
        graceTimer.unref();
      }
    });

    const outcome = await Promise.race([
      waitTarget.then(() => 'completed' as const),
      graceExpired,
    ]);

    if (graceTimer !== null) {
      clearTimeout(graceTimer);
    }

    if (outcome === 'timeout') {
      abortedInFlight = true;
      this.shutdownAborted = true;
      const currentJob = this.activeJob;
      if (currentJob) {
        currentJob.stopHeartbeat();
        currentJob.abortController.abort(
          new UpstreamError('Worker shutdown grace window expired.', {
            reason: 'SHUTDOWN_GRACE_EXPIRED',
          }),
        );
      }
      await waitTarget.catch(() => {});
      return { drainedGracefully: false, abortedInFlight };
    }

    return { drainedGracefully: true, abortedInFlight: false };
  }
}
