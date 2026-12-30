'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Coins,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  LEDGER_ENTRY_TYPES,
  ROLES,
  type LedgerEntryType,
  type Role,
} from '@/core/shared/domain-types';
import {
  ApiError,
  apiFetch,
  type CreditSummaryResponseDto,
  type TenantSettingsDto,
} from '@/lib/client/api-client';
import { useByok } from '@/lib/client/byok-context';
import {
  cn,
  formatCreditActionLabel,
  formatDateTime,
  formatLedgerEntryTypeLabel,
  formatNumber,
  shortenId,
} from '@/lib/client/formatters';
import { useSession } from '@/lib/client/session-context';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface CreditLedgerEntryDto {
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
  createdAt: string;
}

interface CreditLedgerResponseDto {
  entries: CreditLedgerEntryDto[];
  summary: {
    totalEntries: number;
    sumDeltaAvailable: number;
    sumDeltaReserved: number;
    totalGranted: number;
    totalCommitted: number;
    totalRefunded: number;
  };
  reconciliation: {
    availableBalance: number;
    reservedBalance: number;
    availableMatches: boolean;
    reservedMatches: boolean;
  };
}

type LedgerFilter = 'all' | LedgerEntryType;

const LEDGER_FILTER_OPTIONS: LedgerFilter[] = ['all', ...LEDGER_ENTRY_TYPES];

const AI_ACTION_KEYS = new Set(['ai_triage', 'ai_draft_reply']);

function ledgerBadgeVariant(entryType: LedgerEntryType): BadgeVariant {
  switch (entryType) {
    case 'grant':
      return 'success';
    case 'reserve':
      return 'info';
    case 'commit':
      return 'accent';
    case 'refund':
      return 'warning';
    case 'adjustment':
    default:
      return 'default';
  }
}

function formatSignedDelta(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

export function WorkspaceView() {
  const {
    session,
    isReady,
    isOwner,
    mutating: sessionMutating,
    refreshSession,
    resetDemo,
    sessionVersion,
  } = useSession();
  const {
    config: byokConfig,
    isConfigured: isByokActive,
    saveConfig: saveByokConfig,
    clearConfig: clearByokConfig,
  } = useByok();

  const [credits, setCredits] = useState<CreditSummaryResponseDto | null>(null);
  const [ledger, setLedger] = useState<CreditLedgerResponseDto | null>(null);
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all');
  const [loadingCredits, setLoadingCredits] = useState(true);
  const [loadingLedger, setLoadingLedger] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creditsError, setCreditsError] = useState<string | null>(null);
  const [ledgerError, setLedgerError] = useState<string | null>(null);

  // Owner-only guardrail form state
  const [monthlyCapInput, setMonthlyCapInput] = useState('');
  const [perRunCapInput, setPerRunCapInput] = useState('');
  const [rateLimitInput, setRateLimitInput] = useState('');
  const [allowHttpFeedInput, setAllowHttpFeedInput] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Tab-memory-only BYOK form state
  const [byokKeyInput, setByokKeyInput] = useState('');
  const [byokBaseUrlInput, setByokBaseUrlInput] = useState('');
  const [byokModelInput, setByokModelInput] = useState('gpt-4o-mini');
  const [byokMessage, setByokMessage] = useState<string | null>(null);
  const [byokError, setByokError] = useState<string | null>(null);

  // Demo reset state
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  const sessionVersionRef = useRef(sessionVersion);
  const creditsControllerRef = useRef<AbortController | null>(null);
  const ledgerControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    sessionVersionRef.current = sessionVersion;
  }, [sessionVersion]);

  // Keep BYOK form inputs synced with React-memory-only ByokContext
  useEffect(() => {
    setByokKeyInput(byokConfig.apiKey);
    setByokBaseUrlInput(byokConfig.baseUrl);
    setByokModelInput(byokConfig.model || 'gpt-4o-mini');
  }, [byokConfig.apiKey, byokConfig.baseUrl, byokConfig.model]);

  const loadCredits = useCallback(async () => {
    creditsControllerRef.current?.abort();
    const controller = new AbortController();
    creditsControllerRef.current = controller;
    const capturedVersion = sessionVersionRef.current;

    try {
      const res = await apiFetch<CreditSummaryResponseDto>(
        '/api/workspace/credits',
        { signal: controller.signal },
      );
      if (
        controller.signal.aborted ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setCredits(res);
      setMonthlyCapInput(String(res.monthlyCreditCap));
      setPerRunCapInput(String(res.perRunCreditCap));
      setRateLimitInput(String(res.rateLimitPerMinute));
      setAllowHttpFeedInput(res.allowHttpFeed);
      setCreditsError(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setCreditsError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load workspace credit summary.',
      );
    } finally {
      if (
        !controller.signal.aborted &&
        capturedVersion === sessionVersionRef.current
      ) {
        setLoadingCredits(false);
      }
    }
  }, []);

  const loadLedger = useCallback(async (filter: LedgerFilter) => {
    ledgerControllerRef.current?.abort();
    const controller = new AbortController();
    ledgerControllerRef.current = controller;
    const capturedVersion = sessionVersionRef.current;

    const params = new URLSearchParams();
    params.set('limit', '100');
    if (filter !== 'all') {
      params.set('entryType', filter);
    }

    try {
      const res = await apiFetch<CreditLedgerResponseDto>(
        `/api/workspace/ledger?${params.toString()}`,
        { signal: controller.signal },
      );
      if (
        controller.signal.aborted ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setLedger(res);
      setLedgerError(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setLedgerError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load credit ledger.',
      );
    } finally {
      if (
        !controller.signal.aborted &&
        capturedVersion === sessionVersionRef.current
      ) {
        setLoadingLedger(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!isReady) return;
    setCreditsError(null);
    setSettingsMessage(null);
    setSettingsError(null);
    void loadCredits();
    return () => {
      creditsControllerRef.current?.abort();
    };
  }, [isReady, loadCredits, sessionVersion]);

  useEffect(() => {
    if (!isReady) return;
    setLedgerError(null);
    setLoadingLedger(true);
    void loadLedger(ledgerFilter);
    return () => {
      ledgerControllerRef.current?.abort();
    };
  }, [isReady, ledgerFilter, loadLedger, sessionVersion]);

  const handleRefreshAll = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([loadCredits(), loadLedger(ledgerFilter)]);
    setRefreshing(false);
  }, [loadCredits, loadLedger, ledgerFilter]);

  const handleSaveSettings = useCallback(async () => {
    if (!isOwner) return;

    const monthlyCreditCap = Number(monthlyCapInput);
    const perRunCreditCap = Number(perRunCapInput);
    const rateLimitPerMinute = Number(rateLimitInput);

    if (
      !Number.isInteger(monthlyCreditCap) ||
      monthlyCreditCap < 1 ||
      monthlyCreditCap > 10_000_000
    ) {
      setSettingsError('Monthly credit cap must be an integer between 1 and 10,000,000.');
      return;
    }
    if (
      !Number.isInteger(perRunCreditCap) ||
      perRunCreditCap < 1 ||
      perRunCreditCap > 1_000_000
    ) {
      setSettingsError('Per-run credit cap must be an integer between 1 and 1,000,000.');
      return;
    }
    if (perRunCreditCap > monthlyCreditCap) {
      setSettingsError('Per-run credit cap cannot exceed monthly credit cap.');
      return;
    }
    if (
      !Number.isInteger(rateLimitPerMinute) ||
      rateLimitPerMinute < 1 ||
      rateLimitPerMinute > 1_000
    ) {
      setSettingsError('Rate limit must be an integer between 1 and 1,000 per minute.');
      return;
    }

    const capturedVersion = sessionVersionRef.current;
    setSavingSettings(true);
    setSettingsError(null);
    setSettingsMessage(null);

    try {
      const res = await apiFetch<{ settings: TenantSettingsDto }>(
        '/api/workspace/settings',
        {
          method: 'PATCH',
          body: JSON.stringify({
            monthlyCreditCap,
            perRunCreditCap,
            rateLimitPerMinute,
            allowHttpFeed: allowHttpFeedInput,
          }),
        },
      );
      if (capturedVersion !== sessionVersionRef.current) return;
      setMonthlyCapInput(String(res.settings.monthlyCreditCap));
      setPerRunCapInput(String(res.settings.perRunCreditCap));
      setRateLimitInput(String(res.settings.rateLimitPerMinute));
      setAllowHttpFeedInput(res.settings.allowHttpFeed);
      setSettingsMessage('Workspace guardrails saved and audited.');
      await Promise.all([loadCredits(), refreshSession()]);
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setSettingsError(
        err instanceof ApiError
          ? err.message
          : 'Unable to save workspace guardrails.',
      );
    } finally {
      if (capturedVersion === sessionVersionRef.current) {
        setSavingSettings(false);
      }
    }
  }, [
    isOwner,
    monthlyCapInput,
    perRunCapInput,
    rateLimitInput,
    allowHttpFeedInput,
    loadCredits,
    refreshSession,
  ]);

  const handleSaveByok = useCallback(() => {
    setByokError(null);
    setByokMessage(null);
    const trimmedKey = byokKeyInput.trim();
    const trimmedUrl = byokBaseUrlInput.trim();
    const trimmedModel = byokModelInput.trim() || 'gpt-4o-mini';

    if (trimmedKey.length === 0) {
      setByokError('Enter an API key to enable BYOK mode in this tab.');
      return;
    }
    if (trimmedUrl.length > 0 && !trimmedUrl.startsWith('https://')) {
      setByokError('Custom BYOK base URL must use https:// (SSRF-enforced server-side).');
      return;
    }

    saveByokConfig({
      apiKey: trimmedKey,
      baseUrl: trimmedUrl,
      model: trimmedModel,
      enabled: true,
    });
    setByokMessage('Saved in browser tab memory only. Reloading the tab clears it immediately.');
  }, [byokKeyInput, byokBaseUrlInput, byokModelInput, saveByokConfig]);

  const handleClearByok = useCallback(() => {
    clearByokConfig();
    setByokKeyInput('');
    setByokBaseUrlInput('');
    setByokModelInput('gpt-4o-mini');
    setByokError(null);
    setByokMessage('Cleared from tab memory. Switched back to Zero-Key Deterministic mode.');
  }, [clearByokConfig]);

  const handleResetDemo = useCallback(async () => {
    setResetError(null);
    setResetMessage(null);
    try {
      await resetDemo();
      setResetMessage('Demo workspace restored to baseline CloudPulse DevTools state.');
    } catch (err) {
      setResetError(
        err instanceof ApiError
          ? err.message
          : 'Unable to reset demo workspace.',
      );
    }
  }, [resetDemo]);

  const costEntries = useMemo(() => {
    if (!credits?.costTable) {
      return { sources: [] as Array<[string, number]>, ai: [] as Array<[string, number]> };
    }
    const sources: Array<[string, number]> = [];
    const ai: Array<[string, number]> = [];
    for (const [key, cost] of Object.entries(credits.costTable)) {
      if (AI_ACTION_KEYS.has(key)) {
        ai.push([key, cost]);
      } else {
        sources.push([key, cost]);
      }
    }
    return { sources, ai };
  }, [credits?.costTable]);

  const monthlyPct =
    credits && credits.monthlyCreditCap > 0
      ? Math.min(
          100,
          Math.round((credits.effectiveMonthlySpent / credits.monthlyCreditCap) * 100),
        )
      : 0;
  const isLowBalance =
    credits !== null &&
    credits.monthlyCreditCap > 0 &&
    credits.availableBalance <=
      (credits.monthlyCreditCap * credits.lowBalanceThresholdPct) / 100;
  const ledgerReconciled =
    ledger !== null &&
    ledger.reconciliation.availableMatches &&
    ledger.reconciliation.reservedMatches;

  return (
    <div data-testid="page-workspace" className="space-y-5 min-w-0">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight text-primary">
            Credits &amp; Workspace Governance
          </h2>
          <p className="mt-0.5 text-xs text-secondary">
            Append-only credit accounting, Owner-enforced spending guardrails, RBAC matrix, and tab-memory-only BYOK setup.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => void handleRefreshAll()}
          disabled={refreshing}
          className="shrink-0 self-start sm:self-auto"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {creditsError ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger-ink"
        >
          {creditsError}
        </div>
      ) : null}

      {/* Row 1: Credit Gauge & Weighted Cost Table */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className={cn('lg:col-span-7', isLowBalance && 'border-warning/50')}>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Coins className="h-4 w-4 text-accent" />
                  Credit Balance &amp; Monthly Cap
                </CardTitle>
                <CardDescription>
                  UTC period <span className="font-mono">{credits?.monthlyPeriod ?? '—'}</span> · lazy month-rollover enforced inside row locks.
                </CardDescription>
              </div>
              {credits && credits.reservedBalance > 0 ? (
                <Badge variant="info" className="font-mono tabular-nums">
                  {credits.reservedBalance} reserved
                </Badge>
              ) : (
                <Badge variant="success" className="font-mono tabular-nums">
                  0 reserved
                </Badge>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-5">
            {loadingCredits && !credits ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <span className="text-[11px] font-medium uppercase tracking-wider text-secondary">
                      Available Credits
                    </span>
                    <div
                      data-testid="credit-balance-value"
                      className="mt-1 font-mono text-4xl font-semibold tracking-tight text-primary tabular-nums"
                    >
                      {formatNumber(credits?.availableBalance ?? 0)}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px] text-secondary">
                    <span className="rounded-md border border-subtle bg-elevated/60 px-2.5 py-1 font-mono tabular-nums">
                      Per-run cap: {formatNumber(credits?.perRunCreditCap ?? 0)}
                    </span>
                    <span className="rounded-md border border-subtle bg-elevated/60 px-2.5 py-1 font-mono tabular-nums">
                      Rate limit: {formatNumber(credits?.rateLimitPerMinute ?? 0)}/min
                    </span>
                  </div>
                </div>

                <div data-testid="credit-monthly-progress" className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-primary">
                      Monthly Usage
                    </span>
                    <span className="font-mono text-secondary tabular-nums">
                      {formatNumber(credits?.effectiveMonthlySpent ?? 0)} /{' '}
                      {formatNumber(credits?.monthlyCreditCap ?? 0)} ({monthlyPct}%)
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-elevated">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        monthlyPct >= 90
                          ? 'bg-danger'
                          : monthlyPct >= 75
                            ? 'bg-warning'
                            : 'bg-accent',
                      )}
                      style={{ width: `${monthlyPct}%` }}
                    />
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-5">
          <CardHeader className="pb-2">
            <CardTitle>Weighted Credit Cost Table</CardTitle>
            <CardDescription>
              Live server pricing table from <code className="text-[11px]">/api/workspace/credits</code>.
            </CardDescription>
          </CardHeader>
          <CardContent flush>
            <div data-testid="credit-cost-table" className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-y border-subtle bg-elevated/40 text-[11px] font-medium uppercase tracking-wider text-secondary">
                    <th className="py-2 pl-5 pr-3 text-left">Action / Source</th>
                    <th className="py-2 px-3 text-left">Category</th>
                    <th className="py-2 pl-3 pr-5 text-right">Credits</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {costEntries.sources.map(([key, cost]) => (
                    <tr key={key}>
                      <td className="py-2 pl-5 pr-3 font-medium text-primary">
                        {formatCreditActionLabel(key)}
                      </td>
                      <td className="py-2 px-3 text-secondary">Signal Source</td>
                      <td className="py-2 pl-3 pr-5 text-right font-mono font-semibold text-primary tabular-nums">
                        {cost}
                      </td>
                    </tr>
                  ))}
                  {costEntries.ai.map(([key, cost]) => (
                    <tr key={key} className="bg-accent-soft/20">
                      <td className="py-2 pl-5 pr-3 font-medium text-primary">
                        {formatCreditActionLabel(key)}
                      </td>
                      <td className="py-2 px-3 text-accent">AI Action</td>
                      <td className="py-2 pl-3 pr-5 text-right font-mono font-semibold text-accent tabular-nums">
                        {cost}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Row 2: Owner-Only Guardrail Controls & Memory-Only BYOK */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        <Card className="lg:col-span-7">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-accent" />
                  Spending &amp; Execution Guardrails
                </CardTitle>
                <CardDescription>
                  Hard caps, sliding-window rate limits, and outbound HTTP feed safety switch.
                </CardDescription>
              </div>
              <Badge variant={isOwner ? 'success' : 'warning'}>
                {isOwner ? 'Owner Editable' : 'Read-Only'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {!isOwner ? (
              <div
                data-testid="settings-owner-only-notice"
                className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-soft/50 px-3 py-2.5 text-xs text-warning-ink"
              >
                <Lock className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Owner permission required (403 enforced server-side). Switch to Owner role to modify workspace guardrails.
                </span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-primary">
                  Monthly Credit Cap
                </label>
                <Input
                  data-testid="settings-monthly-cap-input"
                  type="number"
                  min={1}
                  max={10_000_000}
                  step={1}
                  value={monthlyCapInput}
                  onChange={(e) => setMonthlyCapInput(e.target.value)}
                  disabled={!isOwner || savingSettings}
                  className="font-mono tabular-nums"
                  aria-label="Monthly credit cap"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-primary">
                  Per-Run Credit Cap
                </label>
                <Input
                  data-testid="settings-per-run-cap-input"
                  type="number"
                  min={1}
                  max={1_000_000}
                  step={1}
                  value={perRunCapInput}
                  onChange={(e) => setPerRunCapInput(e.target.value)}
                  disabled={!isOwner || savingSettings}
                  className="font-mono tabular-nums"
                  aria-label="Per-run credit cap"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-primary">
                  Rate Limit / Minute
                </label>
                <Input
                  data-testid="settings-rate-limit-input"
                  type="number"
                  min={1}
                  max={1_000}
                  step={1}
                  value={rateLimitInput}
                  onChange={(e) => setRateLimitInput(e.target.value)}
                  disabled={!isOwner || savingSettings}
                  className="font-mono tabular-nums"
                  aria-label="Rate limit per minute"
                />
              </div>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-subtle bg-elevated/45 p-3">
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs font-medium text-primary">
                  Allow Custom HTTPS Feeds (<code className="text-[11px]">http_feed</code>)
                </div>
                <p className="text-[11px] text-secondary leading-relaxed">
                  Default off. Even when enabled, every outbound fetch passes pinned-DNS HTTPS SSRF checks and 1 MiB byte caps.
                </p>
              </div>
              <Switch
                data-testid="settings-allow-http-feed-switch"
                checked={allowHttpFeedInput}
                onCheckedChange={setAllowHttpFeedInput}
                disabled={!isOwner || savingSettings}
                aria-label="Allow custom HTTPS feeds"
              />
            </div>

            {settingsError ? (
              <p role="alert" className="text-xs text-danger">
                {settingsError}
              </p>
            ) : null}
            {settingsMessage ? (
              <p className="text-xs text-success flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {settingsMessage}
              </p>
            ) : null}

            <div className="flex justify-end">
              <Button
                data-testid="settings-save-btn"
                size="sm"
                onClick={() => void handleSaveSettings()}
                disabled={!isOwner || savingSettings}
              >
                {savingSettings ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Guardrails
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Memory-Only BYOK Configuration Panel */}
        <Card className="lg:col-span-5">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-accent" />
                  BYOK Model Settings
                </CardTitle>
                <CardDescription>
                  Optional OpenAI-compatible key for live streaming AI triage.
                </CardDescription>
              </div>
              <Badge variant={isByokActive ? 'accent' : 'outline'}>
                {isByokActive ? 'BYOK Active' : 'Zero-Key'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3.5">
            <div className="rounded-lg border border-info/30 bg-info-soft/50 px-3 py-2 text-[11px] text-info-ink leading-relaxed">
              Held in browser tab memory only — never stored on disk, database, or server logs.
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-primary">
                API Key
              </label>
              <Input
                data-testid="byok-api-key-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={byokKeyInput}
                onChange={(e) => setByokKeyInput(e.target.value)}
                placeholder="Enter provider API key"
                className="font-mono text-xs"
                aria-label="BYOK API key"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-primary">
                Base URL (optional HTTPS)
              </label>
              <Input
                data-testid="byok-base-url-input"
                type="url"
                autoComplete="off"
                spellCheck={false}
                value={byokBaseUrlInput}
                onChange={(e) => setByokBaseUrlInput(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="font-mono text-xs"
                aria-label="BYOK base URL"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-primary">
                Model ID
              </label>
              <Input
                data-testid="byok-model-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={byokModelInput}
                onChange={(e) => setByokModelInput(e.target.value)}
                placeholder="gpt-4o-mini"
                className="font-mono text-xs"
                aria-label="BYOK model identifier"
              />
            </div>

            {byokError ? (
              <p role="alert" className="text-xs text-danger">
                {byokError}
              </p>
            ) : null}
            {byokMessage ? (
              <p className="text-xs text-success flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {byokMessage}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                data-testid="byok-clear-btn"
                variant="outline"
                size="sm"
                onClick={handleClearByok}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </Button>
              <Button
                data-testid="byok-save-btn"
                size="sm"
                onClick={handleSaveByok}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Save to Tab Memory
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Row 3: Append-Only Credit Ledger */}
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Append-Only Credit Ledger</CardTitle>
              <CardDescription>
                Immutable accounting history reconciled against live account balances.
              </CardDescription>
            </div>
            {ledger ? (
              <Badge variant={ledgerReconciled ? 'success' : 'danger'}>
                {ledgerReconciled ? (
                  <>
                    <CheckCircle2 className="h-3 w-3" />
                    Reconciled ({ledger.summary.sumDeltaAvailable} avail /{' '}
                    {ledger.summary.sumDeltaReserved} rsv)
                  </>
                ) : (
                  <>
                    <AlertTriangle className="h-3 w-3" />
                    Drift Detected
                  </>
                )}
              </Badge>
            ) : null}
          </div>

          <Tabs
            value={ledgerFilter}
            onValueChange={(value) => setLedgerFilter(value as LedgerFilter)}
          >
            <TabsList className="flex flex-wrap h-auto">
              {LEDGER_FILTER_OPTIONS.map((type) => (
                <TabsTrigger
                  key={type}
                  data-testid={`ledger-filter-${type}`}
                  value={type}
                >
                  {type === 'all' ? 'All' : formatLedgerEntryTypeLabel(type)}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </CardHeader>

        <CardContent flush>
          <div className="overflow-x-auto">
            <table
              data-testid="ledger-table"
              className="w-full min-w-[820px] border-collapse text-left text-xs"
            >
              <thead>
                <tr className="border-y border-subtle bg-elevated/40 text-[11px] font-medium uppercase tracking-wider text-secondary">
                  <th className="py-2.5 pl-5 pr-3">Timestamp</th>
                  <th className="py-2.5 px-3">Type</th>
                  <th className="py-2.5 px-3">Action</th>
                  <th className="py-2.5 px-3">Role</th>
                  <th className="py-2.5 px-3 text-right">Delta Avail</th>
                  <th className="py-2.5 px-3 text-right">Delta Rsv</th>
                  <th className="py-2.5 px-3 text-right">Avail After</th>
                  <th className="py-2.5 pl-3 pr-5">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {loadingLedger && !ledger ? (
                  <tr>
                    <td colSpan={8} className="p-5">
                      <Skeleton className="h-24 w-full" />
                    </td>
                  </tr>
                ) : ledgerError ? (
                  <tr>
                    <td colSpan={8} className="p-5">
                      <div
                        data-testid="ledger-error-banner"
                        role="alert"
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger-ink"
                      >
                        <span className="flex items-center gap-2">
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          <span>{ledgerError}</span>
                        </span>
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setLedgerError(null);
                            setLoadingLedger(true);
                            void loadLedger(ledgerFilter);
                          }}
                        >
                          <RefreshCw className="h-3 w-3" />
                          Retry
                        </Button>
                      </div>
                    </td>
                  </tr>
                ) : (ledger?.entries.length ?? 0) === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-5 py-10 text-center text-xs text-secondary"
                    >
                      No ledger entries match this filter.
                    </td>
                  </tr>
                ) : (
                  (ledger?.entries ?? []).map((entry) => (
                    <tr
                      key={entry.id}
                      className="hover:bg-elevated/35 transition-colors"
                    >
                      <td className="py-2.5 pl-5 pr-3 whitespace-nowrap text-secondary tabular-nums">
                        {formatDateTime(entry.createdAt)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <Badge variant={ledgerBadgeVariant(entry.entryType)} size="sm">
                          {formatLedgerEntryTypeLabel(entry.entryType)}
                        </Badge>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-primary">
                        {formatCreditActionLabel(entry.actionType)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap text-secondary">
                        {entry.actorRole}
                      </td>
                      <td
                        className={cn(
                          'py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap',
                          entry.deltaAvailable > 0 && 'text-success',
                          entry.deltaAvailable < 0 && 'text-danger',
                          entry.deltaAvailable === 0 && 'text-secondary',
                        )}
                      >
                        {formatSignedDelta(entry.deltaAvailable)}
                      </td>
                      <td
                        className={cn(
                          'py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap',
                          entry.deltaReserved > 0 && 'text-info',
                          entry.deltaReserved < 0 && 'text-secondary',
                          entry.deltaReserved === 0 && 'text-secondary/60',
                        )}
                      >
                        {formatSignedDelta(entry.deltaReserved)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-medium text-primary tabular-nums whitespace-nowrap">
                        {entry.availableAfter}
                      </td>
                      <td className="py-2.5 pl-3 pr-5 max-w-[260px]">
                        <div className="truncate text-secondary" title={entry.reason}>
                          {entry.reason}
                        </div>
                        {entry.reservationId ? (
                          <div className="font-mono text-[10px] text-secondary/75">
                            {shortenId(entry.reservationId)}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Row 4: RBAC Matrix & Demo Controls */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        <Card className="lg:col-span-8">
          <CardHeader className="pb-2">
            <CardTitle>RBAC Permission Matrix</CardTitle>
            <CardDescription>
              Server-side access control enforced identically on every API route and UI action.
            </CardDescription>
          </CardHeader>
          <CardContent flush>
            <div data-testid="rbac-matrix" className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full min-w-[540px] border-collapse text-xs">
                <thead className="sticky top-0 bg-surface">
                  <tr className="border-y border-subtle bg-elevated/60 text-[11px] font-medium uppercase tracking-wider text-secondary">
                    <th className="py-2 pl-5 pr-3 text-left">Permission</th>
                    <th className="py-2 px-3 text-left">Required</th>
                    {ROLES.map((role) => (
                      <th key={role} className="py-2 px-3 text-center">
                        {role}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {(session?.rbacMatrix ?? []).map((row) => (
                    <tr key={row.action} className="hover:bg-elevated/35">
                      <td className="py-2 pl-5 pr-3 font-medium text-primary">
                        <div>{row.label}</div>
                        <div className="font-mono text-[10px] text-secondary">
                          {row.action}
                        </div>
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <Badge variant="outline" size="sm">
                          {row.requiredRole}
                        </Badge>
                      </td>
                      {ROLES.map((role) => {
                        const allowed = row.allowedRoles[role];
                        return (
                          <td key={role} className="py-2 px-3 text-center">
                            {allowed ? (
                              <span
                                className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-success-soft text-success-ink"
                                aria-label={`${role} allowed`}
                              >
                                <Check className="h-3 w-3" />
                              </span>
                            ) : (
                              <span
                                className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-elevated text-secondary/70"
                                aria-label={`${role} denied`}
                              >
                                <X className="h-3 w-3" />
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-4">
          <CardHeader>
            <CardTitle>Demo Session Controls</CardTitle>
            <CardDescription>
              Isolated per-browser session state for safe live evaluation.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-secondary">Workspace</dt>
                <dd className="font-medium text-primary truncate">
                  {session?.tenant.name ?? '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-secondary">Slug</dt>
                <dd className="font-mono text-[11px] text-secondary truncate">
                  {session?.tenant.slug ?? '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-secondary">Active Role</dt>
                <dd>
                  <Badge variant="accent" size="sm">
                    {session?.activeRole ?? '—'}
                  </Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-secondary">Storage Driver</dt>
                <dd className="font-mono text-[11px] text-primary">
                  {session?.driver ?? '—'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-secondary">Domain</dt>
                <dd className="font-mono text-[11px] text-secondary truncate">
                  {session?.tenant.domain ?? '—'}
                </dd>
              </div>
            </dl>

            {resetError ? (
              <p role="alert" className="text-xs text-danger">
                {resetError}
              </p>
            ) : null}
            {resetMessage ? (
              <p className="text-xs text-success flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                {resetMessage}
              </p>
            ) : null}

            <div className="pt-2 border-t border-subtle">
              <Button
                data-testid="workspace-reset-demo-btn"
                variant="danger"
                size="sm"
                className="w-full"
                onClick={() => void handleResetDemo()}
                disabled={sessionMutating}
              >
                {sessionMutating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                Reset Demo Session
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
