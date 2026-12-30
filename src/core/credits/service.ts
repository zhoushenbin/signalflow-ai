import { formatUtcMonthPeriod, SystemClock, type Clock } from '../shared/clock';
import type { Role } from '../shared/domain-types';
import {
  ConflictError,
  InsufficientCreditsError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '../shared/errors';
import { createId } from '../shared/ids';
import { CREDIT_COST_TABLE } from '../shared/pricing';
import {
  isStorageConstraintError,
  type CreditAccountRecord,
  type StorageAdapter,
  type SweepExpiredReservationsResult,
  type TransactionalUnitOfWork,
} from '../storage/types';
import type {
  CreditLedgerFilter,
  CreditSummary,
  LedgerQueryResult,
  ReserveCreditsInput,
  ReserveCreditsResult,
  SettleReservationInput,
  SettleReservationResult,
} from './types';

export const DEFAULT_TRIAGE_RESERVATION_TTL_MS = 60_000;

function resolveMonthlySpendForPeriod(
  account: Pick<CreditAccountRecord, 'monthlyPeriod' | 'monthlySpent'>,
  now: Date,
): { currentPeriod: string; monthlySpent: number; rolledOver: boolean } {
  const currentPeriod = formatUtcMonthPeriod(now);
  const rolledOver = account.monthlyPeriod !== currentPeriod;
  return {
    currentPeriod,
    monthlySpent: rolledOver ? 0 : account.monthlySpent,
    rolledOver,
  };
}

export class CreditService {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  getEffectiveMonthlySpent(
    account: Pick<CreditAccountRecord, 'monthlyPeriod' | 'monthlySpent'>,
    now?: Date,
  ): number {
    return resolveMonthlySpendForPeriod(account, now ?? this.clock.now())
      .monthlySpent;
  }

  async sweepExpiredReservations(params?: {
    tenantId?: string;
    actorRole?: Role;
  }): Promise<SweepExpiredReservationsResult> {
    return this.storage.sweepExpiredReservations({
      now: this.clock.now(),
      tenantId: params?.tenantId,
      actorRole: params?.actorRole,
    });
  }

  async reserve(input: ReserveCreditsInput): Promise<ReserveCreditsResult> {
    return this.storage.runInTransaction((tx) => this.reserveInTx(tx, input));
  }

  async reserveInTx(
    tx: TransactionalUnitOfWork,
    input: ReserveCreditsInput,
  ): Promise<ReserveCreditsResult> {
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throw new ValidationError('Credit reservation amount must be a positive integer.', {
        amount: input.amount,
      });
    }

    const now = this.clock.now();

    // Lazily release expired reservations for this tenant first while adhering
    // to the global lock hierarchy (`credit_accounts -> credit_reservations`).
    await tx.sweepExpiredReservations({
      now,
      tenantId: input.tenantId,
      actorRole: input.actorRole,
    });

    const account = await tx.lockCreditAccount(input.tenantId);
    if (!account) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId: input.tenantId,
      });
    }

    const settings = await tx.getTenantSettings(input.tenantId);
    if (!settings) {
      throw new NotFoundError('Workspace settings not found.', {
        tenantId: input.tenantId,
      });
    }

    if (input.referenceType === 'ai_triage' && input.targetSignalId) {
      const active = await tx.findActiveTriageReservation(
        input.tenantId,
        input.targetSignalId,
        now,
      );
      if (active) {
        throw new ConflictError(
          'TRIAGE_IN_PROGRESS',
          'An AI triage request is already in progress for this signal.',
          {
            signalId: input.targetSignalId,
            reservationId: active.id,
          },
        );
      }
    }

    const { currentPeriod, monthlySpent } = resolveMonthlySpendForPeriod(
      account,
      now,
    );

    // Canonical guardrail enforcement order:
    // 1. Per-run cap (422) -> 2. Monthly cap (422) -> 3. Available balance (402)
    if (input.amount > settings.perRunCreditCap) {
      throw new UnprocessableEntityError(
        'PER_RUN_CAP_EXCEEDED',
        `Action cost (${input.amount}) exceeds workspace per-run cap (${settings.perRunCreditCap}).`,
        {
          required: input.amount,
          perRunCreditCap: settings.perRunCreditCap,
        },
      );
    }

    if (monthlySpent + input.amount > settings.monthlyCreditCap) {
      throw new UnprocessableEntityError(
        'MONTHLY_CAP_EXCEEDED',
        `Action cost (${input.amount}) would exceed workspace monthly credit cap (${settings.monthlyCreditCap}).`,
        {
          required: input.amount,
          monthlySpent,
          monthlyCreditCap: settings.monthlyCreditCap,
        },
      );
    }

    if (account.availableBalance < input.amount) {
      throw new InsufficientCreditsError(
        `Insufficient credits: required ${input.amount}, available ${account.availableBalance}.`,
        {
          required: input.amount,
          available: account.availableBalance,
        },
      );
    }

    const expiresAt =
      input.expiresAt !== undefined
        ? input.expiresAt
        : input.referenceType === 'ai_triage'
          ? new Date(now.getTime() + DEFAULT_TRIAGE_RESERVATION_TTL_MS)
          : null;

    const reservationId = createId('res');
    let reservation;
    try {
      reservation = await tx.createCreditReservation({
        id: reservationId,
        tenantId: input.tenantId,
        actionType: input.actionType,
        amount: input.amount,
        status: 'reserved',
        monthlyPeriod: currentPeriod,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        targetSignalId: input.targetSignalId ?? null,
        expiresAt,
        createdAt: now,
        settledAt: null,
      });
    } catch (error) {
      if (
        isStorageConstraintError(error) &&
        error.kind === 'unique' &&
        input.referenceType === 'ai_triage'
      ) {
        throw new ConflictError(
          'TRIAGE_IN_PROGRESS',
          'An AI triage request is already in progress for this signal.',
          { signalId: input.targetSignalId ?? null },
        );
      }
      throw error;
    }

    const nextAvailable = account.availableBalance - input.amount;
    const nextReserved = account.reservedBalance + input.amount;
    const nextMonthlySpent = monthlySpent + input.amount;

    const updatedAccount = await tx.updateCreditAccount(input.tenantId, {
      availableBalance: nextAvailable,
      reservedBalance: nextReserved,
      monthlySpent: nextMonthlySpent,
      monthlyPeriod: currentPeriod,
      updatedAt: now,
    });
    if (!updatedAccount) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId: input.tenantId,
      });
    }

    const ledgerEntry = await tx.appendCreditLedgerEntry({
      id: createId('led'),
      tenantId: input.tenantId,
      reservationId: reservation.id,
      entryType: 'reserve',
      deltaAvailable: -input.amount,
      deltaReserved: input.amount,
      availableAfter: nextAvailable,
      reservedAfter: nextReserved,
      actionType: input.actionType,
      actorRole: input.actorRole,
      reason: input.reason,
      metadata: {
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        ...(input.metadata ?? {}),
      },
      createdAt: now,
    });

    return {
      reservation,
      account: updatedAccount,
      ledgerEntry,
    };
  }

  async commitReservation(
    input: SettleReservationInput,
  ): Promise<SettleReservationResult> {
    return this.storage.runInTransaction((tx) =>
      this.commitReservationInTx(tx, input),
    );
  }

  async commitReservationInTx(
    tx: TransactionalUnitOfWork,
    input: SettleReservationInput,
  ): Promise<SettleReservationResult> {
    const now = this.clock.now();

    // Global lock hierarchy: ALWAYS lock credit_accounts before credit_reservations.
    const account = await tx.lockCreditAccount(input.tenantId);
    if (!account) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId: input.tenantId,
      });
    }

    const settled = await tx.settleCreditReservationIfReserved(
      input.tenantId,
      input.reservationId,
      'committed',
      now,
    );

    if (!settled) {
      const existing = await tx.getCreditReservation(
        input.tenantId,
        input.reservationId,
      );
      return {
        settled: false,
        reservation: existing,
        account,
        ledgerEntry: null,
      };
    }

    const { currentPeriod, monthlySpent } = resolveMonthlySpendForPeriod(
      account,
      now,
    );
    const nextAvailable = account.availableBalance;
    const nextReserved = Math.max(0, account.reservedBalance - settled.amount);

    const updatedAccount = await tx.updateCreditAccount(input.tenantId, {
      availableBalance: nextAvailable,
      reservedBalance: nextReserved,
      monthlySpent,
      monthlyPeriod: currentPeriod,
      updatedAt: now,
    });
    if (!updatedAccount) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId: input.tenantId,
      });
    }

    const ledgerEntry = await tx.appendCreditLedgerEntry({
      id: createId('led'),
      tenantId: input.tenantId,
      reservationId: settled.id,
      entryType: 'commit',
      deltaAvailable: 0,
      deltaReserved: -settled.amount,
      availableAfter: nextAvailable,
      reservedAfter: nextReserved,
      actionType: settled.actionType,
      actorRole: input.actorRole,
      reason: input.reason,
      metadata: {
        referenceType: settled.referenceType,
        referenceId: settled.referenceId,
        ...(input.metadata ?? {}),
      },
      createdAt: now,
    });

    return {
      settled: true,
      reservation: settled,
      account: updatedAccount,
      ledgerEntry,
    };
  }

  async refundReservation(
    input: SettleReservationInput,
  ): Promise<SettleReservationResult> {
    return this.storage.runInTransaction((tx) =>
      this.refundReservationInTx(tx, input),
    );
  }

  async refundReservationInTx(
    tx: TransactionalUnitOfWork,
    input: SettleReservationInput,
  ): Promise<SettleReservationResult> {
    const now = this.clock.now();

    // Global lock hierarchy: ALWAYS lock credit_accounts before credit_reservations.
    const account = await tx.lockCreditAccount(input.tenantId);
    if (!account) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId: input.tenantId,
      });
    }

    const settled = await tx.settleCreditReservationIfReserved(
      input.tenantId,
      input.reservationId,
      'refunded',
      now,
    );

    if (!settled) {
      const existing = await tx.getCreditReservation(
        input.tenantId,
        input.reservationId,
      );
      return {
        settled: false,
        reservation: existing,
        account,
        ledgerEntry: null,
      };
    }

    const { currentPeriod, monthlySpent } = resolveMonthlySpendForPeriod(
      account,
      now,
    );
    const nextAvailable = account.availableBalance + settled.amount;
    const nextReserved = Math.max(0, account.reservedBalance - settled.amount);
    const nextMonthlySpent =
      settled.monthlyPeriod === currentPeriod
        ? Math.max(0, monthlySpent - settled.amount)
        : monthlySpent;

    const updatedAccount = await tx.updateCreditAccount(input.tenantId, {
      availableBalance: nextAvailable,
      reservedBalance: nextReserved,
      monthlySpent: nextMonthlySpent,
      monthlyPeriod: currentPeriod,
      updatedAt: now,
    });
    if (!updatedAccount) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId: input.tenantId,
      });
    }

    const ledgerEntry = await tx.appendCreditLedgerEntry({
      id: createId('led'),
      tenantId: input.tenantId,
      reservationId: settled.id,
      entryType: 'refund',
      deltaAvailable: settled.amount,
      deltaReserved: -settled.amount,
      availableAfter: nextAvailable,
      reservedAfter: nextReserved,
      actionType: settled.actionType,
      actorRole: input.actorRole,
      reason: input.reason,
      metadata: {
        referenceType: settled.referenceType,
        referenceId: settled.referenceId,
        ...(input.metadata ?? {}),
      },
      createdAt: now,
    });

    return {
      settled: true,
      reservation: settled,
      account: updatedAccount,
      ledgerEntry,
    };
  }

  async getCreditSummary(tenantId: string): Promise<CreditSummary> {
    await this.sweepExpiredReservations({ tenantId });

    const [account, settings] = await Promise.all([
      this.storage.getCreditAccount(tenantId),
      this.storage.getTenantSettings(tenantId),
    ]);
    if (!account || !settings) {
      throw new NotFoundError('Workspace credit account not found.', {
        tenantId,
      });
    }

    const now = this.clock.now();
    const { currentPeriod, monthlySpent } = resolveMonthlySpendForPeriod(
      account,
      now,
    );

    return {
      tenantId,
      availableBalance: account.availableBalance,
      reservedBalance: account.reservedBalance,
      monthlySpent: account.monthlySpent,
      effectiveMonthlySpent: monthlySpent,
      monthlyPeriod: currentPeriod,
      perRunCreditCap: settings.perRunCreditCap,
      monthlyCreditCap: settings.monthlyCreditCap,
      rateLimitPerMinute: settings.rateLimitPerMinute,
      lowBalanceThresholdPct: settings.lowBalanceThresholdPct,
      allowHttpFeed: settings.allowHttpFeed,
      costTable: CREDIT_COST_TABLE,
    };
  }

  async getLedger(
    tenantId: string,
    filter: CreditLedgerFilter = {},
  ): Promise<LedgerQueryResult> {
    return this.storage.runInTransaction(async (tx) => {
      await tx.sweepExpiredReservations({
        now: this.clock.now(),
        tenantId,
      });

      const account = await tx.lockCreditAccount(tenantId);
      if (!account) {
        throw new NotFoundError('Workspace credit account not found.', {
          tenantId,
        });
      }

      const entries = await tx.listCreditLedger(tenantId, filter);
      const summary = await tx.getCreditLedgerSummary(tenantId);

      return {
        entries,
        summary,
        reconciliation: {
          availableBalance: account.availableBalance,
          reservedBalance: account.reservedBalance,
          availableMatches: summary.sumDeltaAvailable === account.availableBalance,
          reservedMatches: summary.sumDeltaReserved === account.reservedBalance,
        },
      };
    });
  }
}
