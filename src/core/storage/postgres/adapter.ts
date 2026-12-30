import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { formatUtcMonthPeriod } from '../../shared/clock';
import type { JobStatus, SignalSource } from '../../shared/domain-types';
import { createId } from '../../shared/ids';
import {
  StorageConstraintError,
  escapeLikePattern,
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
import type { AppDatabase } from './client';
import {
  aiTriages,
  creditAccounts,
  creditLedger,
  creditReservations,
  crmAuditLogs,
  crmLeads,
  idempotencyKeys,
  jobQueue,
  monitors,
  rateLimitHits,
  signals,
  tenantSettings,
  tenants,
} from './schema';

interface PgErrorShape {
  code?: unknown;
  constraint?: unknown;
  message?: unknown;
  cause?: unknown;
}

function extractPgError(
  error: unknown,
  depth = 0,
): { code: string; constraint?: string; message: string } | null {
  if (!error || typeof error !== 'object' || depth > 5) {
    return null;
  }
  const candidate = error as PgErrorShape;
  if (typeof candidate.code === 'string') {
    return {
      code: candidate.code,
      constraint:
        typeof candidate.constraint === 'string' ? candidate.constraint : undefined,
      message:
        typeof candidate.message === 'string'
          ? candidate.message
          : 'PostgreSQL constraint violation',
    };
  }
  if (candidate.cause !== undefined) {
    return extractPgError(candidate.cause, depth + 1);
  }
  return null;
}

function mapPgConstraintError(error: unknown): never {
  const pgErr = extractPgError(error);
  if (pgErr) {
    if (pgErr.code === '23505') {
      throw new StorageConstraintError({
        kind: 'unique',
        pgCode: '23505',
        constraintName: pgErr.constraint,
        message: pgErr.message,
        cause: error,
      });
    }
    if (pgErr.code === '23503') {
      throw new StorageConstraintError({
        kind: 'foreign_key',
        pgCode: '23503',
        constraintName: pgErr.constraint,
        message: pgErr.message,
        cause: error,
      });
    }
    if (pgErr.code === '23514') {
      throw new StorageConstraintError({
        kind: 'check',
        pgCode: '23514',
        constraintName: pgErr.constraint,
        message: pgErr.message,
        cause: error,
      });
    }
  }
  throw error;
}

async function withPgErrorMapping<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    mapPgConstraintError(error);
  }
}

class PostgresUnitOfWork implements TransactionalUnitOfWork {
  constructor(protected readonly db: AppDatabase) {}

  // =========================================================================
  // Tenants & Settings
  // =========================================================================
  async listTenants(): Promise<TenantRecord[]> {
    return this.db.select().from(tenants).orderBy(asc(tenants.createdAt), asc(tenants.id));
  }

  async getTenantById(tenantId: string): Promise<TenantRecord | null> {
    const rows = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return rows[0] ?? null;
  }

  async getTenantBySlug(slug: string): Promise<TenantRecord | null> {
    const rows = await this.db
      .select()
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .limit(1);
    return rows[0] ?? null;
  }

  async deleteTenant(tenantId: string): Promise<boolean> {
    return withPgErrorMapping(async () => {
      const deleted = await this.db
        .delete(tenants)
        .where(eq(tenants.id, tenantId))
        .returning({ id: tenants.id });
      return deleted.length > 0;
    });
  }

  async getTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null> {
    const rows = await this.db
      .select()
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, tenantId))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null> {
    const rows = await this.db
      .select()
      .from(tenantSettings)
      .where(eq(tenantSettings.tenantId, tenantId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  }

  async updateTenantSettings(
    tenantId: string,
    patch: UpdateTenantSettingsInput,
  ): Promise<TenantSettingsRecord | null> {
    return withPgErrorMapping(async () => {
      const values: Partial<typeof tenantSettings.$inferInsert> = {
        updatedByRole: patch.updatedByRole,
        updatedAt: patch.updatedAt,
      };
      if (patch.perRunCreditCap !== undefined) {
        values.perRunCreditCap = patch.perRunCreditCap;
      }
      if (patch.monthlyCreditCap !== undefined) {
        values.monthlyCreditCap = patch.monthlyCreditCap;
      }
      if (patch.rateLimitPerMinute !== undefined) {
        values.rateLimitPerMinute = patch.rateLimitPerMinute;
      }
      if (patch.lowBalanceThresholdPct !== undefined) {
        values.lowBalanceThresholdPct = patch.lowBalanceThresholdPct;
      }
      if (patch.allowHttpFeed !== undefined) {
        values.allowHttpFeed = patch.allowHttpFeed;
      }

      const rows = await this.db
        .update(tenantSettings)
        .set(values)
        .where(eq(tenantSettings.tenantId, tenantId))
        .returning();
      return rows[0] ?? null;
    });
  }

  // =========================================================================
  // Credit Accounts, Reservations & Ledger
  // =========================================================================
  async getCreditAccount(tenantId: string): Promise<CreditAccountRecord | null> {
    const rows = await this.db
      .select()
      .from(creditAccounts)
      .where(eq(creditAccounts.tenantId, tenantId))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockCreditAccount(tenantId: string): Promise<CreditAccountRecord | null> {
    const rows = await this.db
      .select()
      .from(creditAccounts)
      .where(eq(creditAccounts.tenantId, tenantId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  }

  async updateCreditAccount(
    tenantId: string,
    patch: UpdateCreditAccountInput,
  ): Promise<CreditAccountRecord | null> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .update(creditAccounts)
        .set({
          availableBalance: patch.availableBalance,
          reservedBalance: patch.reservedBalance,
          monthlySpent: patch.monthlySpent,
          monthlyPeriod: patch.monthlyPeriod,
          updatedAt: patch.updatedAt,
        })
        .where(eq(creditAccounts.tenantId, tenantId))
        .returning();
      return rows[0] ?? null;
    });
  }

  async createCreditReservation(
    input: CreateCreditReservationInput,
  ): Promise<CreditReservationRecord> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(creditReservations)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          actionType: input.actionType,
          amount: input.amount,
          status: input.status,
          monthlyPeriod: input.monthlyPeriod,
          referenceType: input.referenceType,
          referenceId: input.referenceId,
          targetSignalId: input.targetSignalId ?? null,
          expiresAt: input.expiresAt ?? null,
          createdAt: input.createdAt,
          settledAt: input.settledAt ?? null,
        })
        .returning();
      return rows[0]!;
    });
  }

  async getCreditReservation(
    tenantId: string,
    reservationId: string,
  ): Promise<CreditReservationRecord | null> {
    const rows = await this.db
      .select()
      .from(creditReservations)
      .where(
        and(
          eq(creditReservations.tenantId, tenantId),
          eq(creditReservations.id, reservationId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findActiveTriageReservation(
    tenantId: string,
    signalId: string,
    now: Date,
  ): Promise<CreditReservationRecord | null> {
    const rows = await this.db
      .select()
      .from(creditReservations)
      .where(
        and(
          eq(creditReservations.tenantId, tenantId),
          eq(creditReservations.referenceType, 'ai_triage'),
          eq(creditReservations.status, 'reserved'),
          eq(creditReservations.targetSignalId, signalId),
          or(
            isNull(creditReservations.expiresAt),
            sql`${creditReservations.expiresAt} > ${now}`,
          ),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async settleCreditReservationIfReserved(
    tenantId: string,
    reservationId: string,
    nextStatus: 'committed' | 'refunded',
    settledAt: Date,
  ): Promise<CreditReservationRecord | null> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .update(creditReservations)
        .set({
          status: nextStatus,
          settledAt,
        })
        .where(
          and(
            eq(creditReservations.tenantId, tenantId),
            eq(creditReservations.id, reservationId),
            eq(creditReservations.status, 'reserved'),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async sweepExpiredReservations(
    params: SweepExpiredReservationsParams,
  ): Promise<SweepExpiredReservationsResult> {
    if (params.tenantId !== undefined) {
      return this.sweepExpiredForTenant(
        params.tenantId,
        params.now,
        params.actorRole,
      );
    }

    // Lock tenants in canonical ascending order and acquire credit_accounts
    // BEFORE credit_reservations to match the global lock hierarchy.
    const candidateTenants = await this.db
      .selectDistinct({ tenantId: creditReservations.tenantId })
      .from(creditReservations)
      .where(
        and(
          eq(creditReservations.status, 'reserved'),
          isNotNull(creditReservations.expiresAt),
          lte(creditReservations.expiresAt, params.now),
        ),
      )
      .orderBy(asc(creditReservations.tenantId));

    const refundedReservationIds: string[] = [];
    let totalCreditsRefunded = 0;

    for (const row of candidateTenants) {
      const tenantResult = await this.sweepExpiredForTenant(
        row.tenantId,
        params.now,
        params.actorRole,
      );
      refundedReservationIds.push(...tenantResult.refundedReservationIds);
      totalCreditsRefunded += tenantResult.totalCreditsRefunded;
    }

    return {
      refundedCount: refundedReservationIds.length,
      refundedReservationIds,
      totalCreditsRefunded,
    };
  }

  async sweepSingleExpiredReservation(
    tenantId: string,
    reservationId: string,
    now: Date,
    actorRole?: CreditLedgerRecord['actorRole'],
  ): Promise<SweepExpiredReservationsResult> {
    // Global lock hierarchy: credit_accounts -> credit_reservations.
    const account = await this.lockCreditAccount(tenantId);
    if (!account) {
      return {
        refundedCount: 0,
        refundedReservationIds: [],
        totalCreditsRefunded: 0,
      };
    }

    const settledRows = await withPgErrorMapping(async () =>
      this.db
        .update(creditReservations)
        .set({
          status: 'refunded',
          settledAt: now,
        })
        .where(
          and(
            eq(creditReservations.tenantId, tenantId),
            eq(creditReservations.id, reservationId),
            eq(creditReservations.status, 'reserved'),
            isNotNull(creditReservations.expiresAt),
            lte(creditReservations.expiresAt, now),
          ),
        )
        .returning(),
    );

    const reservation = settledRows[0];
    if (!reservation) {
      return {
        refundedCount: 0,
        refundedReservationIds: [],
        totalCreditsRefunded: 0,
      };
    }

    const currentPeriod = formatUtcMonthPeriod(now);
    const baseMonthlySpent =
      account.monthlyPeriod === currentPeriod ? account.monthlySpent : 0;
    const nextMonthlySpent =
      reservation.monthlyPeriod === currentPeriod
        ? Math.max(0, baseMonthlySpent - reservation.amount)
        : baseMonthlySpent;
    const nextAvailable = account.availableBalance + reservation.amount;
    const nextReserved = Math.max(0, account.reservedBalance - reservation.amount);

    await this.updateCreditAccount(tenantId, {
      availableBalance: nextAvailable,
      reservedBalance: nextReserved,
      monthlySpent: nextMonthlySpent,
      monthlyPeriod: currentPeriod,
      updatedAt: now,
    });

    await this.appendCreditLedgerEntry({
      id: createId('led'),
      tenantId,
      reservationId: reservation.id,
      entryType: 'refund',
      deltaAvailable: reservation.amount,
      deltaReserved: -reservation.amount,
      availableAfter: nextAvailable,
      reservedAfter: nextReserved,
      actionType: reservation.actionType,
      actorRole: actorRole ?? 'Owner',
      reason: 'Automatically refunded expired credit reservation',
      metadata: {
        referenceType: reservation.referenceType,
        referenceId: reservation.referenceId,
        expiredAt: reservation.expiresAt?.toISOString() ?? null,
      },
      createdAt: now,
    });

    return {
      refundedCount: 1,
      refundedReservationIds: [reservation.id],
      totalCreditsRefunded: reservation.amount,
    };
  }

  private async sweepExpiredForTenant(
    tenantId: string,
    now: Date,
    actorRole?: CreditLedgerRecord['actorRole'],
  ): Promise<SweepExpiredReservationsResult> {
    // Global lock hierarchy: ALWAYS lock credit_accounts before credit_reservations.
    const lockedAccount = await this.lockCreditAccount(tenantId);
    if (!lockedAccount) {
      return {
        refundedCount: 0,
        refundedReservationIds: [],
        totalCreditsRefunded: 0,
      };
    }

    const expired = await this.db
      .select()
      .from(creditReservations)
      .where(
        and(
          eq(creditReservations.tenantId, tenantId),
          eq(creditReservations.status, 'reserved'),
          isNotNull(creditReservations.expiresAt),
          lte(creditReservations.expiresAt, now),
        ),
      )
      .orderBy(asc(creditReservations.expiresAt), asc(creditReservations.id))
      .for('update');

    if (expired.length === 0) {
      return {
        refundedCount: 0,
        refundedReservationIds: [],
        totalCreditsRefunded: 0,
      };
    }

    const currentPeriod = formatUtcMonthPeriod(now);
    let runningAvailable = lockedAccount.availableBalance;
    let runningReserved = lockedAccount.reservedBalance;
    let runningMonthlySpent =
      lockedAccount.monthlyPeriod === currentPeriod ? lockedAccount.monthlySpent : 0;

    const refundedReservationIds: string[] = [];
    let totalCreditsRefunded = 0;

    for (const reservation of expired) {
      const settledRows = await withPgErrorMapping(async () =>
        this.db
          .update(creditReservations)
          .set({
            status: 'refunded',
            settledAt: now,
          })
          .where(
            and(
              eq(creditReservations.tenantId, tenantId),
              eq(creditReservations.id, reservation.id),
              eq(creditReservations.status, 'reserved'),
              isNotNull(creditReservations.expiresAt),
              lte(creditReservations.expiresAt, now),
            ),
          )
          .returning(),
      );
      if (!settledRows[0]) {
        continue;
      }

      runningAvailable += reservation.amount;
      runningReserved = Math.max(0, runningReserved - reservation.amount);
      if (reservation.monthlyPeriod === currentPeriod) {
        runningMonthlySpent = Math.max(0, runningMonthlySpent - reservation.amount);
      }

      await this.updateCreditAccount(tenantId, {
        availableBalance: runningAvailable,
        reservedBalance: runningReserved,
        monthlySpent: runningMonthlySpent,
        monthlyPeriod: currentPeriod,
        updatedAt: now,
      });

      await this.appendCreditLedgerEntry({
        id: createId('led'),
        tenantId,
        reservationId: reservation.id,
        entryType: 'refund',
        deltaAvailable: reservation.amount,
        deltaReserved: -reservation.amount,
        availableAfter: runningAvailable,
        reservedAfter: runningReserved,
        actionType: reservation.actionType,
        actorRole: actorRole ?? 'Owner',
        reason: 'Automatically refunded expired credit reservation',
        metadata: {
          referenceType: reservation.referenceType,
          referenceId: reservation.referenceId,
          expiredAt: reservation.expiresAt?.toISOString() ?? null,
        },
        createdAt: now,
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
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(creditLedger)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          reservationId: input.reservationId ?? null,
          entryType: input.entryType,
          deltaAvailable: input.deltaAvailable,
          deltaReserved: input.deltaReserved,
          availableAfter: input.availableAfter,
          reservedAfter: input.reservedAfter,
          actionType: input.actionType,
          actorRole: input.actorRole,
          reason: input.reason,
          metadata: input.metadata ?? {},
          createdAt: input.createdAt,
        })
        .returning();
      return rows[0]!;
    });
  }

  async listCreditLedger(
    tenantId: string,
    filter: ListCreditLedgerFilter = {},
  ): Promise<CreditLedgerRecord[]> {
    const conditions: SQL[] = [eq(creditLedger.tenantId, tenantId)];
    if (filter.entryType) {
      conditions.push(eq(creditLedger.entryType, filter.entryType));
    }
    if (filter.actionType) {
      conditions.push(eq(creditLedger.actionType, filter.actionType));
    }

    const baseQuery = this.db
      .select()
      .from(creditLedger)
      .where(and(...conditions))
      .orderBy(desc(creditLedger.createdAt), desc(creditLedger.id));

    if (filter.limit !== undefined && filter.offset !== undefined) {
      return baseQuery.limit(filter.limit).offset(filter.offset);
    }
    if (filter.limit !== undefined) {
      return baseQuery.limit(filter.limit);
    }
    if (filter.offset !== undefined) {
      return baseQuery.offset(filter.offset);
    }
    return baseQuery;
  }

  async getCreditLedgerSummary(tenantId: string): Promise<CreditLedgerSummary> {
    const rows = await this.db
      .select({
        totalEntries: sql<number>`count(*)::int`,
        sumDeltaAvailable: sql<number>`coalesce(sum(${creditLedger.deltaAvailable}), 0)::int`,
        sumDeltaReserved: sql<number>`coalesce(sum(${creditLedger.deltaReserved}), 0)::int`,
        totalGranted: sql<number>`coalesce(sum(case when ${creditLedger.entryType} = 'grant' then ${creditLedger.deltaAvailable} else 0 end), 0)::int`,
        totalCommitted: sql<number>`coalesce(sum(case when ${creditLedger.entryType} = 'commit' then abs(${creditLedger.deltaReserved}) else 0 end), 0)::int`,
        totalRefunded: sql<number>`coalesce(sum(case when ${creditLedger.entryType} = 'refund' then ${creditLedger.deltaAvailable} else 0 end), 0)::int`,
      })
      .from(creditLedger)
      .where(eq(creditLedger.tenantId, tenantId));

    const row = rows[0];
    return {
      totalEntries: Number(row?.totalEntries ?? 0),
      sumDeltaAvailable: Number(row?.sumDeltaAvailable ?? 0),
      sumDeltaReserved: Number(row?.sumDeltaReserved ?? 0),
      totalGranted: Number(row?.totalGranted ?? 0),
      totalCommitted: Number(row?.totalCommitted ?? 0),
      totalRefunded: Number(row?.totalRefunded ?? 0),
    };
  }

  // =========================================================================
  // Idempotency & Rate Limits
  // =========================================================================
  async tryClaimIdempotencyKey(
    input: ClaimIdempotencyKeyInput,
  ): Promise<ClaimIdempotencyKeyResult> {
    return withPgErrorMapping(async () => {
      const maxAttempts = 3;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        await this.db
          .delete(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.tenantId, input.tenantId),
              eq(idempotencyKeys.scope, input.scope),
              eq(idempotencyKeys.key, input.key),
              lte(idempotencyKeys.expiresAt, input.createdAt),
            ),
          );

        const inserted = await this.db
          .insert(idempotencyKeys)
          .values({
            tenantId: input.tenantId,
            scope: input.scope,
            key: input.key,
            requestHash: input.requestHash,
            responseStatus: null,
            responseBody: null,
            resourceId: null,
            createdAt: input.createdAt,
            expiresAt: input.expiresAt,
          })
          .onConflictDoNothing({
            target: [
              idempotencyKeys.tenantId,
              idempotencyKeys.scope,
              idempotencyKeys.key,
            ],
          })
          .returning();

        const claimedRow = inserted[0];
        if (claimedRow) {
          return { claimed: true, record: claimedRow };
        }

        const existingRows = await this.db
          .select()
          .from(idempotencyKeys)
          .where(
            and(
              eq(idempotencyKeys.tenantId, input.tenantId),
              eq(idempotencyKeys.scope, input.scope),
              eq(idempotencyKeys.key, input.key),
            ),
          )
          .limit(1);

        const existingRow = existingRows[0];
        if (existingRow) {
          return { claimed: false, existing: existingRow };
        }
        // Under READ COMMITTED concurrency, another transaction may delete an
        // expired row between our INSERT conflict and fallback SELECT; retry.
      }

      throw new Error(
        `Unable to claim or read idempotency key (${input.scope}/${input.key}) after ${maxAttempts} concurrent attempts.`,
      );
    });
  }

  async finalizeIdempotencyKey(
    input: FinalizeIdempotencyKeyInput,
  ): Promise<IdempotencyKeyRecord | null> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .update(idempotencyKeys)
        .set({
          responseStatus: input.responseStatus,
          responseBody: input.responseBody,
          resourceId: input.resourceId,
        })
        .where(
          and(
            eq(idempotencyKeys.tenantId, input.tenantId),
            eq(idempotencyKeys.scope, input.scope),
            eq(idempotencyKeys.key, input.key),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async pruneExpiredIdempotencyKeys(params: {
    now: Date;
    limit?: number;
  }): Promise<number> {
    const limit = Math.max(1, Math.floor(params.limit ?? 500));
    return withPgErrorMapping(async () => {
      const result = await this.db.execute(sql`
        WITH doomed AS (
          SELECT tenant_id, scope, key
          FROM idempotency_keys
          WHERE expires_at <= ${params.now}
          ORDER BY expires_at ASC
          LIMIT ${limit}
        )
        DELETE FROM idempotency_keys AS ik
        USING doomed
        WHERE ik.tenant_id = doomed.tenant_id
          AND ik.scope = doomed.scope
          AND ik.key = doomed.key
        RETURNING ik.key
      `);
      return Array.isArray(result.rows) ? result.rows.length : 0;
    });
  }

  async recordRateLimitHitAndCount(
    params: RateLimitCheckParams,
  ): Promise<RateLimitCheckResult> {
    return withPgErrorMapping(async () => {
      await this.lockTenantSettings(params.tenantId);

      const windowStart = new Date(params.now.getTime() - params.windowMs);
      await this.db
        .delete(rateLimitHits)
        .where(
          and(
            eq(rateLimitHits.tenantId, params.tenantId),
            eq(rateLimitHits.bucket, params.bucket),
            lte(rateLimitHits.createdAt, windowStart),
          ),
        );

      const activeHits = await this.db
        .select()
        .from(rateLimitHits)
        .where(
          and(
            eq(rateLimitHits.tenantId, params.tenantId),
            eq(rateLimitHits.bucket, params.bucket),
          ),
        )
        .orderBy(asc(rateLimitHits.createdAt));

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

      await this.db.insert(rateLimitHits).values({
        id: createId('rl'),
        tenantId: params.tenantId,
        bucket: params.bucket,
        createdAt: params.now,
      });

      const nextCount = activeHits.length + 1;
      return {
        allowed: true,
        count: nextCount,
        limit: params.limit,
        remaining: Math.max(0, params.limit - nextCount),
        retryAfterSeconds: 0,
      };
    });
  }

  // =========================================================================
  // Monitors
  // =========================================================================
  async listMonitors(
    tenantId: string,
    filter: { isActive?: boolean; source?: SignalSource } = {},
  ): Promise<MonitorRecord[]> {
    const conditions: SQL[] = [eq(monitors.tenantId, tenantId)];
    if (filter.isActive !== undefined) {
      conditions.push(eq(monitors.isActive, filter.isActive));
    }
    if (filter.source !== undefined) {
      conditions.push(eq(monitors.source, filter.source));
    }
    return this.db
      .select()
      .from(monitors)
      .where(and(...conditions))
      .orderBy(desc(monitors.createdAt), asc(monitors.id));
  }

  async getMonitorById(
    tenantId: string,
    monitorId: string,
  ): Promise<MonitorRecord | null> {
    const rows = await this.db
      .select()
      .from(monitors)
      .where(and(eq(monitors.tenantId, tenantId), eq(monitors.id, monitorId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async createMonitor(input: CreateMonitorInput): Promise<MonitorRecord> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(monitors)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          name: input.name,
          source: input.source,
          keywords: input.keywords,
          competitors: input.competitors,
          targetUrl: input.targetUrl ?? null,
          isActive: input.isActive ?? true,
          cadenceMinutes: input.cadenceMinutes ?? 60,
          lastRunAt: input.lastRunAt ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        })
        .returning();
      return rows[0]!;
    });
  }

  async updateMonitor(
    tenantId: string,
    monitorId: string,
    patch: UpdateMonitorInput,
  ): Promise<MonitorRecord | null> {
    return withPgErrorMapping(async () => {
      const values: Partial<typeof monitors.$inferInsert> = {
        updatedAt: patch.updatedAt,
      };
      if (patch.name !== undefined) values.name = patch.name;
      if (patch.keywords !== undefined) values.keywords = patch.keywords;
      if (patch.competitors !== undefined) values.competitors = patch.competitors;
      if (patch.targetUrl !== undefined) values.targetUrl = patch.targetUrl;
      if (patch.isActive !== undefined) values.isActive = patch.isActive;
      if (patch.cadenceMinutes !== undefined) values.cadenceMinutes = patch.cadenceMinutes;
      if (patch.lastRunAt !== undefined) values.lastRunAt = patch.lastRunAt;

      const rows = await this.db
        .update(monitors)
        .set(values)
        .where(and(eq(monitors.tenantId, tenantId), eq(monitors.id, monitorId)))
        .returning();
      return rows[0] ?? null;
    });
  }

  // =========================================================================
  // Job Queue
  // =========================================================================
  async createJob(input: CreateJobInput): Promise<JobRecord> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(jobQueue)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          monitorId: input.monitorId ?? null,
          jobType: input.jobType,
          status: input.status,
          priority: input.priority ?? 0,
          payload: input.payload ?? {},
          idempotencyKey: input.idempotencyKey ?? null,
          reservationId: input.reservationId ?? null,
          retriedByJobId: input.retriedByJobId ?? null,
          creditCost: input.creditCost,
          attempts: input.attempts ?? 0,
          maxAttempts: input.maxAttempts ?? 3,
          runAt: input.runAt,
          lockedAt: input.lockedAt ?? null,
          leaseExpiresAt: input.leaseExpiresAt ?? null,
          workerId: input.workerId ?? null,
          lastError: input.lastError ?? null,
          resultSummary: input.resultSummary ?? null,
          startedAt: input.startedAt ?? null,
          completedAt: input.completedAt ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        })
        .returning();
      return rows[0]!;
    });
  }

  async getJobById(tenantId: string, jobId: string): Promise<JobRecord | null> {
    const rows = await this.db
      .select()
      .from(jobQueue)
      .where(and(eq(jobQueue.tenantId, tenantId), eq(jobQueue.id, jobId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockJobRow(tenantId: string, jobId: string): Promise<JobRecord | null> {
    const rows = await this.db
      .select()
      .from(jobQueue)
      .where(and(eq(jobQueue.tenantId, tenantId), eq(jobQueue.id, jobId)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  }

  async listJobs(tenantId: string, filter: ListJobsFilter = {}): Promise<JobRecord[]> {
    const conditions: SQL[] = [eq(jobQueue.tenantId, tenantId)];
    if (filter.status !== undefined) {
      conditions.push(eq(jobQueue.status, filter.status));
    }
    if (filter.monitorId !== undefined) {
      conditions.push(eq(jobQueue.monitorId, filter.monitorId));
    }

    const baseQuery = this.db
      .select()
      .from(jobQueue)
      .where(and(...conditions))
      .orderBy(desc(jobQueue.createdAt), desc(jobQueue.id));

    if (filter.limit !== undefined && filter.offset !== undefined) {
      return baseQuery.limit(filter.limit).offset(filter.offset);
    }
    if (filter.limit !== undefined) {
      return baseQuery.limit(filter.limit);
    }
    if (filter.offset !== undefined) {
      return baseQuery.offset(filter.offset);
    }
    return baseQuery;
  }

  async listLatestJobPerMonitor(tenantId: string): Promise<JobRecord[]> {
    return this.db
      .selectDistinctOn([jobQueue.monitorId])
      .from(jobQueue)
      .where(and(eq(jobQueue.tenantId, tenantId), isNotNull(jobQueue.monitorId)))
      .orderBy(
        asc(jobQueue.monitorId),
        desc(jobQueue.createdAt),
        desc(jobQueue.id),
      );
  }

  async claimNextQueuedJobRow(params: {
    workerId: string;
    now: Date;
    leaseExpiresAt: Date;
    tenantId?: string;
  }): Promise<JobRecord | null> {
    return withPgErrorMapping(async () => {
      const conditions: SQL[] = [
        eq(jobQueue.status, 'queued'),
        lte(jobQueue.runAt, params.now),
        lt(jobQueue.attempts, jobQueue.maxAttempts),
      ];
      if (params.tenantId !== undefined) {
        conditions.push(eq(jobQueue.tenantId, params.tenantId));
      }

      const candidates = await this.db
        .select()
        .from(jobQueue)
        .where(and(...conditions))
        .orderBy(desc(jobQueue.priority), asc(jobQueue.runAt), asc(jobQueue.createdAt))
        .limit(1)
        .for('update', { skipLocked: true });

      const candidate = candidates[0];
      if (!candidate) {
        return null;
      }

      const updated = await this.db
        .update(jobQueue)
        .set({
          status: 'running',
          attempts: candidate.attempts + 1,
          workerId: params.workerId,
          lockedAt: params.now,
          leaseExpiresAt: params.leaseExpiresAt,
          startedAt: candidate.startedAt ?? params.now,
          updatedAt: params.now,
        })
        .where(
          and(
            eq(jobQueue.id, candidate.id),
            eq(jobQueue.tenantId, candidate.tenantId),
            eq(jobQueue.status, 'queued'),
            eq(jobQueue.attempts, candidate.attempts),
          ),
        )
        .returning();

      return updated[0] ?? null;
    });
  }

  async findAndLockNextExpiredJob(params: {
    now: Date;
    tenantId?: string;
  }): Promise<JobRecord | null> {
    const conditions: SQL[] = [
      eq(jobQueue.status, 'running'),
      isNotNull(jobQueue.leaseExpiresAt),
      lte(jobQueue.leaseExpiresAt, params.now),
    ];
    if (params.tenantId !== undefined) {
      conditions.push(eq(jobQueue.tenantId, params.tenantId));
    }

    const rows = await this.db
      .select()
      .from(jobQueue)
      .where(and(...conditions))
      .orderBy(asc(jobQueue.leaseExpiresAt), asc(jobQueue.id))
      .limit(1)
      .for('update', { skipLocked: true });

    return rows[0] ?? null;
  }

  async updateJobWithFence(params: {
    tenantId: string;
    jobId: string;
    workerId: string;
    expectedAttempts: number;
    patch: UpdateJobPatch;
  }): Promise<JobRecord | null> {
    return withPgErrorMapping(async () => {
      const values = buildJobUpdateValues(params.patch);
      const rows = await this.db
        .update(jobQueue)
        .set(values)
        .where(
          and(
            eq(jobQueue.tenantId, params.tenantId),
            eq(jobQueue.id, params.jobId),
            eq(jobQueue.status, 'running'),
            eq(jobQueue.workerId, params.workerId),
            eq(jobQueue.attempts, params.expectedAttempts),
          ),
        )
        .returning();
      return rows[0] ?? null;
    });
  }

  async updateJobById(
    tenantId: string,
    jobId: string,
    patch: UpdateJobPatch,
    expectedStatus?: JobStatus,
  ): Promise<JobRecord | null> {
    return withPgErrorMapping(async () => {
      const conditions: SQL[] = [
        eq(jobQueue.tenantId, tenantId),
        eq(jobQueue.id, jobId),
      ];
      if (expectedStatus !== undefined) {
        conditions.push(eq(jobQueue.status, expectedStatus));
      }
      const rows = await this.db
        .update(jobQueue)
        .set(buildJobUpdateValues(patch))
        .where(and(...conditions))
        .returning();
      return rows[0] ?? null;
    });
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

    return withPgErrorMapping(async () => {
      const rowsToInsert = items.map((item) => ({
        id: item.id,
        tenantId,
        monitorId: item.monitorId ?? null,
        jobId: item.jobId ?? null,
        source: item.source,
        externalId: item.externalId,
        url: item.url,
        author: item.author,
        community: item.community,
        title: item.title,
        body: item.body,
        matchedKeywords: item.matchedKeywords,
        competitorMentions: item.competitorMentions,
        engagementScore: item.engagementScore ?? 0,
        publishedAt: item.publishedAt,
        ingestedAt: item.ingestedAt,
      }));

      const inserted = await this.db
        .insert(signals)
        .values(rowsToInsert)
        .onConflictDoNothing({
          target: [signals.tenantId, signals.source, signals.externalId],
        })
        .returning();

      return {
        inserted,
        insertedCount: inserted.length,
        deduplicatedCount: items.length - inserted.length,
      };
    });
  }

  async getSignalById(
    tenantId: string,
    signalId: string,
  ): Promise<SignalRecord | null> {
    const rows = await this.db
      .select()
      .from(signals)
      .where(and(eq(signals.tenantId, tenantId), eq(signals.id, signalId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listSignals(
    tenantId: string,
    filter: ListSignalsFilter = {},
  ): Promise<SignalRecord[]> {
    const conditions: SQL[] = [eq(signals.tenantId, tenantId)];

    if (filter.source !== undefined) {
      conditions.push(eq(signals.source, filter.source));
    }
    if (filter.competitor !== undefined && filter.competitor.trim().length > 0) {
      const competitor = filter.competitor.trim();
      conditions.push(
        sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${signals.competitorMentions}) AS elem WHERE lower(elem) = lower(${competitor}))`,
      );
    }
    if (filter.q !== undefined && filter.q.trim().length > 0) {
      const pattern = `%${escapeLikePattern(filter.q.trim())}%`;
      conditions.push(
        sql`(${signals.title} ILIKE ${pattern} ESCAPE '\\' OR ${signals.body} ILIKE ${pattern} ESCAPE '\\' OR ${signals.author} ILIKE ${pattern} ESCAPE '\\' OR ${signals.community} ILIKE ${pattern} ESCAPE '\\')`,
      );
    }

    const needsTriageJoin =
      filter.priority !== undefined ||
      filter.buyingStage !== undefined ||
      (filter.triageStatus !== undefined && filter.triageStatus !== 'all');

    if (needsTriageJoin) {
      if (filter.triageStatus === 'triaged') {
        conditions.push(isNotNull(aiTriages.id));
      } else if (filter.triageStatus === 'untriaged') {
        conditions.push(isNull(aiTriages.id));
      }
      if (filter.priority !== undefined) {
        conditions.push(eq(aiTriages.priority, filter.priority));
      }
      if (filter.buyingStage !== undefined) {
        conditions.push(eq(aiTriages.buyingStage, filter.buyingStage));
      }

      const joinedQuery = this.db
        .select({ signal: signals })
        .from(signals)
        .leftJoin(
          aiTriages,
          and(eq(aiTriages.signalId, signals.id), eq(aiTriages.tenantId, tenantId)),
        )
        .where(and(...conditions))
        .orderBy(desc(signals.publishedAt), desc(signals.id));

      const rows =
        filter.limit !== undefined && filter.offset !== undefined
          ? await joinedQuery.limit(filter.limit).offset(filter.offset)
          : filter.limit !== undefined
            ? await joinedQuery.limit(filter.limit)
            : filter.offset !== undefined
              ? await joinedQuery.offset(filter.offset)
              : await joinedQuery;

      return rows.map((row) => row.signal);
    }

    const baseQuery = this.db
      .select()
      .from(signals)
      .where(and(...conditions))
      .orderBy(desc(signals.publishedAt), desc(signals.id));

    if (filter.limit !== undefined && filter.offset !== undefined) {
      return baseQuery.limit(filter.limit).offset(filter.offset);
    }
    if (filter.limit !== undefined) {
      return baseQuery.limit(filter.limit);
    }
    if (filter.offset !== undefined) {
      return baseQuery.offset(filter.offset);
    }
    return baseQuery;
  }

  // =========================================================================
  // AI Triages
  // =========================================================================
  async getAiTriageBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<AiTriageRecord | null> {
    const rows = await this.db
      .select()
      .from(aiTriages)
      .where(and(eq(aiTriages.tenantId, tenantId), eq(aiTriages.signalId, signalId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listAiTriages(
    tenantId: string,
    filter: { signalIds?: string[] } = {},
  ): Promise<AiTriageRecord[]> {
    const conditions: SQL[] = [eq(aiTriages.tenantId, tenantId)];
    if (filter.signalIds !== undefined) {
      if (filter.signalIds.length === 0) {
        return [];
      }
      conditions.push(inArray(aiTriages.signalId, filter.signalIds));
    }
    return this.db
      .select()
      .from(aiTriages)
      .where(and(...conditions))
      .orderBy(desc(aiTriages.intentScore), desc(aiTriages.updatedAt));
  }

  async upsertAiTriage(input: UpsertAiTriageInput): Promise<AiTriageRecord> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(aiTriages)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          signalId: input.signalId,
          intentScore: input.intentScore,
          buyingStage: input.buyingStage,
          priority: input.priority,
          confidence: input.confidence,
          painPoints: input.painPoints,
          recommendedAngle: input.recommendedAngle,
          humanReviewDraftReply: input.humanReviewDraftReply,
          editedDraftReply: input.editedDraftReply ?? null,
          modelMode: input.modelMode,
          modelId: input.modelId,
          creditCost: input.creditCost,
          reservationId: input.reservationId ?? null,
          humanApprovedAt: input.humanApprovedAt ?? null,
          humanApprovedByRole: input.humanApprovedByRole ?? null,
          replyCopiedAt: input.replyCopiedAt ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        })
        .onConflictDoUpdate({
          target: [aiTriages.tenantId, aiTriages.signalId],
          set: {
            intentScore: input.intentScore,
            buyingStage: input.buyingStage,
            priority: input.priority,
            confidence: input.confidence,
            painPoints: input.painPoints,
            recommendedAngle: input.recommendedAngle,
            humanReviewDraftReply: input.humanReviewDraftReply,
            editedDraftReply: input.editedDraftReply ?? null,
            modelMode: input.modelMode,
            modelId: input.modelId,
            creditCost: input.creditCost,
            reservationId: input.reservationId ?? null,
            humanApprovedAt: input.humanApprovedAt ?? null,
            humanApprovedByRole: input.humanApprovedByRole ?? null,
            replyCopiedAt: input.replyCopiedAt ?? null,
            updatedAt: input.updatedAt,
          },
        })
        .returning();
      return rows[0]!;
    });
  }

  async updateAiTriageApproval(
    tenantId: string,
    signalId: string,
    patch: UpdateAiTriageApprovalInput,
  ): Promise<AiTriageRecord | null> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .update(aiTriages)
        .set({
          editedDraftReply: patch.editedDraftReply,
          humanApprovedAt: patch.humanApprovedAt,
          humanApprovedByRole: patch.humanApprovedByRole,
          replyCopiedAt: patch.replyCopiedAt,
          updatedAt: patch.updatedAt,
        })
        .where(and(eq(aiTriages.tenantId, tenantId), eq(aiTriages.signalId, signalId)))
        .returning();
      return rows[0] ?? null;
    });
  }

  // =========================================================================
  // CRM Leads & Audit Logs
  // =========================================================================
  async createLead(input: CreateLeadInput): Promise<CrmLeadRecord> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(crmLeads)
        .values({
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
          replyApprovedAt: input.replyApprovedAt ?? null,
          replyCopiedAt: input.replyCopiedAt ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        })
        .returning();
      return rows[0]!;
    });
  }

  async promoteSignalToLead(
    input: CreateLeadInput & { signalId: string },
  ): Promise<{ lead: CrmLeadRecord; created: boolean }> {
    return withPgErrorMapping(async () => {
      const inserted = await this.db
        .insert(crmLeads)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          signalId: input.signalId,
          triageId: input.triageId ?? null,
          companyOrHandle: input.companyOrHandle,
          title: input.title,
          source: input.source,
          stage: input.stage,
          estimatedValueUsd: input.estimatedValueUsd,
          notes: input.notes,
          nextAction: input.nextAction ?? null,
          approvedReplySnapshot: input.approvedReplySnapshot ?? null,
          replyApprovedAt: input.replyApprovedAt ?? null,
          replyCopiedAt: input.replyCopiedAt ?? null,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
        })
        .onConflictDoNothing({
          target: [crmLeads.tenantId, crmLeads.signalId],
          where: sql`${crmLeads.signalId} IS NOT NULL`,
        })
        .returning();

      if (inserted[0]) {
        return { lead: inserted[0], created: true };
      }

      const existing = await this.getLeadBySignalId(input.tenantId, input.signalId);
      if (!existing) {
        throw new Error(
          `Failed to load promoted CRM lead for signal ${input.signalId}`,
        );
      }
      return { lead: existing, created: false };
    });
  }

  async getLeadById(tenantId: string, leadId: string): Promise<CrmLeadRecord | null> {
    const rows = await this.db
      .select()
      .from(crmLeads)
      .where(and(eq(crmLeads.tenantId, tenantId), eq(crmLeads.id, leadId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async lockLeadRow(tenantId: string, leadId: string): Promise<CrmLeadRecord | null> {
    const rows = await this.db
      .select()
      .from(crmLeads)
      .where(and(eq(crmLeads.tenantId, tenantId), eq(crmLeads.id, leadId)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  }

  async getLeadBySignalId(
    tenantId: string,
    signalId: string,
  ): Promise<CrmLeadRecord | null> {
    const rows = await this.db
      .select()
      .from(crmLeads)
      .where(and(eq(crmLeads.tenantId, tenantId), eq(crmLeads.signalId, signalId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async listLeads(
    tenantId: string,
    filter: ListLeadsFilter = {},
  ): Promise<CrmLeadRecord[]> {
    const conditions: SQL[] = [eq(crmLeads.tenantId, tenantId)];

    if (filter.stage !== undefined) {
      conditions.push(eq(crmLeads.stage, filter.stage));
    }
    if (filter.signalIds !== undefined) {
      if (filter.signalIds.length === 0) {
        return [];
      }
      conditions.push(inArray(crmLeads.signalId, filter.signalIds));
    }
    if (filter.q !== undefined && filter.q.trim().length > 0) {
      const pattern = `%${escapeLikePattern(filter.q.trim())}%`;
      conditions.push(
        sql`(${crmLeads.companyOrHandle} ILIKE ${pattern} ESCAPE '\\' OR ${crmLeads.title} ILIKE ${pattern} ESCAPE '\\' OR ${crmLeads.notes} ILIKE ${pattern} ESCAPE '\\' OR coalesce(${crmLeads.nextAction}, '') ILIKE ${pattern} ESCAPE '\\')`,
      );
    }

    if (filter.priority !== undefined) {
      conditions.push(eq(aiTriages.priority, filter.priority));
      const joinedQuery = this.db
        .select({ lead: crmLeads })
        .from(crmLeads)
        .leftJoin(
          aiTriages,
          and(
            eq(aiTriages.tenantId, tenantId),
            or(
              eq(aiTriages.id, crmLeads.triageId),
              and(
                isNull(crmLeads.triageId),
                eq(aiTriages.signalId, crmLeads.signalId),
              ),
            ),
          ),
        )
        .where(and(...conditions))
        .orderBy(desc(crmLeads.updatedAt), desc(crmLeads.id));

      const rows =
        filter.limit !== undefined && filter.offset !== undefined
          ? await joinedQuery.limit(filter.limit).offset(filter.offset)
          : filter.limit !== undefined
            ? await joinedQuery.limit(filter.limit)
            : filter.offset !== undefined
              ? await joinedQuery.offset(filter.offset)
              : await joinedQuery;

      return rows.map((row) => row.lead);
    }

    const baseQuery = this.db
      .select()
      .from(crmLeads)
      .where(and(...conditions))
      .orderBy(desc(crmLeads.updatedAt), desc(crmLeads.id));

    if (filter.limit !== undefined && filter.offset !== undefined) {
      return baseQuery.limit(filter.limit).offset(filter.offset);
    }
    if (filter.limit !== undefined) {
      return baseQuery.limit(filter.limit);
    }
    if (filter.offset !== undefined) {
      return baseQuery.offset(filter.offset);
    }
    return baseQuery;
  }

  async updateLead(
    tenantId: string,
    leadId: string,
    patch: UpdateLeadInput,
  ): Promise<CrmLeadRecord | null> {
    return withPgErrorMapping(async () => {
      const values: Partial<typeof crmLeads.$inferInsert> = {
        updatedAt: patch.updatedAt,
      };
      if (patch.stage !== undefined) values.stage = patch.stage;
      if (patch.estimatedValueUsd !== undefined) {
        values.estimatedValueUsd = patch.estimatedValueUsd;
      }
      if (patch.notes !== undefined) values.notes = patch.notes;
      if (patch.nextAction !== undefined) values.nextAction = patch.nextAction;
      if (patch.approvedReplySnapshot !== undefined) {
        values.approvedReplySnapshot = patch.approvedReplySnapshot;
      }
      if (patch.replyApprovedAt !== undefined) {
        values.replyApprovedAt = patch.replyApprovedAt;
      }
      if (patch.replyCopiedAt !== undefined) {
        values.replyCopiedAt = patch.replyCopiedAt;
      }

      const rows = await this.db
        .update(crmLeads)
        .set(values)
        .where(and(eq(crmLeads.tenantId, tenantId), eq(crmLeads.id, leadId)))
        .returning();
      return rows[0] ?? null;
    });
  }

  async clearLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    updatedAt: Date,
    triageId?: string,
  ): Promise<CrmLeadRecord | null> {
    const values: Partial<typeof crmLeads.$inferInsert> = {
      approvedReplySnapshot: null,
      replyApprovedAt: null,
      replyCopiedAt: null,
      updatedAt,
    };
    if (triageId !== undefined) {
      values.triageId = triageId;
    }
    const rows = await this.db
      .update(crmLeads)
      .set(values)
      .where(and(eq(crmLeads.tenantId, tenantId), eq(crmLeads.signalId, signalId)))
      .returning();
    return rows[0] ?? null;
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
    const rows = await this.db
      .update(crmLeads)
      .set({
        approvedReplySnapshot: patch.approvedReplySnapshot,
        replyApprovedAt: patch.replyApprovedAt,
        replyCopiedAt: patch.replyCopiedAt,
        updatedAt: patch.updatedAt,
      })
      .where(and(eq(crmLeads.tenantId, tenantId), eq(crmLeads.signalId, signalId)))
      .returning();
    return rows[0] ?? null;
  }

  async appendAuditLog(input: CreateCrmAuditLogInput): Promise<CrmAuditLogRecord> {
    return withPgErrorMapping(async () => {
      const rows = await this.db
        .insert(crmAuditLogs)
        .values({
          id: input.id,
          tenantId: input.tenantId,
          actorRole: input.actorRole,
          entityType: input.entityType,
          entityId: input.entityId,
          action: input.action,
          fromState: input.fromState ?? null,
          toState: input.toState ?? null,
          metadata: input.metadata ?? {},
          createdAt: input.createdAt,
        })
        .returning();
      return rows[0]!;
    });
  }

  async listAuditLogs(
    tenantId: string,
    filter: ListAuditLogsFilter = {},
  ): Promise<CrmAuditLogRecord[]> {
    const conditions: SQL[] = [eq(crmAuditLogs.tenantId, tenantId)];
    if (filter.entityType !== undefined) {
      conditions.push(eq(crmAuditLogs.entityType, filter.entityType));
    }
    if (filter.entityId !== undefined) {
      conditions.push(eq(crmAuditLogs.entityId, filter.entityId));
    }

    const baseQuery = this.db
      .select()
      .from(crmAuditLogs)
      .where(and(...conditions))
      .orderBy(desc(crmAuditLogs.createdAt), desc(crmAuditLogs.id));

    if (filter.limit !== undefined) {
      return baseQuery.limit(filter.limit);
    }
    return baseQuery;
  }
}

function buildJobUpdateValues(
  patch: UpdateJobPatch,
): Partial<typeof jobQueue.$inferInsert> {
  const values: Partial<typeof jobQueue.$inferInsert> = {
    updatedAt: patch.updatedAt,
  };
  if (patch.status !== undefined) values.status = patch.status;
  if (patch.priority !== undefined) values.priority = patch.priority;
  if (patch.retriedByJobId !== undefined) values.retriedByJobId = patch.retriedByJobId;
  if (patch.attempts !== undefined) values.attempts = patch.attempts;
  if (patch.runAt !== undefined) values.runAt = patch.runAt;
  if (patch.lockedAt !== undefined) values.lockedAt = patch.lockedAt;
  if (patch.leaseExpiresAt !== undefined) values.leaseExpiresAt = patch.leaseExpiresAt;
  if (patch.workerId !== undefined) values.workerId = patch.workerId;
  if (patch.lastError !== undefined) values.lastError = patch.lastError;
  if (patch.resultSummary !== undefined) values.resultSummary = patch.resultSummary;
  if (patch.startedAt !== undefined) values.startedAt = patch.startedAt;
  if (patch.completedAt !== undefined) values.completedAt = patch.completedAt;
  return values;
}

const CROSS_TENANT_SWEEP_BATCH_LIMIT = 100;

export class PostgresStorageAdapter implements StorageAdapter {
  readonly driver = 'postgres' as const;
  private readonly uow: PostgresUnitOfWork;

  constructor(private readonly db: AppDatabase) {
    this.uow = new PostgresUnitOfWork(db);
  }

  async checkHealth(): Promise<boolean> {
    await this.db.execute(sql`SELECT 1`);
    return true;
  }

  async runInTransaction<T>(
    fn: (tx: TransactionalUnitOfWork) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      const unitOfWork = new PostgresUnitOfWork(tx);
      return fn(unitOfWork);
    });
  }

  // =========================================================================
  // Multi-statement & locking operations (always executed inside a transaction)
  // =========================================================================
  claimNextQueuedJobRow(params: {
    workerId: string;
    now: Date;
    leaseExpiresAt: Date;
    tenantId?: string;
  }): Promise<JobRecord | null> {
    return this.runInTransaction((tx) => tx.claimNextQueuedJobRow(params));
  }

  recordRateLimitHitAndCount(
    params: RateLimitCheckParams,
  ): Promise<RateLimitCheckResult> {
    return this.runInTransaction((tx) => tx.recordRateLimitHitAndCount(params));
  }

  tryClaimIdempotencyKey(
    input: ClaimIdempotencyKeyInput,
  ): Promise<ClaimIdempotencyKeyResult> {
    return this.runInTransaction((tx) => tx.tryClaimIdempotencyKey(input));
  }

  promoteSignalToLead(
    input: CreateLeadInput & { signalId: string },
  ): Promise<{ lead: CrmLeadRecord; created: boolean }> {
    return this.runInTransaction((tx) => tx.promoteSignalToLead(input));
  }

  async sweepExpiredReservations(
    params: SweepExpiredReservationsParams,
  ): Promise<SweepExpiredReservationsResult> {
    if (params.tenantId !== undefined) {
      const hasExpired = await this.db
        .select({ id: creditReservations.id })
        .from(creditReservations)
        .where(
          and(
            eq(creditReservations.tenantId, params.tenantId),
            eq(creditReservations.status, 'reserved'),
            isNotNull(creditReservations.expiresAt),
            lte(creditReservations.expiresAt, params.now),
          ),
        )
        .limit(1);

      if (hasExpired.length === 0) {
        return {
          refundedCount: 0,
          refundedReservationIds: [],
          totalCreditsRefunded: 0,
        };
      }

      return this.runInTransaction((tx) => tx.sweepExpiredReservations(params));
    }

    // Cross-tenant worker sweep: read candidate IDs without holding multi-tenant
    // write locks, then settle each candidate in its own independent atomic
    // transaction acquiring credit_accounts BEFORE credit_reservations.
    const candidates = await this.db
      .select({
        id: creditReservations.id,
        tenantId: creditReservations.tenantId,
      })
      .from(creditReservations)
      .where(
        and(
          eq(creditReservations.status, 'reserved'),
          isNotNull(creditReservations.expiresAt),
          lte(creditReservations.expiresAt, params.now),
        ),
      )
      .orderBy(asc(creditReservations.expiresAt), asc(creditReservations.id))
      .limit(CROSS_TENANT_SWEEP_BATCH_LIMIT);

    const refundedReservationIds: string[] = [];
    let totalCreditsRefunded = 0;

    for (const candidate of candidates) {
      const result = await this.db.transaction(async (tx) => {
        const unitOfWork = new PostgresUnitOfWork(tx);
        return unitOfWork.sweepSingleExpiredReservation(
          candidate.tenantId,
          candidate.id,
          params.now,
          params.actorRole,
        );
      });
      refundedReservationIds.push(...result.refundedReservationIds);
      totalCreditsRefunded += result.totalCreditsRefunded;
    }

    return {
      refundedCount: refundedReservationIds.length,
      refundedReservationIds,
      totalCreditsRefunded,
    };
  }

  // =========================================================================
  // Single-statement reads & writes delegated to PostgresUnitOfWork
  // =========================================================================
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
    return this.uow.deleteTenant(tenantId);
  }
  getTenantSettings(tenantId: string): Promise<TenantSettingsRecord | null> {
    return this.uow.getTenantSettings(tenantId);
  }
  updateTenantSettings(
    tenantId: string,
    patch: UpdateTenantSettingsInput,
  ): Promise<TenantSettingsRecord | null> {
    return this.uow.updateTenantSettings(tenantId, patch);
  }

  getCreditAccount(tenantId: string): Promise<CreditAccountRecord | null> {
    return this.uow.getCreditAccount(tenantId);
  }
  updateCreditAccount(
    tenantId: string,
    patch: UpdateCreditAccountInput,
  ): Promise<CreditAccountRecord | null> {
    return this.uow.updateCreditAccount(tenantId, patch);
  }
  createCreditReservation(
    input: CreateCreditReservationInput,
  ): Promise<CreditReservationRecord> {
    return this.uow.createCreditReservation(input);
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
    return this.uow.settleCreditReservationIfReserved(
      tenantId,
      reservationId,
      nextStatus,
      settledAt,
    );
  }
  appendCreditLedgerEntry(
    input: CreateCreditLedgerInput,
  ): Promise<CreditLedgerRecord> {
    return this.uow.appendCreditLedgerEntry(input);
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

  finalizeIdempotencyKey(
    input: FinalizeIdempotencyKeyInput,
  ): Promise<IdempotencyKeyRecord | null> {
    return this.uow.finalizeIdempotencyKey(input);
  }
  pruneExpiredIdempotencyKeys(params: {
    now: Date;
    limit?: number;
  }): Promise<number> {
    return this.uow.pruneExpiredIdempotencyKeys(params);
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
    return this.uow.createMonitor(input);
  }
  updateMonitor(
    tenantId: string,
    monitorId: string,
    patch: UpdateMonitorInput,
  ): Promise<MonitorRecord | null> {
    return this.uow.updateMonitor(tenantId, monitorId, patch);
  }

  createJob(input: CreateJobInput): Promise<JobRecord> {
    return this.uow.createJob(input);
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
  updateJobWithFence(params: {
    tenantId: string;
    jobId: string;
    workerId: string;
    expectedAttempts: number;
    patch: UpdateJobPatch;
  }): Promise<JobRecord | null> {
    return this.uow.updateJobWithFence(params);
  }
  updateJobById(
    tenantId: string,
    jobId: string,
    patch: UpdateJobPatch,
    expectedStatus?: JobStatus,
  ): Promise<JobRecord | null> {
    return this.uow.updateJobById(tenantId, jobId, patch, expectedStatus);
  }

  insertSignals(
    tenantId: string,
    items: CreateSignalInput[],
  ): Promise<InsertSignalsResult> {
    return this.uow.insertSignals(tenantId, items);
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
    return this.uow.upsertAiTriage(input);
  }
  updateAiTriageApproval(
    tenantId: string,
    signalId: string,
    patch: UpdateAiTriageApprovalInput,
  ): Promise<AiTriageRecord | null> {
    return this.uow.updateAiTriageApproval(tenantId, signalId, patch);
  }

  createLead(input: CreateLeadInput): Promise<CrmLeadRecord> {
    return this.uow.createLead(input);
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
    return this.uow.updateLead(tenantId, leadId, patch);
  }
  clearLeadReplyApprovalBySignalId(
    tenantId: string,
    signalId: string,
    updatedAt: Date,
    triageId?: string,
  ): Promise<CrmLeadRecord | null> {
    return this.uow.clearLeadReplyApprovalBySignalId(
      tenantId,
      signalId,
      updatedAt,
      triageId,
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
    return this.uow.syncLeadReplyApprovalBySignalId(tenantId, signalId, patch);
  }
  appendAuditLog(input: CreateCrmAuditLogInput): Promise<CrmAuditLogRecord> {
    return this.uow.appendAuditLog(input);
  }
  listAuditLogs(
    tenantId: string,
    filter?: ListAuditLogsFilter,
  ): Promise<CrmAuditLogRecord[]> {
    return this.uow.listAuditLogs(tenantId, filter);
  }
}
