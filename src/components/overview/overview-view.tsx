'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Coins,
  DollarSign,
  Layers,
  Radar,
  RefreshCw,
  Sparkles,
  Target,
} from 'lucide-react';
import {
  ApiError,
  apiFetch,
  type OverviewResponseDto,
} from '@/lib/client/api-client';
import {
  cn,
  formatBuyingStageLabel,
  formatCurrencyUsd,
  formatJobStatusLabel,
  formatNumber,
  formatPriorityLabel,
  formatRelativeTime,
  formatShortDate,
  formatSourceLabel,
  safeExternalHref,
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
import { ClientChartContainer } from '@/components/ui/client-chart-container';
import { Skeleton } from '@/components/ui/skeleton';

const QUEUE_STATUS_META: Array<{
  key: keyof Omit<OverviewResponseDto['queueHealth'], 'total'>;
  dotClass: string;
  barClass: string;
}> = [
  { key: 'queued', dotClass: 'bg-info', barClass: 'bg-info' },
  { key: 'running', dotClass: 'bg-accent', barClass: 'bg-accent' },
  { key: 'completed', dotClass: 'bg-success', barClass: 'bg-success' },
  { key: 'failed', dotClass: 'bg-warning', barClass: 'bg-warning' },
  { key: 'dead_letter', dotClass: 'bg-danger', barClass: 'bg-danger' },
  { key: 'canceled', dotClass: 'bg-secondary/50', barClass: 'bg-secondary/50' },
];

function priorityBadgeVariant(priority: string): BadgeVariant {
  if (priority === 'urgent') return 'danger';
  if (priority === 'high') return 'warning';
  if (priority === 'medium') return 'accent';
  return 'default';
}

function intentScoreTone(score: number): string {
  if (score >= 85) return 'text-success-ink bg-success-soft border-success/25';
  if (score >= 70) return 'text-accent-ink bg-accent-soft border-accent/25';
  if (score >= 50) return 'text-warning-ink bg-warning-soft border-warning/25';
  return 'text-secondary bg-elevated border-subtle';
}

export function OverviewView() {
  const { session, sessionVersion, isReady } = useSession();
  const [data, setData] = useState<OverviewResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionVersionRef = useRef(sessionVersion);
  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    sessionVersionRef.current = sessionVersion;
  }, [sessionVersion]);

  const loadOverview = useCallback(async (isRefresh = false) => {
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const seq = ++requestSeqRef.current;
    const capturedVersion = sessionVersionRef.current;

    if (isRefresh) setRefreshing(true);
    try {
      const res = await apiFetch<OverviewResponseDto>('/api/overview', {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        seq !== requestSeqRef.current ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setData(res);
      setError(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== requestSeqRef.current ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load overview analytics.',
      );
    } finally {
      if (
        !controller.signal.aborted &&
        seq === requestSeqRef.current &&
        capturedVersion === sessionVersionRef.current
      ) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!isReady) return;
    void loadOverview(false);
    return () => {
      activeControllerRef.current?.abort();
    };
  }, [isReady, loadOverview, sessionVersion]);

  const volumeChartData = (data?.signalVolume14d ?? []).map((pt) => ({
    ...pt,
    label: formatShortDate(pt.date),
  }));

  const sourceChartData = (data?.sourceMix ?? []).map((entry) => ({
    ...entry,
    label: formatSourceLabel(entry.source),
  }));

  const queueTotal = data?.queueHealth.total ?? 0;
  const monthlyPct =
    data && data.monthlyCap > 0
      ? Math.min(100, Math.round((data.effectiveMonthlySpent / data.monthlyCap) * 100))
      : 0;
  const isLowBalance =
    data !== null &&
    data.monthlyCap > 0 &&
    data.creditsRemaining <= (data.monthlyCap * data.lowBalanceThresholdPct) / 100;

  return (
    <div data-testid="page-overview" className="space-y-6 min-w-0">
      {/* Context Strip */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-primary">
              {session?.tenant.name ?? 'Executive Signal Console'}
            </h2>
            {session?.tenant.industry ? (
              <Badge variant="outline">{session.tenant.industry}</Badge>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-secondary line-clamp-2 max-w-2xl">
            {session?.tenant.productSummary ??
              'Real-time B2B buyer intent monitoring across community channels, transactional job execution, and credit-guarded AI triage.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadOverview(true)}
            disabled={refreshing}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href="/monitors">
              <Radar className="h-3.5 w-3.5" />
              Monitors
            </Link>
          </Button>
          <Button size="sm" asChild>
            <Link href="/triage">
              <Sparkles className="h-3.5 w-3.5" />
              Open Triage
            </Link>
          </Button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger-ink"
        >
          {error}
        </div>
      ) : null}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-secondary">
                Active Signals
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
                <Activity className="h-4 w-4" />
              </span>
            </div>
            {loading && !data ? (
              <Skeleton className="mt-3 h-8 w-20" />
            ) : (
              <div
                data-testid="kpi-active-signals"
                className="mt-3 text-3xl font-semibold tracking-tight text-primary tabular-nums"
              >
                {formatNumber(data?.activeSignals ?? 0)}
              </div>
            )}
            <p className="mt-1.5 text-[11px] text-secondary">
              Deduplicated across {data?.sourceMix.length ?? 0} active sources
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-secondary">
                Qualified Leads
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-success-soft text-success-ink">
                <Target className="h-4 w-4" />
              </span>
            </div>
            {loading && !data ? (
              <Skeleton className="mt-3 h-8 w-20" />
            ) : (
              <div
                data-testid="kpi-qualified-leads"
                className="mt-3 text-3xl font-semibold tracking-tight text-primary tabular-nums"
              >
                {formatNumber(data?.qualifiedLeads ?? 0)}
              </div>
            )}
            <p className="mt-1.5 text-[11px] text-secondary">
              In Qualified, Contacted, or Booked stages
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-secondary">
                Pipeline Value
              </span>
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-info-soft text-info-ink">
                <DollarSign className="h-4 w-4" />
              </span>
            </div>
            {loading && !data ? (
              <Skeleton className="mt-3 h-8 w-28" />
            ) : (
              <div
                data-testid="kpi-pipeline-value"
                className="mt-3 text-3xl font-semibold tracking-tight text-primary tabular-nums"
              >
                {formatCurrencyUsd(data?.pipelineValueUsd ?? 0)}
              </div>
            )}
            <p className="mt-1.5 text-[11px] text-secondary">
              Estimated value excluding archived deals
            </p>
          </CardContent>
        </Card>

        <Card className={cn(isLowBalance && 'border-warning/50')}>
          <CardContent>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-secondary">
                Credits Remaining
              </span>
              <span
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-lg',
                  isLowBalance
                    ? 'bg-warning-soft text-warning-ink'
                    : 'bg-accent-soft text-accent-ink',
                )}
              >
                <Coins className="h-4 w-4" />
              </span>
            </div>
            {loading && !data ? (
              <Skeleton className="mt-3 h-8 w-20" />
            ) : (
              <div
                data-testid="kpi-credits-remaining"
                className="mt-3 text-3xl font-semibold tracking-tight text-primary tabular-nums"
              >
                {formatNumber(data?.creditsRemaining ?? 0)}
              </div>
            )}
            <p className="mt-1.5 text-[11px] text-secondary tabular-nums">
              {data
                ? `${data.effectiveMonthlySpent}/${data.monthlyCap} monthly cap (${monthlyPct}%)`
                : 'Weighted credit ledger'}
              {data && data.reservedCredits > 0
                ? ` · ${data.reservedCredits} reserved`
                : ''}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2" data-testid="chart-signal-volume">
          <CardHeader className="flex flex-row items-start justify-between gap-3">
            <div>
              <CardTitle>14-Day Signal Volume</CardTitle>
              <CardDescription>
                Daily ingested buying signals vs. high-intent signals (score ≥ 75).
              </CardDescription>
            </div>
            <div className="hidden sm:flex items-center gap-3 text-[11px] text-secondary shrink-0">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-chart-1" />
                Total
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-chart-2" />
                High Intent
              </span>
            </div>
          </CardHeader>
          <CardContent>
            <ClientChartContainer height={240}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={volumeChartData}
                  margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="sfSignalTotalGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="sfHighIntentGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--chart-2)" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="var(--chart-2)" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    stroke="var(--chart-grid)"
                    strokeDasharray="3 3"
                    vertical={false}
                  />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    minTickGap={16}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 8,
                      color: 'var(--text-primary)',
                      fontSize: 12,
                    }}
                    labelStyle={{ color: 'var(--text-secondary)', marginBottom: 4 }}
                  />
                  <Area
                    type="monotone"
                    dataKey="count"
                    name="Total Signals"
                    stroke="var(--chart-1)"
                    strokeWidth={2}
                    fill="url(#sfSignalTotalGrad)"
                  />
                  <Area
                    type="monotone"
                    dataKey="highIntentCount"
                    name="High Intent"
                    stroke="var(--chart-2)"
                    strokeWidth={2}
                    fill="url(#sfHighIntentGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </ClientChartContainer>
          </CardContent>
        </Card>

        <Card data-testid="chart-source-mix">
          <CardHeader>
            <CardTitle>Source Mix</CardTitle>
            <CardDescription>
              Signal distribution by monitored community connector.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ClientChartContainer height={240}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={sourceChartData}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 4, bottom: 0 }}
                >
                  <CartesianGrid
                    stroke="var(--chart-grid)"
                    strokeDasharray="3 3"
                    horizontal={false}
                  />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={96}
                    tick={{ fill: 'var(--chart-axis)', fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'var(--bg-elevated)', opacity: 0.6 }}
                    contentStyle={{
                      backgroundColor: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 8,
                      color: 'var(--text-primary)',
                      fontSize: 12,
                    }}
                  />
                  <Bar
                    dataKey="count"
                    name="Signals"
                    fill="var(--chart-1)"
                    radius={[0, 6, 6, 0]}
                    barSize={18}
                  />
                </BarChart>
              </ResponsiveContainer>
            </ClientChartContainer>
          </CardContent>
        </Card>
      </div>

      {/* Live Queue Health Bar */}
      <Card data-testid="queue-health-widget">
        <CardHeader className="flex flex-row items-center justify-between gap-3 pb-3">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="h-4 w-4 text-accent shrink-0" />
            <div>
              <CardTitle>Transactional Job Queue Health</CardTitle>
              <CardDescription>
                PostgreSQL <code className="text-[11px]">FOR UPDATE SKIP LOCKED</code> lifecycle snapshot ({queueTotal} total jobs).
              </CardDescription>
            </div>
          </div>
          <Button variant="outline" size="sm" asChild className="shrink-0">
            <Link href="/monitors">
              Inspect Queue
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Segmented Bar */}
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-elevated">
            {queueTotal > 0 ? (
              QUEUE_STATUS_META.map((item) => {
                const count = data?.queueHealth[item.key] ?? 0;
                if (count === 0) return null;
                const widthPct = (count / queueTotal) * 100;
                return (
                  <div
                    key={item.key}
                    className={cn('h-full transition-all', item.barClass)}
                    style={{ width: `${widthPct}%` }}
                    title={`${formatJobStatusLabel(item.key)}: ${count}`}
                  />
                );
              })
            ) : (
              <div className="h-full w-full bg-elevated" />
            )}
          </div>

          {/* 6 Status Tiles */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {QUEUE_STATUS_META.map((item) => {
              const count = data?.queueHealth[item.key] ?? 0;
              return (
                <Link
                  key={item.key}
                  href={`/monitors?status=${item.key}`}
                  className="flex items-center justify-between rounded-lg border border-subtle bg-canvas/50 px-3 py-2 hover:bg-elevated transition-colors"
                >
                  <span className="flex items-center gap-2 text-xs font-medium text-secondary min-w-0">
                    <span className={cn('h-2 w-2 rounded-full shrink-0', item.dotClass)} />
                    <span className="truncate">{formatJobStatusLabel(item.key)}</span>
                  </span>
                  <span className="ml-2 font-mono text-sm font-semibold text-primary tabular-nums">
                    {count}
                  </span>
                </Link>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Top 5 High-Intent Signals */}
      <Card data-testid="overview-high-intent-list">
        <CardHeader className="flex flex-row items-center justify-between gap-3">
          <div>
            <CardTitle>Top High-Intent Signals</CardTitle>
            <CardDescription>
              Highest-scoring AI-triaged buyer threads ready for human review and CRM promotion.
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" asChild className="shrink-0">
            <Link href="/triage">
              View All
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </CardHeader>
        <CardContent flush>
          {loading && !data ? (
            <div className="space-y-3 p-5 pt-0">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : (data?.topHighIntentSignals.length ?? 0) === 0 ? (
            <div className="px-5 pb-6 text-center text-xs text-secondary">
              No triaged signals yet. Run AI Lead Triage on incoming buying signals to surface top opportunities.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-y border-subtle bg-elevated/40 text-[11px] font-medium uppercase tracking-wider text-secondary">
                    <th className="py-2.5 pl-5 pr-3">Signal</th>
                    <th className="py-2.5 px-3">Source</th>
                    <th className="py-2.5 px-3">Intent</th>
                    <th className="py-2.5 px-3">Stage</th>
                    <th className="py-2.5 px-3">Priority</th>
                    <th className="py-2.5 px-3">Published</th>
                    <th className="py-2.5 pl-3 pr-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {(data?.topHighIntentSignals ?? []).map((sig) => {
                    const safeHref = safeExternalHref(sig.url);
                    return (
                      <tr
                        key={sig.signalId}
                        className="hover:bg-elevated/40 transition-colors"
                      >
                        <td className="py-3 pl-5 pr-3 max-w-[340px]">
                          <div className="flex flex-col gap-1 min-w-0">
                            {safeHref ? (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-start gap-1 font-medium text-primary hover:text-accent transition-colors leading-snug"
                              >
                                <span className="line-clamp-1">{sig.title}</span>
                                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 mt-0.5 text-secondary" />
                              </a>
                            ) : (
                              <span className="font-medium text-primary line-clamp-1 leading-snug">
                                {sig.title}
                              </span>
                            )}
                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-secondary">
                              <span className="truncate">{sig.community}</span>
                              {sig.competitorMentions.slice(0, 2).map((comp) => (
                                <span
                                  key={comp}
                                  className="rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-secondary"
                                >
                                  {comp}
                                </span>
                              ))}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <Badge variant="outline">
                            {formatSourceLabel(sig.source)}
                          </Badge>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={cn(
                              'inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                              intentScoreTone(sig.intentScore),
                            )}
                          >
                            {sig.intentScore}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-primary">
                          {formatBuyingStageLabel(sig.buyingStage)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <Badge variant={priorityBadgeVariant(sig.priority)}>
                            {formatPriorityLabel(sig.priority)}
                          </Badge>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-secondary tabular-nums">
                          {formatRelativeTime(sig.publishedAt)}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                          <Button variant="subtle" size="xs" asChild>
                            <Link
                              href={`/triage?signalId=${encodeURIComponent(sig.signalId)}`}
                            >
                              Triage
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
