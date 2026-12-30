import { formatUtcMonthPeriod, SystemClock, type Clock } from '../shared/clock';
import type {
  BuyingStage,
  JobStatus,
  Priority,
  SignalSource,
} from '../shared/domain-types';
import { NotFoundError } from '../shared/errors';
import type {
  AiTriageRecord,
  SignalRecord,
  StorageAdapter,
} from '../storage/types';

export interface SignalVolumePoint {
  date: string; // YYYY-MM-DD (UTC)
  count: number;
  highIntentCount: number;
}

export interface SourceMixEntry {
  source: SignalSource;
  count: number;
  sharePct: number;
}

export interface QueueHealthCounts {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  dead_letter: number;
  canceled: number;
  total: number;
}

export interface HighIntentSignalSummary {
  signalId: string;
  title: string;
  source: SignalSource;
  url: string;
  author: string;
  community: string;
  publishedAt: Date;
  intentScore: number;
  buyingStage: BuyingStage;
  priority: Priority;
  confidence: number;
  competitorMentions: string[];
  promotedLeadId: string | null;
}

export interface OverviewAnalytics {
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
  signalVolume14d: SignalVolumePoint[];
  sourceMix: SourceMixEntry[];
  queueHealth: QueueHealthCounts;
  topHighIntentSignals: HighIntentSignalSummary[];
}

export interface CompetitorSummary {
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

export interface CompetitorComparisonPoint {
  competitor: string;
  slug: string;
  last7dMentions: number;
  prior7dMentions: number;
  totalMentions: number;
  switchingIntentScore: number;
  switchingSignalCount: number;
}

export interface PainPointCluster {
  id: string;
  label: string;
  competitors: string[];
  mentionCount: number;
  avgIntentScore: number;
  signalIds: string[];
}

export interface CompetitorRadarAnalytics {
  tenantId: string;
  windowDays: number;
  totalSignalsAnalyzed: number;
  competitors: CompetitorSummary[];
  comparisonSeries: CompetitorComparisonPoint[];
  painPointClusters: PainPointCluster[];
}

const QUALIFIED_LEAD_STAGES = new Set(['Qualified', 'Contacted', 'Booked']);
const SWITCHING_INTENT_KEYWORDS = [
  'switch',
  'migrat',
  'alternativ',
  'replac',
  'cancel',
  'churn',
  'moving away',
  'outgrow',
  'overage',
  'tripled',
  'expensive',
  'pricing',
  'bill',
  'drop',
];
const DAY_MS = 86_400_000;

function formatUtcDay(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function slugify(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'item';
}

function hasSwitchingKeywords(signal: SignalRecord): boolean {
  const haystack = `${signal.title} ${signal.body}`.toLowerCase();
  return SWITCHING_INTENT_KEYWORDS.some((kw) => haystack.includes(kw));
}

function computeQueueHealth(statuses: JobStatus[]): QueueHealthCounts {
  const counts: QueueHealthCounts = {
    queued: 0,
    running: 0,
    completed: 0,
    failed: 0,
    dead_letter: 0,
    canceled: 0,
    total: statuses.length,
  };
  for (const status of statuses) {
    counts[status] += 1;
  }
  return counts;
}

export class AnalyticsService {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  async getOverview(tenantId: string): Promise<OverviewAnalytics> {
    await this.storage.sweepExpiredReservations({
      now: this.clock.now(),
      tenantId,
    });

    const [tenant, account, settings, signals, triages, leads, jobs] =
      await Promise.all([
        this.storage.getTenantById(tenantId),
        this.storage.getCreditAccount(tenantId),
        this.storage.getTenantSettings(tenantId),
        this.storage.listSignals(tenantId),
        this.storage.listAiTriages(tenantId),
        this.storage.listLeads(tenantId),
        this.storage.listJobs(tenantId),
      ]);

    if (!tenant || !account || !settings) {
      throw new NotFoundError('Workspace not found.', { tenantId });
    }

    const now = this.clock.now();
    const monthlyPeriod = formatUtcMonthPeriod(now);
    const effectiveMonthlySpent =
      account.monthlyPeriod === monthlyPeriod ? account.monthlySpent : 0;

    const triageBySignalId = new Map<string, AiTriageRecord>();
    for (const triage of triages) {
      triageBySignalId.set(triage.signalId, triage);
    }

    const promotedLeadIdBySignalId = new Map<string, string>();
    let qualifiedLeads = 0;
    let pipelineValueUsd = 0;
    for (const lead of leads) {
      if (lead.signalId) {
        promotedLeadIdBySignalId.set(lead.signalId, lead.id);
      }
      if (QUALIFIED_LEAD_STAGES.has(lead.stage)) {
        qualifiedLeads += 1;
      }
      if (lead.stage !== 'Archived') {
        pipelineValueUsd += lead.estimatedValueUsd;
      }
    }

    // 14-day signal volume series (oldest -> newest UTC calendar day).
    const todayUtcStartMs = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    const buckets = new Map<string, SignalVolumePoint>();
    const signalVolume14d: SignalVolumePoint[] = [];
    for (let i = 13; i >= 0; i -= 1) {
      const dateStr = formatUtcDay(new Date(todayUtcStartMs - i * DAY_MS));
      const point: SignalVolumePoint = {
        date: dateStr,
        count: 0,
        highIntentCount: 0,
      };
      buckets.set(dateStr, point);
      signalVolume14d.push(point);
    }

    const sourceCounts = new Map<SignalSource, number>();
    for (const signal of signals) {
      sourceCounts.set(signal.source, (sourceCounts.get(signal.source) ?? 0) + 1);

      const dayKey = formatUtcDay(signal.publishedAt);
      const bucket = buckets.get(dayKey);
      if (bucket) {
        bucket.count += 1;
        const triage = triageBySignalId.get(signal.id);
        if (triage && triage.intentScore >= 75) {
          bucket.highIntentCount += 1;
        }
      }
    }

    const totalSignals = signals.length;
    const sourceMix: SourceMixEntry[] = Array.from(sourceCounts.entries())
      .map(([source, count]) => ({
        source,
        count,
        sharePct:
          totalSignals > 0 ? Math.round((count / totalSignals) * 1000) / 10 : 0,
      }))
      .sort((a, b) =>
        b.count !== a.count ? b.count - a.count : a.source.localeCompare(b.source),
      );

    const queueHealth = computeQueueHealth(jobs.map((j) => j.status));

    const signalById = new Map<string, SignalRecord>();
    for (const signal of signals) {
      signalById.set(signal.id, signal);
    }

    const topHighIntentSignals: HighIntentSignalSummary[] = triages
      .map((triage) => {
        const signal = signalById.get(triage.signalId);
        if (!signal) {
          return null;
        }
        return {
          signalId: signal.id,
          title: signal.title,
          source: signal.source,
          url: signal.url,
          author: signal.author,
          community: signal.community,
          publishedAt: signal.publishedAt,
          intentScore: triage.intentScore,
          buyingStage: triage.buyingStage,
          priority: triage.priority,
          confidence: triage.confidence,
          competitorMentions: [...signal.competitorMentions],
          promotedLeadId: promotedLeadIdBySignalId.get(signal.id) ?? null,
        };
      })
      .filter((item): item is HighIntentSignalSummary => item !== null)
      .sort((a, b) => {
        if (b.intentScore !== a.intentScore) {
          return b.intentScore - a.intentScore;
        }
        const engagementA = signalById.get(a.signalId)?.engagementScore ?? 0;
        const engagementB = signalById.get(b.signalId)?.engagementScore ?? 0;
        if (engagementB !== engagementA) {
          return engagementB - engagementA;
        }
        return b.publishedAt.getTime() - a.publishedAt.getTime();
      })
      .slice(0, 5);

    return {
      tenantId,
      activeSignals: totalSignals,
      qualifiedLeads,
      pipelineValueUsd,
      creditsRemaining: account.availableBalance,
      reservedCredits: account.reservedBalance,
      effectiveMonthlySpent,
      monthlyCap: settings.monthlyCreditCap,
      monthlyPeriod,
      perRunCreditCap: settings.perRunCreditCap,
      lowBalanceThresholdPct: settings.lowBalanceThresholdPct,
      signalVolume14d,
      sourceMix,
      queueHealth,
      topHighIntentSignals,
    };
  }

  async getCompetitorRadar(tenantId: string): Promise<CompetitorRadarAnalytics> {
    const [tenant, monitors, signals, triages] = await Promise.all([
      this.storage.getTenantById(tenantId),
      this.storage.listMonitors(tenantId),
      this.storage.listSignals(tenantId),
      this.storage.listAiTriages(tenantId),
    ]);

    if (!tenant) {
      throw new NotFoundError('Workspace not found.', { tenantId });
    }

    const nowMs = this.clock.now().getTime();
    const last7dStartMs = nowMs - 7 * DAY_MS;
    const prior7dStartMs = nowMs - 14 * DAY_MS;

    const triageBySignalId = new Map<string, AiTriageRecord>();
    for (const triage of triages) {
      triageBySignalId.set(triage.signalId, triage);
    }

    const canonicalNameByKey = new Map<string, string>();
    for (const monitor of monitors) {
      for (const comp of monitor.competitors) {
        const trimmed = comp.trim();
        if (trimmed.length > 0 && !canonicalNameByKey.has(trimmed.toLowerCase())) {
          canonicalNameByKey.set(trimmed.toLowerCase(), trimmed);
        }
      }
    }
    for (const signal of signals) {
      for (const comp of signal.competitorMentions) {
        const trimmed = comp.trim();
        if (trimmed.length > 0 && !canonicalNameByKey.has(trimmed.toLowerCase())) {
          canonicalNameByKey.set(trimmed.toLowerCase(), trimmed);
        }
      }
    }

    const competitors: CompetitorSummary[] = [];
    for (const [compKey, displayName] of canonicalNameByKey.entries()) {
      const matchingSignals = signals.filter((signal) =>
        signal.competitorMentions.some((m) => m.trim().toLowerCase() === compKey),
      );

      let last7dCount = 0;
      let prior7dCount = 0;
      let switchingSignalCount = 0;
      let intentSum = 0;
      let triagedCount = 0;
      const sources: Record<string, number> = {};

      for (const signal of matchingSignals) {
        const publishedMs = signal.publishedAt.getTime();
        if (publishedMs >= last7dStartMs && publishedMs <= nowMs) {
          last7dCount += 1;
        } else if (publishedMs >= prior7dStartMs && publishedMs < last7dStartMs) {
          prior7dCount += 1;
        }

        sources[signal.source] = (sources[signal.source] ?? 0) + 1;

        const triage = triageBySignalId.get(signal.id);
        if (triage) {
          intentSum += triage.intentScore;
          triagedCount += 1;
        }

        const isEvaluationOrDecision =
          triage?.buyingStage === 'evaluation' ||
          triage?.buyingStage === 'decision';
        if (isEvaluationOrDecision || hasSwitchingKeywords(signal)) {
          switchingSignalCount += 1;
        }
      }

      const mentionCount = matchingSignals.length;
      const velocityDelta = last7dCount - prior7dCount;
      const velocityDeltaPct =
        prior7dCount > 0
          ? Math.round((velocityDelta / prior7dCount) * 100)
          : last7dCount > 0
            ? 100
            : 0;
      const switchingIntentScore =
        triagedCount > 0
          ? Math.round(intentSum / triagedCount)
          : mentionCount > 0
            ? Math.min(70, Math.round((switchingSignalCount / mentionCount) * 70))
            : 0;
      const isSpike =
        velocityDelta > 0 && (switchingSignalCount >= 1 || velocityDelta >= 2);

      const topSignalIds = [...matchingSignals]
        .sort((a, b) => {
          const scoreA = triageBySignalId.get(a.id)?.intentScore ?? -1;
          const scoreB = triageBySignalId.get(b.id)?.intentScore ?? -1;
          if (scoreB !== scoreA) {
            return scoreB - scoreA;
          }
          return b.publishedAt.getTime() - a.publishedAt.getTime();
        })
        .slice(0, 5)
        .map((s) => s.id);

      competitors.push({
        name: displayName,
        slug: slugify(displayName),
        mentionCount,
        last7dCount,
        prior7dCount,
        velocityDelta,
        velocityDeltaPct,
        switchingIntentScore,
        switchingSignalCount,
        isSpike,
        sources,
        topSignalIds,
      });
    }

    competitors.sort((a, b) => {
      if (b.mentionCount !== a.mentionCount) {
        return b.mentionCount - a.mentionCount;
      }
      if (b.switchingIntentScore !== a.switchingIntentScore) {
        return b.switchingIntentScore - a.switchingIntentScore;
      }
      return a.name.localeCompare(b.name);
    });

    const comparisonSeries: CompetitorComparisonPoint[] = competitors.map((c) => ({
      competitor: c.name,
      slug: c.slug,
      last7dMentions: c.last7dCount,
      prior7dMentions: c.prior7dCount,
      totalMentions: c.mentionCount,
      switchingIntentScore: c.switchingIntentScore,
      switchingSignalCount: c.switchingSignalCount,
    }));

    // Build pain-point clusters from triages linked back to signal IDs.
    const clusterMap = new Map<
      string,
      {
        label: string;
        competitors: Set<string>;
        signalIds: Set<string>;
        intentScores: number[];
      }
    >();

    for (const signal of signals) {
      const triage = triageBySignalId.get(signal.id);
      if (!triage || triage.painPoints.length === 0) {
        continue;
      }
      for (const rawPain of triage.painPoints) {
        const label = rawPain.trim();
        if (label.length === 0) {
          continue;
        }
        const key = label.toLowerCase();
        let entry = clusterMap.get(key);
        if (!entry) {
          entry = {
            label,
            competitors: new Set<string>(),
            signalIds: new Set<string>(),
            intentScores: [],
          };
          clusterMap.set(key, entry);
        }
        if (!entry.signalIds.has(signal.id)) {
          entry.signalIds.add(signal.id);
          entry.intentScores.push(triage.intentScore);
        }
        for (const comp of signal.competitorMentions) {
          const trimmed = comp.trim();
          if (trimmed.length > 0) {
            entry.competitors.add(trimmed);
          }
        }
      }
    }

    const painPointClusters: PainPointCluster[] = Array.from(clusterMap.values())
      .map((entry) => {
        const sum = entry.intentScores.reduce((acc, s) => acc + s, 0);
        const avgIntentScore =
          entry.intentScores.length > 0
            ? Math.round(sum / entry.intentScores.length)
            : 0;
        const signalIds = Array.from(entry.signalIds);
        return {
          id: `cluster_${slugify(entry.label)}`,
          label: entry.label,
          competitors: Array.from(entry.competitors).sort((a, b) =>
            a.localeCompare(b),
          ),
          mentionCount: signalIds.length,
          avgIntentScore,
          signalIds,
        };
      })
      .sort((a, b) => {
        if (b.mentionCount !== a.mentionCount) {
          return b.mentionCount - a.mentionCount;
        }
        if (b.avgIntentScore !== a.avgIntentScore) {
          return b.avgIntentScore - a.avgIntentScore;
        }
        return a.label.localeCompare(b.label);
      });

    return {
      tenantId,
      windowDays: 14,
      totalSignalsAnalyzed: signals.length,
      competitors,
      comparisonSeries,
      painPointClusters,
    };
  }
}
