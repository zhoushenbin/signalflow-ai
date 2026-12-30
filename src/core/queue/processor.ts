import {
  createDefaultConnectorRegistry,
  type ConnectorRegistry,
} from '../connectors/registry';
import { SystemClock, type Clock } from '../shared/clock';
import type { Role } from '../shared/domain-types';
import {
  ConflictError,
  DomainError,
  RateLimitedError,
  UnprocessableEntityError,
} from '../shared/errors';
import { createId } from '../shared/ids';
import { sanitizeText } from '../shared/sanitizer';
import type {
  CreateSignalInput,
  JobRecord,
  StorageAdapter,
} from '../storage/types';
import { DEFAULT_LEASE_DURATION_MS, QueueEngine } from './engine';

export interface ClassifiedJobError {
  retryable: boolean;
  message: string;
}

const PERMANENT_ERROR_CODES = new Set([
  'SSRF_BLOCKED',
  'HTTP_FEED_DISABLED',
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'FORBIDDEN',
]);

const PERMANENT_HTTP_STATUSES = new Set([400, 401, 403, 404, 410, 422]);

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { name?: unknown; code?: unknown };
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

export function isStaleLeaseConflict(error: unknown): error is ConflictError {
  return (
    error instanceof ConflictError && error.code === 'STALE_LEASE_CONFLICT'
  );
}

export function classifyJobError(error: unknown): ClassifiedJobError {
  if (error instanceof RateLimitedError) {
    return {
      retryable: true,
      message: sanitizeText(error.message),
    };
  }

  if (error instanceof DomainError) {
    const statusDetail = error.details?.statusCode;
    const explicitRetryable = error.details?.retryable;
    if (explicitRetryable === false) {
      return {
        retryable: false,
        message: sanitizeText(error.message),
      };
    }
    if (explicitRetryable === true) {
      return {
        retryable: true,
        message: sanitizeText(error.message),
      };
    }
    if (PERMANENT_ERROR_CODES.has(error.code)) {
      return {
        retryable: false,
        message: sanitizeText(error.message),
      };
    }
    if (
      typeof statusDetail === 'number' &&
      PERMANENT_HTTP_STATUSES.has(statusDetail)
    ) {
      return {
        retryable: false,
        message: sanitizeText(error.message),
      };
    }
    return {
      retryable: true,
      message: sanitizeText(error.message),
    };
  }

  if (error && typeof error === 'object') {
    const record = error as {
      retryable?: unknown;
      statusCode?: unknown;
      status?: unknown;
      message?: unknown;
    };
    const rawMessage =
      typeof record.message === 'string' && record.message.trim().length > 0
        ? record.message
        : 'Job execution failed.';
    if (record.retryable === false) {
      return { retryable: false, message: sanitizeText(rawMessage) };
    }
    if (record.retryable === true) {
      return { retryable: true, message: sanitizeText(rawMessage) };
    }
    const status =
      typeof record.statusCode === 'number'
        ? record.statusCode
        : typeof record.status === 'number'
          ? record.status
          : undefined;
    if (status !== undefined) {
      if (PERMANENT_HTTP_STATUSES.has(status)) {
        return { retryable: false, message: sanitizeText(rawMessage) };
      }
      if (status === 429 || status >= 500) {
        return { retryable: true, message: sanitizeText(rawMessage) };
      }
    }
    return { retryable: true, message: sanitizeText(rawMessage) };
  }

  return {
    retryable: true,
    message: sanitizeText(
      typeof error === 'string' && error.length > 0
        ? error
        : 'Job execution failed.',
    ),
  };
}

export interface ProcessJobResult {
  job: JobRecord;
  outcome: 'completed' | 'requeued' | 'failed' | 'dead_letter' | 'stale_lease';
  fetchedCount: number;
  insertedCount: number;
  deduplicatedCount: number;
  creditCommitted: boolean;
  creditRefunded: boolean;
  errorMessage?: string;
}

export interface QueueProcessorOptions {
  storage: StorageAdapter;
  engine?: QueueEngine;
  registry?: ConnectorRegistry;
  clock?: Clock;
  actorRole?: Role;
}

export class QueueProcessor {
  private readonly storage: StorageAdapter;
  private readonly engine: QueueEngine;
  private readonly registry: ConnectorRegistry;
  private readonly clock: Clock;
  private readonly actorRole: Role;

  constructor(options: QueueProcessorOptions) {
    this.storage = options.storage;
    this.clock = options.clock ?? new SystemClock();
    this.engine =
      options.engine ??
      new QueueEngine({
        storage: this.storage,
        clock: this.clock,
      });
    this.registry = options.registry ?? createDefaultConnectorRegistry();
    this.actorRole = options.actorRole ?? 'Owner';
  }

  private async failSafely(
    job: JobRecord,
    workerId: string,
    errorMessage: string,
    retryable: boolean,
  ): Promise<ProcessJobResult> {
    try {
      const failResult = await this.engine.failJob({
        tenantId: job.tenantId,
        jobId: job.id,
        workerId,
        expectedAttempts: job.attempts,
        errorMessage: sanitizeText(errorMessage),
        retryable,
        actorRole: this.actorRole,
      });

      const outcome = failResult.requeued
        ? 'requeued'
        : failResult.deadLettered
          ? 'dead_letter'
          : 'failed';

      return {
        job: failResult.job,
        outcome,
        fetchedCount: 0,
        insertedCount: 0,
        deduplicatedCount: 0,
        creditCommitted: false,
        creditRefunded: failResult.creditRefunded,
        errorMessage: sanitizeText(errorMessage),
      };
    } catch (failErr) {
      if (isStaleLeaseConflict(failErr)) {
        return {
          job,
          outcome: 'stale_lease',
          fetchedCount: 0,
          insertedCount: 0,
          deduplicatedCount: 0,
          creditCommitted: false,
          creditRefunded: false,
          errorMessage: sanitizeText(failErr.message),
        };
      }
      throw failErr;
    }
  }

  async processClaimedJob(
    job: JobRecord,
    options: { workerId: string; signal?: AbortSignal },
  ): Promise<ProcessJobResult> {
    const { workerId, signal } = options;

    try {
      if (signal?.aborted) {
        if (isStaleLeaseConflict(signal.reason)) {
          return {
            job,
            outcome: 'stale_lease',
            fetchedCount: 0,
            insertedCount: 0,
            deduplicatedCount: 0,
            creditCommitted: false,
            creditRefunded: false,
            errorMessage: sanitizeText(signal.reason.message),
          };
        }
        const abortMessage =
          signal.reason instanceof Error
            ? signal.reason.message
            : 'Job aborted before connector execution.';
        return this.failSafely(job, workerId, abortMessage, true);
      }

      if (!job.monitorId) {
        return this.failSafely(
          job,
          workerId,
          'Job is missing an associated monitorId.',
          false,
        );
      }

      const [monitor, tenant] = await Promise.all([
        this.storage.getMonitorById(job.tenantId, job.monitorId),
        this.storage.getTenantById(job.tenantId),
      ]);

      if (!monitor) {
        return this.failSafely(
          job,
          workerId,
          `Monitor '${job.monitorId}' no longer exists.`,
          false,
        );
      }

      if (monitor.source === 'http_feed') {
        const settings = await this.storage.getTenantSettings(job.tenantId);
        if (!settings || !settings.allowHttpFeed) {
          throw new UnprocessableEntityError(
            'HTTP_FEED_DISABLED',
            'Live HTTP feed monitors are disabled in workspace settings.',
          );
        }
      }

      const connector = this.registry.get(monitor.source);
      if (!connector) {
        return this.failSafely(
          job,
          workerId,
          `No connector registered for source '${monitor.source}'.`,
          false,
        );
      }

      const now = this.clock.now();
      const fetched = await connector.fetchSignals({
        tenantId: job.tenantId,
        tenantSlug: tenant?.slug,
        monitor,
        jobId: job.id,
        now,
        signal,
      });

      if (signal?.aborted) {
        if (isStaleLeaseConflict(signal.reason)) {
          return {
            job,
            outcome: 'stale_lease',
            fetchedCount: 0,
            insertedCount: 0,
            deduplicatedCount: 0,
            creditCommitted: false,
            creditRefunded: false,
            errorMessage: sanitizeText(signal.reason.message),
          };
        }
        const abortMessage =
          signal.reason instanceof Error
            ? signal.reason.message
            : 'Job aborted after connector execution.';
        return this.failSafely(job, workerId, abortMessage, true);
      }

      const signalInputs: CreateSignalInput[] = fetched.items.map((item) => ({
        id: createId('sig'),
        tenantId: job.tenantId,
        monitorId: monitor.id,
        jobId: job.id,
        source: monitor.source,
        externalId: item.externalId,
        url: item.url,
        author: item.author,
        community: item.community,
        title: item.title,
        body: item.body,
        matchedKeywords: item.matchedKeywords,
        competitorMentions: item.competitorMentions,
        engagementScore: item.engagementScore,
        publishedAt: item.publishedAt,
        ingestedAt: now,
      }));

      const completed = await this.engine.completeJob({
        tenantId: job.tenantId,
        jobId: job.id,
        workerId,
        expectedAttempts: job.attempts,
        signals: signalInputs,
        resultSummary: {
          ...(fetched.metadata ?? {}),
          source: monitor.source,
        },
        actorRole: this.actorRole,
      });

      return {
        job: completed.job,
        outcome: 'completed',
        fetchedCount: signalInputs.length,
        insertedCount: completed.insertedCount,
        deduplicatedCount: completed.deduplicatedCount,
        creditCommitted: completed.creditCommitted,
        creditRefunded: false,
      };
    } catch (error) {
      if (isStaleLeaseConflict(error) || isStaleLeaseConflict(signal?.reason)) {
        const message =
          error instanceof Error ? error.message : 'Job lease conflict.';
        return {
          job,
          outcome: 'stale_lease',
          fetchedCount: 0,
          insertedCount: 0,
          deduplicatedCount: 0,
          creditCommitted: false,
          creditRefunded: false,
          errorMessage: sanitizeText(message),
        };
      }

      const classified = classifyJobError(error);
      return this.failSafely(
        job,
        workerId,
        classified.message,
        classified.retryable,
      );
    }
  }
}

export interface DrainQueuedJobsOptions {
  workerId?: string;
  tenantId?: string;
  maxJobs?: number;
  leaseDurationMs?: number;
  engine?: QueueEngine;
  registry?: ConnectorRegistry;
  clock?: Clock;
  signal?: AbortSignal;
  actorRole?: Role;
  reclaimBeforeDrain?: boolean;
}

export interface DrainQueuedJobsResult {
  workerId: string;
  reclaimedCount: number;
  processedCount: number;
  completedCount: number;
  requeuedCount: number;
  failedCount: number;
  deadLetteredCount: number;
  staleLeaseCount: number;
  results: ProcessJobResult[];
}

/**
 * Deterministic queue drain helper supporting optional `tenantId` scoping for
 * API test ticks (`POST /api/jobs/process`) and session-isolated memory mode.
 */
export async function drainQueuedJobs(
  storage: StorageAdapter,
  opts: DrainQueuedJobsOptions = {},
): Promise<DrainQueuedJobsResult> {
  const clock = opts.clock ?? new SystemClock();
  const engine =
    opts.engine ??
    new QueueEngine({
      storage,
      clock,
    });
  const processor = new QueueProcessor({
    storage,
    engine,
    registry: opts.registry,
    clock,
    actorRole: opts.actorRole,
  });

  const workerId = opts.workerId ?? createId('mem-worker');
  const maxJobs = Math.max(1, Math.min(50, opts.maxJobs ?? 10));
  const leaseDurationMs = opts.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const reclaimBeforeDrain = opts.reclaimBeforeDrain ?? true;

  let reclaimedCount = 0;
  if (reclaimBeforeDrain && !opts.signal?.aborted) {
    const reclaimed = await engine.reclaimExpiredLeases({
      tenantId: opts.tenantId,
    });
    reclaimedCount = reclaimed.reclaimedCount;
  }

  const results: ProcessJobResult[] = [];
  let completedCount = 0;
  let requeuedCount = 0;
  let failedCount = 0;
  let deadLetteredCount = 0;
  let staleLeaseCount = 0;

  for (let i = 0; i < maxJobs; i += 1) {
    if (opts.signal?.aborted) {
      break;
    }

    const claimed = await engine.claimNextJob({
      workerId,
      leaseDurationMs,
      tenantId: opts.tenantId,
    });
    if (!claimed) {
      break;
    }

    const result = await processor.processClaimedJob(claimed, {
      workerId,
      signal: opts.signal,
    });
    results.push(result);

    if (result.outcome === 'completed') completedCount += 1;
    else if (result.outcome === 'requeued') requeuedCount += 1;
    else if (result.outcome === 'failed') failedCount += 1;
    else if (result.outcome === 'dead_letter') deadLetteredCount += 1;
    else if (result.outcome === 'stale_lease') staleLeaseCount += 1;
  }

  return {
    workerId,
    reclaimedCount,
    processedCount: results.length,
    completedCount,
    requeuedCount,
    failedCount,
    deadLetteredCount,
    staleLeaseCount,
    results,
  };
}
