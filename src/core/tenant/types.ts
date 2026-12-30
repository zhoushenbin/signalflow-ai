import type { Role } from '../shared/domain-types';
import type {
  CreditAccountRecord,
  TenantRecord,
  TenantSettingsRecord,
} from '../storage/types';

export const PERMISSION_ACTIONS = [
  'session:read',
  'session:switch',
  'session:reset:memory',
  'session:reset:postgres',
  'overview:read',
  'monitors:read',
  'monitors:create',
  'monitors:update',
  'monitors:run',
  'jobs:read',
  'jobs:process',
  'jobs:retry',
  'jobs:cancel',
  'competitors:read',
  'signals:read',
  'signals:triage',
  'signals:approve_reply',
  'signals:promote',
  'leads:read',
  'leads:create',
  'leads:update',
  'leads:export',
  'workspace:credits:read',
  'workspace:ledger:read',
  'workspace:settings:update',
  'workspace:http_feed:toggle',
] as const;

export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export interface RbacMatrixRow {
  action: PermissionAction;
  label: string;
  requiredRole: Role;
  allowedRoles: Record<Role, boolean>;
}

export interface UpdateWorkspaceSettingsInput {
  perRunCreditCap?: number;
  monthlyCreditCap?: number;
  rateLimitPerMinute?: number;
  lowBalanceThresholdPct?: number;
  allowHttpFeed?: boolean;
}

export interface WorkspaceDetail {
  tenant: TenantRecord;
  settings: TenantSettingsRecord;
  creditAccount: CreditAccountRecord;
  effectiveMonthlySpent: number;
}
