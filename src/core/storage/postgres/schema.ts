import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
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
} from '../../shared/domain-types';

// 1. tenants
export const tenants = pgTable(
  'tenants',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    industry: text('industry').notNull(),
    domain: text('domain').notNull(),
    productSummary: text('product_summary').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [unique('tenants_slug_unique').on(table.slug)],
);

// 2. tenant_settings
export const tenantSettings = pgTable(
  'tenant_settings',
  {
    tenantId: text('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    perRunCreditCap: integer('per_run_credit_cap').notNull(),
    monthlyCreditCap: integer('monthly_credit_cap').notNull(),
    rateLimitPerMinute: integer('rate_limit_per_minute').notNull(),
    lowBalanceThresholdPct: integer('low_balance_threshold_pct').notNull().default(20),
    allowHttpFeed: boolean('allow_http_feed').notNull().default(false),
    updatedByRole: text('updated_by_role').$type<Role>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('tenant_settings_per_run_cap_check', sql`${table.perRunCreditCap} >= 1`),
    check(
      'tenant_settings_monthly_cap_check',
      sql`${table.monthlyCreditCap} >= ${table.perRunCreditCap}`,
    ),
    check('tenant_settings_rate_limit_check', sql`${table.rateLimitPerMinute} >= 1`),
    check(
      'tenant_settings_low_balance_pct_check',
      sql`${table.lowBalanceThresholdPct} BETWEEN 1 AND 90`,
    ),
    check(
      'tenant_settings_updated_by_role_check',
      sql`${table.updatedByRole} IN ('Owner','Analyst','Viewer')`,
    ),
  ],
);

// 3. credit_accounts
export const creditAccounts = pgTable(
  'credit_accounts',
  {
    tenantId: text('tenant_id')
      .primaryKey()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    availableBalance: integer('available_balance').notNull(),
    reservedBalance: integer('reserved_balance').notNull(),
    monthlySpent: integer('monthly_spent').notNull(),
    monthlyPeriod: text('monthly_period').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('credit_accounts_available_balance_check', sql`${table.availableBalance} >= 0`),
    check('credit_accounts_reserved_balance_check', sql`${table.reservedBalance} >= 0`),
    check('credit_accounts_monthly_spent_check', sql`${table.monthlySpent} >= 0`),
  ],
);

// 4. credit_reservations
export const creditReservations = pgTable(
  'credit_reservations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    actionType: text('action_type').notNull(),
    amount: integer('amount').notNull(),
    status: text('status').$type<ReservationStatus>().notNull(),
    monthlyPeriod: text('monthly_period').notNull(),
    referenceType: text('reference_type').$type<ReservationReferenceType>().notNull(),
    referenceId: text('reference_id').notNull(),
    targetSignalId: text('target_signal_id').references(
      (): AnyPgColumn => signals.id,
      { onDelete: 'set null' },
    ),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    check('credit_reservations_amount_check', sql`${table.amount} > 0`),
    check(
      'credit_reservations_status_check',
      sql`${table.status} IN ('reserved','committed','refunded')`,
    ),
    check(
      'credit_reservations_reference_type_check',
      sql`${table.referenceType} IN ('job','ai_triage')`,
    ),
    unique('credit_reservations_tenant_ref_unique').on(
      table.tenantId,
      table.referenceType,
      table.referenceId,
    ),
    uniqueIndex('credit_reservations_active_triage_signal_uidx')
      .on(table.tenantId, table.targetSignalId)
      .where(
        sql`${table.referenceType} = 'ai_triage' AND ${table.status} = 'reserved' AND ${table.targetSignalId} IS NOT NULL`,
      ),
    index('credit_reservations_tenant_status_expires_idx').on(
      table.tenantId,
      table.status,
      table.expiresAt,
    ),
    index('credit_reservations_expired_sweep_idx')
      .on(table.expiresAt.asc(), table.id.asc())
      .where(
        sql`${table.status} = 'reserved' AND ${table.expiresAt} IS NOT NULL`,
      ),
  ],
);

// 5. credit_ledger (strictly append-only)
export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    reservationId: text('reservation_id').references(() => creditReservations.id, {
      onDelete: 'set null',
    }),
    entryType: text('entry_type').$type<LedgerEntryType>().notNull(),
    deltaAvailable: integer('delta_available').notNull(),
    deltaReserved: integer('delta_reserved').notNull(),
    availableAfter: integer('available_after').notNull(),
    reservedAfter: integer('reserved_after').notNull(),
    actionType: text('action_type').notNull(),
    actorRole: text('actor_role').$type<Role>().notNull(),
    reason: text('reason').notNull(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check('credit_ledger_available_after_check', sql`${table.availableAfter} >= 0`),
    check('credit_ledger_reserved_after_check', sql`${table.reservedAfter} >= 0`),
    check(
      'credit_ledger_entry_type_check',
      sql`${table.entryType} IN ('grant','reserve','commit','refund','adjustment')`,
    ),
    check(
      'credit_ledger_actor_role_check',
      sql`${table.actorRole} IN ('Owner','Analyst','Viewer')`,
    ),
    index('credit_ledger_tenant_created_at_idx').on(
      table.tenantId,
      table.createdAt.desc(),
    ),
  ],
);

// 6. monitors
export const monitors = pgTable(
  'monitors',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    source: text('source').$type<SignalSource>().notNull(),
    keywords: jsonb('keywords')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    competitors: jsonb('competitors')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    targetUrl: text('target_url'),
    isActive: boolean('is_active').notNull().default(true),
    cadenceMinutes: integer('cadence_minutes').notNull().default(60),
    lastRunAt: timestamp('last_run_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'monitors_source_check',
      sql`${table.source} IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed')`,
    ),
    check('monitors_cadence_minutes_check', sql`${table.cadenceMinutes} >= 5`),
    index('monitors_tenant_active_source_idx').on(
      table.tenantId,
      table.isActive,
      table.source,
    ),
  ],
);

// 7. job_queue
export const jobQueue = pgTable(
  'job_queue',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    monitorId: text('monitor_id').references(() => monitors.id, {
      onDelete: 'set null',
    }),
    jobType: text('job_type').$type<JobType>().notNull(),
    status: text('status').$type<JobStatus>().notNull(),
    priority: integer('priority').notNull().default(0),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    idempotencyKey: text('idempotency_key'),
    reservationId: text('reservation_id').references(() => creditReservations.id, {
      onDelete: 'set null',
    }),
    retriedByJobId: text('retried_by_job_id'),
    creditCost: integer('credit_cost').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    runAt: timestamp('run_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true, mode: 'date' }),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true, mode: 'date' }),
    workerId: text('worker_id'),
    lastError: text('last_error'),
    resultSummary: jsonb('result_summary').$type<Record<string, unknown> | null>(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'job_queue_job_type_check',
      sql`${table.jobType} IN ('monitor_run','ai_triage_batch')`,
    ),
    check(
      'job_queue_status_check',
      sql`${table.status} IN ('queued','running','completed','failed','dead_letter','canceled')`,
    ),
    check(
      'job_queue_attempts_check',
      sql`${table.attempts} >= 0 AND ${table.maxAttempts} >= 1 AND ${table.attempts} <= ${table.maxAttempts}`,
    ),
    check('job_queue_credit_cost_check', sql`${table.creditCost} >= 0`),
    index('job_queue_queued_claim_idx')
      .on(table.priority.desc(), table.runAt.asc(), table.createdAt.asc())
      .where(sql`${table.status} = 'queued'`),
    index('job_queue_running_lease_idx')
      .on(table.leaseExpiresAt.asc())
      .where(sql`${table.status} = 'running'`),
    index('job_queue_tenant_created_at_idx').on(
      table.tenantId,
      table.createdAt.desc(),
    ),
    index('job_queue_tenant_monitor_created_idx').on(
      table.tenantId,
      table.monitorId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
  ],
);

// 8. idempotency_keys
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body').$type<unknown>(),
    resourceId: text('resource_id'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'idempotency_keys_pk',
      columns: [table.tenantId, table.scope, table.key],
    }),
    index('idempotency_keys_expires_at_idx').on(table.expiresAt),
  ],
);

// 9. signals
export const signals = pgTable(
  'signals',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    monitorId: text('monitor_id').references(() => monitors.id, {
      onDelete: 'set null',
    }),
    jobId: text('job_id').references(() => jobQueue.id, {
      onDelete: 'set null',
    }),
    source: text('source').$type<SignalSource>().notNull(),
    externalId: text('external_id').notNull(),
    url: text('url').notNull(),
    author: text('author').notNull(),
    community: text('community').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    matchedKeywords: jsonb('matched_keywords')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    competitorMentions: jsonb('competitor_mentions')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    engagementScore: integer('engagement_score').notNull().default(0),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }).notNull(),
    ingestedAt: timestamp('ingested_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'signals_source_check',
      sql`${table.source} IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed')`,
    ),
    unique('signals_tenant_source_external_unique').on(
      table.tenantId,
      table.source,
      table.externalId,
    ),
    index('signals_tenant_published_at_idx').on(
      table.tenantId,
      table.publishedAt.desc(),
    ),
    index('signals_tenant_source_ingested_idx').on(
      table.tenantId,
      table.source,
      table.ingestedAt.desc(),
    ),
  ],
);

// 10. ai_triages
export const aiTriages = pgTable(
  'ai_triages',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    signalId: text('signal_id')
      .notNull()
      .references(() => signals.id, { onDelete: 'cascade' }),
    intentScore: integer('intent_score').notNull(),
    buyingStage: text('buying_stage').$type<BuyingStage>().notNull(),
    priority: text('priority').$type<Priority>().notNull(),
    confidence: real('confidence').notNull(),
    painPoints: jsonb('pain_points')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    recommendedAngle: text('recommended_angle').notNull(),
    humanReviewDraftReply: text('human_review_draft_reply').notNull(),
    editedDraftReply: text('edited_draft_reply'),
    modelMode: text('model_mode').$type<ModelMode>().notNull(),
    modelId: text('model_id').notNull(),
    creditCost: integer('credit_cost').notNull(),
    reservationId: text('reservation_id').references(() => creditReservations.id, {
      onDelete: 'set null',
    }),
    humanApprovedAt: timestamp('human_approved_at', { withTimezone: true, mode: 'date' }),
    humanApprovedByRole: text('human_approved_by_role').$type<Role>(),
    replyCopiedAt: timestamp('reply_copied_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('ai_triages_tenant_signal_unique').on(table.tenantId, table.signalId),
    check('ai_triages_intent_score_check', sql`${table.intentScore} BETWEEN 0 AND 100`),
    check(
      'ai_triages_confidence_check',
      sql`${table.confidence} >= 0 AND ${table.confidence} <= 1`,
    ),
    check(
      'ai_triages_buying_stage_check',
      sql`${table.buyingStage} IN ('awareness','consideration','evaluation','decision')`,
    ),
    check(
      'ai_triages_priority_check',
      sql`${table.priority} IN ('low','medium','high','urgent')`,
    ),
    check('ai_triages_model_mode_check', sql`${table.modelMode} IN ('zero_key','byok')`),
    check(
      'ai_triages_human_approved_by_role_check',
      sql`${table.humanApprovedByRole} IS NULL OR ${table.humanApprovedByRole} IN ('Owner','Analyst','Viewer')`,
    ),
    index('ai_triages_tenant_intent_score_idx').on(
      table.tenantId,
      table.intentScore.desc(),
    ),
  ],
);

// 11. crm_leads
export const crmLeads = pgTable(
  'crm_leads',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    signalId: text('signal_id').references(() => signals.id, {
      onDelete: 'set null',
    }),
    triageId: text('triage_id').references(() => aiTriages.id, {
      onDelete: 'set null',
    }),
    companyOrHandle: text('company_or_handle').notNull(),
    title: text('title').notNull(),
    source: text('source').notNull(),
    stage: text('stage').$type<LeadStage>().notNull(),
    estimatedValueUsd: integer('estimated_value_usd').notNull().default(0),
    notes: text('notes').notNull().default(''),
    nextAction: text('next_action'),
    approvedReplySnapshot: text('approved_reply_snapshot'),
    replyApprovedAt: timestamp('reply_approved_at', { withTimezone: true, mode: 'date' }),
    replyCopiedAt: timestamp('reply_copied_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex('crm_leads_tenant_signal_uidx')
      .on(table.tenantId, table.signalId)
      .where(sql`${table.signalId} IS NOT NULL`),
    check(
      'crm_leads_stage_check',
      sql`${table.stage} IN ('New','Qualified','Contacted','Booked','Archived')`,
    ),
    check('crm_leads_estimated_value_check', sql`${table.estimatedValueUsd} >= 0`),
    index('crm_leads_tenant_stage_updated_idx').on(
      table.tenantId,
      table.stage,
      table.updatedAt.desc(),
    ),
  ],
);

// 12. crm_audit_logs
export const crmAuditLogs = pgTable(
  'crm_audit_logs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    actorRole: text('actor_role').$type<Role>().notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    action: text('action').notNull(),
    fromState: text('from_state'),
    toState: text('to_state'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'crm_audit_logs_actor_role_check',
      sql`${table.actorRole} IN ('Owner','Analyst','Viewer')`,
    ),
    index('crm_audit_logs_tenant_created_at_idx').on(
      table.tenantId,
      table.createdAt.desc(),
    ),
    index('crm_audit_logs_tenant_entity_idx').on(
      table.tenantId,
      table.entityType,
      table.entityId,
    ),
  ],
);

// 13. rate_limit_hits
export const rateLimitHits = pgTable(
  'rate_limit_hits',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    bucket: text('bucket').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('rate_limit_hits_tenant_bucket_created_idx').on(
      table.tenantId,
      table.bucket,
      table.createdAt.desc(),
    ),
  ],
);
