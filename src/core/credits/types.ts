import type {
  ReservationReferenceType,
  Role,
} from '../shared/domain-types';
import type { CREDIT_COST_TABLE } from '../shared/pricing';
import type {
  CreditAccountRecord,
  CreditLedgerRecord,
  CreditLedgerSummary,
  CreditReservationRecord,
  ListCreditLedgerFilter,
  SweepExpiredReservationsResult,
} from '../storage/types';

export interface ReserveCreditsInput {
  tenantId: string;
  actionType: string;
  amount: number;
  actorRole: Role;
  referenceType: ReservationReferenceType;
  referenceId: string;
  targetSignalId?: string | null;
  expiresAt?: Date | null;
  reason: string;
  metadata?: Record<string, unknown>;
}

export interface ReserveCreditsResult {
  reservation: CreditReservationRecord;
  account: CreditAccountRecord;
  ledgerEntry: CreditLedgerRecord;
}

export interface SettleReservationInput {
  tenantId: string;
  reservationId: string;
  actorRole: Role;
  reason: string;
  metadata?: Record<string, unknown>;
}

export interface SettleReservationResult {
  settled: boolean;
  reservation: CreditReservationRecord | null;
  account: CreditAccountRecord;
  ledgerEntry: CreditLedgerRecord | null;
}

export interface CreditSummary {
  tenantId: string;
  availableBalance: number;
  reservedBalance: number;
  monthlySpent: number;
  effectiveMonthlySpent: number;
  monthlyPeriod: string;
  perRunCreditCap: number;
  monthlyCreditCap: number;
  rateLimitPerMinute: number;
  lowBalanceThresholdPct: number;
  allowHttpFeed: boolean;
  costTable: typeof CREDIT_COST_TABLE;
}

export interface LedgerReconciliation {
  availableBalance: number;
  reservedBalance: number;
  availableMatches: boolean;
  reservedMatches: boolean;
}

export interface LedgerQueryResult {
  entries: CreditLedgerRecord[];
  summary: CreditLedgerSummary;
  reconciliation: LedgerReconciliation;
}

export type CreditLedgerFilter = ListCreditLedgerFilter;
export type ExpiredReservationSweepResult = SweepExpiredReservationsResult;
