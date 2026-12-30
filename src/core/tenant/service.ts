import { formatUtcMonthPeriod, SystemClock, type Clock } from '../shared/clock';
import type { Role } from '../shared/domain-types';
import { NotFoundError, ValidationError } from '../shared/errors';
import { createId } from '../shared/ids';
import type {
  CreditAccountRecord,
  StorageAdapter,
  TenantRecord,
  TenantSettingsRecord,
} from '../storage/types';
import { assertPermission } from './rbac';
import type { UpdateWorkspaceSettingsInput, WorkspaceDetail } from './types';

export const MAX_PER_RUN_CREDIT_CAP = 1_000_000;
export const MAX_MONTHLY_CREDIT_CAP = 10_000_000;
export const MAX_RATE_LIMIT_PER_MINUTE = 1_000;

export function computeEffectiveMonthlySpent(
  account: Pick<CreditAccountRecord, 'monthlySpent' | 'monthlyPeriod'>,
  now: Date,
): number {
  return account.monthlyPeriod === formatUtcMonthPeriod(now)
    ? account.monthlySpent
    : 0;
}

function assertPositiveIntInRange(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new ValidationError(
      `${field} must be an integer between ${min} and ${max}.`,
      { field, min, max },
    );
  }
  return value;
}

export class TenantService {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  async listWorkspaces(): Promise<TenantRecord[]> {
    return this.storage.listTenants();
  }

  async getWorkspace(tenantId: string): Promise<TenantRecord> {
    const tenant = await this.storage.getTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundError('Workspace not found.', { tenantId });
    }
    return tenant;
  }

  async getSettings(tenantId: string): Promise<TenantSettingsRecord> {
    const settings = await this.storage.getTenantSettings(tenantId);
    if (!settings) {
      throw new NotFoundError('Workspace settings not found.', { tenantId });
    }
    return settings;
  }

  async getWorkspaceDetail(tenantId: string): Promise<WorkspaceDetail> {
    await this.storage.sweepExpiredReservations({
      now: this.clock.now(),
      tenantId,
    });

    const [tenant, settings, creditAccount] = await Promise.all([
      this.storage.getTenantById(tenantId),
      this.storage.getTenantSettings(tenantId),
      this.storage.getCreditAccount(tenantId),
    ]);
    if (!tenant || !settings || !creditAccount) {
      throw new NotFoundError('Workspace not found.', { tenantId });
    }
    return {
      tenant,
      settings,
      creditAccount,
      effectiveMonthlySpent: computeEffectiveMonthlySpent(
        creditAccount,
        this.clock.now(),
      ),
    };
  }

  async updateSettings(
    tenantId: string,
    actorRole: Role,
    input: UpdateWorkspaceSettingsInput,
  ): Promise<TenantSettingsRecord> {
    assertPermission(actorRole, 'workspace:settings:update');
    if (input.allowHttpFeed !== undefined) {
      assertPermission(actorRole, 'workspace:http_feed:toggle');
    }

    const sanitized: UpdateWorkspaceSettingsInput = {};
    if (input.perRunCreditCap !== undefined) {
      sanitized.perRunCreditCap = assertPositiveIntInRange(
        input.perRunCreditCap,
        'perRunCreditCap',
        1,
        MAX_PER_RUN_CREDIT_CAP,
      );
    }
    if (input.monthlyCreditCap !== undefined) {
      sanitized.monthlyCreditCap = assertPositiveIntInRange(
        input.monthlyCreditCap,
        'monthlyCreditCap',
        1,
        MAX_MONTHLY_CREDIT_CAP,
      );
    }
    if (input.rateLimitPerMinute !== undefined) {
      sanitized.rateLimitPerMinute = assertPositiveIntInRange(
        input.rateLimitPerMinute,
        'rateLimitPerMinute',
        1,
        MAX_RATE_LIMIT_PER_MINUTE,
      );
    }
    if (input.lowBalanceThresholdPct !== undefined) {
      sanitized.lowBalanceThresholdPct = assertPositiveIntInRange(
        input.lowBalanceThresholdPct,
        'lowBalanceThresholdPct',
        1,
        90,
      );
    }
    if (input.allowHttpFeed !== undefined) {
      if (typeof input.allowHttpFeed !== 'boolean') {
        throw new ValidationError('allowHttpFeed must be a boolean.', {
          field: 'allowHttpFeed',
        });
      }
      sanitized.allowHttpFeed = input.allowHttpFeed;
    }

    if (Object.keys(sanitized).length === 0) {
      throw new ValidationError(
        'At least one workspace setting field must be provided.',
      );
    }

    return this.storage.runInTransaction(async (tx) => {
      const existing = await tx.lockTenantSettings(tenantId);
      if (!existing) {
        throw new NotFoundError('Workspace settings not found.', { tenantId });
      }

      const nextPerRunCap =
        sanitized.perRunCreditCap ?? existing.perRunCreditCap;
      const nextMonthlyCap =
        sanitized.monthlyCreditCap ?? existing.monthlyCreditCap;

      if (nextPerRunCap > nextMonthlyCap) {
        throw new ValidationError(
          'monthlyCreditCap must be greater than or equal to perRunCreditCap.',
          {
            perRunCreditCap: nextPerRunCap,
            monthlyCreditCap: nextMonthlyCap,
          },
        );
      }

      const now = this.clock.now();
      const updated = await tx.updateTenantSettings(tenantId, {
        ...sanitized,
        updatedByRole: actorRole,
        updatedAt: now,
      });
      if (!updated) {
        throw new NotFoundError('Workspace settings not found.', { tenantId });
      }

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'tenant_settings',
        entityId: tenantId,
        action: 'settings_updated',
        fromState: null,
        toState: null,
        metadata: {
          before: {
            perRunCreditCap: existing.perRunCreditCap,
            monthlyCreditCap: existing.monthlyCreditCap,
            rateLimitPerMinute: existing.rateLimitPerMinute,
            lowBalanceThresholdPct: existing.lowBalanceThresholdPct,
            allowHttpFeed: existing.allowHttpFeed,
          },
          after: {
            perRunCreditCap: updated.perRunCreditCap,
            monthlyCreditCap: updated.monthlyCreditCap,
            rateLimitPerMinute: updated.rateLimitPerMinute,
            lowBalanceThresholdPct: updated.lowBalanceThresholdPct,
            allowHttpFeed: updated.allowHttpFeed,
          },
        },
        createdAt: now,
      });

      return updated;
    });
  }
}
