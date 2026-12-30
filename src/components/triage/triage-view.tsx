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
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Coins,
  Copy,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import {
  SIGNAL_SOURCES,
  type BuyingStage,
  type ModelMode,
  type Priority,
  type Role,
  type SignalSource,
} from '@/core/shared/domain-types';
import { AI_ACTION_CREDIT_COSTS } from '@/core/shared/pricing';
import {
  ApiError,
  apiFetch,
  consumeSseStream,
  type ApiErrorEnvelope,
} from '@/lib/client/api-client';
import { useByok } from '@/lib/client/byok-context';
import {
  cn,
  formatBuyingStageLabel,
  formatDateTime,
  formatPriorityLabel,
  formatRelativeTime,
  formatSourceLabel,
  safeExternalHref,
} from '@/lib/client/formatters';
import { useSession } from '@/lib/client/session-context';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

interface AiTriageDto {
  id: string;
  tenantId: string;
  signalId: string;
  intentScore: number;
  buyingStage: BuyingStage;
  priority: Priority;
  confidence: number;
  painPoints: string[];
  recommendedAngle: string;
  humanReviewDraftReply: string;
  editedDraftReply: string | null;
  modelMode: ModelMode;
  modelId: string;
  creditCost: number;
  reservationId: string | null;
  humanApprovedAt: string | null;
  humanApprovedByRole: Role | null;
  replyCopiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface EnrichedSignalDto {
  id: string;
  tenantId: string;
  monitorId: string | null;
  jobId: string | null;
  source: SignalSource;
  externalId: string;
  url: string;
  author: string;
  community: string;
  title: string;
  body: string;
  matchedKeywords: string[];
  competitorMentions: string[];
  engagementScore: number;
  publishedAt: string;
  ingestedAt: string;
  triage: AiTriageDto | null;
  promotedLeadId: string | null;
}

interface SignalsResponseDto {
  signals: EnrichedSignalDto[];
}

interface ApproveReplyResponseDto {
  triage: AiTriageDto;
  linkedLead: { id: string } | null;
  deliveryChannel: 'manual_copy';
}

interface PromoteSignalResponseDto {
  lead: { id: string; stage: string };
  leadId: string;
  alreadyPromoted: boolean;
}

interface TriageSseMetaPayload {
  signalId: string;
  mode: ModelMode;
  modelId: string;
  reservationId: string;
  creditCost: number;
  startedAt: string;
}

interface TriageSseDeltaPayload {
  channel: 'reasoning' | 'draft';
  text: string;
  seq: number;
}

interface TriageSseResultPayload {
  triage: AiTriageDto;
  creditCost: number;
  creditsRemaining: number;
}

interface TriageSseErrorPayload {
  code: string;
  message: string;
  refunded: boolean;
}

interface TriageSseDonePayload {
  ok: boolean;
  signalId: string;
  mode: ModelMode;
  modelId: string;
  refunded: boolean;
  completedAt: string;
}

type StreamPhase = 'idle' | 'streaming' | 'completed' | 'aborted' | 'error';

export interface TriageViewProps {
  initialCompetitor?: string;
  initialSignalId?: string;
}

const TRIAGE_CREDIT_COST = AI_ACTION_CREDIT_COSTS.ai_triage;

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

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback.
    }
  }
  if (typeof document === 'undefined') {
    return false;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'absolute';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return copied;
}

export function TriageView({
  initialCompetitor,
  initialSignalId,
}: TriageViewProps) {
  const { isReady, isViewer, refreshSession, sessionVersion } = useSession();
  const { config: byokConfig, isConfigured: isByokActive, buildRequestHeaders } = useByok();

  const [sourceFilter, setSourceFilter] = useState<'all' | SignalSource>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [competitorFilter, setCompetitorFilter] = useState<string>(
    initialCompetitor ?? '',
  );

  const [signals, setSignals] = useState<EnrichedSignalDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSignalId ?? null,
  );
  const [loadingList, setLoadingList] = useState(true);
  const [refreshingList, setRefreshingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Streaming SSE state
  const [streamPhase, setStreamPhase] = useState<StreamPhase>('idle');
  const [streamMode, setStreamMode] = useState<ModelMode>('zero_key');
  const [streamModelId, setStreamModelId] = useState<string>('');
  const [streamReasoning, setStreamReasoning] = useState('');
  const [streamDraftPreview, setStreamDraftPreview] = useState('');
  const [streamError, setStreamError] = useState<{
    message: string;
    code?: string;
    refunded?: boolean;
    wasByok: boolean;
  } | null>(null);

  // HITL review state
  const [draftReply, setDraftReply] = useState('');
  const [humanConfirmed, setHumanConfirmed] = useState(false);
  const [approving, setApproving] = useState(false);
  const [approveFeedback, setApproveFeedback] = useState<string | null>(null);
  const [approveError, setApproveError] = useState<string | null>(null);

  // CRM Promote state
  const [promoting, setPromoting] = useState(false);
  const [promoteFeedback, setPromoteFeedback] = useState<string | null>(null);
  const [promoteError, setPromoteError] = useState<string | null>(null);

  const sessionVersionRef = useRef(sessionVersion);
  const listSeqRef = useRef(0);
  const listControllerRef = useRef<AbortController | null>(null);
  const streamControllerRef = useRef<AbortController | null>(null);
  const activeStreamSignalIdRef = useRef<string | null>(null);
  const initialSignalAppliedRef = useRef(false);

  useEffect(() => {
    sessionVersionRef.current = sessionVersion;
  }, [sessionVersion]);

  useEffect(() => {
    setCompetitorFilter(initialCompetitor ?? '');
  }, [initialCompetitor]);

  useEffect(() => {
    initialSignalAppliedRef.current = false;
    if (initialSignalId !== undefined) {
      setSelectedId(initialSignalId);
    }
  }, [initialSignalId]);

  // Debounce search query so rapid typing stays crisp and avoids churn
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 220);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput]);

  const abortActiveStream = useCallback((markAborted: boolean) => {
    if (streamControllerRef.current) {
      const ctrl = streamControllerRef.current;
      streamControllerRef.current = null;
      activeStreamSignalIdRef.current = null;
      ctrl.abort();
      if (markAborted) {
        setStreamPhase('aborted');
      }
    }
  }, []);

  // Abort any in-flight stream cleanly on unmount
  useEffect(() => {
    return () => {
      listControllerRef.current?.abort();
      if (streamControllerRef.current) {
        streamControllerRef.current.abort();
        streamControllerRef.current = null;
      }
    };
  }, []);

  // Reset transient stream/selection state when switching workspace or resetting demo
  useEffect(() => {
    abortActiveStream(false);
    setStreamPhase('idle');
    setStreamReasoning('');
    setStreamDraftPreview('');
    setStreamError(null);
    setApproveFeedback(null);
    setApproveError(null);
    setPromoteFeedback(null);
    setPromoteError(null);
    setHumanConfirmed(false);
  }, [sessionVersion, abortActiveStream]);

  const loadSignals = useCallback(
    async (opts: { isRefresh?: boolean } = {}) => {
      listControllerRef.current?.abort();
      const controller = new AbortController();
      listControllerRef.current = controller;
      const seq = ++listSeqRef.current;
      const capturedVersion = sessionVersionRef.current;

      if (opts.isRefresh) {
        setRefreshingList(true);
      }

      const params = new URLSearchParams();
      params.set('limit', '100');
      if (sourceFilter !== 'all') {
        params.set('source', sourceFilter);
      }
      if (competitorFilter.trim().length > 0) {
        params.set('competitor', competitorFilter.trim());
      }
      if (debouncedQuery.length > 0) {
        params.set('q', debouncedQuery);
      }

      try {
        const res = await apiFetch<SignalsResponseDto>(
          `/api/signals?${params.toString()}`,
          { signal: controller.signal },
        );
        if (
          controller.signal.aborted ||
          seq !== listSeqRef.current ||
          capturedVersion !== sessionVersionRef.current
        ) {
          return;
        }
        setSignals(res.signals);
        setListError(null);
        setSelectedId((prev) => {
          if (
            !initialSignalAppliedRef.current &&
            initialSignalId &&
            res.signals.some((s) => s.id === initialSignalId)
          ) {
            initialSignalAppliedRef.current = true;
            return initialSignalId;
          }
          initialSignalAppliedRef.current = true;
          if (prev && res.signals.some((s) => s.id === prev)) {
            return prev;
          }
          return res.signals[0]?.id ?? null;
        });
      } catch (err) {
        if (
          controller.signal.aborted ||
          seq !== listSeqRef.current ||
          capturedVersion !== sessionVersionRef.current
        ) {
          return;
        }
        setListError(
          err instanceof ApiError
            ? err.message
            : 'Unable to load buying signals.',
        );
      } finally {
        if (
          !controller.signal.aborted &&
          seq === listSeqRef.current &&
          capturedVersion === sessionVersionRef.current
        ) {
          setLoadingList(false);
          setRefreshingList(false);
        }
      }
    },
    [sourceFilter, competitorFilter, debouncedQuery, initialSignalId],
  );

  useEffect(() => {
    if (!isReady) return;
    void loadSignals();
    return () => {
      listControllerRef.current?.abort();
    };
  }, [isReady, loadSignals, sessionVersion]);

  const selectedSignal = useMemo(
    () => signals.find((s) => s.id === selectedId) ?? null,
    [signals, selectedId],
  );

  const selectedSignalId = selectedSignal?.id ?? null;
  const selectedTriage = selectedSignal?.triage ?? null;
  const selectedTriageId = selectedTriage?.id ?? null;
  const selectedTriageDraft =
    selectedTriage?.editedDraftReply ??
    selectedTriage?.humanReviewDraftReply ??
    '';

  // Sync HITL draft reply & reset confirmation whenever the selected signal changes
  useEffect(() => {
    if (!selectedSignalId || !selectedTriageId) {
      setDraftReply('');
      setHumanConfirmed(false);
      return;
    }
    setDraftReply(selectedTriageDraft);
    setHumanConfirmed(false);
  }, [selectedSignalId, selectedTriageId, selectedTriageDraft]);

  const handleSelectSignal = useCallback(
    (signalId: string) => {
      if (signalId === selectedId) return;
      abortActiveStream(false);
      setStreamPhase('idle');
      setStreamReasoning('');
      setStreamDraftPreview('');
      setStreamError(null);
      setApproveFeedback(null);
      setApproveError(null);
      setPromoteFeedback(null);
      setPromoteError(null);
      setHumanConfirmed(false);
      setSelectedId(signalId);
    },
    [selectedId, abortActiveStream],
  );

  const startTriage = useCallback(
    async (opts: { forceZeroKey?: boolean } = {}) => {
      if (!selectedSignal || isViewer) return;

      abortActiveStream(false);
      const controller = new AbortController();
      streamControllerRef.current = controller;
      activeStreamSignalIdRef.current = selectedSignal.id;

      const capturedVersion = sessionVersionRef.current;
      const targetSignalId = selectedSignal.id;
      const useByok = isByokActive && !opts.forceZeroKey;

      setStreamPhase('streaming');
      setStreamMode(useByok ? 'byok' : 'zero_key');
      setStreamModelId(useByok ? byokConfig.model || 'gpt-4o-mini' : 'signalflow-deterministic-v1');
      setStreamReasoning('');
      setStreamDraftPreview('');
      setStreamError(null);
      setApproveFeedback(null);
      setApproveError(null);
      setPromoteFeedback(null);
      setPromoteError(null);
      setHumanConfirmed(false);

      const headers = new Headers({
        Accept: 'text/event-stream',
      });
      if (useByok) {
        const byokHeaders = buildRequestHeaders();
        for (const [k, v] of Object.entries(byokHeaders)) {
          headers.set(k, v);
        }
      }

      let sawErrorEvent = false;
      let sawDoneEvent = false;

      try {
        const response = await fetch(
          `/api/signals/${encodeURIComponent(targetSignalId)}/triage/stream`,
          {
            method: 'POST',
            headers,
            credentials: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          },
        );

        if (
          controller.signal.aborted ||
          capturedVersion !== sessionVersionRef.current ||
          activeStreamSignalIdRef.current !== targetSignalId
        ) {
          return;
        }

        if (!response.ok) {
          let errCode = 'HTTP_ERROR';
          let errMsg = `Triage request failed with status ${response.status}.`;
          const contentType = response.headers.get('content-type') ?? '';
          if (contentType.includes('application/json')) {
            try {
              const env = (await response.json()) as ApiErrorEnvelope;
              if (env.error?.code) errCode = env.error.code;
              if (env.error?.message) errMsg = env.error.message;
            } catch {
              // Keep generic message.
            }
          }
          setStreamPhase('error');
          setStreamError({
            code: errCode,
            message: errMsg,
            refunded: false,
            wasByok: useByok,
          });
          return;
        }

        await consumeSseStream(response, {
          onFrame: () => {},
          onJsonEvent: (eventName, payload) => {
            if (
              controller.signal.aborted ||
              capturedVersion !== sessionVersionRef.current ||
              activeStreamSignalIdRef.current !== targetSignalId
            ) {
              return;
            }

            if (eventName === 'meta') {
              const meta = payload as TriageSseMetaPayload;
              setStreamMode(meta.mode);
              setStreamModelId(meta.modelId);
            } else if (eventName === 'delta') {
              const delta = payload as TriageSseDeltaPayload;
              if (delta.channel === 'reasoning') {
                setStreamReasoning((prev) => prev + delta.text);
              } else if (delta.channel === 'draft') {
                setStreamDraftPreview((prev) => prev + delta.text);
              }
            } else if (eventName === 'result') {
              const resultPayload = payload as TriageSseResultPayload;
              setSignals((prev) =>
                prev.map((sig) =>
                  sig.id === targetSignalId
                    ? { ...sig, triage: resultPayload.triage }
                    : sig,
                ),
              );
              setDraftReply(
                resultPayload.triage.editedDraftReply ??
                  resultPayload.triage.humanReviewDraftReply,
              );
              setHumanConfirmed(false);
            } else if (eventName === 'error') {
              sawErrorEvent = true;
              const errPayload = payload as TriageSseErrorPayload;
              setStreamPhase('error');
              setStreamError({
                code: errPayload.code,
                message: errPayload.message,
                refunded: errPayload.refunded,
                wasByok: useByok,
              });
            } else if (eventName === 'done') {
              sawDoneEvent = true;
              const donePayload = payload as TriageSseDonePayload;
              setStreamMode(donePayload.mode);
              setStreamModelId(donePayload.modelId);
              if (donePayload.ok && !sawErrorEvent) {
                setStreamPhase('completed');
              } else if (!sawErrorEvent) {
                setStreamPhase(donePayload.refunded ? 'aborted' : 'error');
              }
            }
          },
        });

        if (
          !controller.signal.aborted &&
          capturedVersion === sessionVersionRef.current &&
          activeStreamSignalIdRef.current === targetSignalId
        ) {
          if (!sawDoneEvent && !sawErrorEvent) {
            setStreamPhase('error');
            setStreamError({
              message: 'Triage stream closed unexpectedly before completion.',
              refunded: true,
              wasByok: useByok,
            });
          }
          void refreshSession();
        }
      } catch (err) {
        if (controller.signal.aborted) {
          void refreshSession();
          return;
        }
        if (
          capturedVersion !== sessionVersionRef.current ||
          activeStreamSignalIdRef.current !== targetSignalId
        ) {
          return;
        }
        setStreamPhase('error');
        setStreamError({
          message:
            err instanceof Error
              ? err.message
              : 'Unable to complete AI triage stream.',
          wasByok: useByok,
        });
        void refreshSession();
      } finally {
        if (streamControllerRef.current === controller) {
          streamControllerRef.current = null;
          activeStreamSignalIdRef.current = null;
        }
      }
    },
    [
      selectedSignal,
      isViewer,
      isByokActive,
      byokConfig.model,
      buildRequestHeaders,
      abortActiveStream,
      refreshSession,
    ],
  );

  const handleDraftChange = useCallback((value: string) => {
    setDraftReply(value);
    // CRITICAL HITL invariant: any edit resets explicit human confirmation
    setHumanConfirmed(false);
    setApproveFeedback(null);
    setApproveError(null);
  }, []);

  const handleApproveReply = useCallback(async () => {
    if (!selectedSignal?.triage || isViewer || !humanConfirmed) return;
    if (draftReply.trim().length === 0) return;

    const capturedVersion = sessionVersionRef.current;
    const targetSignalId = selectedSignal.id;
    setApproving(true);
    setApproveError(null);
    setApproveFeedback(null);

    try {
      const res = await apiFetch<ApproveReplyResponseDto>(
        `/api/signals/${encodeURIComponent(targetSignalId)}/approve-reply`,
        {
          method: 'POST',
          body: JSON.stringify({
            draftReply,
            humanConfirmed: true,
            deliveryChannel: 'manual_copy',
          }),
        },
      );
      if (capturedVersion !== sessionVersionRef.current) return;

      setSignals((prev) =>
        prev.map((sig) =>
          sig.id === targetSignalId ? { ...sig, triage: res.triage } : sig,
        ),
      );
      const copied = await copyTextWithFallback(draftReply);
      setApproveFeedback(
        copied
          ? 'Approved and copied to clipboard for manual review & posting.'
          : 'Approved and logged. Copy manually from the textarea above.',
      );
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setApproveError(
        err instanceof ApiError
          ? err.message
          : 'Unable to approve reply draft.',
      );
    } finally {
      if (capturedVersion === sessionVersionRef.current) {
        setApproving(false);
      }
    }
  }, [selectedSignal, isViewer, humanConfirmed, draftReply]);

  const handlePromote = useCallback(async () => {
    if (!selectedSignal || isViewer) return;

    const capturedVersion = sessionVersionRef.current;
    const targetSignalId = selectedSignal.id;
    setPromoting(true);
    setPromoteError(null);
    setPromoteFeedback(null);

    try {
      const res = await apiFetch<PromoteSignalResponseDto>(
        `/api/signals/${encodeURIComponent(targetSignalId)}/promote`,
        { method: 'POST' },
      );
      if (capturedVersion !== sessionVersionRef.current) return;

      setSignals((prev) =>
        prev.map((sig) =>
          sig.id === targetSignalId
            ? { ...sig, promotedLeadId: res.leadId }
            : sig,
        ),
      );
      setPromoteFeedback(
        res.alreadyPromoted
          ? `Already in CRM pipeline (${res.lead.stage}).`
          : `Promoted to CRM pipeline as ${res.lead.stage}.`,
      );
    } catch (err) {
      if (capturedVersion !== sessionVersionRef.current) return;
      setPromoteError(
        err instanceof ApiError
          ? err.message
          : 'Unable to promote signal to CRM pipeline.',
      );
    } finally {
      if (capturedVersion === sessionVersionRef.current) {
        setPromoting(false);
      }
    }
  }, [selectedSignal, isViewer]);

  const isStreaming = streamPhase === 'streaming';
  const selectedSafeUrl = safeExternalHref(selectedSignal?.url);
  const untriagedCount = signals.filter((s) => !s.triage).length;

  return (
    <div data-testid="page-triage" className="space-y-4 min-w-0">
      {/* Header Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-primary">
              AI Lead Triage Inbox
            </h2>
            <Badge variant={isByokActive ? 'accent' : 'outline'}>
              {isByokActive ? (
                <>
                  <KeyRound className="h-3 w-3" />
                  BYOK Live
                </>
              ) : (
                <>
                  <Sparkles className="h-3 w-3" />
                  Zero-Key Deterministic
                </>
              )}
            </Badge>
            <Badge variant="default" className="font-mono tabular-nums">
              {untriagedCount} untriaged
            </Badge>
          </div>
          <p className="mt-0.5 text-xs text-secondary">
            Stream structured buying-intent scoring with atomic credit settlement and mandatory human reply review.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadSignals({ isRefresh: true })}
            disabled={refreshingList}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshingList && 'animate-spin')} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href="/workspace">
              <KeyRound className="h-3.5 w-3.5" />
              {isByokActive ? 'Manage BYOK' : 'Configure BYOK'}
            </Link>
          </Button>
        </div>
      </div>

      {/* Split-Pane Inbox */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        {/* Left Pane: Filters & Signal List */}
        <Card className="lg:col-span-5 min-w-0">
          <CardHeader className="space-y-3 pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle>Signals ({signals.length})</CardTitle>
              <div className="w-[152px] shrink-0">
                <Select
                  value={sourceFilter}
                  onValueChange={(value) => setSourceFilter(value as 'all' | SignalSource)}
                >
                  <SelectTrigger
                    data-testid="triage-filter-source"
                    size="sm"
                    aria-label="Filter signals by source"
                  >
                    <SelectValue placeholder="All Sources" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Sources</SelectItem>
                    {SIGNAL_SOURCES.map((src) => (
                      <SelectItem key={src} value={src}>
                        {formatSourceLabel(src)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary" />
              <Input
                data-testid="triage-filter-search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search title, body, author, or keyword..."
                className="h-8! pl-8 text-xs"
                aria-label="Search signals"
              />
            </div>

            {competitorFilter ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2.5 py-0.5 text-[11px] font-medium text-accent-ink">
                  Competitor: {competitorFilter}
                  <button
                    type="button"
                    onClick={() => setCompetitorFilter('')}
                    aria-label="Clear competitor filter"
                    className="rounded-full p-0.5 hover:bg-accent/20 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              </div>
            ) : null}
          </CardHeader>

          <CardContent flush>
            {listError ? (
              <div
                role="alert"
                className="mx-5 mb-4 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger-ink"
              >
                {listError}
              </div>
            ) : null}

            <div
              data-testid="signal-list"
              className="divide-y divide-subtle border-t border-subtle max-h-[680px] overflow-y-auto"
            >
              {loadingList && signals.length === 0 ? (
                <div className="space-y-3 p-4">
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
              ) : signals.length === 0 ? (
                <div className="px-5 py-10 text-center text-xs text-secondary">
                  No signals match your active filters.
                  {(sourceFilter !== 'all' || competitorFilter || searchInput) ? (
                    <div className="mt-3">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setSourceFilter('all');
                          setCompetitorFilter('');
                          setSearchInput('');
                          setDebouncedQuery('');
                        }}
                      >
                        Reset filters
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                signals.map((sig) => {
                  const isSelected = sig.id === selectedId;
                  return (
                    <button
                      key={sig.id}
                      type="button"
                      data-testid={`signal-item-${sig.id}`}
                      onClick={() => handleSelectSignal(sig.id)}
                      className={cn(
                        'w-full text-left px-4 py-3.5 transition-colors cursor-pointer block',
                        isSelected
                          ? 'bg-accent-soft/70 border-l-2 border-l-accent'
                          : 'hover:bg-elevated/60 border-l-2 border-l-transparent',
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <Badge variant="outline" size="sm">
                            {formatSourceLabel(sig.source)}
                          </Badge>
                          <span className="truncate text-[11px] text-secondary">
                            {sig.author}
                          </span>
                        </div>
                        {sig.triage ? (
                          <span
                            className={cn(
                              'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums',
                              intentScoreTone(sig.triage.intentScore),
                            )}
                          >
                            {sig.triage.intentScore}
                          </span>
                        ) : (
                          <Badge variant="default" size="sm">
                            Untriaged
                          </Badge>
                        )}
                      </div>

                      <p className="mt-1.5 text-xs font-medium text-primary leading-snug line-clamp-2">
                        {sig.title}
                      </p>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-secondary">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="truncate max-w-[140px]">{sig.community}</span>
                          {sig.promotedLeadId ? (
                            <Badge variant="success" size="sm">
                              Promoted
                            </Badge>
                          ) : null}
                          {sig.triage?.humanApprovedAt ? (
                            <Badge variant="info" size="sm">
                              Approved
                            </Badge>
                          ) : null}
                        </div>
                        <span className="shrink-0 tabular-nums">
                          {formatRelativeTime(sig.publishedAt)}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </CardContent>
        </Card>

        {/* Right Pane: Detail, Live Streaming Triage & HITL Review */}
        <Card data-testid="triage-detail-pane" className="lg:col-span-7 min-w-0">
          {!selectedSignal ? (
            <CardContent className="py-16 text-center text-xs text-secondary">
              Select a buying signal from the inbox to inspect context and run streaming AI triage.
            </CardContent>
          ) : (
            <CardContent className="space-y-5 pt-5">
              {/* Signal Header & Full Body */}
              <div className="space-y-3 border-b border-subtle pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">
                      {formatSourceLabel(selectedSignal.source)}
                    </Badge>
                    <span className="text-xs font-medium text-primary">
                      {selectedSignal.community}
                    </span>
                    <span className="text-xs text-secondary">
                      by {selectedSignal.author}
                    </span>
                  </div>
                  <span className="text-[11px] text-secondary tabular-nums">
                    {formatDateTime(selectedSignal.publishedAt)}
                  </span>
                </div>

                <h3 className="text-base font-semibold tracking-tight text-primary leading-snug">
                  {selectedSignal.title}
                </h3>

                <p className="text-sm text-secondary leading-relaxed whitespace-pre-wrap">
                  {selectedSignal.body}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedSignal.competitorMentions.map((comp) => (
                      <button
                        key={comp}
                        type="button"
                        onClick={() => setCompetitorFilter(comp)}
                        className="rounded border border-accent/25 bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-ink hover:opacity-90 cursor-pointer"
                      >
                        {comp}
                      </button>
                    ))}
                    {selectedSignal.matchedKeywords.map((kw) => (
                      <span
                        key={kw}
                        className="rounded bg-elevated px-2 py-0.5 text-[11px] text-secondary"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>

                  {selectedSafeUrl ? (
                    <a
                      href={selectedSafeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline shrink-0"
                    >
                      Source Thread
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </a>
                  ) : null}
                </div>
              </div>

              {/* AI Triage Controls Header */}
              <div className="flex flex-col gap-3 rounded-lg border border-subtle bg-elevated/50 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-primary">
                      AI Lead Triage
                    </span>
                    <Badge variant={isByokActive ? 'accent' : 'outline'} size="sm">
                      {isByokActive ? 'BYOK Live' : 'Zero-Key Deterministic'}
                    </Badge>
                    <span className="inline-flex items-center gap-1 rounded bg-surface border border-subtle px-1.5 py-0.5 font-mono text-[11px] font-medium text-secondary tabular-nums">
                      <Coins className="h-3 w-3 text-accent" />
                      -{TRIAGE_CREDIT_COST} credits
                    </span>
                  </div>
                  <p className="text-[11px] text-secondary">
                    Atomic 2-phase reserve/commit settlement. Automatically refunded on error or abort.
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {isStreaming ? (
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => abortActiveStream(true)}
                    >
                      <Square className="h-3 w-3 fill-current" />
                      Abort
                    </Button>
                  ) : null}
                  <Button
                    data-testid="run-triage-btn"
                    size="sm"
                    onClick={() => void startTriage()}
                    disabled={isViewer || isStreaming}
                  >
                    {isStreaming ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {selectedTriage ? 'Re-run AI Triage' : 'Run AI Triage'}
                  </Button>
                </div>
              </div>

              {/* Live Streaming SSE Status Panel */}
              <div
                data-testid="triage-stream-status"
                aria-live="polite"
                className={cn(
                  'rounded-lg border px-3.5 py-2.5 text-xs space-y-2',
                  streamPhase === 'streaming' && 'border-accent/40 bg-accent-soft/40',
                  streamPhase === 'completed' && 'border-success/30 bg-success-soft/50',
                  streamPhase === 'aborted' && 'border-warning/35 bg-warning-soft/50',
                  streamPhase === 'error' && 'border-danger/35 bg-danger-soft/50',
                  streamPhase === 'idle' && 'border-subtle bg-canvas/60',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium text-primary">
                    {streamPhase === 'streaming' ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                        <span>Streaming {streamMode === 'byok' ? 'BYOK' : 'Zero-Key'} analysis...</span>
                      </>
                    ) : streamPhase === 'completed' ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                        <span>Triage stream completed ({streamMode === 'byok' ? 'BYOK Live' : 'Zero-Key Deterministic'})</span>
                      </>
                    ) : streamPhase === 'aborted' ? (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5 text-warning" />
                        <span>Stream aborted — uncommitted credits refunded.</span>
                      </>
                    ) : streamPhase === 'error' ? (
                      <>
                        <AlertTriangle className="h-3.5 w-3.5 text-danger" />
                        <span>Triage stream failed</span>
                      </>
                    ) : (
                      <span className="text-secondary">
                        {selectedTriage
                          ? `Last triaged via ${selectedTriage.modelMode === 'byok' ? 'BYOK Live' : 'Zero-Key Deterministic'} (${selectedTriage.modelId})`
                          : 'Ready — click Run AI Triage to stream buying intent and draft reply.'}
                      </span>
                    )}
                  </div>
                  {streamModelId && streamPhase !== 'idle' ? (
                    <span className="font-mono text-[11px] text-secondary">
                      {streamModelId}
                    </span>
                  ) : null}
                </div>

                {(streamReasoning || streamDraftPreview) && streamPhase === 'streaming' ? (
                  <div className="space-y-1.5 pt-1">
                    {streamReasoning ? (
                      <div className="rounded bg-surface/90 border border-subtle px-2.5 py-2 font-mono text-[11px] text-secondary whitespace-pre-wrap max-h-28 overflow-y-auto">
                        {streamReasoning}
                      </div>
                    ) : null}
                    {streamDraftPreview ? (
                      <div className="rounded bg-surface/90 border border-subtle px-2.5 py-2 text-[11px] text-primary whitespace-pre-wrap max-h-28 overflow-y-auto">
                        {streamDraftPreview}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {streamPhase === 'error' && streamError ? (
                  <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-danger">
                      {streamError.code ? `[${streamError.code}] ` : ''}
                      {streamError.message}
                      {streamError.refunded ? ' Credits were refunded.' : ''}
                    </p>
                    {streamError.wasByok ? (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void startTriage({ forceZeroKey: true })}
                        disabled={isViewer || isStreaming}
                        className="shrink-0"
                      >
                        Retry in Zero-Key Mode
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Structured Triage Result Grid */}
              {selectedTriage ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-subtle bg-canvas/60 p-3">
                      <span className="text-[11px] font-medium text-secondary">
                        Intent Score
                      </span>
                      <div className="mt-1 flex items-baseline gap-2">
                        <span
                          data-testid="triage-intent-score"
                          className="font-mono text-2xl font-semibold text-primary tabular-nums"
                        >
                          {selectedTriage.intentScore}
                        </span>
                        <span className="text-[11px] text-secondary tabular-nums">
                          / 100 · {Math.round(selectedTriage.confidence * 100)}% conf.
                        </span>
                      </div>
                    </div>

                    <div className="rounded-lg border border-subtle bg-canvas/60 p-3">
                      <span className="text-[11px] font-medium text-secondary">
                        Buying Stage
                      </span>
                      <div
                        data-testid="triage-buying-stage"
                        className="mt-1.5 text-sm font-semibold text-primary"
                      >
                        {formatBuyingStageLabel(selectedTriage.buyingStage)}
                      </div>
                    </div>

                    <div className="rounded-lg border border-subtle bg-canvas/60 p-3">
                      <span className="text-[11px] font-medium text-secondary">
                        Priority
                      </span>
                      <div className="mt-1.5" data-testid="triage-priority">
                        <Badge variant={priorityBadgeVariant(selectedTriage.priority)}>
                          {formatPriorityLabel(selectedTriage.priority)}
                        </Badge>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="rounded-lg border border-subtle bg-canvas/60 p-3.5 space-y-2">
                      <h4 className="text-xs font-semibold text-primary">
                        Extracted Pain Points
                      </h4>
                      <ul
                        data-testid="triage-pain-points"
                        className="space-y-1.5 text-xs text-secondary list-disc pl-4"
                      >
                        {selectedTriage.painPoints.map((point, idx) => (
                          <li key={idx} className="leading-relaxed">
                            {point}
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-lg border border-subtle bg-canvas/60 p-3.5 space-y-2">
                      <h4 className="text-xs font-semibold text-primary">
                        Recommended Angle
                      </h4>
                      <p className="text-xs text-secondary leading-relaxed">
                        {selectedTriage.recommendedAngle}
                      </p>
                    </div>
                  </div>

                  {/* Human-in-the-Loop Reply Panel */}
                  <div className="rounded-xl border border-subtle bg-surface p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <ShieldCheck className="h-4 w-4 text-accent shrink-0" />
                        <h4 className="text-xs font-semibold text-primary">
                          Human-in-the-Loop Reply Draft
                        </h4>
                      </div>
                      {selectedTriage.humanApprovedAt ? (
                        <Badge
                          data-testid="triage-approved-badge"
                          variant="success"
                        >
                          <Check className="h-3 w-3" />
                          Approved ({selectedTriage.humanApprovedByRole ?? 'Reviewer'})
                        </Badge>
                      ) : null}
                    </div>

                    <div className="rounded-md border border-warning/30 bg-warning-soft/50 px-3 py-2 text-[11px] text-warning-ink flex items-center gap-2">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Human review required — SignalFlow never auto-posts externally.
                      </span>
                    </div>

                    <Textarea
                      data-testid="triage-draft-textarea"
                      value={draftReply}
                      onChange={(e) => handleDraftChange(e.target.value)}
                      disabled={isViewer}
                      rows={5}
                      maxLength={1500}
                      placeholder="Review and tailor your reply draft before copying..."
                      className="text-xs leading-relaxed"
                      aria-label="Human review draft reply"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-secondary">
                      <label className="inline-flex items-center gap-2 text-xs text-primary cursor-pointer select-none">
                        <input
                          type="checkbox"
                          data-testid="triage-human-confirm-checkbox"
                          checked={humanConfirmed}
                          onChange={(e) => setHumanConfirmed(e.target.checked)}
                          disabled={isViewer}
                          className="h-4 w-4 rounded border-subtle accent-[var(--accent-primary)] cursor-pointer disabled:cursor-not-allowed"
                        />
                        <span>
                          I have reviewed this draft and confirm manual copy only.
                        </span>
                      </label>
                      <span className="font-mono tabular-nums">
                        {draftReply.length}/1500
                      </span>
                    </div>

                    {approveError ? (
                      <p role="alert" className="text-xs text-danger">
                        {approveError}
                      </p>
                    ) : null}
                    {approveFeedback ? (
                      <p className="text-xs text-success flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        {approveFeedback}
                      </p>
                    ) : null}
                    {promoteError ? (
                      <p role="alert" className="text-xs text-danger">
                        {promoteError}
                      </p>
                    ) : null}
                    {promoteFeedback ? (
                      <p className="text-xs text-success flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        {promoteFeedback}
                      </p>
                    ) : null}

                    <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between border-t border-subtle">
                      <Button
                        data-testid="triage-approve-reply-btn"
                        size="sm"
                        onClick={() => void handleApproveReply()}
                        disabled={
                          isViewer ||
                          approving ||
                          !humanConfirmed ||
                          draftReply.trim().length === 0
                        }
                      >
                        {approving ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        Approve &amp; Copy Reply
                      </Button>

                      <div className="flex items-center gap-2">
                        {selectedSignal.promotedLeadId ? (
                          <Button variant="outline" size="sm" asChild>
                            <Link href="/pipeline">
                              View in Pipeline
                              <ArrowRight className="h-3.5 w-3.5" />
                            </Link>
                          </Button>
                        ) : null}
                        <Button
                          data-testid="triage-promote-btn"
                          variant={selectedSignal.promotedLeadId ? 'secondary' : 'outline'}
                          size="sm"
                          onClick={() => void handlePromote()}
                          disabled={isViewer || promoting || Boolean(selectedSignal.promotedLeadId)}
                        >
                          {promoting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Send className="h-3.5 w-3.5" />
                          )}
                          {selectedSignal.promotedLeadId
                            ? 'Promoted to CRM'
                            : 'Promote to CRM Pipeline'}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-subtle p-6 text-center space-y-2">
                  <p className="text-xs font-medium text-primary">
                    This signal has not been triaged yet.
                  </p>
                  <p className="text-[11px] text-secondary">
                    Run AI Triage above to score buying intent, extract pain points, and draft a human-reviewed reply.
                  </p>
                </div>
              )}
            </CardContent>
          )}
        </Card>
      </div>
    </div>
  );
}
