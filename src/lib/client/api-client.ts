import type {
  BuyingStage,
  JobStatus,
  JobType,
  Priority,
  Role,
  SignalSource,
} from '@/core/shared/domain-types';
import type { PermissionAction, RbacMatrixRow } from '@/core/tenant/types';

export interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
    requestId?: string;
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    details?: Record<string, unknown>;
    requestId?: string;
  }) {
    super(options.message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

export interface TenantDto {
  id: string;
  slug: string;
  name: string;
  industry: string;
  domain: string;
  productSummary: string;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSettingsDto {
  tenantId: string;
  perRunCreditCap: number;
  monthlyCreditCap: number;
  rateLimitPerMinute: number;
  lowBalanceThresholdPct: number;
  allowHttpFeed: boolean;
  updatedByRole: Role;
  updatedAt: string;
}

export interface CreditAccountDto {
  tenantId: string;
  availableBalance: number;
  reservedBalance: number;
  monthlySpent: number;
  effectiveMonthlySpent: number;
  monthlyPeriod: string;
  updatedAt: string;
}

export interface SessionResponseDto {
  driver: 'memory' | 'postgres';
  activeTenantId: string;
  activeRole: Role;
  tenant: TenantDto;
  settings: TenantSettingsDto;
  creditAccount: CreditAccountDto;
  permissions: PermissionAction[];
  tenants: TenantDto[];
  rbacMatrix: RbacMatrixRow[];
  reset?: boolean;
}

export interface SignalVolumePointDto {
  date: string;
  count: number;
  highIntentCount: number;
}

export interface SourceMixEntryDto {
  source: SignalSource;
  count: number;
  sharePct: number;
}

export interface QueueHealthCountsDto {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  dead_letter: number;
  canceled: number;
  total: number;
}

export interface HighIntentSignalSummaryDto {
  signalId: string;
  title: string;
  source: SignalSource;
  url: string;
  author: string;
  community: string;
  publishedAt: string;
  intentScore: number;
  buyingStage: BuyingStage;
  priority: Priority;
  confidence: number;
  competitorMentions: string[];
  promotedLeadId: string | null;
}

export interface OverviewResponseDto {
  tenantId: string;
  activeSignals: number;
  qualifiedLeads: number;
  pipelineValueUsd: number;
  creditsRemaining: number;
  reservedCredits: number;
  effectiveMonthlySpent: number;
  monthlyCap: number;
  monthlyPeriod: string;
  perRunCreditCap: number;
  lowBalanceThresholdPct: number;
  signalVolume14d: SignalVolumePointDto[];
  sourceMix: SourceMixEntryDto[];
  queueHealth: QueueHealthCountsDto;
  topHighIntentSignals: HighIntentSignalSummaryDto[];
}

export interface MonitorLastJobSummaryDto {
  id: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  resultSummary: Record<string, unknown> | null;
  retriedByJobId: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface EnrichedMonitorDto {
  id: string;
  tenantId: string;
  name: string;
  source: SignalSource;
  keywords: string[];
  competitors: string[];
  targetUrl: string | null;
  isActive: boolean;
  cadenceMinutes: number;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  creditCost: number;
  lastJob: MonitorLastJobSummaryDto | null;
}

export interface JobDto {
  id: string;
  tenantId: string;
  monitorId: string | null;
  jobType: JobType;
  status: JobStatus;
  priority: number;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
  reservationId: string | null;
  retriedByJobId: string | null;
  creditCost: number;
  attempts: number;
  maxAttempts: number;
  runAt: string;
  lockedAt: string | null;
  leaseExpiresAt: string | null;
  workerId: string | null;
  lastError: string | null;
  resultSummary: Record<string, unknown> | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CompetitorSummaryDto {
  name: string;
  slug: string;
  mentionCount: number;
  last7dCount: number;
  prior7dCount: number;
  velocityDelta: number;
  velocityDeltaPct: number;
  switchingIntentScore: number;
  switchingSignalCount: number;
  isSpike: boolean;
  sources: Record<string, number>;
  topSignalIds: string[];
}

export interface CompetitorComparisonPointDto {
  competitor: string;
  slug: string;
  last7dMentions: number;
  prior7dMentions: number;
  totalMentions: number;
  switchingIntentScore: number;
  switchingSignalCount: number;
}

export interface PainPointClusterDto {
  id: string;
  label: string;
  competitors: string[];
  mentionCount: number;
  avgIntentScore: number;
  signalIds: string[];
}

export interface CompetitorRadarResponseDto {
  tenantId: string;
  windowDays: number;
  totalSignalsAnalyzed: number;
  competitors: CompetitorSummaryDto[];
  comparisonSeries: CompetitorComparisonPointDto[];
  painPointClusters: PainPointClusterDto[];
}

export interface CreditSummaryResponseDto {
  tenantId: string;
  availableBalance: number;
  reservedBalance: number;
  monthlySpent: number;
  effectiveMonthlySpent: number;
  monthlyPeriod: string;
  perRunCreditCap: number;
  monthlyCreditCap: number;
  rateLimitPerMinute: number;
  lowBalanceThresholdPct: number;
  allowHttpFeed: boolean;
  costTable: Record<string, number>;
}

export interface SseFrame {
  event: string;
  data: string;
}

export interface SseParseResult {
  frames: SseFrame[];
  remainder: string;
}

/**
 * Parses SSE frames from a streaming chunk buffer, preserving incomplete
 * trailing frames in `remainder` across TCP/ReadableStream chunk boundaries.
 */
export function parseSseChunk(buffer: string, chunk: string): SseParseResult {
  const combined = (buffer + chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = combined.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const frames: SseFrame[] = [];

  for (const block of blocks) {
    if (block.length === 0) continue;
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of block.split('\n')) {
      if (line.length === 0 || line.startsWith(':')) {
        continue;
      }
      const colonIdx = line.indexOf(':');
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
      if (value.startsWith(' ')) {
        value = value.slice(1);
      }

      if (field === 'event') {
        eventName = value;
      } else if (field === 'data') {
        dataLines.push(value);
      }
    }

    if (dataLines.length > 0) {
      frames.push({
        event: eventName,
        data: dataLines.join('\n'),
      });
    }
  }

  return { frames, remainder };
}

export interface ConsumeSseHandlers {
  onFrame: (frame: SseFrame) => void;
  onJsonEvent?: <T = unknown>(event: string, payload: T) => void;
}

export async function consumeSseStream(
  response: Response,
  handlers: ConsumeSseHandlers,
): Promise<void> {
  if (!response.body) {
    throw new Error('SSE response did not include a readable body.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remainder = '';

  const dispatch = (frames: SseFrame[]) => {
    for (const frame of frames) {
      handlers.onFrame(frame);
      if (handlers.onJsonEvent) {
        try {
          const parsed = JSON.parse(frame.data) as unknown;
          handlers.onJsonEvent(frame.event, parsed);
        } catch {
          // Leave raw frame delivered via onFrame when payload is not JSON.
        }
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      const parsed = parseSseChunk(remainder, text);
      remainder = parsed.remainder;
      dispatch(parsed.frames);
    }

    const tail = decoder.decode();
    const finalParsed = parseSseChunk(remainder, `${tail}\n\n`);
    dispatch(finalParsed.frames);
  } finally {
    reader.releaseLock();
  }
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  });

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');

  if (!response.ok) {
    let envelope: ApiErrorEnvelope | null = null;
    if (isJson) {
      try {
        envelope = (await response.json()) as ApiErrorEnvelope;
      } catch {
        envelope = null;
      }
    }
    const err = envelope?.error;
    throw new ApiError({
      status: response.status,
      code: err?.code ?? 'HTTP_ERROR',
      message: err?.message ?? `Request failed with status ${response.status}.`,
      details: err?.details,
      requestId: err?.requestId,
    });
  }

  if (!isJson) {
    return (await response.text()) as unknown as T;
  }

  return (await response.json()) as T;
}

export function createClientIdempotencyKey(prefix = 'ui'): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${randomPart}`;
}
