'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Coins,
  Globe,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  JOB_STATUSES,
  SIGNAL_SOURCES,
  type JobStatus,
  type SignalSource,
} from '@/core/shared/domain-types';
import { getSourceCreditCost } from '@/core/shared/pricing';
import {
  ApiError,
  apiFetch,
  createClientIdempotencyKey,
  type EnrichedMonitorDto,
  type JobDto,
} from '@/lib/client/api-client';
import {
  cn,
  formatCadence,
  formatJobStatusLabel,
  formatRelativeTime,
  formatSourceLabel,
  safeExternalHref,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';

type JobFilterValue = 'all' | JobStatus;
const JOB_FILTER_OPTIONS: JobFilterValue[] = ['all', ...JOB_STATUSES];

function jobStatusBadgeVariant(status: JobStatus): BadgeVariant {
  switch (status) {
    case 'completed':
      return 'success';
    case 'running':
      return 'accent';
    case 'queued':
      return 'info';
    case 'failed':
      return 'warning';
    case 'dead_letter':
      return 'danger';
    case 'canceled':
    default:
      return 'default';
  }
}

function summarizeJobResult(job: JobDto): string | null {
  if (job.lastError) return job.lastError;
  const summary = job.resultSummary;
  if (!summary) return null;
  const fetched =
    typeof summary.fetched === 'number' ? summary.fetched : undefined;
  const inserted =
    typeof summary.inserted === 'number' ? summary.inserted : undefined;
  const deduplicated =
    typeof summary.deduplicated === 'number' ? summary.deduplicated : undefined;
  if (fetched !== undefined || inserted !== undefined) {
    const parts: string[] = [];
    if (fetched !== undefined) parts.push(`${fetched} fetched`);
    if (inserted !== undefined) parts.push(`${inserted} new`);
    if (deduplicated !== undefined) parts.push(`${deduplicated} deduped`);
    return parts.join(' · ');
  }
  return null;
}

export interface MonitorsViewProps {
  initialStatus?: JobFilterValue;
}

export function MonitorsView({ initialStatus = 'all' }: MonitorsViewProps) {
  const { session, sessionVersion, isReady, isViewer, refreshSession } = useSession();

  const [monitors, setMonitors] = useState<EnrichedMonitorDto[]>([]);
  const [jobs, setJobs] = useState<JobDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<JobFilterValue>(initialStatus);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  const [busyMonitorIds, setBusyMonitorIds] = useState<Record<string, boolean>>({});
  const [busyJobIds, setBusyJobIds] = useState<Record<string, boolean>>({});

  // Create Monitor Dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [formName, setFormName] = useState('');
  const [formSource, setFormSource] = useState<SignalSource>('reddit');
  const [formKeywords, setFormKeywords] = useState('');
  const [formCompetitors, setFormCompetitors] = useState('');
  const [formTargetUrl, setFormTargetUrl] = useState('');
  const [formCadence, setFormCadence] = useState('60');
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const prevHadActiveJobsRef = useRef(false);
  const sessionVersionRef = useRef(sessionVersion);
  const fetchSeqRef = useRef(0);
  const pollSeqRef = useRef(0);
  const fetchControllerRef = useRef<AbortController | null>(null);
  const pollControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setStatusFilter(initialStatus);
  }, [initialStatus]);

  useEffect(() => {
    sessionVersionRef.current = sessionVersion;
  }, [sessionVersion]);

  const fetchAll = useCallback(async (isRefresh = false) => {
    fetchControllerRef.current?.abort();
    pollControllerRef.current?.abort();
    const controller = new AbortController();
    fetchControllerRef.current = controller;
    const seq = ++fetchSeqRef.current;
    const capturedVersion = sessionVersionRef.current;

    if (isRefresh) setRefreshing(true);
    try {
      const [monitorsRes, jobsRes] = await Promise.all([
        apiFetch<{ monitors: EnrichedMonitorDto[] }>('/api/monitors', {
          signal: controller.signal,
        }),
        apiFetch<{ jobs: JobDto[] }>('/api/jobs?limit=100', {
          signal: controller.signal,
        }),
      ]);
      if (
        controller.signal.aborted ||
        seq !== fetchSeqRef.current ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setMonitors(monitorsRes.monitors);
      setJobs(jobsRes.jobs);
      setBannerError(null);
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== fetchSeqRef.current ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setBannerError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load monitors and job queue.',
      );
    } finally {
      if (
        !controller.signal.aborted &&
        seq === fetchSeqRef.current &&
        capturedVersion === sessionVersionRef.current
      ) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  const pollJobsOnly = useCallback(async () => {
    pollControllerRef.current?.abort();
    const controller = new AbortController();
    pollControllerRef.current = controller;
    const seq = ++pollSeqRef.current;
    const capturedVersion = sessionVersionRef.current;

    try {
      const jobsRes = await apiFetch<{ jobs: JobDto[] }>('/api/jobs?limit=100', {
        signal: controller.signal,
      });
      if (
        controller.signal.aborted ||
        seq !== pollSeqRef.current ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setJobs(jobsRes.jobs);
      const stillActive = jobsRes.jobs.some(
        (j) => j.status === 'queued' || j.status === 'running',
      );
      if (prevHadActiveJobsRef.current && !stillActive) {
        const monitorsRes = await apiFetch<{ monitors: EnrichedMonitorDto[] }>(
          '/api/monitors',
          { signal: controller.signal },
        );
        if (
          controller.signal.aborted ||
          seq !== pollSeqRef.current ||
          capturedVersion !== sessionVersionRef.current
        ) {
          return;
        }
        setMonitors(monitorsRes.monitors);
        await refreshSession();
      }
      prevHadActiveJobsRef.current = stillActive;
    } catch {
      // Transient polling errors or aborts self-heal on next tick while jobs are active.
    }
  }, [refreshSession]);

  useEffect(() => {
    if (!isReady) return;
    void fetchAll(false);
    return () => {
      fetchControllerRef.current?.abort();
      pollControllerRef.current?.abort();
    };
  }, [isReady, fetchAll, sessionVersion]);

  useEffect(() => {
    if (!bannerSuccess) return;
    const timer = window.setTimeout(() => setBannerSuccess(null), 4000);
    return () => window.clearTimeout(timer);
  }, [bannerSuccess]);

  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.status === 'queued' || j.status === 'running'),
    [jobs],
  );

  // Smart polling: ONLY runs while session is ready AND at least one job is queued or running.
  useEffect(() => {
    prevHadActiveJobsRef.current = hasActiveJobs;
    if (!isReady || !hasActiveJobs) {
      pollControllerRef.current?.abort();
      return;
    }
    const interval = window.setInterval(() => {
      void pollJobsOnly();
    }, 1500);
    return () => {
      window.clearInterval(interval);
      pollControllerRef.current?.abort();
    };
  }, [isReady, hasActiveJobs, pollJobsOnly]);

  const monitorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of monitors) {
      map.set(m.id, m.name);
    }
    return map;
  }, [monitors]);

  const jobCountsByStatus = useMemo(() => {
    const counts: Record<JobFilterValue, number> = {
      all: jobs.length,
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
      dead_letter: 0,
      canceled: 0,
    };
    for (const job of jobs) {
      counts[job.status] += 1;
    }
    return counts;
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    if (statusFilter === 'all') return jobs;
    return jobs.filter((j) => j.status === statusFilter);
  }, [jobs, statusFilter]);

  const selectedSourceCost = getSourceCreditCost(formSource);

  const resetDialogForm = () => {
    setFormName('');
    setFormSource('reddit');
    setFormKeywords('');
    setFormCompetitors('');
    setFormTargetUrl('');
    setFormCadence('60');
    setFormError(null);
  };

  const handleOpenDialog = () => {
    resetDialogForm();
    setDialogOpen(true);
  };

  const handleCreateMonitor = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const keywords = formKeywords
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const competitors = formCompetitors
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cadenceMinutes = Number.parseInt(formCadence, 10);

    if (!formName.trim()) {
      setFormError('Monitor name is required.');
      return;
    }
    if (keywords.length === 0) {
      setFormError('Enter at least one keyword (comma-separated).');
      return;
    }
    if (formSource === 'http_feed' && !formTargetUrl.trim()) {
      setFormError('HTTPS Feed URL is required for HTTP Feed monitors.');
      return;
    }
    if (!Number.isInteger(cadenceMinutes) || cadenceMinutes < 5) {
      setFormError('Cadence must be at least 5 minutes.');
      return;
    }

    const capturedVersion = sessionVersionRef.current;
    setFormSubmitting(true);
    try {
      const payload = {
        name: formName.trim(),
        source: formSource,
        keywords,
        competitors,
        targetUrl: formTargetUrl.trim() ? formTargetUrl.trim() : null,
        cadenceMinutes,
      };
      const res = await apiFetch<{ monitor: EnrichedMonitorDto }>(
        '/api/monitors',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': createClientIdempotencyKey('mon') },
          body: JSON.stringify(payload),
        },
      );
      if (capturedVersion !== sessionVersionRef.current) return;
      setMonitors((prev) => [res.monitor, ...prev]);
      setDialogOpen(false);
      setBannerSuccess(`Created monitor "${res.monitor.name}".`);
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setFormError(
        err instanceof ApiError
          ? `${err.message} (${err.code})`
          : 'Failed to create monitor.',
      );
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleToggleActive = async (monitor: EnrichedMonitorDto) => {
    const capturedVersion = sessionVersionRef.current;
    setBusyMonitorIds((prev) => ({ ...prev, [monitor.id]: true }));
    setBannerError(null);
    try {
      const res = await apiFetch<{ monitor: EnrichedMonitorDto }>(
        `/api/monitors/${monitor.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive: !monitor.isActive }),
        },
      );
      if (capturedVersion !== sessionVersionRef.current) return;
      setMonitors((prev) =>
        prev.map((m) => (m.id === monitor.id ? res.monitor : m)),
      );
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setBannerError(
        err instanceof ApiError
          ? err.message
          : 'Failed to update monitor state.',
      );
    } finally {
      setBusyMonitorIds((prev) => ({ ...prev, [monitor.id]: false }));
    }
  };

  const handleRunMonitor = async (monitor: EnrichedMonitorDto) => {
    const capturedVersion = sessionVersionRef.current;
    setBusyMonitorIds((prev) => ({ ...prev, [monitor.id]: true }));
    setBannerError(null);
    try {
      const res = await apiFetch<{ job: JobDto }>(
        `/api/monitors/${monitor.id}/run`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': createClientIdempotencyKey('run') },
          body: JSON.stringify({}),
        },
      );
      if (capturedVersion !== sessionVersionRef.current) return;
      setJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
      setBannerSuccess(
        `Queued job ${shortenId(res.job.id)} (${monitor.creditCost} credits reserved).`,
      );
      await refreshSession();
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setBannerError(
        err instanceof ApiError
          ? `${err.message} (${err.code})`
          : 'Failed to enqueue monitor run.',
      );
    } finally {
      setBusyMonitorIds((prev) => ({ ...prev, [monitor.id]: false }));
    }
  };

  const handleCancelJob = async (job: JobDto) => {
    const capturedVersion = sessionVersionRef.current;
    setBusyJobIds((prev) => ({ ...prev, [job.id]: true }));
    setBannerError(null);
    try {
      const res = await apiFetch<{
        job: JobDto;
        creditRefunded: boolean;
        refundedCredits?: number;
      }>(`/api/jobs/${job.id}/cancel`, { method: 'POST' });
      if (capturedVersion !== sessionVersionRef.current) return;
      setJobs((prev) => prev.map((j) => (j.id === job.id ? res.job : j)));
      if (res.creditRefunded) {
        const refunded = res.refundedCredits ?? res.job.creditCost;
        setBannerSuccess(
          `Canceled ${shortenId(job.id)} · refunded ${refunded} ${refunded === 1 ? 'credit' : 'credits'}.`,
        );
      } else {
        setBannerSuccess(`Canceled ${shortenId(job.id)}.`);
      }
      await refreshSession();
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setBannerError(
        err instanceof ApiError
          ? `${err.message} (${err.code})`
          : 'Failed to cancel job.',
      );
      await fetchAll(false);
    } finally {
      setBusyJobIds((prev) => ({ ...prev, [job.id]: false }));
    }
  };

  const handleRetryJob = async (job: JobDto) => {
    const capturedVersion = sessionVersionRef.current;
    setBusyJobIds((prev) => ({ ...prev, [job.id]: true }));
    setBannerError(null);
    try {
      const res = await apiFetch<{
        originalJob: JobDto;
        job: JobDto;
      }>(`/api/jobs/${job.id}/retry`, {
        method: 'POST',
        headers: { 'Idempotency-Key': createClientIdempotencyKey('retry') },
        body: JSON.stringify({}),
      });
      if (capturedVersion !== sessionVersionRef.current) return;
      setJobs((prev) => {
        const updated = prev.map((j) =>
          j.id === res.originalJob.id ? res.originalJob : j,
        );
        return [res.job, ...updated.filter((j) => j.id !== res.job.id)];
      });
      setBannerSuccess(
        `Retried ${shortenId(job.id)} as new job ${shortenId(res.job.id)} (${res.job.creditCost} credits reserved).`,
      );
      await refreshSession();
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setBannerError(
        err instanceof ApiError
          ? `${err.message} (${err.code})`
          : 'Failed to retry job.',
      );
      await fetchAll(false);
    } finally {
      setBusyJobIds((prev) => ({ ...prev, [job.id]: false }));
    }
  };

  const activeMonitorCount = monitors.filter((m) => m.isActive).length;

  return (
    <div data-testid="page-monitors" className="space-y-6 min-w-0">
      {/* Header Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-primary">
              Signal Monitors & Queue
            </h2>
            <Badge variant="outline">
              {activeMonitorCount} / {monitors.length} Active
            </Badge>
            {hasActiveJobs ? (
              <Badge variant="accent">
                <Loader2 className="h-3 w-3 animate-spin" />
                Live Polling
              </Badge>
            ) : (
              <Badge variant="default">Idle</Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-secondary">
            Every run atomically reserves weighted credits and enqueues a job in a single transaction.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void fetchAll(true)}
            disabled={refreshing}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={isViewer ? 0 : -1} className="inline-flex">
                <Button
                  data-testid="new-monitor-btn"
                  size="sm"
                  onClick={handleOpenDialog}
                  disabled={isViewer}
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Monitor
                </Button>
              </span>
            </TooltipTrigger>
            {isViewer ? (
              <TooltipContent>Viewer role cannot create monitors (403).</TooltipContent>
            ) : (
              <TooltipContent>Create a weighted buying-signal watcher</TooltipContent>
            )}
          </Tooltip>
        </div>
      </div>

      {bannerError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger-ink"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{bannerError}</span>
        </div>
      ) : null}

      {bannerSuccess ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-success/30 bg-success-soft px-4 py-3 text-xs text-success-ink"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{bannerSuccess}</span>
        </div>
      ) : null}

      {/* Monitors Grid */}
      {loading && monitors.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </div>
      ) : monitors.length === 0 ? (
        <Card>
          <CardContent flush className="px-5 py-12 text-center">
            <p className="text-sm font-medium text-primary">No monitors configured</p>
            <p className="mt-1 text-xs text-secondary">
              Create your first buying-signal watcher to start collecting opportunities.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {monitors.map((monitor) => {
            const busy = Boolean(busyMonitorIds[monitor.id]);
            const safeFeedUrl = safeExternalHref(monitor.targetUrl);
            return (
              <Card
                key={monitor.id}
                data-testid={`monitor-card-${monitor.id}`}
                className={cn(
                  'flex flex-col justify-between transition-colors',
                  !monitor.isActive && 'opacity-80',
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline">
                          {formatSourceLabel(monitor.source)}
                        </Badge>
                        <Badge variant="accent" className="font-mono tabular-nums">
                          <Coins className="h-3 w-3" />
                          {monitor.creditCost} cr / run
                        </Badge>
                      </div>
                      <CardTitle className="mt-2 truncate" title={monitor.name}>
                        {monitor.name}
                      </CardTitle>
                    </div>
                    <Switch
                      checked={monitor.isActive}
                      onCheckedChange={() => void handleToggleActive(monitor)}
                      disabled={isViewer || busy}
                      aria-label={`Toggle monitor ${monitor.name}`}
                    />
                  </div>
                </CardHeader>

                <CardContent className="space-y-3 flex-1 flex flex-col justify-between">
                  <div className="space-y-2.5">
                    {/* Keywords */}
                    <div className="flex flex-wrap gap-1.5">
                      {monitor.keywords.slice(0, 5).map((kw) => (
                        <span
                          key={kw}
                          className="rounded-md bg-elevated px-2 py-0.5 text-[11px] font-medium text-secondary"
                        >
                          {kw}
                        </span>
                      ))}
                      {monitor.keywords.length > 5 ? (
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[11px] text-secondary">
                          +{monitor.keywords.length - 5}
                        </span>
                      ) : null}
                    </div>

                    {/* Competitors */}
                    {monitor.competitors.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-secondary">
                        <span className="font-medium text-primary">Competitors:</span>
                        {monitor.competitors.map((comp) => (
                          <span
                            key={comp}
                            className="rounded border border-subtle px-1.5 py-0.5 text-[10px] font-medium"
                          >
                            {comp}
                          </span>
                        ))}
                      </div>
                    ) : null}

                    {/* Target URL for http_feed */}
                    {safeFeedUrl ? (
                      <div className="flex items-center gap-1.5 text-[11px] text-secondary min-w-0">
                        <Globe className="h-3.5 w-3.5 shrink-0 text-accent" />
                        <a
                          href={safeFeedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="truncate font-mono hover:text-accent transition-colors"
                        >
                          {safeFeedUrl}
                        </a>
                      </div>
                    ) : null}
                  </div>

                  {/* Card Footer Metadata & Run Now */}
                  <div className="pt-3 border-t border-subtle flex items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5 text-[11px] text-secondary">
                      <div className="flex items-center gap-1.5">
                        <Clock className="h-3 w-3 shrink-0" />
                        <span>Every {formatCadence(monitor.cadenceMinutes)}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {monitor.lastJob ? (
                          <Badge
                            variant={jobStatusBadgeVariant(monitor.lastJob.status)}
                            size="sm"
                          >
                            {formatJobStatusLabel(monitor.lastJob.status)}
                          </Badge>
                        ) : (
                          <span>Never run</span>
                        )}
                        <span className="truncate tabular-nums">
                          {formatRelativeTime(monitor.lastRunAt ?? monitor.lastJob?.createdAt)}
                        </span>
                      </div>
                    </div>

                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span tabIndex={isViewer ? 0 : -1} className="inline-flex shrink-0">
                          <Button
                            data-testid={`monitor-run-btn-${monitor.id}`}
                            size="sm"
                            variant="outline"
                            onClick={() => void handleRunMonitor(monitor)}
                            disabled={isViewer || busy}
                          >
                            {busy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Play className="h-3.5 w-3.5" />
                            )}
                            Run Now
                          </Button>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent>
                        {isViewer
                          ? 'Viewer role cannot trigger monitor runs (403).'
                          : `Reserve ${monitor.creditCost} credits and enqueue job`}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Transactional Job Queue */}
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>Transactional Job Queue</CardTitle>
              <CardDescription>
                Inspect queue attempts, cancel queued runs for instant refund, or paid-retry terminal jobs.
              </CardDescription>
            </div>
            <div className="text-[11px] font-mono text-secondary tabular-nums">
              {filteredJobs.length} shown · {jobs.length} total
            </div>
          </div>

          <Tabs
            value={statusFilter}
            onValueChange={(value) => setStatusFilter(value as JobFilterValue)}
          >
            <TabsList className="w-full justify-start overflow-x-auto flex-nowrap sm:flex-wrap">
              {JOB_FILTER_OPTIONS.map((status) => (
                <TabsTrigger
                  key={status}
                  value={status}
                  data-testid={`jobs-filter-${status}`}
                  className="shrink-0"
                >
                  <span>{status === 'all' ? 'All' : formatJobStatusLabel(status)}</span>
                  <span className="rounded-full bg-elevated px-1.5 text-[10px] font-mono tabular-nums text-secondary">
                    {jobCountsByStatus[status]}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </CardHeader>

        <CardContent flush>
          <div className="overflow-x-auto" data-testid="jobs-table">
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-y border-subtle bg-elevated/40 text-[11px] font-medium uppercase tracking-wider text-secondary">
                  <th className="py-2.5 pl-5 pr-3">Job ID</th>
                  <th className="py-2.5 px-3">Monitor</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Attempts</th>
                  <th className="py-2.5 px-3">Cost</th>
                  <th className="py-2.5 px-3">Details</th>
                  <th className="py-2.5 px-3">Created</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {loading && jobs.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-5">
                      <Skeleton className="h-10 w-full" />
                    </td>
                  </tr>
                ) : filteredJobs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className="px-5 py-8 text-center text-xs text-secondary"
                    >
                      No jobs match the selected status filter.
                    </td>
                  </tr>
                ) : (
                  filteredJobs.map((job) => {
                    const busy = Boolean(busyJobIds[job.id]);
                    const isQueued = job.status === 'queued';
                    const isTerminalRetryable =
                      job.status === 'failed' || job.status === 'dead_letter';
                    const alreadyRetried = Boolean(job.retriedByJobId);
                    const detailText = summarizeJobResult(job);

                    return (
                      <tr
                        key={job.id}
                        data-testid={`job-row-${job.id}`}
                        className="hover:bg-elevated/35 transition-colors"
                      >
                        <td className="py-3 pl-5 pr-3 font-mono text-[11px] text-primary whitespace-nowrap">
                          {shortenId(job.id, 10)}
                        </td>
                        <td className="py-3 px-3 max-w-[200px]">
                          <span className="block truncate font-medium text-primary">
                            {job.monitorId
                              ? (monitorNameById.get(job.monitorId) ??
                                shortenId(job.monitorId))
                              : 'System Batch'}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <Badge variant={jobStatusBadgeVariant(job.status)}>
                            {job.status === 'running' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : null}
                            {formatJobStatusLabel(job.status)}
                          </Badge>
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap text-secondary">
                          {job.attempts} / {job.maxAttempts}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums whitespace-nowrap text-primary">
                          {job.creditCost} cr
                        </td>
                        <td className="py-3 px-3 max-w-[260px]">
                          {detailText ? (
                            <span
                              className={cn(
                                'block truncate text-[11px]',
                                job.lastError ? 'text-danger' : 'text-secondary',
                              )}
                              title={detailText}
                            >
                              {detailText}
                            </span>
                          ) : (
                            <span className="text-[11px] text-secondary">—</span>
                          )}
                          {alreadyRetried && job.retriedByJobId ? (
                            <span className="mt-0.5 block font-mono text-[10px] text-secondary">
                              Retried → {shortenId(job.retriedByJobId)}
                            </span>
                          ) : null}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-secondary tabular-nums">
                          {formatRelativeTime(job.createdAt)}
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {isQueued ? (
                              <Button
                                data-testid={`job-cancel-btn-${job.id}`}
                                size="xs"
                                variant="danger"
                                onClick={() => void handleCancelJob(job)}
                                disabled={isViewer || busy}
                              >
                                <XCircle className="h-3 w-3" />
                                Cancel
                              </Button>
                            ) : null}

                            {isTerminalRetryable ? (
                              <Button
                                data-testid={`job-retry-btn-${job.id}`}
                                size="xs"
                                variant="outline"
                                onClick={() => void handleRetryJob(job)}
                                disabled={isViewer || busy || alreadyRetried}
                              >
                                <RotateCcw className="h-3 w-3" />
                                {alreadyRetried ? 'Retried' : 'Retry'}
                              </Button>
                            ) : null}

                            {!isQueued && !isTerminalRetryable ? (
                              <span className="text-[11px] text-secondary">—</span>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* New Monitor Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent data-testid="monitor-dialog" className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Signal Monitor</DialogTitle>
            <DialogDescription>
              Configure a channel watcher with weighted credit cost enforcement and SSRF validation.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateMonitor} noValidate className="mt-4 space-y-4">
            {formError ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-ink"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label
                htmlFor="monitor-name-input"
                className="text-xs font-medium text-primary"
              >
                Monitor Name
              </label>
              <Input
                id="monitor-name-input"
                data-testid="monitor-name-input"
                placeholder="e.g. TraceGrid Overage Complaints"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                maxLength={120}
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-primary">
                  Signal Source
                </label>
                <Select
                  value={formSource}
                  onValueChange={(value) => setFormSource(value as SignalSource)}
                >
                  <SelectTrigger data-testid="monitor-source-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SIGNAL_SOURCES.map((source) => (
                      <SelectItem key={source} value={source}>
                        {formatSourceLabel(source)} ({getSourceCreditCost(source)} cr)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="monitor-cadence-input"
                  className="text-xs font-medium text-primary"
                >
                  Cadence (Minutes)
                </label>
                <Input
                  id="monitor-cadence-input"
                  type="number"
                  min={5}
                  max={10080}
                  value={formCadence}
                  onChange={(e) => setFormCadence(e.target.value)}
                  className="font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="monitor-keywords-input"
                className="text-xs font-medium text-primary"
              >
                Keywords <span className="text-secondary font-normal">(comma-separated)</span>
              </label>
              <Input
                id="monitor-keywords-input"
                data-testid="monitor-keywords-input"
                placeholder="opentelemetry, pricing spike, alternative"
                value={formKeywords}
                onChange={(e) => setFormKeywords(e.target.value)}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="monitor-competitors-input"
                className="text-xs font-medium text-primary"
              >
                Competitors <span className="text-secondary font-normal">(optional, comma-separated)</span>
              </label>
              <Input
                id="monitor-competitors-input"
                placeholder="TraceGrid, AlertStack"
                value={formCompetitors}
                onChange={(e) => setFormCompetitors(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="monitor-feed-url-input"
                className="text-xs font-medium text-primary"
              >
                HTTPS Feed URL{' '}
                <span className="text-secondary font-normal">
                  {formSource === 'http_feed' ? '(required)' : '(optional)'}
                </span>
              </label>
              <Input
                id="monitor-feed-url-input"
                data-testid="monitor-feed-url-input"
                type="url"
                placeholder="https://status.example.com/feed.xml"
                value={formTargetUrl}
                onChange={(e) => setFormTargetUrl(e.target.value)}
                className="font-mono text-xs"
                required={formSource === 'http_feed'}
              />
              <p className="text-[11px] text-secondary leading-relaxed">
                Enforces HTTPS port 443 and pinned DNS SSRF blocklists.
                {formSource === 'http_feed' && !session?.settings.allowHttpFeed
                  ? ' Note: HTTP Feed connector is currently disabled in Workspace Settings (Owner toggle).'
                  : ''}
              </p>
            </div>

            {/* Live Cost Preview */}
            <div className="flex items-center justify-between rounded-lg border border-accent/25 bg-accent-soft px-3.5 py-2.5">
              <div className="text-xs text-primary">
                <p className="font-medium">Weighted Run Cost Preview</p>
                <p className="text-[11px] text-secondary">
                  Reserved atomically per run · refunded on terminal failure
                </p>
              </div>
              <span className="font-mono text-base font-semibold text-accent tabular-nums">
                {selectedSourceCost} cr
              </span>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setDialogOpen(false)}
                disabled={formSubmitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                data-testid="monitor-submit-btn"
                disabled={formSubmitting || isViewer}
              >
                {formSubmitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Creating…
                  </>
                ) : (
                  'Create Monitor'
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
