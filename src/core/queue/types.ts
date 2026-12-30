import type { Role } from '../shared/domain-types';
import type {
  CreateSignalInput,
  CreditAccountRecord,
  CreditReservationRecord,
  JobRecord,
} from '../storage/types';

export interface BackoffOptions {
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  randomFn?: () => number;
}

export interface EnqueueMonitorRunInput {
  tenantId: string;
  monitorId: string;
  actorRole: Role;
  priority?: number;
  maxAttempts?: number;
  idempotencyKey?: string;
  idempotencyScope?: string;
  requestPayload?: unknown;
  rateLimitBucket?: string;
  skipRateLimit?: boolean;
}

export interface EnqueueMonitorRunBody {
  job: JobRecord;
  reservation: CreditReservationRecord;
  account: CreditAccountRecord;
}

export interface EnqueueMonitorRunResult extends EnqueueMonitorRunBody {
  status: number;
  replayed: boolean;
}

export interface ClaimNextJobInput {
  workerId: string;
  leaseDurationMs?: number;
  tenantId?: string;
}

export interface ExtendLeaseInput {
  tenantId: string;
  jobId: string;
  workerId: string;
  expectedAttempts: number;
  leaseDurationMs?: number;
}

export interface CompleteJobInput {
  tenantId: string;
  jobId: string;
  workerId: string;
  expectedAttempts: number;
  signals?: CreateSignalInput[];
  resultSummary?: Record<string, unknown>;
  actorRole?: Role;
}

export interface CompleteJobResult {
  job: JobRecord;
  insertedCount: number;
  deduplicatedCount: number;
  creditCommitted: boolean;
}

export interface FailJobInput {
  tenantId: string;
  jobId: string;
  workerId: string;
  expectedAttempts: number;
  errorMessage: string;
  retryable: boolean;
  actorRole?: Role;
}

export interface FailJobResult {
  job: JobRecord;
  requeued: boolean;
  deadLettered: boolean;
  creditRefunded: boolean;
}

export interface ReclaimExpiredLeasesInput {
  batchSize?: number;
  tenantId?: string;
  actorRole?: Role;
}

export interface ReclaimExpiredLeasesResult {
  reclaimedCount: number;
  requeuedJobIds: string[];
  deadLetteredJobIds: string[];
  refundedCredits: number;
}

export interface CancelJobResult {
  job: JobRecord;
  creditRefunded: boolean;
}

export interface RetryJobInput {
  tenantId: string;
  jobId: string;
  actorRole: Role;
  idempotencyKey?: string;
  idempotencyScope?: string;
  requestPayload?: unknown;
  rateLimitBucket?: string;
  skipRateLimit?: boolean;
}

export interface RetryJobBody {
  originalJob: JobRecord;
  newJob: JobRecord;
  reservation: CreditReservationRecord;
}

export interface RetryJobResult extends RetryJobBody {
  status: number;
  replayed: boolean;
}
