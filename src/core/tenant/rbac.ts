import type { Role } from '../shared/domain-types';
import { ForbiddenError } from '../shared/errors';
import {
  PERMISSION_ACTIONS,
  type PermissionAction,
  type RbacMatrixRow,
} from './types';

interface PermissionRule {
  label: string;
  requiredRole: Role;
  allowed: readonly Role[];
}

const PERMISSION_RULES: Record<PermissionAction, PermissionRule> = {
  'session:read': {
    label: 'Read Active Session',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'session:switch': {
    label: 'Switch Workspace & Demo Role',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'session:reset:memory': {
    label: 'Reset Demo Session (Memory Mode)',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'session:reset:postgres': {
    label: 'Reset Workspace Data (PostgreSQL Mode)',
    requiredRole: 'Owner',
    allowed: ['Owner'],
  },
  'overview:read': {
    label: 'View Overview Analytics',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'monitors:read': {
    label: 'View Monitors',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'monitors:create': {
    label: 'Create Monitor',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'monitors:update': {
    label: 'Update Monitor',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'monitors:run': {
    label: 'Trigger Monitor Run',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'jobs:read': {
    label: 'View Job Queue',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'jobs:process': {
    label: 'Trigger Queue Processing Tick',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'jobs:retry': {
    label: 'Retry Failed / Dead-Letter Job',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'jobs:cancel': {
    label: 'Cancel Queued Job',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'competitors:read': {
    label: 'View Competitor Radar',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'signals:read': {
    label: 'View Buying Signals',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'signals:triage': {
    label: 'Run Streaming AI Lead Triage',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'signals:approve_reply': {
    label: 'Approve & Copy HITL Reply Draft',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'signals:promote': {
    label: 'Promote Signal to CRM Lead',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'leads:read': {
    label: 'View CRM Pipeline',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'leads:create': {
    label: 'Create Manual CRM Lead',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'leads:update': {
    label: 'Update CRM Lead Stage & Notes',
    requiredRole: 'Analyst',
    allowed: ['Owner', 'Analyst'],
  },
  'leads:export': {
    label: 'Export CRM Leads (CSV / JSON)',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'workspace:credits:read': {
    label: 'View Workspace Credit Summary',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'workspace:ledger:read': {
    label: 'View Credit Audit Ledger',
    requiredRole: 'Viewer',
    allowed: ['Owner', 'Analyst', 'Viewer'],
  },
  'workspace:settings:update': {
    label: 'Update Credit Caps & Rate Limits',
    requiredRole: 'Owner',
    allowed: ['Owner'],
  },
  'workspace:http_feed:toggle': {
    label: 'Toggle Live HTTP Feed Connector',
    requiredRole: 'Owner',
    allowed: ['Owner'],
  },
};

export const ROLE_PERMISSIONS: Readonly<
  Record<Role, ReadonlySet<PermissionAction>>
> = {
  Owner: new Set(
    PERMISSION_ACTIONS.filter((action) =>
      PERMISSION_RULES[action].allowed.includes('Owner'),
    ),
  ),
  Analyst: new Set(
    PERMISSION_ACTIONS.filter((action) =>
      PERMISSION_RULES[action].allowed.includes('Analyst'),
    ),
  ),
  Viewer: new Set(
    PERMISSION_ACTIONS.filter((action) =>
      PERMISSION_RULES[action].allowed.includes('Viewer'),
    ),
  ),
};

export const RBAC_MATRIX: readonly RbacMatrixRow[] = PERMISSION_ACTIONS.map(
  (action) => {
    const rule = PERMISSION_RULES[action];
    return {
      action,
      label: rule.label,
      requiredRole: rule.requiredRole,
      allowedRoles: {
        Owner: rule.allowed.includes('Owner'),
        Analyst: rule.allowed.includes('Analyst'),
        Viewer: rule.allowed.includes('Viewer'),
      },
    };
  },
);

export function hasPermission(role: Role, action: PermissionAction): boolean {
  return ROLE_PERMISSIONS[role].has(action);
}

export function getRequiredRole(action: PermissionAction): Role {
  return PERMISSION_RULES[action].requiredRole;
}

export function getPermissionsForRole(role: Role): PermissionAction[] {
  return Array.from(ROLE_PERMISSIONS[role]);
}

export function assertPermission(role: Role, action: PermissionAction): void {
  if (!hasPermission(role, action)) {
    const requiredRole = getRequiredRole(action);
    throw new ForbiddenError(
      `Role '${role}' is not permitted to perform '${action}'. Required role: ${requiredRole}.`,
      {
        action,
        requiredRole,
        currentRole: role,
      },
    );
  }
}
