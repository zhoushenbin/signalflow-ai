'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  Crosshair,
  Flame,
  Minus,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import {
  ApiError,
  apiFetch,
  type CompetitorRadarResponseDto,
} from '@/lib/client/api-client';
import {
  cn,
  formatSourceLabel,
} from '@/lib/client/formatters';
import { useSession } from '@/lib/client/session-context';
import { Badge } from '@/components/ui/badge';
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

function velocityTone(delta: number): string {
  if (delta > 0) return 'text-danger-ink bg-danger-soft border-danger/25';
  if (delta < 0) return 'text-success-ink bg-success-soft border-success/25';
  return 'text-secondary bg-elevated border-subtle';
}

export function CompetitorsView() {
  const { sessionVersion, isReady } = useSession();
  const [data, setData] = useState<CompetitorRadarResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionVersionRef = useRef(sessionVersion);
  const requestSeqRef = useRef(0);
  const activeControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    sessionVersionRef.current = sessionVersion;
  }, [sessionVersion]);

  const loadRadar = useCallback(async (isRefresh = false) => {
    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const seq = ++requestSeqRef.current;
    const capturedVersion = sessionVersionRef.current;

    if (isRefresh) setRefreshing(true);
    try {
      const res = await apiFetch<CompetitorRadarResponseDto>('/api/competitors', {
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
          : 'Unable to load competitor radar analytics.',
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
    void loadRadar(false);
    return () => {
      activeControllerRef.current?.abort();
    };
  }, [isReady, loadRadar, sessionVersion]);

  return (
    <div data-testid="page-competitors" className="space-y-6 min-w-0">
      {/* Header Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-primary">
              Competitor Radar
            </h2>
            {data ? (
              <Badge variant="outline">
                {data.totalSignalsAnalyzed} signals · {data.windowDays}d window
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-secondary">
            Track mention velocity, switching-intent spikes, and recurring buyer pain points across rival tools.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadRadar(true)}
          disabled={refreshing}
          className="self-start sm:self-auto"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
          Refresh
        </Button>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger-ink"
        >
          {error}
        </div>
      ) : null}

      {/* Summary Cards Grid */}
      <div
        data-testid="competitor-summary-grid"
        className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
      >
        {loading && !data ? (
          <>
            <Skeleton className="h-52 w-full rounded-xl" />
            <Skeleton className="h-52 w-full rounded-xl" />
            <Skeleton className="h-52 w-full rounded-xl" />
          </>
        ) : (data?.competitors.length ?? 0) === 0 ? (
          <Card className="md:col-span-2 xl:col-span-3">
            <CardContent flush className="px-5 py-10 text-center text-xs text-secondary">
              No competitor mentions detected yet for this workspace.
            </CardContent>
          </Card>
        ) : (
          (data?.competitors ?? []).map((comp) => {
            const sourceEntries = Object.entries(comp.sources).sort(
              (a, b) => b[1] - a[1],
            );
            return (
              <Card
                key={comp.slug}
                data-testid={`competitor-card-${comp.slug}`}
                className="flex flex-col justify-between"
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-ink">
                        <Crosshair className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <CardTitle className="truncate">{comp.name}</CardTitle>
                        <CardDescription className="font-mono tabular-nums">
                          {comp.mentionCount} total mentions
                        </CardDescription>
                      </div>
                    </div>

                    {comp.isSpike ? (
                      <Badge variant="danger">
                        <Flame className="h-3 w-3" />
                        Spike
                      </Badge>
                    ) : (
                      <Badge variant="outline">Steady</Badge>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {/* Velocity & Switching Stats */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-lg border border-subtle bg-canvas/50 p-2.5">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-secondary">
                        7d Velocity
                      </p>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-xl font-semibold text-primary tabular-nums">
                          {comp.last7dCount}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0 text-[10px] font-mono font-medium tabular-nums',
                            velocityTone(comp.velocityDelta),
                          )}
                        >
                          {comp.velocityDelta > 0 ? (
                            <TrendingUp className="h-2.5 w-2.5" />
                          ) : comp.velocityDelta < 0 ? (
                            <TrendingDown className="h-2.5 w-2.5" />
                          ) : (
                            <Minus className="h-2.5 w-2.5" />
                          )}
                          {comp.velocityDelta > 0
                            ? `+${comp.velocityDelta}`
                            : comp.velocityDelta}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10px] text-secondary tabular-nums">
                        vs {comp.prior7dCount} prior 7d
                      </p>
                    </div>

                    <div className="rounded-lg border border-subtle bg-canvas/50 p-2.5">
                      <p className="text-[10px] font-medium uppercase tracking-wider text-secondary">
                        Switching Intent
                      </p>
                      <div className="mt-1 flex items-baseline gap-1">
                        <span className="text-xl font-semibold text-primary tabular-nums">
                          {comp.switchingIntentScore}
                        </span>
                        <span className="text-[10px] text-secondary font-mono">
                          /100
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all',
                            comp.switchingIntentScore >= 80
                              ? 'bg-danger'
                              : comp.switchingIntentScore >= 60
                                ? 'bg-warning'
                                : 'bg-accent',
                          )}
                          style={{
                            width: `${Math.min(100, Math.max(0, comp.switchingIntentScore))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Sources */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {sourceEntries.map(([source, count]) => (
                      <span
                        key={source}
                        className="rounded-md bg-elevated px-2 py-0.5 text-[10px] font-medium text-secondary tabular-nums"
                      >
                        {formatSourceLabel(source)}: {count}
                      </span>
                    ))}
                    <span className="ml-auto text-[11px] font-medium text-secondary tabular-nums">
                      {comp.switchingSignalCount} switching
                    </span>
                  </div>

                  {/* Deep Link */}
                  <Button
                    variant="outline"
                    size="sm"
                    asChild
                    className="w-full justify-between"
                  >
                    <Link
                      href={`/triage?competitor=${encodeURIComponent(comp.name)}`}
                    >
                      <span>View {comp.name} Signals</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>

      {/* Comparison Grouped Bar Chart */}
      <Card data-testid="chart-competitor-comparison">
        <CardHeader>
          <CardTitle>Competitor Momentum Comparison</CardTitle>
          <CardDescription>
            Last 7 days mentions vs. prior 7 days and switching-intent signal count.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ClientChartContainer height={280}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data?.comparisonSeries ?? []}
                margin={{ top: 8, right: 16, left: -12, bottom: 4 }}
              >
                <CartesianGrid
                  stroke="var(--chart-grid)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="competitor"
                  tick={{ fill: 'var(--chart-axis)', fontSize: 12 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  allowDecimals={false}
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
                <Legend
                  wrapperStyle={{ fontSize: 12, color: 'var(--text-secondary)' }}
                />
                <Bar
                  dataKey="last7dMentions"
                  name="Last 7 Days"
                  fill="var(--chart-1)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={36}
                />
                <Bar
                  dataKey="prior7dMentions"
                  name="Prior 7 Days"
                  fill="var(--chart-3)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={36}
                />
                <Bar
                  dataKey="switchingSignalCount"
                  name="Switching Signals"
                  fill="var(--chart-4)"
                  radius={[4, 4, 0, 0]}
                  maxBarSize={36}
                />
              </BarChart>
            </ResponsiveContainer>
          </ClientChartContainer>
        </CardContent>
      </Card>

      {/* Pain-Point Clusters */}
      <Card data-testid="competitor-cluster-list">
        <CardHeader>
          <CardTitle>Pain-Point Clusters</CardTitle>
          <CardDescription>
            Recurring buyer frustrations extracted from AI-triaged competitor conversations.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading && !data ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Skeleton className="h-28 w-full rounded-lg" />
              <Skeleton className="h-28 w-full rounded-lg" />
            </div>
          ) : (data?.painPointClusters.length ?? 0) === 0 ? (
            <p className="py-6 text-center text-xs text-secondary">
              No pain-point clusters extracted yet. Triage additional signals to expand cluster evidence.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {(data?.painPointClusters ?? []).map((cluster) => {
                const targetCompetitor = cluster.competitors[0];
                const triageHref = targetCompetitor
                  ? `/triage?competitor=${encodeURIComponent(targetCompetitor)}`
                  : '/triage';
                return (
                  <div
                    key={cluster.id}
                    className="flex flex-col justify-between gap-3 rounded-lg border border-subtle bg-canvas/40 p-4 hover:bg-elevated/40 transition-colors"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium text-primary leading-snug">
                          {cluster.label}
                        </p>
                        <Badge
                          variant={
                            cluster.avgIntentScore >= 85
                              ? 'danger'
                              : cluster.avgIntentScore >= 70
                                ? 'warning'
                                : 'accent'
                          }
                          className="font-mono tabular-nums shrink-0"
                        >
                          {cluster.avgIntentScore} avg
                        </Badge>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {cluster.competitors.map((comp) => (
                          <span
                            key={comp}
                            className="rounded border border-subtle bg-surface px-2 py-0.5 text-[11px] font-medium text-primary"
                          >
                            {comp}
                          </span>
                        ))}
                        <span className="text-[11px] text-secondary tabular-nums">
                          {cluster.mentionCount}{' '}
                          {cluster.mentionCount === 1 ? 'signal' : 'signals'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-subtle">
                      <span className="font-mono text-[10px] text-secondary truncate">
                        {cluster.signalIds.length} evidence{' '}
                        {cluster.signalIds.length === 1 ? 'thread' : 'threads'}
                      </span>
                      <Link
                        href={triageHref}
                        className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline shrink-0"
                      >
                        View Matching Signals
                        <ArrowRight className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
