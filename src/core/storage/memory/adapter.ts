import { formatUtcMonthPeriod, SystemClock, type Clock } from '../../shared/clock';
import {
  BUYING_STAGES,
  JOB_STATUSES,
  JOB_TYPES,
  LEAD_STAGES,
  LEDGER_ENTRY_TYPES,
  MODEL_MODES,
  PRIORITIES,
  RESERVATION_REFERENCE_TYPES,
  RESERVATION_STATUSES,
  ROLES,
  SIGNAL_SOURCES,
  type JobStatus,
  type SignalSource,
} from '../../shared/domain-types';
import { createId } from '../../shared/ids';
import { buildSeedDataset, type SeedDataset } from '../seed-data';
import {
  StorageConstraintError,
  type AiTriageRecord,
  type ClaimIdempotencyKeyInput,
  type ClaimIdempotencyKeyResult,
  type CreateCreditLedgerInput,
  type CreateCreditReservationInput,
  type CreateCrmAuditLogInput,
  type CreateJobInput,
  type CreateLeadInput,
  type CreateMonitorInput,
  type CreateSignalInput,
  type CreditAccountRecord,
  type CreditLedgerRecord,
  type CreditLedgerSummary,
  type CreditReservationRecord,
  type CrmAuditLogRecord,
  type CrmLeadRecord,
  type FinalizeIdempotencyKeyInput,
  type IdempotencyKeyRecord,
  type InsertSignalsResult,
  type JobRecord,
  type ListAuditLogsFilter,
  type ListCreditLedgerFilter,
  type ListJobsFilter,
  type ListLeadsFilter,
  type ListSignalsFilter,
  type MonitorRecord,
  type RateLimitCheckParams,
  type RateLimitCheckResult,
  type RateLimitHitRecord,
  type SignalRecord,
  type StorageAdapter,
  type SweepExpiredReservationsParams,
  type SweepExpiredReservationsResult,
  type TenantRecord,
  type TenantSettingsRecord,
  type TransactionalUnitOfWork,
  type UpdateAiTriageApprovalInput,
  type UpdateCreditAccountInput,
  type UpdateJobPatch,
  type UpdateLeadInput,
  type UpdateMonitorInput,
  type UpdateTenantSettingsInput,
  type UpsertAiTriageInput,
} from '../types';
import { AsyncMutex } from './mutex';

export interface MemoryWorld extends SeedDataset {
  idempotencyKeys: IdempotencyKeyRecord[];
  rateLimitHits: RateLimitHitRecord[];
}

function createSeededWorld(now: Date): MemoryWorld {
  const seed = buildSeedDataset(now);
  return {
    ...structuredClone(seed),
    idempotencyKeys: [],
    rateLimitHits: [],
  };
}

function assertCheck(
  condition: boolean,
  constraintName: string,
  message: string,
): void {
  if (!condition) {
    throw new StorageConstraintError({
      kind: 'check',
      pgCode: '23514',
      constraintName,
      message,
    });
  }
}

function assertForeignKey(
  exists: boolean,
  constraintName: string,
  message: string,
): void {
  if (!exists) {
    throw new StorageConstraintError({
      kind: 'foreign_key',
      pgCode: '23503',
      constraintName,
      message,
    });
  }
}

function assertUnique(
  isUnique: boolean,
  constraintName: string,
  message: string,
): void {
  if (!isUnique) {
    throw new StorageConstraintError({
      kind: 'unique',
      pgCode: '23505',
      constraintName,
      message,
    });
  }
}

function includesValue<T extends string>(
  tuple: readonly T[],
  value: string,
): value is T {
  return (tuple as readonly string[]).includes(value);
}

function compareDescDateThenId(
  aDate: Date,
  aId: string,
  bDate: Date,
  bId: string,
): number {
  const diff = bDate.getTime() - aDate.getTime();
  if (diff !== 0) {
    return diff;
  }
  return bId.localeCompare(aId);
}

function sliceWithPagination<T>(
  items: T[],
  limit?: number,
  offset?: number,
): T[] {
  const start = offset ?? 0;
  if (limit !== undefined) {
    return items.slice(start, start + limit);
  }
  return start > 0 ? items.slice(start) : items;
}

class MemoryUnitOfWork implements TransactionalUnitOfWork {
  constructor(private readonly getWorld: () => MemoryWorld) {}

  private get world(): MemoryWorld {
    return this.getWorld();
  }

  private assertTenantExists(tenantId: string, constraintName: string): void {
    const exists = this.world.tenants.some((t) => t.id === tenantId);
    assertForeignKey(exists, constraintName, `Tenant ${tenantId} does not exist.`);
  }

  // =========================================================================
  // Tenants & Settings
  // =========================================================================
  async listTenants(): Promise<TenantRecord[]> {
    const sorted = [...this.world.tenants].sort((a, b) => {
      const diff = a.createdAt.getTime() - b.createdAt.getTime();
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
    return structuredClone(sorted);
  }

  async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    const found = this.world.tenants.find((t) => t.id === tenantId);
    return found ? structuredClone(found) : null;
  }

  async getTenantBySlug(slug: string): Promise<TenantRecord | null> {
    const found = this.world.tenants.find((t) => t.slug === slug);
    return found ? structuredClone(found) : null;
  }

  async deleteTenant(tenantId: string): Promise<boolean> {
    const w = this.world;
    const before = w.tenants.length;
    w.tenants = w.tenants.filter((t) => t.id !== tenantId);
    if (w.tenants.length === before) {
      return false;
    }

    w.tenantSettings = w.tenantSettings.filter((r) => r.tenantId !== tenantId);
    w.creditAccounts = w.creditAccounts.filter((r) => r.tenantId !== tenantId);
    w.creditReservations = w.creditReservations.filter((r) => r.tenantId !== tenantId);
    w.creditLedger = w.creditLedger.filter((r) => r.tenantId !== tenantId);
    w.monitors = w.monitors.filter((r) => r.tenantId !== tenantId);
    w.jobQueue = w.jobQueue.filter((r) => r.tenantId !== tenantId);
    w.idempotencyKeys = w.idempotencyKeys.filter((r) => r.tenantId !== tenantId);
    w.signals = w.signals.filter((r) => r.tenantId !== tenantId);
    w.aiTriages = w.aiTriages.filter((r) => r.tenantId !== tenantId);
    w.crmLeads = w.crmLeads.filter((r) => r.tenantId !== tenantId);
    w.crmAuditLogs = w.crmAuditLogs.filter((r) => r.tenantId !== tenantId);
    w.rateLimitHits = w.rateLimitHits.filter((r) => r.tenantId !== tenantId);
    return true;
  }

  async getTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null> {
    const found = this.world.tenantSettings.find((s) => s.tenantId === tenantId);
    return found ? structuredClone(found) : null;
  }

  async lockTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null> {
    return this.getTenantSettings(tenantId);
  }

  async updateTenantSettings(
    tenantId: string,
    patch: UpdateTenantSettingsInput,
  ): Promise<TenantSettingsRecord | null> {
    const existing = this.world.tenantSettings.find((s) => s.tenantId === tenantId);
    if (!existing) {
      return null;
    }

    const next: TenantSettingsRecord = {
      tenantId: existing.tenantId,
      perRunCreditCap: patch.perRunCreditCap ?? existing.perRunCreditCap,
      monthlyCreditCap: patch.monthlyCreditCap ?? existing.monthlyCreditCap,
      rateLimitPerMinute: patch.rateLimitPerMinute ?? existing.rateLimitPerMinute,
      lowBalanceThresholdPct:
        patch.lowBalanceThresholdPct ?? existing.lowBalanceThresholdPct,
      allowHttpFeed: patch.allowHttpFeed ?? existing.allowHttpFeed,
      updatedByRole: patch.updatedByRole,
      updatedAt: new Date(patch.updatedAt.getTime()),
    };

    assertCheck(
      Number.isInteger(next.perRunCreditCap) && next.perRunCreditCap >= 1,
      'tenant_settings_per_run_cap_check',
      'per_run_credit_cap must be >= 1',
    );
    assertCheck(
      Number.isInteger(next.monthlyCreditCap) &&
        next.monthlyCreditCap >= next.perRunCreditCap,
      'tenant_settings_monthly_cap_check',
      'monthly_credit_cap must be >= per_run_credit_cap',
    );
    assertCheck(
      Number.isInteger(next.rateLimitPerMinute) && next.rateLimitPerMinute >= 1,
      'tenant_settings_rate_limit_check',
      'rate_limit_per_minute must be >= 1',
    );
    assertCheck(
      Number.isInteger(next.lowBalanceThresholdPct) &&
        next.lowBalanceThresholdPct >= 1 &&
        next.lowBalanceThresholdPct <= 90,
      'tenant_settings_low_balance_pct_check',
      'low_balance_threshold_pct must be between 1 and 90',
    );
    assertCheck(
      includesValue(ROLES, next.updatedByRole),
      'tenant_settings_updated_by_role_check',
      'updated_by_role must be a valid Role',
    );

    Object.assign(existing, next);
    return structuredClone(existing);
  }

  // =========================================================================
  // Credit Accounts, Reservations & Ledger
  // =========================================================================
  async getCreditAccount(tenantId: string): Promise<CreditAccountRecord | null> {
    const found = this.world.creditAccounts.find((a) => a.tenantId === tenantId);
    return found ? structuredClone(found) : null;
  }

  async lockCreditAccount(tenantId: string): Promise<CreditAccountRecord | null> {
    return this.getCreditAccount(tenantId);
  }

  async updateCreditAccount(
    tenantId: string,
    patch: UpdateCreditAccountInput,
  ): Promise<CreditAccountRecord | null> {
    const existing = this.world.creditAccounts.find((a) => a.tenantId === tenantId);
    if (!existing) {
      return null;
    }

    assertCheck(
      Number.isInteger(patch.availableBalance) && patch.availableBalance >= 0,
      'credit_accounts_available_balance_check',
      'available_balance must be >= 0',
    );
    assertCheck(
      Number.isInteger(patch.reservedBalance) && patch.reservedBalance >= 0,
      'credit_accounts_reserved_balance_check',
      'reserved_balance must be >= 0',
    );
    assertCheck(
      Number.isInteger(patch.monthlySpent) && patch.monthlySpent >= 0,
      'credit_accounts_monthly_spent_check',
      'monthly_spent must be >= 0',
    );

    existing.availableBalance = patch.availableBalance;
    existing.reservedBalance = patch.reservedBalance;
    existing.monthlySpent = patch.monthlySpent;
    existing.monthlyPeriod = patch.monthlyPeriod;
    existing.updatedAt = new Date(patch.updatedAt.getTime());
    return structuredClone(existing);
  }

  async createCreditReservation(
    input: CreateCreditReservationInput,
  ): Promise<CreditReservationRecord> {
    this.assertTenantExists(input.tenantId, 'credit_reservations_tenant_id_tenants_id_fk');

    const targetSignalId = input.targetSignalId ?? null;
    if (targetSignalId !== null) {
      const signalExists = this.world.signals.some((s) => s.id === targetSignalId);
      assertForeignKey(
        signalExists,
        'credit_reservations_target_signal_id_signals_id_fk',
        `Signal ${targetSignalId} does not exist.`,
      );
    }

    assertCheck(
      Number.isInteger(input.amount) && input.amount > 0,
      'credit_reservations_amount_check',
      'amount must be > 0',
    );
    assertCheck(
      includesValue(RESERVATION_STATUSES, input.status),
      'credit_reservations_status_check',
      'invalid reservation status',
    );
    assertCheck(
      includesValue(RESERVATION_REFERENCE_TYPES, input.referenceType),
      'credit_reservations_reference_type_check',
      'invalid reservation reference_type',
    );

    assertUnique(
      !this.world.creditReservations.some((r) => r.id === input.id),
      'credit_reservations_pkey',
      `Reservation ${input.id} already exists.`,
    );
    assertUnique(
      !this.world.creditReservations.some(
        (r) =>
          r.tenantId === input.tenantId &&
          r.referenceType === input.referenceType &&
          r.referenceId === input.referenceId,
      ),
      'credit_reservations_tenant_ref_unique',
      'Duplicate (tenant_id, reference_type, reference_id) credit reservation.',
    );

    if (
      input.referenceType === 'ai_triage' &&
      input.status === 'reserved' &&
      targetSignalId !== null
    ) {
      const activeConflict = this.world.creditReservations.some(
        (r) =>
          r.tenantId === input.tenantId &&
          r.referenceType === 'ai_triage' &&
          r.status === 'reserved' &&
          r.targetSignalId === targetSignalId,
      );
      assertUnique(
        !activeConflict,
        'credit_reservations_active_triage_signal_uidx',
        'An active AI triage reservation already exists for this signal.',
      );
    }

    const record: CreditReservationRecord = {
      id: input.id,
      tenantId: input.tenantId,
      actionType: input.actionType,
      amount: input.amount,
      status: input.status,
      monthlyPeriod: input.monthlyPeriod,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      targetSignalId,
      expiresAt: input.expiresAt ? new Date(input.expiresAt.getTime()) : null,
      createdAt: new Date(input.createdAt.getTime()),
      settledAt: input.settledAt ? new Date(input.settledAt.getTime()) : null,
    };

    this.world.creditReservations.push(record);
    return structuredClone(record);
  }

  async getCreditReservation(
    tenantId: string,
    reservationId: string,
  ): Promise<CreditReservationRecord | null> {
    const found = this.world.creditReservations.find(
      (r) => r.tenantId === tenantId && r.id === reservationId,
    );
    return found ? structuredClone(found) : null;
  }

  async findActiveTriageReservation(
    tenantId: string,
    signalId: string,
    now: Date,
  ): Promise<CreditReservationRecord | null> {
    const nowMs = now.getTime();
    const found = this.world.creditReservations.find(
      (r) =>
        r.tenantId === tenantId &&
        r.referenceType === 'ai_triage' &&
        r.status === 'reserved' &&
        r.targetSignalId === signalId &&
        (r.expiresAt === null || r.expiresAt.getTime() > nowMs),
    );
    return found ? structuredClone(found) : null;
  }

  async settleCreditReservationIfReserved(
    tenantId: string,
    reservationId: string,
    nextStatus: 'committed' | 'refunded',
    settledAt: Date,
  ): Promise<CreditReservationRecord | null> {
    assertCheck(
      includesValue(RESERVATION_STATUSES, nextStatus),
      'credit_reservations_status_check',
      'invalid reservation status',
    );

    const existing = this.world.creditReservations.find(
      (r) =>
        r.tenantId === tenantId &&
        r.id === reservationId &&
        r.status === 'reserved',
    );
    if (!existing) {
      return null;
    }

    existing.status = nextStatus;
    existing.settledAt = new Date(settledAt.getTime());
    return structuredClone(existing);
  }

  async sweepExpiredReservations(
    params: SweepExpiredReservationsParams,
  ): Promise<SweepExpiredReservationsResult> {
    const nowMs = params.now.getTime();
    const expired = this.world.creditReservations
      .filter(
        (r) =>
          r.status === 'reserved' &&
          r.expiresAt !== null &&
          r.expiresAt.getTime() <= nowMs &&
          (params.tenantId === undefined || r.tenantId === params.tenantId),
      )
      .sort((a, b) => {
        const diff = (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });

    const refundedReservationIds: string[] = [];
    let totalCreditsRefunded = 0;
    const currentPeriod = formatUtcMonthPeriod(params.now);

    for (const reservation of expired) {
      const settled = await this.settleCreditReservationIfReserved(
        reservation.tenantId,
        reservation.id,
        'refunded',
        params.now,
      );
      if (!settled) {
        continue;
      }

      const account = await this.lockCreditAccount(reservation.tenantId);
      if (!account) {
        continue;
      }

      const baseMonthlySpent =
        account.monthlyPeriod === currentPeriod ? account.monthlySpent : 0;
      const nextMonthlySpent =
        reservation.monthlyPeriod === currentPeriod
          ? Math.max(0, baseMonthlySpent - reservation.amount)
          : baseMonthlySpent;
      const nextAvailable = account.availableBalance + reservation.amount;
      const nextReserved = Math.max(0, account.reservedBalance - reservation.amount);

      await this.updateCreditAccount(reservation.tenantId, {
        availableBalance: nextAvailable,
        reservedBalance: nextReserved,
        monthlySpent: nextMonthlySpent,
        monthlyPeriod: currentPeriod,
        updatedAt: params.now,
      });

      await this.appendCreditLedgerEntry({
        id: createId('led'),
        tenantId: reservation.tenantId,
        reservationId: reservation.id,
        entryType: 'refund',
        deltaAvailable: reservation.amount,
        deltaReserved: -reservation.amount,
        availableAfter: nextAvailable,
        reservedAfter: nextReserved,
        actionType: reservation.actionType,
        actorRole: params.actorRole ?? 'Owner',
        reason: 'Automatically refunded expired credit reservation',
        metadata: {
          referenceType: reservation.referenceType,
          referenceId: reservation.referenceId,
          expiredAt: reservation.expiresAt?.toISOString() ?? null,
        },
        createdAt: params.now,
      });

      refundedReservationIds.push(reservation.id);
      totalCreditsRefunded += reservation.amount;
    }

    return {
      refundedCount: refundedReservationIds.length,
      refundedReservationIds,
      totalCreditsRefunded,
    };
  }

  async appendCreditLedgerEntry(
    input: CreateCreditLedgerInput,
  ): Promise<CreditLedgerRecord> {
    this.assertTenantExists(input.tenantId, 'credit_ledger_tenant_id_tenants_id_fk');

    const reservationId = input.reservationId ?? null;
    if (reservationId !== null) {
      const exists = this.world.creditReservations.some((r) => r.id === reservationId);
      assertForeignKey(
        exists,
        'credit_ledger_reservation_id_credit_reservations_id_fk',
        `Reservation ${reservationId} does not exist.`,
      );
    }

    assertCheck(
      Number.isInteger(input.availableAfter) && input.availableAfter >= 0,
      'credit_ledger_available_after_check',
      'available_after must be >= 0',
    );
    assertCheck(
      Number.isInteger(input.reservedAfter) && input.reservedAfter >= 0,
      'credit_ledger_reserved_after_check',
      'reserved_after must be >= 0',
    );
    assertCheck(
      includesValue(LEDGER_ENTRY_TYPES, input.entryType),
      'credit_ledger_entry_type_check',
      'invalid ledger entry_type',
    );
    assertCheck(
      includesValue(ROLES, input.actorRole),
      'credit_ledger_actor_role_check',
      'invalid ledger actor_role',
    );
    assertUnique(
      !this.world.creditLedger.some((e) => e.id === input.id),
      'credit_ledger_pkey',
      `Ledger entry ${input.id} already exists.`,
    );

    const record: CreditLedgerRecord = {
      id: input.id,
      tenantId: input.tenantId,
      reservationId,
      entryType: input.entryType,
      deltaAvailable: input.deltaAvailable,
      deltaReserved: input.deltaReserved,
      availableAfter: input.availableAfter,
      reservedAfter: input.reservedAfter,
      actionType: input.actionType,
      actorRole: input.actorRole,
      reason: input.reason,
      metadata: structuredClone(input.metadata ?? {}),
      createdAt: new Date(input.createdAt.getTime()),
    };

    this.world.creditLedger.push(record);
    return structuredClone(record);
  }

  async listCreditLedger(
    tenantId: string,
    filter: ListCreditLedgerFilter = {},
  ): Promise<CreditLedgerRecord[]> {
    const filtered = this.world.creditLedger
      .filter((entry) => {
        if (entry.tenantId !== tenantId) return false;
        if (filter.entryType && entry.entryType !== filter.entryType) return false;
        if (filter.actionType && entry.actionType !== filter.actionType) return false;
        return true;
      })
      .sort((a, b) => compareDescDateThenId(a.createdAt, a.id, b.createdAt, b.id));

    return structuredClone(
      sliceWithPagination(filtered, filter.limit, filter.offset),
    );
  }

  async getCreditLedgerSummary(tenantId: string): Promise<CreditLedgerSummary> {
    const rows = this.world.creditLedger.filter((e) => e.tenantId === tenantId);
    let sumDeltaAvailable = 0;
    let sumDeltaReserved = 0;
    let totalGranted = 0;
    let totalCommitted = 0;
    let totalRefunded = 0;

    for (const row of rows) {
      sumDeltaAvailable += row.deltaAvailable;
      sumDeltaReserved += row.deltaReserved;
      if (row.entryType === 'grant') {
        totalGranted += row.deltaAvailable;
      } else if (row.entryType === 'commit') {
        totalCommitted += Math.abs(row.deltaReserved);
      } else if (row.entryType === 'refund') {
        totalRefunded += row.deltaAvailable;
      }
    }

    return {
      totalEntries: rows.length,
      sumDeltaAvailable,
      sumDeltaReserved,
      totalGranted,
      totalCommitted,
      totalRefunded,
    };
  }

  // =========================================================================
  // Idempotency & Rate Limits
  // =========================================================================
  async tryClaimIdempotencyKey(
    input: ClaimIdempotencyKeyInput,
  ): Promise<ClaimIdempotencyKeyResult> {
    this.assertTenantExists(input.tenantId, 'idempotency_keys_tenant_id_tenants_id_fk');

    const nowMs = input.createdAt.getTime();
    this.world.idempotencyKeys = this.world.idempotencyKeys.filter(
      (row) => row.expiresAt.getTime() > nowMs,
    );

    const existing = this.world.idempotencyKeys.find(
      (row) =>
        row.tenantId === input.tenantId &&
        row.scope === input.scope &&
        row.key === input.key,
    );
    if (existing) {
      return { claimed: false, existing: structuredClone(existing) };
    }

    const record: IdempotencyKeyRecord = {
      tenantId: input.tenantId,
      scope: input.scope,
      key: input.key,
      requestHash: input.requestHash,
      responseStatus: null,
      responseBody: null,
      resourceId: null,
      createdAt: new Date(input.createdAt.getTime()),
      expiresAt: new Date(input.expiresAt.getTime()),
    };
    this.world.idempotencyKeys.push(record);
    return { claimed: true, record: structuredClone(record) };
  }

  async finalizeIdempotencyKey(
    input: FinalizeIdempotencyKeyInput,
  ): Promise<IdempotencyKeyRecord | null> {
    const existing = this.world.idempotencyKeys.find(
      (row) =>
        row.tenantId === input.tenantId &&
        row.scope === input.scope &&
        row.key === input.key,
    );
    if (!existing) {
      return null;
    }

    existing.responseStatus = input.responseStatus;
    existing.responseBody = structuredClone(input.responseBody);
    existing.resourceId = input.resourceId;
    return structuredClone(existing);
  }

  async pruneExpiredIdempotencyKeys(params: {
    now: Date;
    limit?: number;
  }): Promise<number> {
    const nowMs = params.now.getTime();
    const expired = this.world.idempotencyKeys
      .filter((row) => row.expiresAt.getTime() <= nowMs)
      .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());

    if (expired.length === 0) {
      return 0;
    }

    const toDelete =
      params.limit !== undefined
        ? expired.slice(0, Math.max(1, Math.floor(params.limit)))
        : expired;
    const doomed = new Set(toDelete);
    this.world.idempotencyKeys = this.world.idempotencyKeys.filter(
      (row) => !doomed.has(row),
    );
    return toDelete.length;
  }

  async recordRateLimitHitAndCount(
    params: RateLimitCheckParams,
  ): Promise<RateLimitCheckResult> {
    this.assertTenantExists(params.tenantId, 'rate_limit_hits_tenant_id_tenants_id_fk');

    const windowStartMs = params.now.getTime() - params.windowMs;
    this.world.rateLimitHits = this.world.rateLimitHits.filter(
      (hit) =>
        !(
          hit.tenantId === params.tenantId &&
          hit.bucket === params.bucket &&
          hit.createdAt.getTime() <= windowStartMs
        ),
    );

    const activeHits = this.world.rateLimitHits
      .filter(
        (hit) => hit.tenantId === params.tenantId && hit.bucket === params.bucket,
      )
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    if (activeHits.length >= params.limit) {
      const blockingHit = activeHits[activeHits.length - params.limit]!;
      const maxWindowSec = Math.max(1, Math.ceil(params.windowMs / 1000));
      const waitMs =
        blockingHit.createdAt.getTime() + params.windowMs - params.now.getTime();
      const retryAfterSeconds = Math.max(
        1,
        Math.min(maxWindowSec, Math.ceil(waitMs / 1000)),
      );
      return {
        allowed: false,
        count: activeHits.length,
        limit: params.limit,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    this.world.rateLimitHits.push({
      id: createId('rl'),
      tenantId: params.tenantId,
      bucket: params.bucket,
      createdAt: new Date(params.now.getTime()),
    });

    const nextCount = activeHits.length + 1;
    return {
      allowed: true,
      count: nextCount,
      limit: params.limit,
      remaining: Math.max(0, params.limit - nextCount),
      retryAfterSeconds: 0,
    };
  }

  // =========================================================================
  // Monitors
  // =========================================================================
  async listMonitors(
    tenantId: string,
    filter: { isActive?: boolean; source?: SignalSource } = {},
  ): Promise<MonitorRecord[]> {
    const filtered = this.world.monitors
      .filter((m) => {
        if (m.tenantId !== tenantId) return false;
        if (filter.isActive !== undefined && m.isActive !== filter.isActive) return false;
        if (filter.source !== undefined && m.source !== filter.source) return false;
        return true;
      })
      .sort((a, b) => {
        const diff = b.createdAt.getTime() - a.createdAt.getTime();
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });
    return structuredClone(filtered);
  }

  async getMonitorById(
    tenantId: string,
    monitorId: string,
  ): Promise<MonitorRecord | null> {
    const found = this.world.monitors.find(
      (m) => m.tenantId === tenantId && m.id === monitorId,
    );
    return found ? structuredClone(found) : null;
  }

  async createMonitor(input: CreateMonitorInput): Promise<MonitorRecord> {
    this.assertTenantExists(input.tenantId, 'monitors_tenant_id_tenants_id_fk');
    const cadenceMinutes = input.cadenceMinutes ?? 60;

    assertCheck(
      includesValue(SIGNAL_SOURCES, input.source),
      'monitors_source_check',
      'invalid monitor source',
    );
    assertCheck(
      Number.isInteger(cadenceMinutes) && cadenceMinutes >= 5,
      'monitors_cadence_minutes_check',
      'cadence_minutes must be >= 5',
    );
    assertUnique(
      !this.world.monitors.some((m) => m.id === input.id),
      'monitors_pkey',
      `Monitor ${input.id} already exists.`,
    );

    const record: MonitorRecord = {
      id: input.id,
      tenantId: input.tenantId,
      name: input.name,
      source: input.source,
      keywords: [...input.keywords],
      competitors: [...input.competitors],
      targetUrl: input.targetUrl ?? null,
      isActive: input.isActive ?? true,
      cadenceMinutes,
      lastRunAt: input.lastRunAt ? new Date(input.lastRunAt.getTime()) : null,
      createdAt: new Date(input.createdAt.getTime()),
      updatedAt: new Date(input.updatedAt.getTime()),
    };

    this.world.monitors.push(record);
    return structuredClone(record);
  }

  async updateMonitor(
    tenantId: string,
    monitorId: string,
    patch: UpdateMonitorInput,
  ): Promise<MonitorRecord | null> {
    const existing = this.world.monitors.find(
      (m) => m.tenantId === tenantId && m.id === monitorId,
    );
    if (!existing) {
      return null;
    }

    const nextCadence = patch.cadenceMinutes ?? existing.cadenceMinutes;
    assertCheck(
      Number.isInteger(nextCadence) && nextCadence >= 5,
      'monitors_cadence_minutes_check',
      'cadence_minutes must be >= 5',
    );

    if (patch.name !== undefined) existing.name = patch.name;
    if (patch.keywords !== undefined) existing.keywords = [...patch.keywords];
    if (patch.competitors !== undefined) existing.competitors = [...patch.competitors];
    if (patch.targetUrl !== undefined) existing.targetUrl = patch.targetUrl;
    if (patch.isActive !== undefined) existing.isActive = patch.isActive;
    existing.cadenceMinutes = nextCadence;
    if (patch.lastRunAt !== undefined) {
      existing.lastRunAt = patch.lastRunAt ? new Date(patch.lastRunAt.getTime()) : null;
    }
    existing.updatedAt = new Date(patch.updatedAt.getTime());

    return structuredClone(existing);
  }

  // =========================================================================
  // Job Queue
  // =========================================================================
  async createJob(input: CreateJobInput): Promise<JobRecord> {
    this.assertTenantExists(input.tenantId, 'job_queue_tenant_id_tenants_id_fk');

    const monitorId = input.monitorId ?? null;
    if (monitorId !== null) {
      assertForeignKey(
        this.world.monitors.some((m) => m.id === monitorId),
        'job_queue_monitor_id_monitors_id_fk',
        `Monitor ${monitorId} does not exist.`,
      );
    }

    const reservationId = input.reservationId ?? null;
    if (reservationId !== null) {
      assertForeignKey(
        this.world.creditReservations.some((r) => r.id === reservationId),
        'job_queue_reservation_id_credit_reservations_id_fk',
        `Reservation ${reservationId} does not exist.`,
      );
    }

    const attempts = input.attempts ?? 0;
    const maxAttempts = input.maxAttempts ?? 3;

    assertCheck(
      includesValue(JOB_TYPES, input.jobType),
      'job_queue_job_type_check',
      'invalid job_type',
    );
    assertCheck(
      includesValue(JOB_STATUSES, input.status),
      'job_queue_status_check',
      'invalid job status',
    );
    assertCheck(
      Number.isInteger(attempts) &&
        Number.isInteger(maxAttempts) &&
        attempts >= 0 &&
        maxAttempts >= 1 &&
        attempts <= maxAttempts,
      'job_queue_attempts_check',
      'attempts must satisfy 0 <= attempts <= max_attempts and max_attempts >= 1',
    );
    assertCheck(
      Number.isInteger(input.creditCost) && input.creditCost >= 0,
      'job_queue_credit_cost_check',
      'credit_cost must be >= 0',
    );
    assertUnique(
      !this.world.jobQueue.some((j) => j.id === input.id),
      'job_queue_pkey',
      `Job ${input.id} already exists.`,
    );

    const record: JobRecord = {
      id: input.id,
      tenantId: input.tenantId,
      monitorId,
      jobType: input.jobType,
      status: input.status,
      priority: input.priority ?? 0,
      payload: structuredClone(input.payload ?? {}),
      idempotencyKey: input.idempotencyKey ?? null,
      reservationId,
      retriedByJobId: input.retriedByJobId ?? null,
      creditCost: input.creditCost,
      attempts,
      maxAttempts,
      runAt: new Date(input.runAt.getTime()),
      lockedAt: input.lockedAt ? new Date(input.lockedAt.getTime()) : null,
      leaseExpiresAt: input.leaseExpiresAt
        ? new Date(input.leaseExpiresAt.getTime())
        : null,
      workerId: input.workerId ?? null,
      lastError: input.lastError ?? null,
      resultSummary: input.resultSummary ? structuredClone(input.resultSummary) : null,
      startedAt: input.startedAt ? new Date(input.startedAt.getTime()) : null,
      completedAt: input.completedAt ? new Date(input.completedAt.getTime()) : null,
      createdAt: new Date(input.createdAt.getTime()),
      updatedAt: new Date(input.updatedAt.getTime()),
    };

    this.world.jobQueue.push(record);
    return structuredClone(record);
  }

  async getJobById(tenantId: string, jobId: string): Promise<JobRecord | null> {
    const found = this.world.jobQueue.find(
      (j) => j.tenantId === tenantId && j.id === jobId,
    );
    return found ? structuredClone(found) : null;
  }

  async lockJobRow(tenantId: string, jobId: string): Promise<JobRecord | null> {
    return this.getJobById(tenantId, jobId);
  }

  async listJobs(tenantId: string, filter: ListJobsFilter = {}): Promise<JobRecord[]> {
    const filtered = this.world.jobQueue
      .filter((j) => {
        if (j.tenantId !== tenantId) return false;
        if (filter.status !== undefined && j.status !== filter.status) return false;
        if (filter.monitorId !== undefined && j.monitorId !== filter.monitorId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareDescDateThenId(a.createdAt, a.id, b.createdAt, b.id));

    return structuredClone(
      sliceWithPagination(filtered, filter.limit, filter.offset),
    );
  }

  async listLatestJobPerMonitor(tenantId: string): Promise<JobRecord[]> {
    const latestByMonitor = new Map<string, JobRecord>();
    for (const job of this.world.jobQueue) {
      if (job.tenantId !== tenantId || !job.monitorId) {
        continue;
      }
      const existing = latestByMonitor.get(job.monitorId);
      if (
        !existing ||
        compareDescDateThenId(
          job.createdAt,
          job.id,
          existing.createdAt,
          existing.id,
        ) < 0
      ) {
        latestByMonitor.set(job.monitorId, job);
      }
    }
    const results = Array.from(latestByMonitor.values()).sort((a, b) =>
      (a.monitorId ?? '').localeCompare(b.monitorId ?? ''),
    );
    return structuredClone(results);
  }

  async claimNextQueuedJobRow(params: {
    workerId: string;
    now: Date;
    leaseExpiresAt: Date;
    tenantId?: string;
  }): Promise<JobRecord | null> {
    const nowMs = params.now.getTime();
    const candidates = this.world.jobQueue
      .filter(
        (j) =>
          j.status === 'queued' &&
          j.runAt.getTime() <= nowMs &&
          j.attempts < j.maxAttempts &&
          (params.tenantId === undefined || j.tenantId === params.tenantId),
      )
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        const runDiff = a.runAt.getTime() - b.runAt.getTime();
        if (runDiff !== 0) return runDiff;
        return a.createdAt.getTime() - b.createdAt.getTime();
      });

    const target = candidates[0];
    if (!target) {
      return null;
    }

    target.status = 'running';
    target.attempts += 1;
    target.workerId = params.workerId;
    target.lockedAt = new Date(params.now.getTime());
    target.leaseExpiresAt = new Date(params.leaseExpiresAt.getTime());
    target.startedAt = target.startedAt ?? new Date(params.now.getTime());
    target.updatedAt = new Date(params.now.getTime());
    return structuredClone(target);
  }

  async findAndLockNextExpiredJob(params: {
    now: Date;
    tenantId?: string;
  }): Promise<JobRecord | null> {
    const nowMs = params.now.getTime();
    const candidates = this.world.jobQueue
      .filter(
        (j) =>
          j.status === 'running' &&
          j.leaseExpiresAt !== null &&
          j.leaseExpiresAt.getTime() <= nowMs &&
          (params.tenantId === undefined || j.tenantId === params.tenantId),
      )
      .sort((a, b) => {
        const diff =
          (a.leaseExpiresAt?.getTime() ?? 0) - (b.leaseExpiresAt?.getTime() ?? 0);
        return diff !== 0 ? diff : a.id.localeCompare(b.id);
      });

    return candidates[0] ? structuredClone(candidates[0]) : null;
  }

  async updateJobWithFence(params: {
    tenantId: string;
    jobId: string;
    workerId: string;
    expectedAttempts: number;
    patch: UpdateJobPatch;
  }): Promise<JobRecord | null> {
    const existing = this.world.jobQueue.find(
      (j) =>
        j.tenantId === params.tenantId &&
        j.id === params.jobId &&
        j.status === 'running' &&
        j.workerId === params.workerId &&
        j.attempts === params.expectedAttempts,
    );
    if (!existing) {
      return null;
    }

    applyJobPatch(existing, params.patch);
    return structuredClone(existing);
  }

  async updateJobById(
    tenantId: string,
    jobId: string,
    patch: UpdateJobPatch,
    expectedStatus?: JobStatus,
  ): Promise<JobRecord | null> {
    const existing = this.world.jobQueue.find(
      (j) =>
        j.tenantId === tenantId &&
        j.id === jobId &&
        (expectedStatus === undefined || j.status === expectedStatus),
    );
    if (!existing) {
      return null;
    }

    applyJobPatch(existing, patch);
    return structuredClone(existing);
  }

  // =========================================================================
  // Signals
  // =========================================================================
  async insertSignals(
    tenantId: string,
    items: CreateSignalInput[],
  ): Promise<InsertSignalsResult> {
    if (items.length === 0) {
      return { inserted: [], insertedCount: 0, deduplicatedCount: 0 };
    }

    this.assertTenantExists(tenantId, 'signals_tenant_id_tenants_id_fk');

    const inserted: SignalRecord[] = [];
    let deduplicatedCount = 0;

    for (const item of items) {
      assertCheck(
        includesValue(SIGNAL_SOURCES, item.source),
        'signals_source_check',
        'invalid signal source',
      );

      const monitorId = item.monitorId ?? null;
      if (monitorId !== null) {
        assertForeignKey(
          this.world.monitors.some((m) => m.id === monitorId),
          'signals_monitor_id_monitors_id_fk',
          `Monitor ${monitorId} does not exist.`,
        );
      }

      const jobId = item.jobId ?? null;
      if (jobId !== null) {
        assertForeignKey(
          this.world.jobQueue.some((j) => j.id === jobId),
          'signals_job_id_job_queue_id_fk',
          `Job ${jobId} does not exist.`,
        );
      }

      const duplicate = this.world.signals.some(
        (s) =>
          s.tenantId === tenantId &&
          s.source === item.source &&
          s.externalId === item.externalId,
      );
      if (duplicate) {
        deduplicatedCount += 1;
        continue;
      }

      assertUnique(
        !this.world.signals.some((s) => s.id === item.id),
        'signals_pkey',
        `Signal ${item.id} already exists.`,
      );

      const record: SignalRecord = {
        id: item.id,
        tenantId,
        monitorId,
        jobId,
        source: item.source,
        externalId: item.externalId,
        url: item.url,
        author: item.author,
        community: item.community,
        title: item.title,
        body: item.body,
        matchedKeywords: [...item.matchedKeywords],
        competitorMentions: [...item.competitorMentions],
        engagementScore: item.engagementScore ?? 0,
        publishedAt: new Date(item.publishedAt.getTime()),
        ingestedAt: new Date(item.ingestedAt.getTime()),
      };
      this.world.signals.push(record);
      inserted.push(structuredClone(record));
    }

    return {
      inserted,
      insertedCount: inserted.length,
      deduplicatedCount,
    };
  }

  async getSignalById(
    tenantId: string,
    signalId: string,
  ): Promise<SignalRecord | null> {
    const found = this.world.signals.find(
      (s) => s.tenantId === tenantId && s.id === signalId,
    );
    return found ? structuredClone(found) : null;
  }

  async listSignals(
    tenantId: string,
    filter: ListSignalsFilter = {},
  ): Promise<SignalRecord[]> {
    const triageBySignalId = new Map<string, AiTriageRecord>();
    for (const triage of this.world.aiTriages) {
      if (triage.tenantId === tenantId) {
        triageBySignalId.set(triage.signalId, triage);
      }
    }

    const qLower = filter.q?.trim().toLowerCase() ?? '';
    const competitorLower = filter.competitor?.trim().toLowerCase() ?? '';

    const filtered = this.world.signals
      .filter((signal) => {
        if (signal.tenantId !== tenantId) return false;
        if (filter.source !== undefined && signal.source !== filter.source) return false;
        if (competitorLower.length > 0) {
          const matchesCompetitor = signal.competitorMentions.some(
            (c) => c.toLowerCase() === competitorLower,
          );
          if (!matchesCompetitor) return false;
        }
        if (qLower.length > 0) {
          const matchesText =
            signal.title.toLowerCase().includes(qLower) ||
            signal.body.toLowerCase().includes(qLower) ||
            signal.author.toLowerCase().includes(qLower) ||
            signal.community.toLowerCase().includes(qLower);
          if (!matchesText) return false;
        }

        const triage = triageBySignalId.get(signal.id);
        if (filter.triageStatus === 'triaged' && !triage) return false;
        if (filter.triageStatus === 'untriaged' && triage) return false;
        if (filter.priority !== undefined && triage?.priority !== filter.priority) {
          return false;
        }
        if (
          filter.buyingStage !== undefined &&
          triage?.buyingStage !== filter.buyingStage
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareDescDateThenId(a.publishedAt, a.id, b.publishedAt, b.id));

    return structuredClone(
      sliceWithPagination(filtered, filter.limit, filter.offset),
    );
  }

  // =========================================================================
  // AI Triages
  // =========================================================================
  async getAiTriageBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<AiTriageRecord | null> {
    const found = this.world.aiTriages.find(
      (t) => t.tenantId === tenantId && t.signalId === signalId,
    );
    return found ? structuredClone(found) : null;
  }

  async listAiTriages(
    tenantId: string,
    filter: { signalIds?: string[] } = {},
  ): Promise<AiTriageRecord[]> {
    const allowedIds =
      filter.signalIds !== undefined ? new Set(filter.signalIds) : null;
    if (allowedIds !== null && allowedIds.size === 0) {
      return [];
    }

    const filtered = this.world.aiTriages
      .filter((t) => {
        if (t.tenantId !== tenantId) return false;
        if (allowedIds !== null && !allowedIds.has(t.signalId)) return false;
        return true;
      })
      .sort((a, b) => {
        if (b.intentScore !== a.intentScore) return b.intentScore - a.intentScore;
        return b.updatedAt.getTime() - a.updatedAt.getTime();
      });

    return structuredClone(filtered);
  }

  async upsertAiTriage(input: UpsertAiTriageInput): Promise<AiTriageRecord> {
    this.assertTenantExists(input.tenantId, 'ai_triages_tenant_id_tenants_id_fk');
    assertForeignKey(
      this.world.signals.some((s) => s.id === input.signalId),
      'ai_triages_signal_id_signals_id_fk',
      `Signal ${input.signalId} does not exist.`,
    );

    const reservationId = input.reservationId ?? null;
    if (reservationId !== null) {
      assertForeignKey(
        this.world.creditReservations.some((r) => r.id === reservationId),
        'ai_triages_reservation_id_credit_reservations_id_fk',
        `Reservation ${reservationId} does not exist.`,
      );
    }

    validateTriageChecks(input);

    const existing = this.world.aiTriages.find(
      (t) => t.tenantId === input.tenantId && t.signalId === input.signalId,
    );
    if (existing) {
      existing.intentScore = input.intentScore;
      existing.buyingStage = input.buyingStage;
      existing.priority = input.priority;
      existing.confidence = input.confidence;
      existing.painPoints = [...input.painPoints];
      existing.recommendedAngle = input.recommendedAngle;
      existing.humanReviewDraftReply = input.humanReviewDraftReply;
      existing.editedDraftReply = input.editedDraftReply ?? null;
      existing.modelMode = input.modelMode;
      existing.modelId = input.modelId;
      existing.creditCost = input.creditCost;
      existing.reservationId = reservationId;
      existing.humanApprovedAt = input.humanApprovedAt
        ? new Date(input.humanApprovedAt.getTime())
        : null;
      existing.humanApprovedByRole = input.humanApprovedByRole ?? null;
      existing.replyCopiedAt = input.replyCopiedAt
        ? new Date(input.replyCopiedAt.getTime())
        : null;
      existing.updatedAt = new Date(input.updatedAt.getTime());
      return structuredClone(existing);
    }

    assertUnique(
      !this.world.aiTriages.some((t) => t.id === input.id),
      'ai_triages_pkey',
      `Triage ${input.id} already exists.`,
    );

    const record: AiTriageRecord = {
      id: input.id,
      tenantId: input.tenantId,
      signalId: input.signalId,
      intentScore: input.intentScore,
      buyingStage: input.buyingStage,
      priority: input.priority,
      confidence: input.confidence,
      painPoints: [...input.painPoints],
      recommendedAngle: input.recommendedAngle,
      humanReviewDraftReply: input.humanReviewDraftReply,
      editedDraftReply: input.editedDraftReply ?? null,
      modelMode: input.modelMode,
      modelId: input.modelId,
      creditCost: input.creditCost,
      reservationId,
      humanApprovedAt: input.humanApprovedAt
        ? new Date(input.humanApprovedAt.getTime())
        : null,
      humanApprovedByRole: input.humanApprovedByRole ?? null,
      replyCopiedAt: input.replyCopiedAt ? new Date(input.replyCopiedAt.getTime()) : null,
      createdAt: new Date(input.createdAt.getTime()),
      updatedAt: new Date(input.updatedAt.getTime()),
    };

    this.world.aiTriages.push(record);
    return structuredClone(record);
  }

  async updateAiTriageApproval(
    tenantId: string,
    signalId: string,
    patch: UpdateAiTriageApprovalInput,
  ): Promise<AiTriageRecord | null> {
    assertCheck(
      includesValue(ROLES, patch.humanApprovedByRole),
      'ai_triages_human_approved_by_role_check',
      'invalid human_approved_by_role',
    );

    const existing = this.world.aiTriages.find(
      (t) => t.tenantId === tenantId && t.signalId === signalId,
    );
    if (!existing) {
      return null;
    }

    existing.editedDraftReply = patch.editedDraftReply;
    existing.humanApprovedAt = new Date(patch.humanApprovedAt.getTime());
    existing.humanApprovedByRole = patch.humanApprovedByRole;
    existing.replyCopiedAt = new Date(patch.replyCopiedAt.getTime());
    existing.updatedAt = new Date(patch.updatedAt.getTime());
    return structuredClone(existing);
  }

  // =========================================================================
  // CRM Leads & Audit Logs
  // =========================================================================
  async createLead(input: CreateLeadInput): Promise<CrmLeadRecord> {
    this.validateLeadInsert(input);

    const signalId = input.signalId ?? null;
    if (signalId !== null) {
      const conflict = this.world.crmLeads.some(
        (l) => l.tenantId === input.tenantId && l.signalId === signalId,
      );
      assertUnique(
        !conflict,
        'crm_leads_tenant_signal_uidx',
        'A CRM lead already exists for this signal.',
      );
    }

    const record = buildLeadRecord(input);
    this.world.crmLeads.push(record);
    return structuredClone(record);
  }

  async promoteSignalToLead(
    input: CreateLeadInput & { signalId: string },
  ): Promise<{ lead: CrmLeadRecord; created: boolean }> {
    const existing = this.world.crmLeads.find(
      (l) => l.tenantId === input.tenantId && l.signalId === input.signalId,
    );
    if (existing) {
      return { lead: structuredClone(existing), created: false };
    }

    this.validateLeadInsert(input);
    const record = buildLeadRecord(input);
    this.world.crmLeads.push(record);
    return { lead: structuredClone(record), created: true };
  }

  async getLeadById(tenantId: string, leadId: string): Promise<CrmLeadRecord | null> {
    const found = this.world.crmLeads.find(
      (l) => l.tenantId === tenantId && l.id === leadId,
    );
    return found ? structuredClone(found) : null;
  }

  async lockLeadRow(tenantId: string, leadId: string): Promise<CrmLeadRecord | null> {
    return this.getLeadById(tenantId, leadId);
  }

  async getLeadBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<CrmLeadRecord | null> {
    const found = this.world.crmLeads.find(
      (l) => l.tenantId === tenantId && l.signalId === signalId,
    );
    return found ? structuredClone(found) : null;
  }

  async listLeads(
    tenantId: string,
    filter: ListLeadsFilter = {},
  ): Promise<CrmLeadRecord[]> {
    const allowedSignalIds =
      filter.signalIds !== undefined ? new Set(filter.signalIds) : null;
    if (allowedSignalIds !== null && allowedSignalIds.size === 0) {
      return [];
    }

    const triageById = new Map<string, AiTriageRecord>();
    const triageBySignalId = new Map<string, AiTriageRecord>();
    for (const triage of this.world.aiTriages) {
      if (triage.tenantId === tenantId) {
        triageById.set(triage.id, triage);
        triageBySignalId.set(triage.signalId, triage);
      }
    }

    const qLower = filter.q?.trim().toLowerCase() ?? '';
    const filtered = this.world.crmLeads
      .filter((lead) => {
        if (lead.tenantId !== tenantId) return false;
        if (filter.stage !== undefined && lead.stage !== filter.stage) return false;
        if (
          allowedSignalIds !== null &&
          (!lead.signalId || !allowedSignalIds.has(lead.signalId))
        ) {
          return false;
        }
        if (filter.priority !== undefined) {
          const triage = lead.triageId
            ? triageById.get(lead.triageId)
            : lead.signalId
              ? triageBySignalId.get(lead.signalId)
              : undefined;
          if (triage?.priority !== filter.priority) return false;
        }
        if (qLower.length > 0) {
          const matchesText =
            lead.companyOrHandle.toLowerCase().includes(qLower) ||
            lead.title.toLowerCase().includes(qLower) ||
            lead.notes.toLowerCase().includes(qLower) ||
            (lead.nextAction?.toLowerCase().includes(qLower) ?? false);
          if (!matchesText) return false;
        }
        return true;
      })
      .sort((a, b) => compareDescDateThenId(a.updatedAt, a.id, b.updatedAt, b.id));

    return structuredClone(
      sliceWithPagination(filtered, filter.limit, filter.offset),
    );
  }

  async updateLead(
    tenantId: string,
    leadId: string,
    patch: UpdateLeadInput,
  ): Promise<CrmLeadRecord | null> {
    const existing = this.world.crmLeads.find(
      (l) => l.tenantId === tenantId && l.id === leadId,
    );
    if (!existing) {
      return null;
    }

    const nextStage = patch.stage ?? existing.stage;
    const nextValue = patch.estimatedValueUsd ?? existing.estimatedValueUsd;

    assertCheck(
      includesValue(LEAD_STAGES, nextStage),
      'crm_leads_stage_check',
      'invalid CRM lead stage',
    );
    assertCheck(
      Number.isInteger(nextValue) && nextValue >= 0,
      'crm_leads_estimated_value_check',
      'estimated_value_usd must be >= 0',
    );

    existing.stage = nextStage;
    existing.estimatedValueUsd = nextValue;
    if (patch.notes !== undefined) existing.notes = patch.notes;
    if (patch.nextAction !== undefined) existing.nextAction = patch.nextAction;
    if (patch.approvedReplySnapshot !== undefined) {
      existing.approvedReplySnapshot = patch.approvedReplySnapshot;
    }
    if (patch.replyApprovedAt !== undefined) {
      existing.replyApprovedAt = patch.replyApprovedAt
        ? new Date(patch.replyApprovedAt.getTime())
        : null;
    }
    if (patch.replyCopiedAt !== undefined) {
      existing.replyCopiedAt = patch.replyCopiedAt
        ? new Date(patch.replyCopiedAt.getTime())
        : null;
    }
    existing.updatedAt = new Date(patch.updatedAt.getTime());
    return structuredClone(existing);
  }

  async clearLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    updatedAt: Date,
    triageId?: string,
  ): Promise<CrmLeadRecord | null> {
    const existing = this.world.crmLeads.find(
      (l) => l.tenantId === tenantId && l.signalId === signalId,
    );
    if (!existing) {
      return null;
    }

    if (triageId !== undefined) {
      existing.triageId = triageId;
    }
    existing.approvedReplySnapshot = null;
    existing.replyApprovedAt = null;
    existing.replyCopiedAt = null;
    existing.updatedAt = new Date(updatedAt.getTime());
    return structuredClone(existing);
  }

  async syncLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    patch: {
      approvedReplySnapshot: string;
      replyApprovedAt: Date;
      replyCopiedAt: Date;
      updatedAt: Date;
    },
  ): Promise<CrmLeadRecord | null> {
    const existing = this.world.crmLeads.find(
      (l) => l.tenantId === tenantId && l.signalId === signalId,
    );
    if (!existing) {
      return null;
    }

    existing.approvedReplySnapshot = patch.approvedReplySnapshot;
    existing.replyApprovedAt = new Date(patch.replyApprovedAt.getTime());
    existing.replyCopiedAt = new Date(patch.replyCopiedAt.getTime());
    existing.updatedAt = new Date(patch.updatedAt.getTime());
    return structuredClone(existing);
  }

  async appendAuditLog(input: CreateCrmAuditLogInput): Promise<CrmAuditLogRecord> {
    this.assertTenantExists(input.tenantId, 'crm_audit_logs_tenant_id_tenants_id_fk');
    assertCheck(
      includesValue(ROLES, input.actorRole),
      'crm_audit_logs_actor_role_check',
      'invalid actor_role',
    );
    assertUnique(
      !this.world.crmAuditLogs.some((a) => a.id === input.id),
      'crm_audit_logs_pkey',
      `Audit log ${input.id} already exists.`,
    );

    const record: CrmAuditLogRecord = {
      id: input.id,
      tenantId: input.tenantId,
      actorRole: input.actorRole,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      fromState: input.fromState ?? null,
      toState: input.toState ?? null,
      metadata: structuredClone(input.metadata ?? {}),
      createdAt: new Date(input.createdAt.getTime()),
    };

    this.world.crmAuditLogs.push(record);
    return structuredClone(record);
  }

  async listAuditLogs(
    tenantId: string,
    filter: ListAuditLogsFilter = {},
  ): Promise<CrmAuditLogRecord[]> {
    const filtered = this.world.crmAuditLogs
      .filter((log) => {
        if (log.tenantId !== tenantId) return false;
        if (filter.entityType !== undefined && log.entityType !== filter.entityType) {
          return false;
        }
        if (filter.entityId !== undefined && log.entityId !== filter.entityId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => compareDescDateThenId(a.createdAt, a.id, b.createdAt, b.id));

    return structuredClone(sliceWithPagination(filtered, filter.limit));
  }

  private validateLeadInsert(input: CreateLeadInput): void {
    this.assertTenantExists(input.tenantId, 'crm_leads_tenant_id_tenants_id_fk');

    if (input.signalId !== undefined && input.signalId !== null) {
      assertForeignKey(
        this.world.signals.some((s) => s.id === input.signalId),
        'crm_leads_signal_id_signals_id_fk',
        `Signal ${input.signalId} does not exist.`,
      );
    }
    if (input.triageId !== undefined && input.triageId !== null) {
      assertForeignKey(
        this.world.aiTriages.some((t) => t.id === input.triageId),
        'crm_leads_triage_id_ai_triages_id_fk',
        `Triage ${input.triageId} does not exist.`,
      );
    }

    assertCheck(
      includesValue(LEAD_STAGES, input.stage),
      'crm_leads_stage_check',
      'invalid CRM lead stage',
    );
    assertCheck(
      Number.isInteger(input.estimatedValueUsd) && input.estimatedValueUsd >= 0,
      'crm_leads_estimated_value_check',
      'estimated_value_usd must be >= 0',
    );
    assertUnique(
      !this.world.crmLeads.some((l) => l.id === input.id),
      'crm_leads_pkey',
      `Lead ${input.id} already exists.`,
    );
  }
}

function applyJobPatch(target: JobRecord, patch: UpdateJobPatch): void {
  const nextStatus = patch.status ?? target.status;
  const nextAttempts = patch.attempts ?? target.attempts;

  assertCheck(
    includesValue(JOB_STATUSES, nextStatus),
    'job_queue_status_check',
    'invalid job status',
  );
  assertCheck(
    Number.isInteger(nextAttempts) &&
      nextAttempts >= 0 &&
      nextAttempts <= target.maxAttempts,
    'job_queue_attempts_check',
    'attempts must satisfy 0 <= attempts <= max_attempts',
  );

  target.status = nextStatus;
  if (patch.priority !== undefined) target.priority = patch.priority;
  if (patch.retriedByJobId !== undefined) target.retriedByJobId = patch.retriedByJobId;
  target.attempts = nextAttempts;
  if (patch.runAt !== undefined) target.runAt = new Date(patch.runAt.getTime());
  if (patch.lockedAt !== undefined) {
    target.lockedAt = patch.lockedAt ? new Date(patch.lockedAt.getTime()) : null;
  }
  if (patch.leaseExpiresAt !== undefined) {
    target.leaseExpiresAt = patch.leaseExpiresAt
      ? new Date(patch.leaseExpiresAt.getTime())
      : null;
  }
  if (patch.workerId !== undefined) target.workerId = patch.workerId;
  if (patch.lastError !== undefined) target.lastError = patch.lastError;
  if (patch.resultSummary !== undefined) {
    target.resultSummary = patch.resultSummary
      ? structuredClone(patch.resultSummary)
      : null;
  }
  if (patch.startedAt !== undefined) {
    target.startedAt = patch.startedAt ? new Date(patch.startedAt.getTime()) : null;
  }
  if (patch.completedAt !== undefined) {
    target.completedAt = patch.completedAt ? new Date(patch.completedAt.getTime()) : null;
  }
  target.updatedAt = new Date(patch.updatedAt.getTime());
}

function validateTriageChecks(input: UpsertAiTriageInput): void {
  assertCheck(
    Number.isInteger(input.intentScore) &&
      input.intentScore >= 0 &&
      input.intentScore <= 100,
    'ai_triages_intent_score_check',
    'intent_score must be between 0 and 100',
  );
  assertCheck(
    Number.isFinite(input.confidence) && input.confidence >= 0 && input.confidence <= 1,
    'ai_triages_confidence_check',
    'confidence must be between 0 and 1',
  );
  assertCheck(
    includesValue(BUYING_STAGES, input.buyingStage),
    'ai_triages_buying_stage_check',
    'invalid buying_stage',
  );
  assertCheck(
    includesValue(PRIORITIES, input.priority),
    'ai_triages_priority_check',
    'invalid priority',
  );
  assertCheck(
    includesValue(MODEL_MODES, input.modelMode),
    'ai_triages_model_mode_check',
    'invalid model_mode',
  );
  assertCheck(
    input.humanApprovedByRole === undefined ||
      input.humanApprovedByRole === null ||
      includesValue(ROLES, input.humanApprovedByRole),
    'ai_triages_human_approved_by_role_check',
    'invalid human_approved_by_role',
  );
}

function buildLeadRecord(input: CreateLeadInput): CrmLeadRecord {
  return {
    id: input.id,
    tenantId: input.tenantId,
    signalId: input.signalId ?? null,
    triageId: input.triageId ?? null,
    companyOrHandle: input.companyOrHandle,
    title: input.title,
    source: input.source,
    stage: input.stage,
    estimatedValueUsd: input.estimatedValueUsd,
    notes: input.notes,
    nextAction: input.nextAction ?? null,
    approvedReplySnapshot: input.approvedReplySnapshot ?? null,
    replyApprovedAt: input.replyApprovedAt
      ? new Date(input.replyApprovedAt.getTime())
      : null,
    replyCopiedAt: input.replyCopiedAt ? new Date(input.replyCopiedAt.getTime()) : null,
    createdAt: new Date(input.createdAt.getTime()),
    updatedAt: new Date(input.updatedAt.getTime()),
  };
}

export class MemoryStorageAdapter implements StorageAdapter {
  readonly driver = 'memory' as const;
  private world: MemoryWorld;
  private readonly mutex = new AsyncMutex();
  private readonly uow: MemoryUnitOfWork;

  constructor(options: { clock?: Clock; initialWorld?: MemoryWorld } = {}) {
    const clock = options.clock ?? new SystemClock();
    this.world = options.initialWorld
      ? structuredClone(options.initialWorld)
      : createSeededWorld(clock.now());
    this.uow = new MemoryUnitOfWork(() => this.world);
  }

  async checkHealth(): Promise<boolean> {
    return true;
  }

  async runInTransaction<T>(
    fn: (tx: TransactionalUnitOfWork) => Promise<T>,
  ): Promise<T> {
    return this.mutex.runExclusive(async () => {
      const workingWorld = structuredClone(this.world);
      const txUow = new MemoryUnitOfWork(() => workingWorld);
      const result = await fn(txUow);
      this.world = workingWorld;
      return result;
    });
  }

  // Read & Write delegations (all writes serialize through runInTransaction for atomicity)
  listTenants(): Promise<TenantRecord[]> {
    return this.uow.listTenants();
  }
  getTenantById(tenantId: string): Promise<TenantRecord | null> {
    return this.uow.getTenantById(tenantId);
  }
  getTenantBySlug(slug: string): Promise<TenantRecord | null> {
    return this.uow.getTenantBySlug(slug);
  }
  deleteTenant(tenantId: string): Promise<boolean> {
    return this.runInTransaction((tx) => tx.deleteTenant(tenantId));
  }
  getTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null> {
    return this.uow.getTenantSettings(tenantId);
  }
  updateTenantSettings(
    tenantId: string,
    patch: UpdateTenantSettingsInput,
  ): Promise<TenantSettingsRecord | null> {
    return this.runInTransaction((tx) => tx.updateTenantSettings(tenantId, patch));
  }

  getCreditAccount(tenantId: string): Promise<CreditAccountRecord | null> {
    return this.uow.getCreditAccount(tenantId);
  }
  updateCreditAccount(
    tenantId: string,
    patch: UpdateCreditAccountInput,
  ): Promise<CreditAccountRecord | null> {
    return this.runInTransaction((tx) => tx.updateCreditAccount(tenantId, patch));
  }
  createCreditReservation(
    input: CreateCreditReservationInput,
  ): Promise<CreditReservationRecord> {
    return this.runInTransaction((tx) => tx.createCreditReservation(input));
  }
  getCreditReservation(
    tenantId: string,
    reservationId: string,
  ): Promise<CreditReservationRecord | null> {
    return this.uow.getCreditReservation(tenantId, reservationId);
  }
  findActiveTriageReservation(
    tenantId: string,
    signalId: string,
    now: Date,
  ): Promise<CreditReservationRecord | null> {
    return this.uow.findActiveTriageReservation(tenantId, signalId, now);
  }
  settleCreditReservationIfReserved(
    tenantId: string,
    reservationId: string,
    nextStatus: 'committed' | 'refunded',
    settledAt: Date,
  ): Promise<CreditReservationRecord | null> {
    return this.runInTransaction((tx) =>
      tx.settleCreditReservationIfReserved(tenantId, reservationId, nextStatus, settledAt),
    );
  }
  sweepExpiredReservations(
    params: SweepExpiredReservationsParams,
  ): Promise<SweepExpiredReservationsResult> {
    return this.runInTransaction((tx) => tx.sweepExpiredReservations(params));
  }
  appendCreditLedgerEntry(
    input: CreateCreditLedgerInput,
  ): Promise<CreditLedgerRecord> {
    return this.runInTransaction((tx) => tx.appendCreditLedgerEntry(input));
  }
  listCreditLedger(
    tenantId: string,
    filter?: ListCreditLedgerFilter,
  ): Promise<CreditLedgerRecord[]> {
    return this.uow.listCreditLedger(tenantId, filter);
  }
  getCreditLedgerSummary(tenantId: string): Promise<CreditLedgerSummary> {
    return this.uow.getCreditLedgerSummary(tenantId);
  }

  tryClaimIdempotencyKey(
    input: ClaimIdempotencyKeyInput,
  ): Promise<ClaimIdempotencyKeyResult> {
    return this.runInTransaction((tx) => tx.tryClaimIdempotencyKey(input));
  }
  finalizeIdempotencyKey(
    input: FinalizeIdempotencyKeyInput,
  ): Promise<IdempotencyKeyRecord | null> {
    return this.runInTransaction((tx) => tx.finalizeIdempotencyKey(input));
  }
  pruneExpiredIdempotencyKeys(params: {
    now: Date;
    limit?: number;
  }): Promise<number> {
    return this.runInTransaction((tx) => tx.pruneExpiredIdempotencyKeys(params));
  }
  recordRateLimitHitAndCount(
    params: RateLimitCheckParams,
  ): Promise<RateLimitCheckResult> {
    return this.runInTransaction((tx) => tx.recordRateLimitHitAndCount(params));
  }

  listMonitors(
    tenantId: string,
    filter?: { isActive?: boolean; source?: SignalSource },
  ): Promise<MonitorRecord[]> {
    return this.uow.listMonitors(tenantId, filter);
  }
  getMonitorById(tenantId: string, monitorId: string): Promise<MonitorRecord | null> {
    return this.uow.getMonitorById(tenantId, monitorId);
  }
  createMonitor(input: CreateMonitorInput): Promise<MonitorRecord> {
    return this.runInTransaction((tx) => tx.createMonitor(input));
  }
  updateMonitor(
    tenantId: string,
    monitorId: string,
    patch: UpdateMonitorInput,
  ): Promise<MonitorRecord | null> {
    return this.runInTransaction((tx) => tx.updateMonitor(tenantId, monitorId, patch));
  }

  createJob(input: CreateJobInput): Promise<JobRecord> {
    return this.runInTransaction((tx) => tx.createJob(input));
  }
  getJobById(tenantId: string, jobId: string): Promise<JobRecord | null> {
    return this.uow.getJobById(tenantId, jobId);
  }
  listJobs(tenantId: string, filter?: ListJobsFilter): Promise<JobRecord[]> {
    return this.uow.listJobs(tenantId, filter);
  }
  listLatestJobPerMonitor(tenantId: string): Promise<JobRecord[]> {
    return this.uow.listLatestJobPerMonitor(tenantId);
  }
  claimNextQueuedJobRow(params: {
    workerId: string;
    now: Date;
    leaseExpiresAt: Date;
    tenantId?: string;
  }): Promise<JobRecord | null> {
    return this.runInTransaction((tx) => tx.claimNextQueuedJobRow(params));
  }
  updateJobWithFence(params: {
    tenantId: string;
    jobId: string;
    workerId: string;
    expectedAttempts: number;
    patch: UpdateJobPatch;
  }): Promise<JobRecord | null> {
    return this.runInTransaction((tx) => tx.updateJobWithFence(params));
  }
  updateJobById(
    tenantId: string,
    jobId: string,
    patch: UpdateJobPatch,
    expectedStatus?: JobStatus,
  ): Promise<JobRecord | null> {
    return this.runInTransaction((tx) =>
      tx.updateJobById(tenantId, jobId, patch, expectedStatus),
    );
  }

  insertSignals(
    tenantId: string,
    items: CreateSignalInput[],
  ): Promise<InsertSignalsResult> {
    return this.runInTransaction((tx) => tx.insertSignals(tenantId, items));
  }
  getSignalById(tenantId: string, signalId: string): Promise<SignalRecord | null> {
    return this.uow.getSignalById(tenantId, signalId);
  }
  listSignals(
    tenantId: string,
    filter?: ListSignalsFilter,
  ): Promise<SignalRecord[]> {
    return this.uow.listSignals(tenantId, filter);
  }

  getAiTriageBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<AiTriageRecord | null> {
    return this.uow.getAiTriageBySignalId(tenantId, signalId);
  }
  listAiTriages(
    tenantId: string,
    filter?: { signalIds?: string[] },
  ): Promise<AiTriageRecord[]> {
    return this.uow.listAiTriages(tenantId, filter);
  }
  upsertAiTriage(input: UpsertAiTriageInput): Promise<AiTriageRecord> {
    return this.runInTransaction((tx) => tx.upsertAiTriage(input));
  }
  updateAiTriageApproval(
    tenantId: string,
    signalId: string,
    patch: UpdateAiTriageApprovalInput,
  ): Promise<AiTriageRecord | null> {
    return this.runInTransaction((tx) =>
      tx.updateAiTriageApproval(tenantId, signalId, patch),
    );
  }

  createLead(input: CreateLeadInput): Promise<CrmLeadRecord> {
    return this.runInTransaction((tx) => tx.createLead(input));
  }
  promoteSignalToLead(
    input: CreateLeadInput & { signalId: string },
  ): Promise<{ lead: CrmLeadRecord; created: boolean }> {
    return this.runInTransaction((tx) => tx.promoteSignalToLead(input));
  }
  getLeadById(tenantId: string, leadId: string): Promise<CrmLeadRecord | null> {
    return this.uow.getLeadById(tenantId, leadId);
  }
  getLeadBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<CrmLeadRecord | null> {
    return this.uow.getLeadBySignalId(tenantId, signalId);
  }
  listLeads(tenantId: string, filter?: ListLeadsFilter): Promise<CrmLeadRecord[]> {
    return this.uow.listLeads(tenantId, filter);
  }
  updateLead(
    tenantId: string,
    leadId: string,
    patch: UpdateLeadInput,
  ): Promise<CrmLeadRecord | null> {
    return this.runInTransaction((tx) => tx.updateLead(tenantId, leadId, patch));
  }
  clearLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    updatedAt: Date,
    triageId?: string,
  ): Promise<CrmLeadRecord | null> {
    return this.runInTransaction((tx) =>
      tx.clearLeadReplyApprovalBySignalId(
        tenantId,
        signalId,
        updatedAt,
        triageId,
      ),
    );
  }
  syncLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    patch: {
      approvedReplySnapshot: string;
      replyApprovedAt: Date;
      replyCopiedAt: Date;
      updatedAt: Date;
    },
  ): Promise<CrmLeadRecord | null> {
    return this.runInTransaction((tx) =>
      tx.syncLeadReplyApprovalBySignalId(tenantId, signalId, patch),
    );
  }
  appendAuditLog(input: CreateCrmAuditLogInput): Promise<CrmAuditLogRecord> {
    return this.runInTransaction((tx) => tx.appendAuditLog(input));
  }
  listAuditLogs(
    tenantId: string,
    filter?: ListAuditLogsFilter,
  ): Promise<CrmAuditLogRecord[]> {
    return this.uow.listAuditLogs(tenantId, filter);
  }
}
