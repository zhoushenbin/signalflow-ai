'use client';

import * as React from 'react';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTheme } from 'next-themes';
import {
  Activity,
  AlertTriangle,
  Crosshair,
  Eye,
  KanbanSquare,
  KeyRound,
  LayoutDashboard,
  Menu,
  Moon,
  Radar,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react';
import { ROLES, type Role } from '@/core/shared/domain-types';
import { useByok } from '@/lib/client/byok-context';
import { cn, formatNumber } from '@/lib/client/formatters';
import { useSession } from '@/lib/client/session-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface NavItem {
  key: string;
  href: string;
  label: string;
  mobileLabel: string;
  subtitle: string;
  icon: ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  {
    key: 'overview',
    href: '/',
    label: 'Overview',
    mobileLabel: 'Home',
    subtitle: 'Executive buying-signal telemetry, queue health & credit runway.',
    icon: LayoutDashboard,
  },
  {
    key: 'monitors',
    href: '/monitors',
    label: 'Monitors & Jobs',
    mobileLabel: 'Monitors',
    subtitle: 'Signal watchers, weighted run costs & transactional job queue.',
    icon: Radar,
  },
  {
    key: 'competitors',
    href: '/competitors',
    label: 'Competitor Radar',
    mobileLabel: 'Radar',
    subtitle: 'Mention velocity, switching-intent spikes & pain-point clusters.',
    icon: Crosshair,
  },
  {
    key: 'triage',
    href: '/triage',
    label: 'AI Lead Triage',
    mobileLabel: 'Triage',
    subtitle: 'Streaming intent scoring & human-in-the-loop reply review.',
    icon: Sparkles,
  },
  {
    key: 'pipeline',
    href: '/pipeline',
    label: 'CRM Pipeline',
    mobileLabel: 'Pipeline',
    subtitle: 'Stage progression, approval snapshots & safe CSV/JSON export.',
    icon: KanbanSquare,
  },
  {
    key: 'workspace',
    href: '/workspace',
    label: 'Credits & Workspace',
    mobileLabel: 'Admin',
    subtitle: 'Hard caps, append-only ledger, RBAC matrix & memory-only BYOK.',
    icon: ShieldCheck,
  },
];

function isRouteActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

function roleBadgeVariant(role: Role): 'accent' | 'info' | 'warning' {
  if (role === 'Owner') return 'accent';
  if (role === 'Analyst') return 'info';
  return 'warning';
}

export function SessionBootstrapError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      data-testid="session-bootstrap-error"
      role="alert"
      className="mx-auto my-12 max-w-lg rounded-xl border border-danger/30 bg-surface p-6 text-center shadow-[var(--shadow-card)]"
    >
      <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-danger-soft text-danger-ink">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <h2 className="text-base font-semibold text-primary">
        Unable to load workspace session
      </h2>
      <p className="mt-1.5 text-xs text-secondary leading-relaxed">
        {message}
      </p>
      <div className="mt-5">
        <Button
          data-testid="session-retry-btn"
          variant="primary"
          size="sm"
          onClick={onRetry}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Retry Connection
        </Button>
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const {
    session,
    loading,
    mutating,
    error,
    isViewer,
    refreshSession,
    switchTenant,
    switchRole,
    resetDemo,
  } = useSession();
  const { isConfigured: isByokActive } = useByok();

  const [mounted, setMounted] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const activeNav =
    NAV_ITEMS.find((item) => isRouteActive(pathname, item.href)) ?? NAV_ITEMS[0]!;

  const isDark = mounted && resolvedTheme === 'dark';

  const handleToggleTheme = () => {
    setTheme(isDark ? 'light' : 'dark');
  };

  const handleTenantChange = async (tenantId: string) => {
    try {
      await switchTenant(tenantId);
      const target = session?.tenants.find((t) => t.id === tenantId);
      setNotice(`Switched workspace to ${target?.name ?? tenantId}.`);
    } catch {
      setNotice('Unable to switch workspace.');
    }
  };

  const handleRoleChange = async (role: string) => {
    if (!ROLES.includes(role as Role)) return;
    try {
      await switchRole(role as Role);
      setNotice(`Active role changed to ${role}.`);
    } catch {
      setNotice('Unable to switch role.');
    }
  };

  const handleResetDemo = async () => {
    try {
      await resetDemo();
      setMobileMenuOpen(false);
      setNotice('Demo session restored to CloudPulse baseline.');
    } catch {
      setNotice('Demo reset is unavailable in this mode.');
    }
  };

  const availableCredits = session?.creditAccount.availableBalance ?? 0;
  const monthlySpent = session?.creditAccount.effectiveMonthlySpent ?? 0;
  const monthlyCap = Math.max(1, session?.settings.monthlyCreditCap ?? 500);
  const monthlyPct = Math.min(100, Math.round((monthlySpent / monthlyCap) * 100));

  return (
    <div className="flex min-h-screen w-full overflow-x-clip bg-canvas text-primary">
      {/* Desktop Sidebar */}
      <aside
        data-testid="sidebar-nav"
        className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 border-r border-subtle bg-surface"
      >
        {/* Brand */}
        <div className="flex h-14 items-center justify-between gap-2 px-4 border-b border-subtle">
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-white shadow-xs">
              <Activity className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight text-primary leading-none">
                SignalFlow AI
              </p>
              <p className="mt-1 text-[10px] font-medium uppercase tracking-wider text-secondary leading-none">
                {session?.driver === 'postgres' ? 'Self-Hosted PG' : 'Live Demo'}
              </p>
            </div>
          </Link>
        </div>

        {/* Workspace Switcher */}
        <div className="px-3 pt-4 pb-2">
          <label className="mb-1.5 block px-1 text-[10px] font-semibold uppercase tracking-wider text-secondary">
            Workspace
          </label>
          <Select
            value={session?.activeTenantId ?? ''}
            onValueChange={handleTenantChange}
            disabled={loading || mutating || !session}
          >
            <SelectTrigger
              data-testid="tenant-switcher"
              aria-label="Select active workspace"
              className="w-full bg-elevated/50 font-medium"
            >
              <SelectValue placeholder="Loading workspace…" />
            </SelectTrigger>
            <SelectContent>
              {(session?.tenants ?? []).map((tenant) => (
                <SelectItem key={tenant.id} value={tenant.id}>
                  {tenant.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {session?.tenant?.domain ? (
            <p className="mt-1.5 truncate px-1 text-[11px] text-secondary font-mono">
              {session.tenant.domain}
            </p>
          ) : null}
        </div>

        {/* Primary Nav */}
        <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-3 space-y-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isRouteActive(pathname, item.href);
            return (
              <Link
                key={item.key}
                href={item.href}
                data-testid={`nav-link-${item.key}`}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
                  active
                    ? 'bg-accent-soft text-accent-ink'
                    : 'text-secondary hover:bg-elevated hover:text-primary',
                )}
              >
                <Icon
                  className={cn(
                    'h-4 w-4 shrink-0',
                    active ? 'text-accent-ink' : 'text-secondary',
                  )}
                />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Bottom Utility Panel */}
        <div className="border-t border-subtle p-3 space-y-3 bg-canvas/40">
          {/* Credit Mini-Meter */}
          <Link
            href="/workspace"
            className="block rounded-lg border border-subtle bg-surface p-2.5 hover:bg-elevated/50 transition-colors"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-secondary">Available Credits</span>
              <span className="font-mono font-semibold text-primary tabular-nums">
                {session ? formatNumber(availableCredits) : '—'}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
              <div
                className={cn(
                  'h-full rounded-full transition-all',
                  monthlyPct >= 85
                    ? 'bg-danger'
                    : monthlyPct >= 65
                      ? 'bg-warning'
                      : 'bg-accent',
                )}
                style={{ width: `${monthlyPct}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between text-[10px] text-secondary tabular-nums font-mono">
              <span>{monthlySpent} spent</span>
              <span>Cap {monthlyCap}</span>
            </div>
          </Link>

          {/* Role Switcher */}
          <div>
            <div className="mb-1 flex items-center justify-between px-0.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-secondary">
                RBAC Role
              </span>
              {session ? (
                <Badge variant={roleBadgeVariant(session.activeRole)}>
                  {session.activeRole}
                </Badge>
              ) : null}
            </div>
            <Select
              value={session?.activeRole ?? 'Owner'}
              onValueChange={handleRoleChange}
              disabled={loading || mutating || !session}
            >
              <SelectTrigger
                data-testid="role-switcher"
                aria-label="Select RBAC role"
                size="sm"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((role) => (
                  <SelectItem key={role} value={role}>
                    {role}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* BYOK Status */}
          <Link
            href="/workspace"
            data-testid="byok-status-badge"
            className="flex items-center justify-between rounded-md border border-subtle bg-surface px-2.5 py-1.5 text-[11px] hover:bg-elevated/60 transition-colors"
          >
            <span className="flex items-center gap-1.5 font-medium text-secondary">
              <KeyRound className="h-3.5 w-3.5" />
              AI Engine
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 font-medium',
                isByokActive ? 'text-success' : 'text-secondary',
              )}
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  isByokActive ? 'bg-success' : 'bg-secondary/60',
                )}
              />
              {isByokActive ? 'BYOK Active' : 'Zero-Key'}
            </span>
          </Link>

          {/* Theme & Reset Demo */}
          <div className="grid grid-cols-2 gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  data-testid="theme-toggle"
                  variant="outline"
                  size="sm"
                  onClick={handleToggleTheme}
                  aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
                  className="w-full"
                >
                  {isDark ? (
                    <>
                      <Sun className="h-3.5 w-3.5" />
                      Light
                    </>
                  ) : (
                    <>
                      <Moon className="h-3.5 w-3.5" />
                      Dark
                    </>
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>Toggle Light / Dark theme</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  data-testid="reset-demo-btn"
                  variant="outline"
                  size="sm"
                  onClick={handleResetDemo}
                  disabled={mutating || !session}
                  className="w-full"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </Button>
              </TooltipTrigger>
              <TooltipContent>Restore baseline seeded demo state</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:pl-64">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-subtle bg-surface/95 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="lg:hidden">
              <Button
                variant="outline"
                size="icon"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open workspace controls"
              >
                <Menu className="h-4 w-4" />
              </Button>
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-sm sm:text-base font-semibold tracking-tight text-primary leading-tight">
                {activeNav.label}
              </h1>
              <p className="hidden sm:block truncate text-[11px] text-secondary leading-tight mt-0.5">
                {activeNav.subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {session ? (
              <>
                <div className="hidden sm:flex items-center gap-2">
                  <Badge variant="neutral" className="font-normal">
                    {session.tenant.name}
                  </Badge>
                  <Badge variant={roleBadgeVariant(session.activeRole)}>
                    {session.activeRole}
                  </Badge>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border border-subtle bg-elevated px-2.5 py-0.5 text-[11px] font-mono font-semibold text-primary tabular-nums">
                  {formatNumber(availableCredits)} cr
                </span>
              </>
            ) : null}

            <div className="lg:hidden">
              <Button
                data-testid="mobile-theme-toggle"
                variant="outline"
                size="icon"
                onClick={handleToggleTheme}
                aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
            </div>
          </div>
        </header>

        {/* Viewer Read-Only Banner */}
        {isViewer ? (
          <div
            data-testid="role-readonly-banner"
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning-soft px-4 py-2 text-xs text-warning-ink sm:px-6 lg:px-8"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Eye className="h-3.5 w-3.5 shrink-0" />
              <span className="font-medium">
                Read-only Viewer mode active — mutating actions are disabled in the UI and rejected with HTTP 403 on the server.
              </span>
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => handleRoleChange('Owner')}
              className="border-warning/40 bg-surface text-primary"
            >
              Switch to Owner
            </Button>
          </div>
        ) : null}

        {/* Transient Action Notice */}
        {notice ? (
          <div
            role="status"
            aria-live="polite"
            className="fixed right-4 top-16 z-40 rounded-lg border border-subtle bg-surface px-3.5 py-2 text-xs font-medium text-primary shadow-[var(--shadow-elevated)]"
          >
            {notice}
          </div>
        ) : null}

        {/* Route Content */}
        <main className="w-full min-w-0 flex-1 overflow-x-clip px-4 py-5 pb-24 sm:px-6 lg:px-8 lg:pb-8">
          <div className="mx-auto w-full max-w-[1440px] min-w-0">
            {!loading && !session && error ? (
              <SessionBootstrapError
                message={error}
                onRetry={() => void refreshSession()}
              />
            ) : (
              children
            )}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      <nav
        data-testid="mobile-bottom-nav"
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-6 border-t border-subtle bg-surface/95 backdrop-blur-sm pb-safe lg:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isRouteActive(pathname, item.href);
          return (
            <Link
              key={item.key}
              href={item.href}
              data-testid={`mobile-nav-link-${item.key}`}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex min-h-[48px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10px] font-medium transition-colors',
                active ? 'text-accent' : 'text-secondary hover:text-primary',
              )}
            >
              <Icon className={cn('h-4 w-4 shrink-0', active && 'text-accent')} />
              <span className="truncate max-w-full">{item.mobileLabel}</span>
            </Link>
          );
        })}
      </nav>

      {/* Mobile Workspace / Role Drawer Dialog */}
      <Dialog open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Workspace Controls</DialogTitle>
            <DialogDescription>
              Switch multi-tenant workspace, RBAC role, or reset demo state.
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-secondary">
                Active Workspace
              </label>
              <Select
                value={session?.activeTenantId ?? ''}
                onValueChange={async (v) => {
                  await handleTenantChange(v);
                  setMobileMenuOpen(false);
                }}
                disabled={loading || mutating || !session}
              >
                <SelectTrigger data-testid="mobile-tenant-switcher">
                  <SelectValue placeholder="Loading workspace…" />
                </SelectTrigger>
                <SelectContent>
                  {(session?.tenants ?? []).map((tenant) => (
                    <SelectItem key={tenant.id} value={tenant.id}>
                      {tenant.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-secondary">
                RBAC Role
              </label>
              <Select
                value={session?.activeRole ?? 'Owner'}
                onValueChange={async (v) => {
                  await handleRoleChange(v);
                  setMobileMenuOpen(false);
                }}
                disabled={loading || mutating || !session}
              >
                <SelectTrigger data-testid="mobile-role-switcher">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((role) => (
                    <SelectItem key={role} value={role}>
                      {role}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-subtle bg-elevated/50 px-3 py-2 text-xs">
              <span className="text-secondary font-medium">AI Engine Mode</span>
              <Badge variant={isByokActive ? 'success' : 'default'}>
                {isByokActive ? 'BYOK Active' : 'Zero-Key'}
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <Button variant="outline" onClick={handleToggleTheme}>
                {isDark ? (
                  <>
                    <Sun className="h-3.5 w-3.5" />
                    Light Mode
                  </>
                ) : (
                  <>
                    <Moon className="h-3.5 w-3.5" />
                    Dark Mode
                  </>
                )}
              </Button>
              <Button
                data-testid="mobile-reset-demo-btn"
                variant="danger"
                onClick={handleResetDemo}
                disabled={mutating || !session}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Demo
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
