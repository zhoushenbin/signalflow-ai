import type { BuyingStage, Priority, SignalSource } from '../shared/domain-types';
import type { SignalRecord, TenantRecord } from '../storage/types';
import {
  hasBannedPlaceholder,
  parseAndValidateTriageResult,
  type TriageResult,
} from './schema';

export const ZERO_KEY_MODEL_ID = 'signalflow-zero-key-v1';

export interface ZeroKeyChunk {
  channel: 'reasoning' | 'draft';
  text: string;
}

export interface ZeroKeyTriageOptions {
  signal: SignalRecord;
  tenant: TenantRecord;
  chunkDelayMs?: number;
  abortSignal?: AbortSignal;
}

interface SignalTheme {
  id: string;
  keywords: readonly string[];
  scoreBonus: number;
  painPoint: string;
  angleClause: string;
  replyHook: string;
}

const OBSERVABILITY_THEMES: readonly SignalTheme[] = [
  {
    id: 'cost-overage',
    keywords: [
      'bill',
      'cost',
      'pricing',
      'overage',
      'overages',
      'surcharge',
      'spend',
      'uplift',
      'quote',
      'budget',
      'cap',
    ],
    scoreBonus: 12,
    painPoint:
      'Unpredictable observability overages and seat/ingestion uplifts are pressuring engineering budgets',
    angleClause:
      'predictable flat-tier OTLP ingestion with enforceable monthly spend ceilings',
    replyHook:
      'hard monthly spend caps and predictable OpenTelemetry ingestion pricing',
  },
  {
    id: 'otel-performance',
    keywords: [
      'opentelemetry',
      'otel',
      'otlp',
      'span',
      'trace',
      'tracing',
      'cardinality',
      'sampling',
      'latency',
      'indexing',
      'retention',
    ],
    scoreBonus: 10,
    painPoint:
      'Collector overhead, span sampling drops, or indexing latency are degrading production visibility',
    angleClause:
      'native OTLP ingestion with error-preserving tail sampling and low-latency trace queries',
    replyHook:
      'low-overhead OTLP tail sampling that keeps error and high-latency traces intact',
  },
  {
    id: 'alert-fatigue',
    keywords: [
      'alert',
      'paging',
      'on-call',
      'oncall',
      'incident',
      'noise',
      'fatigue',
      'suppression',
      'deduplication',
      'slo',
    ],
    scoreBonus: 10,
    painPoint:
      'Noisy symptom-level paging is straining on-call rotations without service-dependency grouping',
    angleClause:
      'trace-correlated incident deduplication that collapses cascading alerts into one root-cause page',
    replyHook:
      'trace-topology alert deduplication that eliminates cascading on-call noise',
  },
  {
    id: 'governance-rbac',
    keywords: ['rbac', 'audit', 'soc2', 'multi-tenant', 'isolation', 'enterprise', 'terraform'],
    scoreBonus: 8,
    painPoint:
      'Workspace isolation, role-based access control, and exportable audit trails are blocking enterprise sign-off',
    angleClause:
      'built-in multi-tenant RBAC, Terraform provisioning, and exportable audit history',
    replyHook:
      'workspace-level RBAC isolation and exportable compliance audit logs',
  },
];

const ANALYTICS_THEMES: readonly SignalTheme[] = [
  {
    id: 'mtu-pricing',
    keywords: [
      'mtu',
      'pricing',
      'overage',
      'overages',
      'renewal',
      'quote',
      'double',
      'doubled',
      'freemium',
      'cost',
    ],
    scoreBonus: 12,
    painPoint:
      'MTU-based pricing penalizes product growth and forces teams to pay twice for warehouse event data',
    angleClause:
      'warehouse-native analytics priced on predictable query compute instead of duplicated MTU tiers',
    replyHook:
      'zero-copy warehouse analytics without punitive MTU overage tiers',
  },
  {
    id: 'warehouse-native',
    keywords: [
      'warehouse',
      'snowflake',
      'bigquery',
      'dbt',
      'sql',
      'sync',
      'reverse-etl',
      'drift',
      'zero-copy',
    ],
    scoreBonus: 11,
    painPoint:
      'Duplicated event pipelines and reverse-ETL syncs are creating metric drift between Product and Finance',
    angleClause:
      'direct Snowflake and BigQuery SQL funnel execution against canonical dbt models',
    replyHook:
      'direct warehouse-native cohort and funnel queries on top of your canonical dbt tables',
  },
  {
    id: 'autocapture-stitching',
    keywords: [
      'autocapture',
      'stitching',
      'identity',
      'session',
      'schema',
      'cohort',
      'retention',
      'funnel',
      'pql',
      'account-level',
    ],
    scoreBonus: 9,
    painPoint:
      'Fragile DOM autocapture and cross-device identity gaps undermine trust in retention and funnel reports',
    angleClause:
      'governed event schemas with deterministic account-level rollups and session stitching',
    replyHook:
      'deterministic identity resolution and governed account-level retention cohorts',
  },
];

const URGENCY_CUES = [
  'renewal',
  'auto-renews',
  'shortlist',
  'shortlisting',
  'budget approved',
  'approved a fast-track',
  'fast-track',
  '30 days',
  'this week',
  'next month',
  'poc',
  'proof-of-concept',
  'evaluating alternatives',
  'replacing',
  'migrating',
] as const;

const EVALUATION_CUES = [
  'evaluating',
  'alternative',
  'alternatives',
  'comparison',
  'comparing',
  'looking for',
  'seeking',
  'recommendations',
  'benchmark',
  'replacement',
  'outgrowing',
] as const;

const SOURCE_LABELS: Record<SignalSource, string> = {
  reddit: 'Reddit community thread',
  github_issues: 'GitHub technical issue',
  hacker_news: 'Hacker News discussion',
  product_hunt: 'Product Hunt launch thread',
  web_community: 'engineering forum discussion',
  http_feed: 'syndicated engineering feed post',
};

const SOURCE_GREETINGS: Record<SignalSource, string> = {
  reddit: 'Thanks for breaking down what your team is running into here.',
  github_issues: 'Appreciate the clear reproduction context on this thread.',
  hacker_news: 'Really helpful breakdown of the operational trade-offs here.',
  product_hunt: 'Great context on what your team is trying to consolidate.',
  web_community: 'Thanks for sharing the architecture constraints your team hit.',
  http_feed: 'Thanks for publishing the technical details behind this evaluation.',
};

function sanitizeExtractedTerm(raw: string): string {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0 || hasBannedPlaceholder(cleaned)) {
    return '';
  }
  return cleaned;
}

function isAnalyticsTenant(tenant: TenantRecord, textLower: string): boolean {
  const tenantSignature =
    `${tenant.slug} ${tenant.name} ${tenant.industry}`.toLowerCase();
  if (
    tenantSignature.includes('metricforge') ||
    tenantSignature.includes('analytics')
  ) {
    return true;
  }
  if (
    tenantSignature.includes('cloudpulse') ||
    tenantSignature.includes('observability') ||
    tenantSignature.includes('devtools')
  ) {
    return false;
  }
  return (
    textLower.includes('snowflake') ||
    textLower.includes('bigquery') ||
    textLower.includes('cohort') ||
    textLower.includes('mtu')
  );
}

function derivePriorityFromIntent(intentScore: number): Priority {
  if (intentScore >= 88) {
    return 'urgent';
  }
  if (intentScore >= 75) {
    return 'high';
  }
  if (intentScore >= 45) {
    return 'medium';
  }
  return 'low';
}

function deriveBuyingStage(
  intentScore: number,
  hasUrgencyCue: boolean,
  hasEvaluationCue: boolean,
): BuyingStage {
  if (intentScore >= 86 && hasUrgencyCue) {
    return 'decision';
  }
  if (intentScore >= 72 || (hasEvaluationCue && intentScore >= 62)) {
    return 'evaluation';
  }
  if (intentScore >= 48) {
    return 'consideration';
  }
  return 'awareness';
}

function normalizeCompetitorList(signal: SignalRecord): string[] {
  return signal.competitorMentions
    .map(sanitizeExtractedTerm)
    .filter((item) => item.length > 0);
}

function normalizeKeywordList(signal: SignalRecord): string[] {
  return signal.matchedKeywords
    .map(sanitizeExtractedTerm)
    .filter((item) => item.length > 0);
}

function computeDeterministicTriage(
  signal: SignalRecord,
  tenant: TenantRecord,
): { result: TriageResult; reasoningSteps: string[] } {
  const combinedText = `${signal.title} ${signal.body}`.toLowerCase();
  const analyticsMode = isAnalyticsTenant(tenant, combinedText);
  const themeCatalog = analyticsMode ? ANALYTICS_THEMES : OBSERVABILITY_THEMES;

  const matchedThemes = themeCatalog.filter((theme) =>
    theme.keywords.some((kw) => combinedText.includes(kw)),
  );

  const matchedUrgencyCues = URGENCY_CUES.filter((cue) =>
    combinedText.includes(cue),
  );
  const matchedEvalCues = EVALUATION_CUES.filter((cue) =>
    combinedText.includes(cue),
  );

  const competitors = normalizeCompetitorList(signal);
  const keywords = normalizeKeywordList(signal);

  // Deterministic intent rubric (0..100)
  let rawScore = 36;
  rawScore += Math.min(20, Math.round(Math.max(0, Math.min(100, signal.engagementScore)) * 0.2));
  rawScore += Math.min(14, competitors.length * 10);
  rawScore += Math.min(16, matchedUrgencyCues.length * 8);
  rawScore += Math.min(10, matchedEvalCues.length * 5);

  let themeBonus = 0;
  for (const theme of matchedThemes) {
    themeBonus += theme.scoreBonus;
  }
  rawScore += Math.min(18, themeBonus);

  if (keywords.length >= 2) {
    rawScore += 4;
  } else if (keywords.length === 1) {
    rawScore += 2;
  }

  const intentScore = Math.max(15, Math.min(97, Math.round(rawScore)));
  const priority = derivePriorityFromIntent(intentScore);
  const buyingStage = deriveBuyingStage(
    intentScore,
    matchedUrgencyCues.length > 0,
    matchedEvalCues.length > 0,
  );

  const confidenceRaw =
    0.74 +
    Math.min(0.1, competitors.length * 0.05) +
    Math.min(0.08, matchedThemes.length * 0.03) +
    Math.min(0.05, (matchedUrgencyCues.length + matchedEvalCues.length) * 0.02);
  const confidence = Number(Math.max(0.65, Math.min(0.96, confidenceRaw)).toFixed(2));

  // Build 2..4 grounded, placeholder-free pain points
  const safeCommunity =
    sanitizeExtractedTerm(signal.community) || SOURCE_LABELS[signal.source];
  const safeIndustry = (
    sanitizeExtractedTerm(tenant.industry) || 'B2B software'
  ).toLowerCase();

  const painPoints: string[] = [];
  if (competitors.length > 0) {
    const compStr = competitors.join(' and ');
    painPoints.push(
      `Active friction with ${compStr} highlighted in ${safeCommunity}`,
    );
  }

  for (const theme of matchedThemes.slice(0, 2)) {
    painPoints.push(theme.painPoint);
  }

  if (matchedUrgencyCues.length > 0 && painPoints.length < 4) {
    painPoints.push(
      `Time-sensitive vendor evaluation triggered by near-term renewal or migration milestones`,
    );
  }

  if (painPoints.length < 2) {
    const kwSummary =
      keywords.length > 0
        ? keywords.slice(0, 2).join(' and ')
        : analyticsMode
          ? 'self-serve product analytics reliability'
          : 'production observability predictability';
    painPoints.push(
      `Team is seeking a cleaner technical workflow around ${kwSummary}`,
    );
  }

  if (painPoints.length < 2) {
    painPoints.push(
      `Current tooling adds operational overhead for ${safeIndustry} workflows`,
    );
  }

  const finalPainPoints = painPoints.slice(0, 4);

  const primaryTheme = matchedThemes[0] ?? themeCatalog[0]!;
  const safeTenantName = sanitizeExtractedTerm(tenant.name) || 'our platform';
  const competitorClause =
    competitors.length > 0
      ? ` as a drop-in displacement for ${competitors.join(' / ')}`
      : '';

  const recommendedAngle =
    `Position ${safeTenantName}${competitorClause}, emphasizing ${primaryTheme.angleClause} backed by a scoped parallel benchmark with clear migration steps.`;

  const sourceGreeting = SOURCE_GREETINGS[signal.source];
  const competitorAck =
    competitors.length > 0
      ? ` Teams migrating off ${competitors[0]} often run into the exact bottleneck you described.`
      : '';

  const secondaryHook =
    matchedThemes.length > 1
      ? ` and ${matchedThemes[1]!.replyHook}`
      : '';

  const humanReviewDraftReply =
    `${sourceGreeting}${competitorAck} At ${safeTenantName}, we built our workflow specifically around ${primaryTheme.replyHook}${secondaryHook} so teams can validate fit before committing to a full migration. If it would be useful for your evaluation, I can share a concise benchmark checklist and architecture walkthrough tailored to your setup.`;

  const validated = parseAndValidateTriageResult({
    intentScore,
    buyingStage,
    priority,
    confidence,
    painPoints: finalPainPoints,
    recommendedAngle,
    humanReviewDraftReply,
  });

  const sourceLabel = SOURCE_LABELS[signal.source];
  const reasoningSteps = [
    `Analyzing ${sourceLabel} from ${safeCommunity} (engagement ${signal.engagementScore}, competitors: ${competitors.length > 0 ? competitors.join(', ') : 'none'}).`,
    `Scoring buying intent at ${validated.intentScore}/100 (${validated.buyingStage} stage, ${validated.priority} priority, confidence ${Math.round(validated.confidence * 100)}%).`,
    `Synthesizing ${validated.painPoints.length} grounded pain points and drafting a human-reviewable response for ${safeTenantName}.`,
  ];

  return { result: validated, reasoningSteps };
}

function createAbortError(abortSignal?: AbortSignal): Error {
  if (abortSignal?.reason instanceof Error) {
    return abortSignal.reason;
  }
  const err = new Error('AI triage stream was aborted.');
  err.name = 'AbortError';
  return err;
}

function delayWithAbort(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) {
    return Promise.reject(createAbortError(abortSignal));
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(createAbortError(abortSignal));
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    abortSignal?.addEventListener('abort', onAbort, { once: true });
  });
}

function splitIntoIncrementalChunks(text: string, parts: number): string[] {
  const words = text.split(' ');
  if (words.length <= parts) {
    return [text];
  }
  const size = Math.ceil(words.length / parts);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += size) {
    const slice = words.slice(i, i + size).join(' ');
    chunks.push(i + size < words.length ? `${slice} ` : slice);
  }
  return chunks;
}

export async function* streamZeroKeyTriage(
  options: ZeroKeyTriageOptions,
): AsyncGenerator<ZeroKeyChunk, TriageResult, void> {
  const delayMs = options.chunkDelayMs ?? 12;
  const { abortSignal } = options;

  if (abortSignal?.aborted) {
    throw createAbortError(abortSignal);
  }

  const { result, reasoningSteps } = computeDeterministicTriage(
    options.signal,
    options.tenant,
  );

  for (const step of reasoningSteps) {
    await delayWithAbort(delayMs, abortSignal);
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    yield { channel: 'reasoning', text: `${step}\n` };
  }

  const draftChunks = splitIntoIncrementalChunks(result.humanReviewDraftReply, 3);
  for (const piece of draftChunks) {
    await delayWithAbort(delayMs, abortSignal);
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    yield { channel: 'draft', text: piece };
  }

  if (abortSignal?.aborted) {
    throw createAbortError(abortSignal);
  }

  return result;
}
