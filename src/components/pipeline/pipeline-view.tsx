'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Link from 'next/link';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  CheckCircle2,
  Download,
  FileJson,
  History,
  KanbanSquare,
  Loader2,
  RefreshCw,
  Search,
  Table as TableIcon,
} from 'lucide-react';
import { getAllowedNextStages } from '@/core/crm/state-machine';
import {
  LEAD_STAGES,
  PRIORITIES,
  type BuyingStage,
  type LeadStage,
  type Priority,
  type Role,
  type SignalSource,
} from '@/core/shared/domain-types';
import { ApiError, apiFetch } from '@/lib/client/api-client';
import {
  cn,
  formatCurrencyUsd,
  formatDateTime,
  formatPriorityLabel,
  formatRelativeTime,
  formatSourceLabel,
  humanizeSlug,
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
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';

interface CrmLeadDto {
  id: string;
  tenantId: string;
  signalId: string | null;
  triageId: string | null;
  companyOrHandle: string;
  title: string;
  source: string;
  stage: LeadStage;
  estimatedValueUsd: number;
  notes: string;
  nextAction: string | null;
  approvedReplySnapshot: string | null;
  replyApprovedAt: string | null;
  replyCopiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface CrmAuditLogDto {
  id: string;
  tenantId: string;
  actorRole: Role;
  entityType: string;
  entityId: string;
  action: string;
  fromState: string | null;
  toState: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

interface LeadDetailResponseDto {
  lead: CrmLeadDto;
  triage: {
    id: string;
    intentScore: number;
    buyingStage: BuyingStage;
    priority: Priority;
  } | null;
  signal: {
    id: string;
    source: SignalSource;
    url: string;
    author: string;
    community: string;
    title: string;
  } | null;
  auditLogs: CrmAuditLogDto[];
}

interface LeadsResponseDto {
  leads: CrmLeadDto[];
}

type SortKey = 'companyOrHandle' | 'title' | 'source' | 'stage' | 'estimatedValueUsd' | 'updatedAt';
type SortDir = 'asc' | 'desc';

const STAGE_DOT_CLASS: Record<LeadStage, string> = {
  New: 'bg-info',
  Qualified: 'bg-accent',
  Contacted: 'bg-warning',
  Booked: 'bg-success',
  Archived: 'bg-secondary/50',
};

const STAGE_BADGE_VARIANT: Record<LeadStage, BadgeVariant> = {
  New: 'info',
  Qualified: 'accent',
  Contacted: 'warning',
  Booked: 'success',
  Archived: 'default',
};

function getSelectableStages(currentStage: LeadStage): LeadStage[] {
  return [currentStage, ...getAllowedNextStages(currentStage)];
}

export function PipelineView() {
  const { isReady, isViewer, refreshSession, sessionVersion } = useSession();

  const [viewMode, setViewMode] = useState<'kanban' | 'table'>('kanban');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<'all' | Priority>('all');

  const [leads, setLeads] = useState<CrmLeadDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [movingLeadId, setMovingLeadId] = useState<string | null>(null);

  // Table sort state
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  // Lead detail dialog state
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detail, setDetail] = useState<LeadDetailResponseDto | null>(null);

  const [editStage, setEditStage] = useState<LeadStage>('New');
  const [editValueUsd, setEditValueUsd] = useState('0');
  const [editNextAction, setEditNextAction] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingDetail, setSavingDetail] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const sessionVersionRef = useRef(sessionVersion);
  const listSeqRef = useRef(0);
  const listControllerRef = useRef<AbortController | null>(null);
  const detailControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    sessionVersionRef.current = sessionVersion;
  }, [sessionVersion]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput]);

  useEffect(() => {
    // Close open detail dialog cleanly on workspace switch
    detailControllerRef.current?.abort();
    setActiveLeadId(null);
    setDetail(null);
    setSaveMessage(null);
    setSaveError(null);
  }, [sessionVersion]);

  const loadLeads = useCallback(
    async (isRefresh = false) => {
      listControllerRef.current?.abort();
      const controller = new AbortController();
      listControllerRef.current = controller;
      const seq = ++listSeqRef.current;
      const capturedVersion = sessionVersionRef.current;

      if (isRefresh) setRefreshing(true);

      const params = new URLSearchParams();
      params.set('limit', '100');
      if (priorityFilter !== 'all') {
        params.set('priority', priorityFilter);
      }
      if (debouncedQuery.length > 0) {
        params.set('q', debouncedQuery);
      }

      try {
        const res = await apiFetch<LeadsResponseDto>(
          `/api/leads?${params.toString()}`,
          { signal: controller.signal },
        );
        if (
          controller.signal.aborted ||
          seq !== listSeqRef.current ||
          capturedVersion !== sessionVersionRef.current
        ) {
          return;
        }
        setLeads(res.leads);
        setError(null);
      } catch (err) {
        if (
          controller.signal.aborted ||
          seq !== listSeqRef.current ||
          capturedVersion !== sessionVersionRef.current
        ) {
          return;
        }
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to load CRM pipeline leads.',
        );
      } finally {
        if (
          !controller.signal.aborted &&
          seq === listSeqRef.current &&
          capturedVersion === sessionVersionRef.current
        ) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [priorityFilter, debouncedQuery],
  );

  useEffect(() => {
    if (!isReady) return;
    void loadLeads(false);
    return () => {
      listControllerRef.current?.abort();
      detailControllerRef.current?.abort();
    };
  }, [isReady, loadLeads, sessionVersion]);

  const loadLeadDetail = useCallback(async (leadId: string) => {
    detailControllerRef.current?.abort();
    const controller = new AbortController();
    detailControllerRef.current = controller;
    const capturedVersion = sessionVersionRef.current;

    setDetailLoading(true);
    setDetailError(null);
    setSaveMessage(null);
    setSaveError(null);

    try {
      const res = await apiFetch<LeadDetailResponseDto>(
        `/api/leads/${encodeURIComponent(leadId)}`,
        { signal: controller.signal },
      );
      if (
        controller.signal.aborted ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setDetail(res);
      setEditStage(res.lead.stage);
      setEditValueUsd(String(res.lead.estimatedValueUsd));
      setEditNextAction(res.lead.nextAction ?? '');
      setEditNotes(res.lead.notes);
    } catch (err) {
      if (
        controller.signal.aborted ||
        capturedVersion !== sessionVersionRef.current
      ) {
        return;
      }
      setDetailError(
        err instanceof ApiError
          ? err.message
          : 'Unable to load lead details.',
      );
    } finally {
      if (
        !controller.signal.aborted &&
        capturedVersion === sessionVersionRef.current
      ) {
        setDetailLoading(false);
      }
    }
  }, []);

  const handleOpenDetail = useCallback(
    (leadId: string) => {
      setActiveLeadId(leadId);
      setDetail(null);
      void loadLeadDetail(leadId);
    },
    [loadLeadDetail],
  );

  const handleStageChange = useCallback(
    async (lead: CrmLeadDto, nextStage: LeadStage) => {
      if (isViewer || nextStage === lead.stage) return;
      const capturedVersion = sessionVersionRef.current;
      setMovingLeadId(lead.id);
      setError(null);
      try {
        const res = await apiFetch<{ lead: CrmLeadDto }>(
          `/api/leads/${encodeURIComponent(lead.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ stage: nextStage }),
          },
        );
        if (capturedVersion !== sessionVersionRef.current) return;
        setLeads((prev) =>
          prev.map((item) => (item.id === lead.id ? res.lead : item)),
        );
        if (activeLeadId === lead.id) {
          void loadLeadDetail(lead.id);
        }
        void refreshSession();
      } catch (err) {
        if (capturedVersion !== sessionVersionRef.current) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to update lead stage.',
        );
      } finally {
        if (capturedVersion === sessionVersionRef.current) {
          setMovingLeadId(null);
        }
      }
    },
    [isViewer, activeLeadId, loadLeadDetail, refreshSession],
  );

  const handleSaveDetail = useCallback(async () => {
    if (!detail || isViewer) return;
    const trimmedValue = editValueUsd.trim();
    if (trimmedValue === '') {
      setSaveError('Estimated value must be a whole number between 0 and 100,000,000.');
      return;
    }
    const parsedValue = Number(trimmedValue);
    if (
      !Number.isInteger(parsedValue) ||
      parsedValue < 0 ||
      parsedValue > 100_000_000
    ) {
      setSaveError('Estimated value must be a whole number between 0 and 100,000,000.');
      return;
    }

    const patch: Record<string, unknown> = {};
    if (editStage !== detail.lead.stage) {
      patch.stage = editStage;
    }
    if (parsedValue !== detail.lead.estimatedValueUsd) {
      patch.estimatedValueUsd = parsedValue;
    }
    const normalizedNext = editNextAction.trim();
    const prevNext = (detail.lead.nextAction ?? '').trim();
    if (normalizedNext !== prevNext) {
      patch.nextAction = normalizedNext.length > 0 ? normalizedNext : null;
    }
    if (editNotes !== detail.lead.notes) {
      patch.notes = editNotes;
    }

    if (Object.keys(patch).length === 0) {
      setSaveMessage('No changes to save.');
      return;
    }

    const capturedVersion = sessionVersionRef.current;
    setSavingDetail(true);
    setSaveError(null);
    setSaveMessage(null);

    try {
      const res = await apiFetch<{ lead: CrmLeadDto }>(
        `/api/leads/${encodeURIComponent(detail.lead.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        },
      );
      if (capturedVersion !== sessionVersionRef.current) return;
      setLeads((prev) =>
        prev.map((item) => (item.id === res.lead.id ? res.lead : item)),
      );
      await loadLeadDetail(res.lead.id);
      if (capturedVersion !== sessionVersionRef.current) return;
      setSaveMessage('Lead updated and audit log recorded.');
      void refreshSession();
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setSaveError(
        err instanceof ApiError ? err.message : 'Unable to save lead changes.',
      );
    } finally {
      if (capturedVersion === sessionVersionRef.current) {
        setSavingDetail(false);
      }
    }
  }, [
    detail,
    isViewer,
    editStage,
    editValueUsd,
    editNextAction,
    editNotes,
    loadLeadDetail,
    refreshSession,
  ]);

  const leadsByStage = useMemo(() => {
    const grouped: Record<LeadStage, CrmLeadDto[]> = {
      New: [],
      Qualified: [],
      Contacted: [],
      Booked: [],
      Archived: [],
    };
    for (const lead of leads) {
      grouped[lead.stage].push(lead);
    }
    return grouped;
  }, [leads]);

  const sortedLeads = useMemo(() => {
    const copy = [...leads];
    const dir = sortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      switch (sortKey) {
        case 'estimatedValueUsd':
          return (a.estimatedValueUsd - b.estimatedValueUsd) * dir;
        case 'updatedAt':
          return (
            (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) *
            dir
          );
        case 'stage':
          return (LEAD_STAGES.indexOf(a.stage) - LEAD_STAGES.indexOf(b.stage)) * dir;
        default:
          return a[sortKey].localeCompare(b[sortKey]) * dir;
      }
    });
    return copy;
  }, [leads, sortKey, sortDir]);

  const handleSort = useCallback(
    (key: SortKey) => {
      if (sortKey === key) {
        setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
      } else {
        setSortKey(key);
        setSortDir(key === 'estimatedValueUsd' || key === 'updatedAt' ? 'desc' : 'asc');
      }
    },
    [sortKey],
  );

  const activePipelineUsd = useMemo(
    () =>
      leads
        .filter((l) => l.stage !== 'Archived')
        .reduce((sum, l) => sum + l.estimatedValueUsd, 0),
    [leads],
  );

  const detailSafeSignalUrl = safeExternalHref(detail?.signal?.url);

  function renderSortIcon(key: SortKey) {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 text-secondary/70" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-accent" />
    ) : (
      <ArrowDown className="h-3 w-3 text-accent" />
    );
  }

  return (
    <div data-testid="page-pipeline" className="space-y-4 min-w-0">
      {/* Header & Actions */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-primary">
              CRM Pipeline
            </h2>
            <Badge variant="outline" className="font-mono tabular-nums">
              {leads.length} leads
            </Badge>
            <Badge variant="accent" className="font-mono tabular-nums">
              {formatCurrencyUsd(activePipelineUsd)} active
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-secondary">
            State-machine guarded stages, immutable audit history, and formula-safe RFC-4180 CSV/JSON exports.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadLeads(true)}
            disabled={refreshing}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a
              data-testid="pipeline-export-csv-btn"
              href="/api/leads/export?format=csv"
              download
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </a>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a
              data-testid="pipeline-export-json-btn"
              href="/api/leads/export?format=json"
              download
            >
              <FileJson className="h-3.5 w-3.5" />
              Export JSON
            </a>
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

      {/* View Switcher & Filters */}
      <Tabs
        value={viewMode}
        onValueChange={(value) => setViewMode(value as 'kanban' | 'table')}
        className="space-y-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            <TabsTrigger data-testid="pipeline-view-kanban" value="kanban">
              <KanbanSquare className="h-3.5 w-3.5" />
              Kanban
            </TabsTrigger>
            <TabsTrigger data-testid="pipeline-view-table" value="table">
              <TableIcon className="h-3.5 w-3.5" />
              Table
            </TabsTrigger>
          </TabsList>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center min-w-0">
            <div className="relative sm:w-64">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search company, title, or notes..."
                className="h-8! pl-8 text-xs"
                aria-label="Search CRM leads"
              />
            </div>

            <div className="w-full sm:w-[144px] shrink-0">
              <Select
                value={priorityFilter}
                onValueChange={(value) => setPriorityFilter(value as 'all' | Priority)}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Filter leads by priority"
                >
                  <SelectValue placeholder="All Priorities" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Priorities</SelectItem>
                  {PRIORITIES.map((priority) => (
                    <SelectItem key={priority} value={priority}>
                      {formatPriorityLabel(priority)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Kanban View */}
        <TabsContent value="kanban" className="mt-0">
          {loading && leads.length === 0 ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
              {LEAD_STAGES.map((stage) => (
                <Skeleton key={stage} className="h-64 w-full" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 items-start">
              {LEAD_STAGES.map((stage) => {
                const items = leadsByStage[stage];
                const stageTotal = items.reduce(
                  (sum, l) => sum + l.estimatedValueUsd,
                  0,
                );
                return (
                  <div
                    key={stage}
                    data-testid={`pipeline-column-${stage}`}
                    className="rounded-xl border border-subtle bg-elevated/45 p-2.5 space-y-2.5 min-w-0"
                  >
                    <div className="flex items-center justify-between gap-2 px-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={cn(
                            'h-2 w-2 rounded-full shrink-0',
                            STAGE_DOT_CLASS[stage],
                          )}
                        />
                        <h3 className="text-xs font-semibold text-primary truncate">
                          {stage}
                        </h3>
                        <span className="rounded-full bg-surface border border-subtle px-1.5 py-0 font-mono text-[10px] font-medium text-secondary tabular-nums">
                          {items.length}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] font-medium text-secondary tabular-nums shrink-0">
                        {formatCurrencyUsd(stageTotal)}
                      </span>
                    </div>

                    <div className="space-y-2">
                      {items.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-subtle px-2.5 py-5 text-center text-[11px] text-secondary">
                          No leads
                        </div>
                      ) : (
                        items.map((lead) => {
                          const stageOptions = getSelectableStages(lead.stage);
                          const isBusy = movingLeadId === lead.id;
                          return (
                            <div
                              key={lead.id}
                              data-testid={`lead-card-${lead.id}`}
                              className="surface-card rounded-lg p-3 space-y-2.5 min-w-0"
                            >
                              <div className="space-y-1 min-w-0">
                                <div className="flex items-start justify-between gap-1.5">
                                  <span className="text-xs font-semibold text-primary truncate">
                                    {lead.companyOrHandle}
                                  </span>
                                  <span className="font-mono text-[11px] font-semibold text-primary tabular-nums shrink-0">
                                    {formatCurrencyUsd(lead.estimatedValueUsd)}
                                  </span>
                                </div>
                                <p className="text-[11px] text-secondary leading-snug line-clamp-2">
                                  {lead.title}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-1">
                                <Badge variant="outline" size="sm">
                                  {formatSourceLabel(lead.source)}
                                </Badge>
                                {lead.approvedReplySnapshot ? (
                                  <Badge variant="success" size="sm">
                                    Reply Approved
                                  </Badge>
                                ) : null}
                              </div>

                              {lead.nextAction ? (
                                <p className="text-[10px] text-secondary line-clamp-1">
                                  Next: {lead.nextAction}
                                </p>
                              ) : null}

                              <div className="pt-2 border-t border-subtle flex items-center gap-1.5">
                                <div className="flex-1 min-w-0">
                                  <Select
                                    value={lead.stage}
                                    onValueChange={(value) =>
                                      void handleStageChange(lead, value as LeadStage)
                                    }
                                    disabled={isViewer || isBusy}
                                  >
                                    <SelectTrigger
                                      data-testid={`lead-stage-select-${lead.id}`}
                                      size="sm"
                                      className="h-7! px-2! text-[11px]"
                                      aria-label={`Change stage for ${lead.companyOrHandle}`}
                                    >
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {stageOptions.map((option) => (
                                        <SelectItem
                                          key={option}
                                          value={option}
                                          className="text-xs"
                                        >
                                          {option}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => handleOpenDetail(lead.id)}
                                  className="h-7 px-2 text-[11px] shrink-0"
                                >
                                  Inspect
                                </Button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* Table View */}
        <TabsContent value="table" className="mt-0">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle>Pipeline Ledger View</CardTitle>
              <CardDescription>
                Sortable tabular breakdown of all active and archived CRM opportunities.
              </CardDescription>
            </CardHeader>
            <CardContent flush>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-y border-subtle bg-elevated/40 text-[11px] font-medium uppercase tracking-wider text-secondary">
                      <th className="py-2.5 pl-5 pr-3">
                        <button
                          type="button"
                          onClick={() => handleSort('companyOrHandle')}
                          className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-primary"
                        >
                          Account {renderSortIcon('companyOrHandle')}
                        </button>
                      </th>
                      <th className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => handleSort('title')}
                          className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-primary"
                        >
                          Opportunity {renderSortIcon('title')}
                        </button>
                      </th>
                      <th className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => handleSort('source')}
                          className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-primary"
                        >
                          Source {renderSortIcon('source')}
                        </button>
                      </th>
                      <th className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => handleSort('stage')}
                          className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-primary"
                        >
                          Stage {renderSortIcon('stage')}
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleSort('estimatedValueUsd')}
                          className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-primary"
                        >
                          Est. Value {renderSortIcon('estimatedValueUsd')}
                        </button>
                      </th>
                      <th className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => handleSort('updatedAt')}
                          className="inline-flex items-center gap-1 uppercase cursor-pointer hover:text-primary"
                        >
                          Updated {renderSortIcon('updatedAt')}
                        </button>
                      </th>
                      <th className="py-2.5 pl-3 pr-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-subtle">
                    {sortedLeads.length === 0 ? (
                      <tr>
                        <td
                          colSpan={7}
                          className="px-5 py-10 text-center text-xs text-secondary"
                        >
                          No leads match your active filters.
                        </td>
                      </tr>
                    ) : (
                      sortedLeads.map((lead) => {
                        const stageOptions = getSelectableStages(lead.stage);
                        const isBusy = movingLeadId === lead.id;
                        return (
                          <tr
                            key={lead.id}
                            className="hover:bg-elevated/40 transition-colors"
                          >
                            <td className="py-3 pl-5 pr-3 font-medium text-primary whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span>{lead.companyOrHandle}</span>
                                {lead.approvedReplySnapshot ? (
                                  <Badge variant="success" size="sm">
                                    Approved
                                  </Badge>
                                ) : null}
                              </div>
                            </td>
                            <td className="py-3 px-3 max-w-[280px]">
                              <span className="line-clamp-1 text-secondary">
                                {lead.title}
                              </span>
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <Badge variant="outline" size="sm">
                                {formatSourceLabel(lead.source)}
                              </Badge>
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <div className="w-[132px]">
                                <Select
                                  value={lead.stage}
                                  onValueChange={(value) =>
                                    void handleStageChange(lead, value as LeadStage)
                                  }
                                  disabled={isViewer || isBusy}
                                >
                                  <SelectTrigger
                                    data-testid={`lead-stage-select-${lead.id}`}
                                    size="sm"
                                    className="h-7! px-2! text-[11px]"
                                    aria-label={`Change stage for ${lead.companyOrHandle}`}
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {stageOptions.map((option) => (
                                      <SelectItem
                                        key={option}
                                        value={option}
                                        className="text-xs"
                                      >
                                        {option}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            </td>
                            <td className="py-3 px-3 text-right font-mono font-semibold text-primary tabular-nums whitespace-nowrap">
                              {formatCurrencyUsd(lead.estimatedValueUsd)}
                            </td>
                            <td className="py-3 px-3 text-secondary tabular-nums whitespace-nowrap">
                              {formatRelativeTime(lead.updatedAt)}
                            </td>
                            <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() => handleOpenDetail(lead.id)}
                              >
                                Inspect
                              </Button>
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
        </TabsContent>
      </Tabs>

      {/* Lead Detail Dialog */}
      <Dialog
        open={activeLeadId !== null}
        onOpenChange={(open) => {
          if (!open) {
            detailControllerRef.current?.abort();
            setActiveLeadId(null);
            setDetail(null);
            setSaveMessage(null);
            setSaveError(null);
          }
        }}
      >
        <DialogContent
          data-testid="lead-detail-dialog"
          className="max-w-2xl!"
        >
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle>
                {detail?.lead.companyOrHandle ?? 'Lead Detail'}
              </DialogTitle>
              {detail ? (
                <Badge variant={STAGE_BADGE_VARIANT[detail.lead.stage]}>
                  {detail.lead.stage}
                </Badge>
              ) : null}
            </div>
            <DialogDescription>
              {detail?.lead.title ??
                'Inspect opportunity metadata, update deal notes, and review the immutable audit log.'}
            </DialogDescription>
          </DialogHeader>

          {detailLoading && !detail ? (
            <div className="space-y-3 py-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : detailError ? (
            <div
              role="alert"
              className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-xs text-danger-ink"
            >
              {detailError}
            </div>
          ) : detail ? (
            <div className="space-y-4 mt-2">
              {/* Source Signal Context */}
              {detail.signal ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated/45 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <Badge variant="outline" size="sm">
                      {formatSourceLabel(detail.signal.source)}
                    </Badge>
                    <span className="text-secondary truncate max-w-[300px]">
                      {detail.signal.community} · {detail.signal.author}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Link
                      href={`/triage?signalId=${encodeURIComponent(detail.signal.id)}`}
                      className="text-accent hover:underline text-[11px] font-medium"
                    >
                      Open in Triage
                    </Link>
                    {detailSafeSignalUrl ? (
                      <a
                        href={detailSafeSignalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-secondary hover:text-accent text-[11px]"
                      >
                        Thread
                        <ArrowUpRight className="h-3 w-3" />
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {/* Editable Form Fields */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-primary">
                    Stage
                  </label>
                  <Select
                    value={editStage}
                    onValueChange={(value) => setEditStage(value as LeadStage)}
                    disabled={isViewer || savingDetail}
                  >
                    <SelectTrigger aria-label="Lead stage">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {getSelectableStages(detail.lead.stage).map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-primary">
                    Estimated Deal Value (USD)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    max={100_000_000}
                    step={1}
                    value={editValueUsd}
                    onChange={(e) => setEditValueUsd(e.target.value)}
                    disabled={isViewer || savingDetail}
                    className="font-mono tabular-nums"
                    aria-label="Estimated deal value USD"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-primary">
                  Next Action
                </label>
                <Input
                  value={editNextAction}
                  onChange={(e) => setEditNextAction(e.target.value)}
                  disabled={isViewer || savingDetail}
                  maxLength={500}
                  placeholder="Schedule technical discovery call..."
                  aria-label="Next action"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-primary">
                  Notes
                </label>
                <Textarea
                  data-testid="lead-notes-textarea"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  disabled={isViewer || savingDetail}
                  rows={4}
                  maxLength={4000}
                  placeholder="Capture discovery context, stakeholders, and migration blockers..."
                  className="text-xs"
                  aria-label="Lead notes"
                />
              </div>

              {saveError ? (
                <p role="alert" className="text-xs text-danger">
                  {saveError}
                </p>
              ) : null}
              {saveMessage ? (
                <p className="text-xs text-success flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  {saveMessage}
                </p>
              ) : null}

              {/* Approved Reply Snapshot */}
              {detail.lead.approvedReplySnapshot ? (
                <div className="rounded-lg border border-success/30 bg-success-soft/40 p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-success-ink">
                      Approved Reply Snapshot
                    </span>
                    <span className="text-[11px] text-secondary tabular-nums">
                      {detail.lead.replyApprovedAt
                        ? formatDateTime(detail.lead.replyApprovedAt)
                        : ''}
                    </span>
                  </div>
                  <p className="text-xs text-primary whitespace-pre-wrap leading-relaxed">
                    {detail.lead.approvedReplySnapshot}
                  </p>
                </div>
              ) : null}

              {/* Immutable Chronological Audit Log */}
              <div className="space-y-2 border-t border-subtle pt-3">
                <div className="flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-accent" />
                  <h4 className="text-xs font-semibold text-primary">
                    Immutable Audit Log ({detail.auditLogs.length})
                  </h4>
                </div>
                <div
                  data-testid="lead-audit-log"
                  className="max-h-48 overflow-y-auto rounded-lg border border-subtle divide-y divide-subtle bg-canvas/50"
                >
                  {detail.auditLogs.length === 0 ? (
                    <div className="px-3 py-4 text-center text-xs text-secondary">
                      No audit events recorded yet.
                    </div>
                  ) : (
                    detail.auditLogs.map((entry) => (
                      <div
                        key={entry.id}
                        className="px-3 py-2 text-[11px] flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <Badge variant="outline" size="sm">
                            {entry.actorRole}
                          </Badge>
                          <span className="font-medium text-primary">
                            {humanizeSlug(entry.action)}
                          </span>
                          {entry.fromState || entry.toState ? (
                            <span className="font-mono text-secondary">
                              {entry.fromState ?? '—'} → {entry.toState ?? '—'}
                            </span>
                          ) : null}
                        </div>
                        <span className="text-secondary tabular-nums shrink-0">
                          {formatDateTime(entry.createdAt)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setActiveLeadId(null);
                setDetail(null);
              }}
            >
              Close
            </Button>
            <Button
              data-testid="lead-save-btn"
              size="sm"
              onClick={() => void handleSaveDetail()}
              disabled={isViewer || savingDetail || !detail}
            >
              {savingDetail ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : null}
              Save Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
