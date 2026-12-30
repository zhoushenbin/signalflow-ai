import type {
  BuyingStage,
  JobStatus,
  JobType,
  LeadStage,
  LedgerEntryType,
  ModelMode,
  Priority,
  ReservationReferenceType,
  ReservationStatus,
  Role,
  SignalSource,
} from '../shared/domain-types';

export type StorageDriver = 'memory' | 'postgres';

export type StorageConstraintKind = 'unique' | 'foreign_key' | 'check';

export class StorageConstraintError extends Error {
  readonly kind: StorageConstraintKind;
  readonly pgCode: string;
  readonly constraintName?: string;

  constructor(options: {
    kind: StorageConstraintKind;
    pgCode: string;
    constraintName?: string;
    message: string;
    cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'StorageConstraintError';
    this.kind = options.kind;
    this.pgCode = options.pgCode;
    this.constraintName = options.constraintName;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isStorageConstraintError(value: unknown): value is StorageConstraintError {
  return value instanceof StorageConstraintError;
}

export interface TenantRecord {
  id: string;
  slug: string;
  name: string;
  industry: string;
  domain: string;
  productSummary: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantSettingsRecord {
  tenantId: string;
  perRunCreditCap: number;
  monthlyCreditCap: number;
  rateLimitPerMinute: number;
  lowBalanceThresholdPct: number;
  allowHttpFeed: boolean;
  updatedByRole: Role;
  updatedAt: Date;
}

export interface CreditAccountRecord {
  tenantId: string;
  availableBalance: number;
  reservedBalance: number;
  monthlySpent: number;
  monthlyPeriod: string;
  updatedAt: Date;
}

export interface CreditReservationRecord {
  id: string;
  tenantId: string;
  actionType: string;
  amount: number;
  status: ReservationStatus;
  monthlyPeriod: string;
  referenceType: ReservationReferenceType;
  referenceId: string;
  targetSignalId: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  settledAt: Date | null;
}

export interface CreditLedgerRecord {
  id: string;
  tenantId: string;
  reservationId: string | null;
  entryType: LedgerEntryType;
  deltaAvailable: number;
  deltaReserved: number;
  availableAfter: number;
  reservedAfter: number;
  actionType: string;
  actorRole: Role;
  reason: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface MonitorRecord {
  id: string;
  tenantId: string;
  name: string;
  source: SignalSource;
  keywords: string[];
  competitors: string[];
  targetUrl: string | null;
  isActive: boolean;
  cadenceMinutes: number;
  lastRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface JobRecord {
  id: string;
  tenantId: string;
  monitorId: string | null;
  jobType: JobType;
  status: JobStatus;
  priority: number;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
  reservationId: string | null;
  retriedByJobId: string | null;
  creditCost: number;
  attempts: number;
  maxAttempts: number;
  runAt: Date;
  lockedAt: Date | null;
  leaseExpiresAt: Date | null;
  workerId: string | null;
  lastError: string | null;
  resultSummary: Record<string, unknown> | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface IdempotencyKeyRecord {
  tenantId: string;
  scope: string;
  key: string;
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown | null;
  resourceId: string | null;
  createdAt: Date;
  expiresAt: Date;
}

export interface SignalRecord {
  id: string;
  tenantId: string;
  monitorId: string | null;
  jobId: string | null;
  source: SignalSource;
  externalId: string;
  url: string;
  author: string;
  community: string;
  title: string;
  body: string;
  matchedKeywords: string[];
  competitorMentions: string[];
  engagementScore: number;
  publishedAt: Date;
  ingestedAt: Date;
}

export interface AiTriageRecord {
  id: string;
  tenantId: string;
  signalId: string;
  intentScore: number;
  buyingStage: BuyingStage;
  priority: Priority;
  confidence: number;
  painPoints: string[];
  recommendedAngle: string;
  humanReviewDraftReply: string;
  editedDraftReply: string | null;
  modelMode: ModelMode;
  modelId: string;
  creditCost: number;
  reservationId: string | null;
  humanApprovedAt: Date | null;
  humanApprovedByRole: Role | null;
  replyCopiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmLeadRecord {
  id: string;
  tenantId: string;
  signalId: string | null;
  triageId: string | null;
  companyOrHandle: string;
  title: string;
  source: string;
  stage: LeadStage;
  estimatedValueUsd: number;
  notes: string;
  nextAction: string | null;
  approvedReplySnapshot: string | null;
  replyApprovedAt: Date | null;
  replyCopiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CrmAuditLogRecord {
  id: string;
  tenantId: string;
  actorRole: Role;
  entityType: string;
  entityId: string;
  action: string;
  fromState: string | null;
  toState: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

export interface RateLimitHitRecord {
  id: string;
  tenantId: string;
  bucket: string;
  createdAt: Date;
}

export interface UpdateTenantSettingsInput {
  perRunCreditCap?: number;
  monthlyCreditCap?: number;
  rateLimitPerMinute?: number;
  lowBalanceThresholdPct?: number;
  allowHttpFeed?: boolean;
  updatedByRole: Role;
  updatedAt: Date;
}

export interface UpdateCreditAccountInput {
  availableBalance: number;
  reservedBalance: number;
  monthlySpent: number;
  monthlyPeriod: string;
  updatedAt: Date;
}

export interface CreateCreditReservationInput {
  id: string;
  tenantId: string;
  actionType: string;
  amount: number;
  status: ReservationStatus;
  monthlyPeriod: string;
  referenceType: ReservationReferenceType;
  referenceId: string;
  targetSignalId?: string | null;
  expiresAt?: Date | null;
  createdAt: Date;
  settledAt?: Date | null;
}

export interface CreateCreditLedgerInput {
  id: string;
  tenantId: string;
  reservationId?: string | null;
  entryType: LedgerEntryType;
  deltaAvailable: number;
  deltaReserved: number;
  availableAfter: number;
  reservedAfter: number;
  actionType: string;
  actorRole: Role;
  reason: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export interface ListCreditLedgerFilter {
  entryType?: LedgerEntryType;
  actionType?: string;
  limit?: number;
  offset?: number;
}

export interface CreditLedgerSummary {
  totalEntries: number;
  sumDeltaAvailable: number;
  sumDeltaReserved: number;
  totalGranted: number;
  totalCommitted: number;
  totalRefunded: number;
}

export interface SweepExpiredReservationsParams {
  now: Date;
  tenantId?: string;
  actorRole?: Role;
}

export interface SweepExpiredReservationsResult {
  refundedCount: number;
  refundedReservationIds: string[];
  totalCreditsRefunded: number;
}

export interface ClaimIdempotencyKeyInput {
  tenantId: string;
  scope: string;
  key: string;
  requestHash: string;
  createdAt: Date;
  expiresAt: Date;
}

export type ClaimIdempotencyKeyResult =
  | { claimed: true; record: IdempotencyKeyRecord }
  | { claimed: false; existing: IdempotencyKeyRecord };

export interface FinalizeIdempotencyKeyInput {
  tenantId: string;
  scope: string;
  key: string;
  responseStatus: number;
  responseBody: unknown;
  resourceId: string | null;
}

export interface RateLimitCheckParams {
  tenantId: string;
  bucket: string;
  now: Date;
  windowMs: number;
  limit: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface CreateMonitorInput {
  id: string;
  tenantId: string;
  name: string;
  source: SignalSource;
  keywords: string[];
  competitors: string[];
  targetUrl?: string | null;
  isActive?: boolean;
  cadenceMinutes?: number;
  lastRunAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpdateMonitorInput {
  name?: string;
  keywords?: string[];
  competitors?: string[];
  targetUrl?: string | null;
  isActive?: boolean;
  cadenceMinutes?: number;
  lastRunAt?: Date | null;
  updatedAt: Date;
}

export interface CreateJobInput {
  id: string;
  tenantId: string;
  monitorId?: string | null;
  jobType: JobType;
  status: JobStatus;
  priority?: number;
  payload?: Record<string, unknown>;
  idempotencyKey?: string | null;
  reservationId?: string | null;
  retriedByJobId?: string | null;
  creditCost: number;
  attempts?: number;
  maxAttempts?: number;
  runAt: Date;
  lockedAt?: Date | null;
  leaseExpiresAt?: Date | null;
  workerId?: string | null;
  lastError?: string | null;
  resultSummary?: Record<string, unknown> | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListJobsFilter {
  status?: JobStatus;
  monitorId?: string;
  limit?: number;
  offset?: number;
}

export interface UpdateJobPatch {
  status?: JobStatus;
  priority?: number;
  retriedByJobId?: string | null;
  attempts?: number;
  runAt?: Date;
  lockedAt?: Date | null;
  leaseExpiresAt?: Date | null;
  workerId?: string | null;
  lastError?: string | null;
  resultSummary?: Record<string, unknown> | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
  updatedAt: Date;
}

export interface CreateSignalInput {
  id: string;
  tenantId: string;
  monitorId?: string | null;
  jobId?: string | null;
  source: SignalSource;
  externalId: string;
  url: string;
  author: string;
  community: string;
  title: string;
  body: string;
  matchedKeywords: string[];
  competitorMentions: string[];
  engagementScore?: number;
  publishedAt: Date;
  ingestedAt: Date;
}

export interface InsertSignalsResult {
  inserted: SignalRecord[];
  insertedCount: number;
  deduplicatedCount: number;
}

export interface ListSignalsFilter {
  source?: SignalSource;
  priority?: Priority;
  buyingStage?: BuyingStage;
  triageStatus?: 'all' | 'triaged' | 'untriaged';
  competitor?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface UpsertAiTriageInput {
  id: string;
  tenantId: string;
  signalId: string;
  intentScore: number;
  buyingStage: BuyingStage;
  priority: Priority;
  confidence: number;
  painPoints: string[];
  recommendedAngle: string;
  humanReviewDraftReply: string;
  editedDraftReply?: string | null;
  modelMode: ModelMode;
  modelId: string;
  creditCost: number;
  reservationId?: string | null;
  humanApprovedAt?: Date | null;
  humanApprovedByRole?: Role | null;
  replyCopiedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpdateAiTriageApprovalInput {
  editedDraftReply: string;
  humanApprovedAt: Date;
  humanApprovedByRole: Role;
  replyCopiedAt: Date;
  updatedAt: Date;
}

export interface CreateLeadInput {
  id: string;
  tenantId: string;
  signalId?: string | null;
  triageId?: string | null;
  companyOrHandle: string;
  title: string;
  source: string;
  stage: LeadStage;
  estimatedValueUsd: number;
  notes: string;
  nextAction?: string | null;
  approvedReplySnapshot?: string | null;
  replyApprovedAt?: Date | null;
  replyCopiedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListLeadsFilter {
  stage?: LeadStage;
  priority?: Priority;
  signalIds?: string[];
  q?: string;
  limit?: number;
  offset?: number;
}

export interface UpdateLeadInput {
  stage?: LeadStage;
  estimatedValueUsd?: number;
  notes?: string;
  nextAction?: string | null;
  approvedReplySnapshot?: string | null;
  replyApprovedAt?: Date | null;
  replyCopiedAt?: Date | null;
  updatedAt: Date;
}

export interface CreateCrmAuditLogInput {
  id: string;
  tenantId: string;
  actorRole: Role;
  entityType: string;
  entityId: string;
  action: string;
  fromState?: string | null;
  toState?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export interface ListAuditLogsFilter {
  entityType?: string;
  entityId?: string;
  limit?: number;
}

export interface StorageOperations {
  // Tenants & Settings
  listTenants(): Promise<TenantRecord[]>;
  getTenantById(tenantId: string): Promise<TenantRecord | null>;
  getTenantBySlug(slug: string): Promise<TenantRecord | null>;
  deleteTenant(tenantId: string): Promise<boolean>;
  getTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null>;
  updateTenantSettings(
    tenantId: string,
    patch: UpdateTenantSettingsInput,
  ): Promise<TenantSettingsRecord | null>;

  // Credit Accounts, Reservations & Ledger
  getCreditAccount(tenantId: string): Promise<CreditAccountRecord | null>;
  updateCreditAccount(
    tenantId: string,
    patch: UpdateCreditAccountInput,
  ): Promise<CreditAccountRecord | null>;
  createCreditReservation(
    input: CreateCreditReservationInput,
  ): Promise<CreditReservationRecord>;
  getCreditReservation(
    tenantId: string,
    reservationId: string,
  ): Promise<CreditReservationRecord | null>;
  findActiveTriageReservation(
    tenantId: string,
    signalId: string,
    now: Date,
  ): Promise<CreditReservationRecord | null>;
  settleCreditReservationIfReserved(
    tenantId: string,
    reservationId: string,
    nextStatus: 'committed' | 'refunded',
    settledAt: Date,
  ): Promise<CreditReservationRecord | null>;
  sweepExpiredReservations(
    params: SweepExpiredReservationsParams,
  ): Promise<SweepExpiredReservationsResult>;
  appendCreditLedgerEntry(input: CreateCreditLedgerInput): Promise<CreditLedgerRecord>;
  listCreditLedger(
    tenantId: string,
    filter?: ListCreditLedgerFilter,
  ): Promise<CreditLedgerRecord[]>;
  getCreditLedgerSummary(tenantId: string): Promise<CreditLedgerSummary>;

  // Idempotency & Rate Limits
  tryClaimIdempotencyKey(
    input: ClaimIdempotencyKeyInput,
  ): Promise<ClaimIdempotencyKeyResult>;
  finalizeIdempotencyKey(
    input: FinalizeIdempotencyKeyInput,
  ): Promise<IdempotencyKeyRecord | null>;
  pruneExpiredIdempotencyKeys(params: {
    now: Date;
    limit?: number;
  }): Promise<number>;
  recordRateLimitHitAndCount(
    params: RateLimitCheckParams,
  ): Promise<RateLimitCheckResult>;

  // Monitors
  listMonitors(
    tenantId: string,
    filter?: { isActive?: boolean; source?: SignalSource },
  ): Promise<MonitorRecord[]>;
  getMonitorById(tenantId: string, monitorId: string): Promise<MonitorRecord | null>;
  createMonitor(input: CreateMonitorInput): Promise<MonitorRecord>;
  updateMonitor(
    tenantId: string,
    monitorId: string,
    patch: UpdateMonitorInput,
  ): Promise<MonitorRecord | null>;

  // Job Queue
  createJob(input: CreateJobInput): Promise<JobRecord>;
  getJobById(tenantId: string, jobId: string): Promise<JobRecord | null>;
  listJobs(tenantId: string, filter?: ListJobsFilter): Promise<JobRecord[]>;
  listLatestJobPerMonitor(tenantId: string): Promise<JobRecord[]>;
  claimNextQueuedJobRow(params: {
    workerId: string;
    now: Date;
    leaseExpiresAt: Date;
    tenantId?: string;
  }): Promise<JobRecord | null>;
  updateJobWithFence(params: {
    tenantId: string;
    jobId: string;
    workerId: string;
    expectedAttempts: number;
    patch: UpdateJobPatch;
  }): Promise<JobRecord | null>;
  updateJobById(
    tenantId: string,
    jobId: string,
    patch: UpdateJobPatch,
    expectedStatus?: JobStatus,
  ): Promise<JobRecord | null>;

  // Signals
  insertSignals(
    tenantId: string,
    items: CreateSignalInput[],
  ): Promise<InsertSignalsResult>;
  getSignalById(tenantId: string, signalId: string): Promise<SignalRecord | null>;
  listSignals(tenantId: string, filter?: ListSignalsFilter): Promise<SignalRecord[]>;

  // AI Triages
  getAiTriageBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<AiTriageRecord | null>;
  listAiTriages(
    tenantId: string,
    filter?: { signalIds?: string[] },
  ): Promise<AiTriageRecord[]>;
  upsertAiTriage(input: UpsertAiTriageInput): Promise<AiTriageRecord>;
  updateAiTriageApproval(
    tenantId: string,
    signalId: string,
    patch: UpdateAiTriageApprovalInput,
  ): Promise<AiTriageRecord | null>;

  // CRM Leads & Audit Logs
  createLead(input: CreateLeadInput): Promise<CrmLeadRecord>;
  promoteSignalToLead(
    input: CreateLeadInput & { signalId: string },
  ): Promise<{ lead: CrmLeadRecord; created: boolean }>;
  getLeadById(tenantId: string, leadId: string): Promise<CrmLeadRecord | null>;
  getLeadBySignalId(tenantId: string, signalId: string): Promise<CrmLeadRecord | null>;
  listLeads(tenantId: string, filter?: ListLeadsFilter): Promise<CrmLeadRecord[]>;
  updateLead(
    tenantId: string,
    leadId: string,
    patch: UpdateLeadInput,
  ): Promise<CrmLeadRecord | null>;
  clearLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    updatedAt: Date,
    triageId?: string,
  ): Promise<CrmLeadRecord | null>;
  syncLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    patch: {
      approvedReplySnapshot: string;
      replyApprovedAt: Date;
      replyCopiedAt: Date;
      updatedAt: Date;
    },
  ): Promise<CrmLeadRecord | null>;
  appendAuditLog(input: CreateCrmAuditLogInput): Promise<CrmAuditLogRecord>;
  listAuditLogs(
    tenantId: string,
    filter?: ListAuditLogsFilter,
  ): Promise<CrmAuditLogRecord[]>;
}

/**
 * Transactional unit-of-work passed to `StorageAdapter.runInTransaction`.
 * Row-locking primitives (`FOR UPDATE` / `FOR UPDATE SKIP LOCKED`) live
 * strictly on `TransactionalUnitOfWork` so they can never be called in
 * autocommit mode outside an explicit database transaction.
 */
export interface TransactionalUnitOfWork extends StorageOperations {
  lockTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null>;
  lockCreditAccount(tenantId: string): Promise<CreditAccountRecord | null>;
  lockJobRow(tenantId: string, jobId: string): Promise<JobRecord | null>;
  lockLeadRow(tenantId: string, leadId: string): Promise<CrmLeadRecord | null>;
  findAndLockNextExpiredJob(params: {
    now: Date;
    tenantId?: string;
  }): Promise<JobRecord | null>;
}

export interface StorageAdapter extends StorageOperations {
  readonly driver: StorageDriver;
  checkHealth(): Promise<boolean>;
  runInTransaction<T>(fn: (tx: TransactionalUnitOfWork) => Promise<T>): Promise<T>;
}

export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}
