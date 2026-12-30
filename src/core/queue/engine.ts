import {
  executeIdempotent,
  validateIdempotencyKey,
} from '../credits/idempotency';
import { getSourceCreditCost } from '../credits/pricing';
import { RateLimiter } from '../credits/rate-limit';
import { CreditService } from '../credits/service';
import { SystemClock, type Clock } from '../shared/clock';
import type { Role } from '../shared/domain-types';
import { ConflictError, NotFoundError } from '../shared/errors';
import { createId } from '../shared/ids';
import type {
  CreditAccountRecord,
  CreditReservationRecord,
  JobRecord,
  StorageAdapter,
  TransactionalUnitOfWork,
} from '../storage/types';
import { assertPermission } from '../tenant/rbac';
import { computeNextRunAt } from './backoff';
import type {
  BackoffOptions,
  CancelJobResult,
  ClaimNextJobInput,
  CompleteJobInput,
  CompleteJobResult,
  EnqueueMonitorRunBody,
  EnqueueMonitorRunInput,
  EnqueueMonitorRunResult,
  ExtendLeaseInput,
  FailJobInput,
  FailJobResult,
  ReclaimExpiredLeasesInput,
  ReclaimExpiredLeasesResult,
  RetryJobBody,
  RetryJobInput,
  RetryJobResult,
} from './types';

export const DEFAULT_LEASE_DURATION_MS = 30_000;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RECLAIM_BATCH_SIZE = 20;

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  return toDate(value);
}

function rehydrateJobRecord(raw: JobRecord): JobRecord {
  return {
    ...raw,
    runAt: toDate(raw.runAt as unknown as Date | string),
    lockedAt: toNullableDate(raw.lockedAt as unknown as Date | string | null),
    leaseExpiresAt: toNullableDate(
      raw.leaseExpiresAt as unknown as Date | string | null,
    ),
    startedAt: toNullableDate(raw.startedAt as unknown as Date | string | null),
    completedAt: toNullableDate(
      raw.completedAt as unknown as Date | string | null,
    ),
    createdAt: toDate(raw.createdAt as unknown as Date | string),
    updatedAt: toDate(raw.updatedAt as unknown as Date | string),
  };
}

function rehydrateCreditReservationRecord(
  raw: CreditReservationRecord,
): CreditReservationRecord {
  return {
    ...raw,
    expiresAt: toNullableDate(raw.expiresAt as unknown as Date | string | null),
    createdAt: toDate(raw.createdAt as unknown as Date | string),
    settledAt: toNullableDate(raw.settledAt as unknown as Date | string | null),
  };
}

function rehydrateCreditAccountRecord(
  raw: CreditAccountRecord,
): CreditAccountRecord {
  return {
    ...raw,
    updatedAt: toDate(raw.updatedAt as unknown as Date | string),
  };
}

function rehydrateEnqueueMonitorRunBody(
  body: EnqueueMonitorRunBody,
): EnqueueMonitorRunBody {
  return {
    job: rehydrateJobRecord(body.job),
    reservation: rehydrateCreditReservationRecord(body.reservation),
    account: rehydrateCreditAccountRecord(body.account),
  };
}

function rehydrateRetryJobBody(body: RetryJobBody): RetryJobBody {
  return {
    originalJob: rehydrateJobRecord(body.originalJob),
    newJob: rehydrateJobRecord(body.newJob),
    reservation: rehydrateCreditReservationRecord(body.reservation),
  };
}

export interface QueueEngineOptions {
  storage: StorageAdapter;
  creditService?: CreditService;
  rateLimiter?: RateLimiter;
  clock?: Clock;
  backoffOptions?: BackoffOptions;
  defaultLeaseDurationMs?: number;
  defaultMaxAttempts?: number;
}

export class QueueEngine {
  private readonly storage: StorageAdapter;
  private readonly creditService: CreditService;
  private readonly rateLimiter: RateLimiter;
  private readonly clock: Clock;
  private readonly backoffOptions: BackoffOptions;
  private readonly defaultLeaseDurationMs: number;
  private readonly defaultMaxAttempts: number;

  constructor(options: QueueEngineOptions) {
    this.storage = options.storage;
    this.clock = options.clock ?? new SystemClock();
    this.creditService =
      options.creditService ?? new CreditService(this.storage, this.clock);
    this.rateLimiter =
      options.rateLimiter ?? new RateLimiter(this.storage, this.clock);
    this.backoffOptions = options.backoffOptions ?? {};
    this.defaultLeaseDurationMs =
      options.defaultLeaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
    this.defaultMaxAttempts =
      options.defaultMaxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async enqueueMonitorRunJob(
    input: EnqueueMonitorRunInput,
  ): Promise<EnqueueMonitorRunResult> {
    assertPermission(input.actorRole, 'monitors:run');

    if (input.idempotencyKey !== undefined) {
      validateIdempotencyKey(input.idempotencyKey);
    }

    const existingMonitor = await this.storage.getMonitorById(
      input.tenantId,
      input.monitorId,
    );
    if (!existingMonitor) {
      throw new NotFoundError('Monitor not found.', {
        monitorId: input.monitorId,
      });
    }

    if (!input.skipRateLimit) {
      await this.rateLimiter.checkAndConsume({
        tenantId: input.tenantId,
        bucket: input.rateLimitBucket ?? 'monitor_run',
      });
    }

    const priority = input.priority ?? 0;
    const maxAttempts = input.maxAttempts ?? this.defaultMaxAttempts;

    const runCoreTx = async (
      tx: TransactionalUnitOfWork,
    ): Promise<{ status: number; body: EnqueueMonitorRunBody; resourceId: string }> => {
      const now = this.clock.now();
      const monitor = await tx.getMonitorById(input.tenantId, input.monitorId);
      if (!monitor) {
        throw new NotFoundError('Monitor not found.', {
          monitorId: input.monitorId,
        });
      }

      const creditCost = getSourceCreditCost(monitor.source);
      const jobId = createId('job');

      const { reservation, account } = await this.creditService.reserveInTx(tx, {
        tenantId: input.tenantId,
        actionType: monitor.source,
        amount: creditCost,
        actorRole: input.actorRole,
        referenceType: 'job',
        referenceId: jobId,
        reason: `Monitor run: ${monitor.name}`,
        metadata: {
          monitorId: monitor.id,
          source: monitor.source,
        },
      });

      const job = await tx.createJob({
        id: jobId,
        tenantId: input.tenantId,
        monitorId: monitor.id,
        jobType: 'monitor_run',
        status: 'queued',
        priority,
        payload: {
          monitorId: monitor.id,
          source: monitor.source,
        },
        idempotencyKey: input.idempotencyKey ?? null,
        reservationId: reservation.id,
        retriedByJobId: null,
        creditCost,
        attempts: 0,
        maxAttempts,
        runAt: now,
        createdAt: now,
        updatedAt: now,
      });

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId: input.tenantId,
        actorRole: input.actorRole,
        entityType: 'job',
        entityId: job.id,
        action: 'job_enqueued',
        fromState: null,
        toState: 'queued',
        metadata: {
          monitorId: monitor.id,
          source: monitor.source,
          creditCost,
        },
        createdAt: now,
      });

      return {
        status: 201,
        resourceId: job.id,
        body: { job, reservation, account },
      };
    };

    if (input.idempotencyKey !== undefined) {
      const result = await executeIdempotent<EnqueueMonitorRunBody>({
        storage: this.storage,
        tenantId: input.tenantId,
        scope: input.idempotencyScope ?? `monitors:run:${input.monitorId}`,
        key: input.idempotencyKey,
        requestPayload: input.requestPayload ?? {
          monitorId: input.monitorId,
          priority,
          maxAttempts,
        },
        clock: this.clock,
        execute: runCoreTx,
      });
      const hydratedBody = result.replayed
        ? rehydrateEnqueueMonitorRunBody(result.body)
        : result.body;
      return {
        ...hydratedBody,
        status: result.status,
        replayed: result.replayed,
      };
    }

    const result = await this.storage.runInTransaction(runCoreTx);
    return {
      ...result.body,
      status: result.status,
      replayed: false,
    };
  }

  async claimNextJob(input: ClaimNextJobInput): Promise<JobRecord | null> {
    const now = this.clock.now();
    const leaseDurationMs =
      input.leaseDurationMs ?? this.defaultLeaseDurationMs;
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

    return this.storage.claimNextQueuedJobRow({
      workerId: input.workerId,
      now,
      leaseExpiresAt,
      tenantId: input.tenantId,
    });
  }

  async extendLease(input: ExtendLeaseInput): Promise<JobRecord> {
    const now = this.clock.now();
    const leaseDurationMs =
      input.leaseDurationMs ?? this.defaultLeaseDurationMs;
    const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);

    const updated = await this.storage.updateJobWithFence({
      tenantId: input.tenantId,
      jobId: input.jobId,
      workerId: input.workerId,
      expectedAttempts: input.expectedAttempts,
      patch: {
        leaseExpiresAt,
        updatedAt: now,
      },
    });

    if (!updated) {
      throw new ConflictError(
        'STALE_LEASE_CONFLICT',
        'Job lease is no longer held by this worker.',
        {
          jobId: input.jobId,
          workerId: input.workerId,
          expectedAttempts: input.expectedAttempts,
        },
      );
    }

    return updated;
  }

  async completeJob(input: CompleteJobInput): Promise<CompleteJobResult> {
    return this.storage.runInTransaction(async (tx) => {
      const now = this.clock.now();

      // Verify fencing predicate FIRST so a stalled worker cannot insert
      // signals, update monitor timestamps, or commit credits after reclaim.
      const fenced = await tx.updateJobWithFence({
        tenantId: input.tenantId,
        jobId: input.jobId,
        workerId: input.workerId,
        expectedAttempts: input.expectedAttempts,
        patch: {
          status: 'completed',
          workerId: null,
          lockedAt: null,
          leaseExpiresAt: null,
          lastError: null,
          completedAt: now,
          updatedAt: now,
        },
      });

      if (!fenced) {
        throw new ConflictError(
          'STALE_LEASE_CONFLICT',
          'Job lease is no longer held by this worker.',
          {
            jobId: input.jobId,
            workerId: input.workerId,
            expectedAttempts: input.expectedAttempts,
          },
        );
      }

      let insertedCount = 0;
      let deduplicatedCount = 0;
      if (input.signals && input.signals.length > 0) {
        const normalizedSignals = input.signals.map((sig) => ({
          ...sig,
          tenantId: input.tenantId,
          jobId: sig.jobId ?? fenced.id,
          monitorId: sig.monitorId ?? fenced.monitorId,
        }));
        const insertResult = await tx.insertSignals(
          input.tenantId,
          normalizedSignals,
        );
        insertedCount = insertResult.insertedCount;
        deduplicatedCount = insertResult.deduplicatedCount;
      }

      const resultSummary: Record<string, unknown> = {
        ...(input.resultSummary ?? {}),
        fetched:
          input.signals !== undefined
            ? input.signals.length
            : (input.resultSummary?.fetched ?? 0),
        inserted: insertedCount,
        deduplicated: deduplicatedCount,
      };

      const finalJob =
        (await tx.updateJobById(input.tenantId, fenced.id, {
          resultSummary,
          updatedAt: now,
        })) ?? fenced;

      if (finalJob.monitorId) {
        await tx.updateMonitor(input.tenantId, finalJob.monitorId, {
          lastRunAt: now,
          updatedAt: now,
        });
      }

      let creditCommitted = false;
      if (finalJob.reservationId) {
        const commitResult = await this.creditService.commitReservationInTx(tx, {
          tenantId: input.tenantId,
          reservationId: finalJob.reservationId,
          actorRole: input.actorRole ?? 'Owner',
          reason: `Job completed: ${finalJob.id}`,
          metadata: {
            jobId: finalJob.id,
            inserted: insertedCount,
            deduplicated: deduplicatedCount,
          },
        });
        creditCommitted = commitResult.settled;
      }

      return {
        job: finalJob,
        insertedCount,
        deduplicatedCount,
        creditCommitted,
      };
    });
  }

  async failJob(input: FailJobInput): Promise<FailJobResult> {
    return this.storage.runInTransaction(async (tx) => {
      const now = this.clock.now();
      const existing = await tx.lockJobRow(input.tenantId, input.jobId);

      if (
        !existing ||
        existing.status !== 'running' ||
        existing.workerId !== input.workerId ||
        existing.attempts !== input.expectedAttempts
      ) {
        throw new ConflictError(
          'STALE_LEASE_CONFLICT',
          'Job lease is no longer held by this worker.',
          {
            jobId: input.jobId,
            workerId: input.workerId,
            expectedAttempts: input.expectedAttempts,
          },
        );
      }

      const shouldRequeue =
        input.retryable && existing.attempts < existing.maxAttempts;

      if (shouldRequeue) {
        const nextRunAt = computeNextRunAt(
          now,
          existing.attempts,
          this.backoffOptions,
        );
        const updated = await tx.updateJobWithFence({
          tenantId: input.tenantId,
          jobId: input.jobId,
          workerId: input.workerId,
          expectedAttempts: input.expectedAttempts,
          patch: {
            status: 'queued',
            runAt: nextRunAt,
            workerId: null,
            lockedAt: null,
            leaseExpiresAt: null,
            lastError: input.errorMessage,
            updatedAt: now,
          },
        });
        if (!updated) {
          throw new ConflictError(
            'STALE_LEASE_CONFLICT',
            'Job lease is no longer held by this worker.',
            {
              jobId: input.jobId,
              workerId: input.workerId,
              expectedAttempts: input.expectedAttempts,
            },
          );
        }

        return {
          job: updated,
          requeued: true,
          deadLettered: false,
          creditRefunded: false,
        };
      }

      const terminalStatus = input.retryable ? 'dead_letter' : 'failed';
      const updated = await tx.updateJobWithFence({
        tenantId: input.tenantId,
        jobId: input.jobId,
        workerId: input.workerId,
        expectedAttempts: input.expectedAttempts,
        patch: {
          status: terminalStatus,
          workerId: null,
          lockedAt: null,
          leaseExpiresAt: null,
          lastError: input.errorMessage,
          completedAt: now,
          updatedAt: now,
        },
      });

      if (!updated) {
        throw new ConflictError(
          'STALE_LEASE_CONFLICT',
          'Job lease is no longer held by this worker.',
          {
            jobId: input.jobId,
            workerId: input.workerId,
            expectedAttempts: input.expectedAttempts,
          },
        );
      }

      let creditRefunded = false;
      if (existing.reservationId) {
        const refundResult = await this.creditService.refundReservationInTx(tx, {
          tenantId: input.tenantId,
          reservationId: existing.reservationId,
          actorRole: input.actorRole ?? 'Owner',
          reason:
            terminalStatus === 'dead_letter'
              ? `Job moved to dead_letter after ${existing.attempts} attempts: ${existing.id}`
              : `Job failed permanently: ${existing.id}`,
          metadata: {
            jobId: existing.id,
            status: terminalStatus,
          },
        });
        creditRefunded = refundResult.settled;
      }

      return {
        job: updated,
        requeued: false,
        deadLettered: terminalStatus === 'dead_letter',
        creditRefunded,
      };
    });
  }

  /**
   * Reclaims expired running leases in a bounded per-job transaction loop
   * (`job_queue -> credit_accounts` lock order) to prevent multi-tenant
   * deadlocks under concurrent worker ticks.
   */
  async reclaimExpiredLeases(
    input: ReclaimExpiredLeasesInput = {},
  ): Promise<ReclaimExpiredLeasesResult> {
    const batchSize = Math.max(
      1,
      Math.min(100, input.batchSize ?? DEFAULT_RECLAIM_BATCH_SIZE),
    );
    const requeuedJobIds: string[] = [];
    const deadLetteredJobIds: string[] = [];
    let refundedCredits = 0;

    for (let i = 0; i < batchSize; i += 1) {
      const outcome = await this.storage.runInTransaction(async (tx) => {
        const now = this.clock.now();
        const expired = await tx.findAndLockNextExpiredJob({
          now,
          tenantId: input.tenantId,
        });
        if (!expired) {
          return null;
        }

        if (expired.attempts >= expired.maxAttempts) {
          await tx.updateJobById(
            expired.tenantId,
            expired.id,
            {
              status: 'dead_letter',
              workerId: null,
              lockedAt: null,
              leaseExpiresAt: null,
              lastError:
                expired.lastError ??
                'Worker lease expired after reaching maximum attempts.',
              completedAt: now,
              updatedAt: now,
            },
            'running',
          );

          let refundedAmount = 0;
          if (expired.reservationId) {
            const refundResult = await this.creditService.refundReservationInTx(
              tx,
              {
                tenantId: expired.tenantId,
                reservationId: expired.reservationId,
                actorRole: input.actorRole ?? 'Owner',
                reason: `Reclaimed expired job at max attempts: ${expired.id}`,
                metadata: {
                  jobId: expired.id,
                  reason: 'lease_expired_dead_letter',
                },
              },
            );
            if (refundResult.settled && refundResult.reservation) {
              refundedAmount = refundResult.reservation.amount;
            }
          }

          return {
            kind: 'dead_letter' as const,
            jobId: expired.id,
            refundedAmount,
          };
        }

        const nextRunAt = computeNextRunAt(
          now,
          expired.attempts,
          this.backoffOptions,
        );
        await tx.updateJobById(
          expired.tenantId,
          expired.id,
          {
            status: 'queued',
            runAt: nextRunAt,
            workerId: null,
            lockedAt: null,
            leaseExpiresAt: null,
            lastError:
              expired.lastError ?? 'Worker lease expired; job requeued.',
            updatedAt: now,
          },
          'running',
        );

        return {
          kind: 'requeued' as const,
          jobId: expired.id,
          refundedAmount: 0,
        };
      });

      if (!outcome) {
        break;
      }

      if (outcome.kind === 'dead_letter') {
        deadLetteredJobIds.push(outcome.jobId);
        refundedCredits += outcome.refundedAmount;
      } else {
        requeuedJobIds.push(outcome.jobId);
      }
    }

    return {
      reclaimedCount: requeuedJobIds.length + deadLetteredJobIds.length,
      requeuedJobIds,
      deadLetteredJobIds,
      refundedCredits,
    };
  }

  async cancelJob(
    tenantId: string,
    jobId: string,
    actorRole: Role,
  ): Promise<CancelJobResult> {
    assertPermission(actorRole, 'jobs:cancel');

    return this.storage.runInTransaction(async (tx) => {
      const now = this.clock.now();
      const existing = await tx.lockJobRow(tenantId, jobId);
      if (!existing) {
        throw new NotFoundError('Job not found.', { jobId });
      }

      if (existing.status !== 'queued') {
        throw new ConflictError(
          'JOB_NOT_CANCELABLE',
          `Job in status '${existing.status}' cannot be canceled.`,
          {
            jobId,
            status: existing.status,
          },
        );
      }

      const canceled = await tx.updateJobById(
        tenantId,
        jobId,
        {
          status: 'canceled',
          completedAt: now,
          updatedAt: now,
        },
        'queued',
      );
      if (!canceled) {
        throw new ConflictError(
          'JOB_NOT_CANCELABLE',
          'Job is no longer queued and cannot be canceled.',
          { jobId },
        );
      }

      let creditRefunded = false;
      if (canceled.reservationId) {
        const refundResult = await this.creditService.refundReservationInTx(tx, {
          tenantId,
          reservationId: canceled.reservationId,
          actorRole,
          reason: `Job canceled by ${actorRole}: ${jobId}`,
          metadata: { jobId },
        });
        creditRefunded = refundResult.settled;
      }

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'job',
        entityId: jobId,
        action: 'job_canceled',
        fromState: 'queued',
        toState: 'canceled',
        metadata: {
          creditRefunded,
        },
        createdAt: now,
      });

      return {
        job: canceled,
        creditRefunded,
      };
    });
  }

  async retryJob(input: RetryJobInput): Promise<RetryJobResult> {
    assertPermission(input.actorRole, 'jobs:retry');

    if (input.idempotencyKey !== undefined) {
      validateIdempotencyKey(input.idempotencyKey);
    }

    // Tenant-scoped existence check before burning rate-limit tokens so
    // cross-tenant job IDs unconditionally return 404 NOT_FOUND.
    const precheck = await this.storage.getJobById(input.tenantId, input.jobId);
    if (!precheck) {
      throw new NotFoundError('Job not found.', { jobId: input.jobId });
    }

    if (!input.skipRateLimit) {
      await this.rateLimiter.checkAndConsume({
        tenantId: input.tenantId,
        bucket: input.rateLimitBucket ?? 'job_retry',
      });
    }

    const runCoreTx = async (
      tx: TransactionalUnitOfWork,
    ): Promise<{ status: number; body: RetryJobBody; resourceId: string }> => {
      const now = this.clock.now();
      const existing = await tx.lockJobRow(input.tenantId, input.jobId);
      if (!existing) {
        throw new NotFoundError('Job not found.', { jobId: input.jobId });
      }

      if (
        (existing.status !== 'failed' && existing.status !== 'dead_letter') ||
        existing.retriedByJobId !== null
      ) {
        throw new ConflictError(
          'JOB_NOT_RETRYABLE',
          existing.retriedByJobId !== null
            ? 'Job has already been retried.'
            : `Job in status '${existing.status}' cannot be retried.`,
          {
            jobId: existing.id,
            status: existing.status,
            retriedByJobId: existing.retriedByJobId,
          },
        );
      }

      const monitor = existing.monitorId
        ? await tx.getMonitorById(input.tenantId, existing.monitorId)
        : null;
      const actionType =
        monitor?.source ??
        (typeof existing.payload.source === 'string'
          ? existing.payload.source
          : existing.jobType);
      const creditCost =
        existing.creditCost > 0
          ? existing.creditCost
          : monitor
            ? getSourceCreditCost(monitor.source)
            : 1;

      const newJobId = createId('job');
      const { reservation } = await this.creditService.reserveInTx(tx, {
        tenantId: input.tenantId,
        actionType,
        amount: creditCost,
        actorRole: input.actorRole,
        referenceType: 'job',
        referenceId: newJobId,
        reason: `Manual retry of job ${existing.id}`,
        metadata: {
          retriedFromJobId: existing.id,
          monitorId: existing.monitorId,
        },
      });

      const newJob = await tx.createJob({
        id: newJobId,
        tenantId: input.tenantId,
        monitorId: existing.monitorId,
        jobType: existing.jobType,
        status: 'queued',
        priority: existing.priority,
        payload: {
          ...existing.payload,
          retriedFromJobId: existing.id,
        },
        idempotencyKey: input.idempotencyKey ?? null,
        reservationId: reservation.id,
        retriedByJobId: null,
        creditCost,
        attempts: 0,
        maxAttempts: existing.maxAttempts,
        runAt: now,
        createdAt: now,
        updatedAt: now,
      });

      const updatedOriginal =
        (await tx.updateJobById(input.tenantId, existing.id, {
          retriedByJobId: newJob.id,
          updatedAt: now,
        })) ?? { ...existing, retriedByJobId: newJob.id };

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId: input.tenantId,
        actorRole: input.actorRole,
        entityType: 'job',
        entityId: existing.id,
        action: 'job_retried',
        fromState: existing.status,
        toState: 'queued',
        metadata: {
          newJobId: newJob.id,
          creditCost,
        },
        createdAt: now,
      });

      return {
        status: 201,
        resourceId: newJob.id,
        body: {
          originalJob: updatedOriginal,
          newJob,
          reservation,
        },
      };
    };

    if (input.idempotencyKey !== undefined) {
      const result = await executeIdempotent<RetryJobBody>({
        storage: this.storage,
        tenantId: input.tenantId,
        scope: input.idempotencyScope ?? `jobs:retry:${input.jobId}`,
        key: input.idempotencyKey,
        requestPayload: input.requestPayload ?? {
          jobId: input.jobId,
        },
        clock: this.clock,
        execute: runCoreTx,
      });
      const hydratedBody = result.replayed
        ? rehydrateRetryJobBody(result.body)
        : result.body;
      return {
        ...hydratedBody,
        status: result.status,
        replayed: result.replayed,
      };
    }

    const result = await this.storage.runInTransaction(runCoreTx);
    return {
      ...result.body,
      status: result.status,
      replayed: false,
    };
  }
}
