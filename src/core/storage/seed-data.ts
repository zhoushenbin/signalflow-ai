import { formatUtcMonthPeriod } from '../shared/clock';
import { getAiActionCreditCost, getSourceCreditCost } from '../shared/pricing';
import type {
  AiTriageRecord,
  CreditAccountRecord,
  CreditLedgerRecord,
  CreditReservationRecord,
  CrmAuditLogRecord,
  CrmLeadRecord,
  JobRecord,
  MonitorRecord,
  SignalRecord,
  TenantRecord,
  TenantSettingsRecord,
} from './types';

export const DEFAULT_TENANT_ID = 'tenant_cloudpulse';
export const METRICFORGE_TENANT_ID = 'tenant_metricforge';

export interface SeedDataset {
  tenants: TenantRecord[];
  tenantSettings: TenantSettingsRecord[];
  creditAccounts: CreditAccountRecord[];
  creditReservations: CreditReservationRecord[];
  creditLedger: CreditLedgerRecord[];
  monitors: MonitorRecord[];
  jobQueue: JobRecord[];
  signals: SignalRecord[];
  aiTriages: AiTriageRecord[];
  crmLeads: CrmLeadRecord[];
  crmAuditLogs: CrmAuditLogRecord[];
}

function hoursAgo(now: Date, hours: number): Date {
  return new Date(now.getTime() - hours * 3_600_000);
}

function daysAgo(now: Date, days: number, extraHours = 0): Date {
  return new Date(now.getTime() - (days * 24 + extraHours) * 3_600_000);
}

/**
 * Returns a deterministic timestamp strictly within the same UTC calendar month
 * as `now` (and <= `now`), so seeded monthly spend and current-month commit
 * ledger entries always reconcile cleanly even on the 1st minute of a month.
 */
function withinCurrentUtcMonth(now: Date, stepIndex: number, totalSteps: number): Date {
  const monthStartMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    1,
    0,
    0,
    0,
    0,
  );
  const nowMs = now.getTime();
  const availableSpanMs = Math.max(0, nowMs - monthStartMs);
  const cappedSpanMs = Math.min(availableSpanMs, 7 * 86_400_000);
  const fraction = totalSteps <= 1 ? 1 : stepIndex / totalSteps;
  const targetMs = nowMs - Math.round(cappedSpanMs * (1 - fraction));
  return new Date(Math.max(monthStartMs, Math.min(nowMs, targetMs)));
}

interface LedgerBuilderState {
  available: number;
  reserved: number;
  monthlySpent: number;
  entries: CreditLedgerRecord[];
  seq: number;
}

function createLedgerBuilder(
  tenantId: string,
  monthlyPeriod: string,
  now: Date,
  totalEvents: number,
) {
  const state: LedgerBuilderState = {
    available: 0,
    reserved: 0,
    monthlySpent: 0,
    entries: [],
    seq: 0,
  };

  function nextTime(): Date {
    state.seq += 1;
    return withinCurrentUtcMonth(now, state.seq, totalEvents);
  }

  return {
    grant(id: string, amount: number, reason: string): Date {
      const createdAt = nextTime();
      state.available += amount;
      state.entries.push({
        id,
        tenantId,
        reservationId: null,
        entryType: 'grant',
        deltaAvailable: amount,
        deltaReserved: 0,
        availableAfter: state.available,
        reservedAfter: state.reserved,
        actionType: 'initial_grant',
        actorRole: 'Owner',
        reason,
        metadata: { monthlyPeriod },
        createdAt,
      });
      return createdAt;
    },
    reserve(
      id: string,
      reservationId: string,
      actionType: string,
      amount: number,
      reason: string,
    ): Date {
      const createdAt = nextTime();
      state.available -= amount;
      state.reserved += amount;
      state.monthlySpent += amount;
      state.entries.push({
        id,
        tenantId,
        reservationId,
        entryType: 'reserve',
        deltaAvailable: -amount,
        deltaReserved: amount,
        availableAfter: state.available,
        reservedAfter: state.reserved,
        actionType,
        actorRole: 'Owner',
        reason,
        metadata: { monthlyPeriod },
        createdAt,
      });
      return createdAt;
    },
    commit(
      id: string,
      reservationId: string,
      actionType: string,
      amount: number,
      reason: string,
    ): Date {
      const createdAt = nextTime();
      state.reserved -= amount;
      state.entries.push({
        id,
        tenantId,
        reservationId,
        entryType: 'commit',
        deltaAvailable: 0,
        deltaReserved: -amount,
        availableAfter: state.available,
        reservedAfter: state.reserved,
        actionType,
        actorRole: 'Owner',
        reason,
        metadata: { monthlyPeriod },
        createdAt,
      });
      return createdAt;
    },
    refund(
      id: string,
      reservationId: string,
      actionType: string,
      amount: number,
      reason: string,
    ): Date {
      const createdAt = nextTime();
      state.available += amount;
      state.reserved -= amount;
      state.monthlySpent = Math.max(0, state.monthlySpent - amount);
      state.entries.push({
        id,
        tenantId,
        reservationId,
        entryType: 'refund',
        deltaAvailable: amount,
        deltaReserved: -amount,
        availableAfter: state.available,
        reservedAfter: state.reserved,
        actionType,
        actorRole: 'Owner',
        reason,
        metadata: { monthlyPeriod },
        createdAt,
      });
      return createdAt;
    },
    getState(): LedgerBuilderState {
      return state;
    },
  };
}

export function buildSeedDataset(now: Date): SeedDataset {
  const monthlyPeriod = formatUtcMonthPeriod(now);
  const createdBaseline = daysAgo(now, 21);

  // =========================================================================
  // 1. TENANTS
  // =========================================================================
  const tenants: TenantRecord[] = [
    {
      id: DEFAULT_TENANT_ID,
      slug: 'cloudpulse-devtools',
      name: 'CloudPulse DevTools',
      industry: 'Developer Infrastructure & Observability',
      domain: 'cloudpulse.example.com',
      productSummary:
        'Low-overhead OpenTelemetry tracing, predictable log pipelines, and noise-free incident routing for engineering teams.',
      createdAt: createdBaseline,
      updatedAt: now,
    },
    {
      id: METRICFORGE_TENANT_ID,
      slug: 'metricforge-analytics',
      name: 'MetricForge Analytics',
      industry: 'Product Analytics & Experimentation',
      domain: 'metricforge.example.com',
      productSummary:
        'Warehouse-native product analytics, cohort funnel diagnostics, and self-serve retention reporting for SaaS growth teams.',
      createdAt: createdBaseline,
      updatedAt: now,
    },
  ];

  // =========================================================================
  // 2. TENANT SETTINGS
  // =========================================================================
  const tenantSettings: TenantSettingsRecord[] = [
    {
      tenantId: DEFAULT_TENANT_ID,
      perRunCreditCap: 25,
      monthlyCreditCap: 500,
      rateLimitPerMinute: 20,
      lowBalanceThresholdPct: 20,
      allowHttpFeed: false,
      updatedByRole: 'Owner',
      updatedAt: now,
    },
    {
      tenantId: METRICFORGE_TENANT_ID,
      perRunCreditCap: 15,
      monthlyCreditCap: 300,
      rateLimitPerMinute: 15,
      lowBalanceThresholdPct: 20,
      allowHttpFeed: false,
      updatedByRole: 'Owner',
      updatedAt: now,
    },
  ];

  // =========================================================================
  // 3. MONITORS (5 for CloudPulse, 4 for MetricForge)
  // =========================================================================
  const monitors: MonitorRecord[] = [
    // CloudPulse (1 per core source)
    {
      id: 'mon_cp_reddit',
      tenantId: DEFAULT_TENANT_ID,
      name: 'Reddit DevOps & SRE Switching Signals',
      source: 'reddit',
      keywords: ['opentelemetry', 'observability bill', 'log ingestion', 'alert fatigue'],
      competitors: ['TraceGrid', 'AlertStack', 'LogVault'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 60,
      lastRunAt: hoursAgo(now, 4),
      createdAt: daysAgo(now, 14),
      updatedAt: hoursAgo(now, 4),
    },
    {
      id: 'mon_cp_github',
      tenantId: DEFAULT_TENANT_ID,
      name: 'GitHub OTel Collector & APM Issues',
      source: 'github_issues',
      keywords: ['otel collector', 'trace sampling', 'high cardinality', 'span drop'],
      competitors: ['TraceGrid', 'LogVault'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 60,
      lastRunAt: hoursAgo(now, 6),
      createdAt: daysAgo(now, 14),
      updatedAt: hoursAgo(now, 6),
    },
    {
      id: 'mon_cp_hn',
      tenantId: DEFAULT_TENANT_ID,
      name: 'Hacker News Observability Cost Threads',
      source: 'hacker_news',
      keywords: ['observability pricing', 'distributed tracing', 'incident paging'],
      competitors: ['TraceGrid', 'AlertStack'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 90,
      lastRunAt: hoursAgo(now, 10),
      createdAt: daysAgo(now, 13),
      updatedAt: hoursAgo(now, 10),
    },
    {
      id: 'mon_cp_ph',
      tenantId: DEFAULT_TENANT_ID,
      name: 'Product Hunt DevTools Launch Feedback',
      source: 'product_hunt',
      keywords: ['telemetry', 'incident response', 'developer monitoring'],
      competitors: ['AlertStack', 'LogVault'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 120,
      lastRunAt: hoursAgo(now, 14),
      createdAt: daysAgo(now, 12),
      updatedAt: hoursAgo(now, 14),
    },
    {
      id: 'mon_cp_web',
      tenantId: DEFAULT_TENANT_ID,
      name: 'CNCF & Platform Engineering Forums',
      source: 'web_community',
      keywords: ['platform observability', 'log retention', 'slo burn rate'],
      competitors: ['TraceGrid', 'AlertStack', 'LogVault'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 120,
      lastRunAt: hoursAgo(now, 3),
      createdAt: daysAgo(now, 14),
      updatedAt: hoursAgo(now, 3),
    },
    // MetricForge (4 monitors)
    {
      id: 'mon_mf_reddit',
      tenantId: METRICFORGE_TENANT_ID,
      name: 'Reddit Product Analytics & Growth Threads',
      source: 'reddit',
      keywords: ['product analytics', 'funnel dropoff', 'warehouse native', 'retention cohort'],
      competitors: ['ChartVortex', 'HeapPulse', 'FunnelIQ'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 60,
      lastRunAt: hoursAgo(now, 5),
      createdAt: daysAgo(now, 13),
      updatedAt: hoursAgo(now, 5),
    },
    {
      id: 'mon_mf_github',
      tenantId: METRICFORGE_TENANT_ID,
      name: 'GitHub Event Tracking SDK Discussions',
      source: 'github_issues',
      keywords: ['event schema', 'snowflake sync', 'session stitching'],
      competitors: ['ChartVortex', 'HeapPulse'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 90,
      lastRunAt: hoursAgo(now, 9),
      createdAt: daysAgo(now, 12),
      updatedAt: hoursAgo(now, 9),
    },
    {
      id: 'mon_mf_hn',
      tenantId: METRICFORGE_TENANT_ID,
      name: 'Hacker News BI & Self-Serve Analytics',
      source: 'hacker_news',
      keywords: ['self-serve analytics', 'sql funnels', 'mtu pricing'],
      competitors: ['ChartVortex', 'FunnelIQ'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 90,
      lastRunAt: hoursAgo(now, 7),
      createdAt: daysAgo(now, 12),
      updatedAt: hoursAgo(now, 7),
    },
    {
      id: 'mon_mf_ph',
      tenantId: METRICFORGE_TENANT_ID,
      name: 'Product Hunt Growth & Experimentation',
      source: 'product_hunt',
      keywords: ['ab testing', 'activation metrics', 'cohort dashboards'],
      competitors: ['HeapPulse', 'FunnelIQ'],
      targetUrl: null,
      isActive: true,
      cadenceMinutes: 120,
      lastRunAt: hoursAgo(now, 16),
      createdAt: daysAgo(now, 11),
      updatedAt: hoursAgo(now, 16),
    },
  ];

  // =========================================================================
  // 4. LEDGERS, RESERVATIONS, JOBS, SIGNALS, TRIAGES, LEADS
  // =========================================================================
  const creditReservations: CreditReservationRecord[] = [];
  const jobQueue: JobRecord[] = [];
  const signals: SignalRecord[] = [];
  const aiTriages: AiTriageRecord[] = [];
  const crmLeads: CrmLeadRecord[] = [];
  const crmAuditLogs: CrmAuditLogRecord[] = [];

  // ----- CloudPulse Ledger Builder (21 events -> final available=250, reserved=0) -----
  const cpLedger = createLedgerBuilder(DEFAULT_TENANT_ID, monthlyPeriod, now, 21);
  cpLedger.grant('led_cp_grant_01', 269, 'Initial workspace credit allocation');

  // CloudPulse Job 1: completed (reddit, cost 3)
  const cpJob1Cost = getSourceCreditCost('reddit');
  const cpResJob1At = cpLedger.reserve(
    'led_cp_res_job1',
    'res_cp_job1',
    'reddit',
    cpJob1Cost,
    'Reserved credits for Reddit monitor run',
  );
  const cpCommitJob1At = cpLedger.commit(
    'led_cp_com_job1',
    'res_cp_job1',
    'reddit',
    cpJob1Cost,
    'Committed credits for completed Reddit monitor run',
  );
  creditReservations.push({
    id: 'res_cp_job1',
    tenantId: DEFAULT_TENANT_ID,
    actionType: 'reddit',
    amount: cpJob1Cost,
    status: 'committed',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_cp_01',
    targetSignalId: null,
    expiresAt: null,
    createdAt: cpResJob1At,
    settledAt: cpCommitJob1At,
  });

  // CloudPulse Job 2: completed (github_issues, cost 2)
  const cpJob2Cost = getSourceCreditCost('github_issues');
  const cpResJob2At = cpLedger.reserve(
    'led_cp_res_job2',
    'res_cp_job2',
    'github_issues',
    cpJob2Cost,
    'Reserved credits for GitHub Issues monitor run',
  );
  const cpCommitJob2At = cpLedger.commit(
    'led_cp_com_job2',
    'res_cp_job2',
    'github_issues',
    cpJob2Cost,
    'Committed credits for completed GitHub Issues monitor run',
  );
  creditReservations.push({
    id: 'res_cp_job2',
    tenantId: DEFAULT_TENANT_ID,
    actionType: 'github_issues',
    amount: cpJob2Cost,
    status: 'committed',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_cp_02',
    targetSignalId: null,
    expiresAt: null,
    createdAt: cpResJob2At,
    settledAt: cpCommitJob2At,
  });

  // CloudPulse Job 3: completed (web_community, cost 4)
  const cpJob3Cost = getSourceCreditCost('web_community');
  const cpResJob3At = cpLedger.reserve(
    'led_cp_res_job3',
    'res_cp_job3',
    'web_community',
    cpJob3Cost,
    'Reserved credits for Web Community monitor run',
  );
  const cpCommitJob3At = cpLedger.commit(
    'led_cp_com_job3',
    'res_cp_job3',
    'web_community',
    cpJob3Cost,
    'Committed credits for completed Web Community monitor run',
  );
  creditReservations.push({
    id: 'res_cp_job3',
    tenantId: DEFAULT_TENANT_ID,
    actionType: 'web_community',
    amount: cpJob3Cost,
    status: 'committed',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_cp_03',
    targetSignalId: null,
    expiresAt: null,
    createdAt: cpResJob3At,
    settledAt: cpCommitJob3At,
  });

  // CloudPulse Job 4: failed (hacker_news, cost 2, refunded)
  const cpJob4Cost = getSourceCreditCost('hacker_news');
  const cpResJob4At = cpLedger.reserve(
    'led_cp_res_job4',
    'res_cp_job4',
    'hacker_news',
    cpJob4Cost,
    'Reserved credits for Hacker News monitor run',
  );
  const cpRefJob4At = cpLedger.refund(
    'led_cp_ref_job4',
    'res_cp_job4',
    'hacker_news',
    cpJob4Cost,
    'Refunded credits after terminal Hacker News fetch failure',
  );
  creditReservations.push({
    id: 'res_cp_job4',
    tenantId: DEFAULT_TENANT_ID,
    actionType: 'hacker_news',
    amount: cpJob4Cost,
    status: 'refunded',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_cp_04',
    targetSignalId: null,
    expiresAt: null,
    createdAt: cpResJob4At,
    settledAt: cpRefJob4At,
  });

  // CloudPulse Job 5: dead_letter (product_hunt, cost 3, refunded)
  const cpJob5Cost = getSourceCreditCost('product_hunt');
  const cpResJob5At = cpLedger.reserve(
    'led_cp_res_job5',
    'res_cp_job5',
    'product_hunt',
    cpJob5Cost,
    'Reserved credits for Product Hunt monitor run',
  );
  const cpRefJob5At = cpLedger.refund(
    'led_cp_ref_job5',
    'res_cp_job5',
    'product_hunt',
    cpJob5Cost,
    'Refunded credits after Product Hunt monitor exhausted max attempts',
  );
  creditReservations.push({
    id: 'res_cp_job5',
    tenantId: DEFAULT_TENANT_ID,
    actionType: 'product_hunt',
    amount: cpJob5Cost,
    status: 'refunded',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_cp_05',
    targetSignalId: null,
    expiresAt: null,
    createdAt: cpResJob5At,
    settledAt: cpRefJob5At,
  });

  jobQueue.push(
    {
      id: 'job_cp_01',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_reddit',
      jobType: 'monitor_run',
      status: 'completed',
      priority: 10,
      payload: { monitorId: 'mon_cp_reddit', source: 'reddit' },
      idempotencyKey: null,
      reservationId: 'res_cp_job1',
      retriedByJobId: null,
      creditCost: cpJob1Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: cpResJob1At,
      lockedAt: cpResJob1At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: null,
      resultSummary: { fetched: 3, inserted: 3, deduplicated: 0 },
      startedAt: cpResJob1At,
      completedAt: cpCommitJob1At,
      createdAt: cpResJob1At,
      updatedAt: cpCommitJob1At,
    },
    {
      id: 'job_cp_02',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_github',
      jobType: 'monitor_run',
      status: 'completed',
      priority: 10,
      payload: { monitorId: 'mon_cp_github', source: 'github_issues' },
      idempotencyKey: null,
      reservationId: 'res_cp_job2',
      retriedByJobId: null,
      creditCost: cpJob2Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: cpResJob2At,
      lockedAt: cpResJob2At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: null,
      resultSummary: { fetched: 3, inserted: 3, deduplicated: 0 },
      startedAt: cpResJob2At,
      completedAt: cpCommitJob2At,
      createdAt: cpResJob2At,
      updatedAt: cpCommitJob2At,
    },
    {
      id: 'job_cp_03',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_web',
      jobType: 'monitor_run',
      status: 'completed',
      priority: 10,
      payload: { monitorId: 'mon_cp_web', source: 'web_community' },
      idempotencyKey: null,
      reservationId: 'res_cp_job3',
      retriedByJobId: null,
      creditCost: cpJob3Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: cpResJob3At,
      lockedAt: cpResJob3At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: null,
      resultSummary: { fetched: 2, inserted: 2, deduplicated: 0 },
      startedAt: cpResJob3At,
      completedAt: cpCommitJob3At,
      createdAt: cpResJob3At,
      updatedAt: cpCommitJob3At,
    },
    {
      id: 'job_cp_04',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_hn',
      jobType: 'monitor_run',
      status: 'failed',
      priority: 5,
      payload: { monitorId: 'mon_cp_hn', source: 'hacker_news' },
      idempotencyKey: null,
      reservationId: 'res_cp_job4',
      retriedByJobId: null,
      creditCost: cpJob4Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: cpResJob4At,
      lockedAt: cpResJob4At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: 'Upstream community API returned HTTP 400 malformed query parameter.',
      resultSummary: null,
      startedAt: cpResJob4At,
      completedAt: cpRefJob4At,
      createdAt: cpResJob4At,
      updatedAt: cpRefJob4At,
    },
    {
      id: 'job_cp_05',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_ph',
      jobType: 'monitor_run',
      status: 'dead_letter',
      priority: 5,
      payload: { monitorId: 'mon_cp_ph', source: 'product_hunt' },
      idempotencyKey: null,
      reservationId: 'res_cp_job5',
      retriedByJobId: null,
      creditCost: cpJob5Cost,
      attempts: 3,
      maxAttempts: 3,
      runAt: cpResJob5At,
      lockedAt: cpResJob5At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-2',
      lastError: 'Upstream gateway timed out after 3 attempts; credits automatically refunded.',
      resultSummary: null,
      startedAt: cpResJob5At,
      completedAt: cpRefJob5At,
      createdAt: cpResJob5At,
      updatedAt: cpRefJob5At,
    },
  );

  // CloudPulse Signals (12 signals across last 14 days; 5 triaged + 7 untriaged with >= 1 untriaged per core source)
  const cpSignals: SignalRecord[] = [
    // --- 5 Triaged Signals (1 per core source) ---
    {
      id: 'sig_cp_01',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_reddit',
      jobId: 'job_cp_01',
      source: 'reddit',
      externalId: 'reddit-cp-001',
      url: 'https://www.reddit.com/r/devops/comments/cp001/tracegrid_bill_tripled/',
      author: 'u/k8s_platform_lead',
      community: 'r/devops',
      title: 'TraceGrid ingestion bill tripled after enabling OTel traces — evaluating alternatives',
      body: 'Our 90-engineer fintech platform moved to OpenTelemetry last quarter and TraceGrid custom metric overages hit $18k/month. We need predictable span sampling and clean RBAC before renewal next month.',
      matchedKeywords: ['opentelemetry', 'observability bill'],
      competitorMentions: ['TraceGrid'],
      engagementScore: 94,
      publishedAt: daysAgo(now, 1, 3),
      ingestedAt: daysAgo(now, 1, 2),
    },
    {
      id: 'sig_cp_02',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_github',
      jobId: 'job_cp_02',
      source: 'github_issues',
      externalId: 'gh-cp-002',
      url: 'https://github.com/open-telemetry/opentelemetry-collector/issues/94102',
      author: 'mchen-sre',
      community: 'open-telemetry/opentelemetry-collector',
      title: 'High-cardinality span drop when exporting to LogVault collector pipeline',
      body: 'Every deploy triggers bursts of 120k spans/sec and LogVault drops 30% of checkout traces while still billing raw bytes. Looking for an OTel-native backend that supports tail sampling without custom proxy clusters.',
      matchedKeywords: ['otel collector', 'high cardinality', 'span drop'],
      competitorMentions: ['LogVault'],
      engagementScore: 88,
      publishedAt: daysAgo(now, 2, 5),
      ingestedAt: daysAgo(now, 2, 4),
    },
    {
      id: 'sig_cp_03',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_hn',
      jobId: null,
      source: 'hacker_news',
      externalId: 'hn-cp-003',
      url: 'https://news.ycombinator.com/item?id=42910003',
      author: 'vpoeng_northstar',
      community: 'Hacker News',
      title: 'Ask HN: Best AlertStack replacement for multi-region incident deduplication?',
      body: 'AlertStack paged our on-call engineers 47 times during a single upstream DNS blip. We want correlated trace-to-alert routing with deterministic escalation rules and SOC2 audit logs.',
      matchedKeywords: ['incident paging'],
      competitorMentions: ['AlertStack'],
      engagementScore: 91,
      publishedAt: daysAgo(now, 3, 2),
      ingestedAt: daysAgo(now, 3, 1),
    },
    {
      id: 'sig_cp_04',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_ph',
      jobId: null,
      source: 'product_hunt',
      externalId: 'ph-cp-004',
      url: 'https://www.producthunt.com/posts/cloud-telemetry-stack-review',
      author: 'elena_cto_veridian',
      community: 'Product Hunt',
      title: 'Comparing developer monitoring stacks after outgrowing LogVault free tier',
      body: 'Our Series A SaaS team needs unified traces and structured logs in under an afternoon. LogVault and AlertStack together are costing more than our AWS compute footprint.',
      matchedKeywords: ['telemetry', 'developer monitoring'],
      competitorMentions: ['LogVault', 'AlertStack'],
      engagementScore: 79,
      publishedAt: daysAgo(now, 5, 6),
      ingestedAt: daysAgo(now, 5, 5),
    },
    {
      id: 'sig_cp_05',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_web',
      jobId: 'job_cp_03',
      source: 'web_community',
      externalId: 'web-cp-005',
      url: 'https://community.cncf.io/forums/topic/tracegrid-slo-burn-rate-migration',
      author: 'rajiv_infra_architect',
      community: 'CNCF Platform Forum',
      title: 'Migrating 40 microservices off TraceGrid to cut observability spend by 50%',
      body: 'Finance capped our annual observability renewal. We are shortlisting two vendors this week that natively ingest OTLP traces, enforce per-team retention budgets, and provide SLO burn-rate alerts.',
      matchedKeywords: ['platform observability', 'slo burn rate'],
      competitorMentions: ['TraceGrid'],
      engagementScore: 86,
      publishedAt: daysAgo(now, 6, 4),
      ingestedAt: daysAgo(now, 6, 3),
    },

    // --- 7 Untriaged Signals (explicitly >= 1 per ALL 5 core sources!) ---
    {
      id: 'sig_cp_06',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_reddit',
      jobId: 'job_cp_01',
      source: 'reddit',
      externalId: 'reddit-cp-006',
      url: 'https://www.reddit.com/r/sre/comments/cp006/alertstack_noise_oncall/',
      author: 'u/sre_director_fintech',
      community: 'r/sre',
      title: 'AlertStack alert fatigue is burning out our EU/US rotation — vendor shortlist?',
      body: 'We have 140 engineers across three clusters and AlertStack lacks service-dependency suppression. Planning a Q1 proof-of-concept with budget approved for a unified tracing and paging platform.',
      matchedKeywords: ['alert fatigue'],
      competitorMentions: ['AlertStack'],
      engagementScore: 83,
      publishedAt: daysAgo(now, 0, 5),
      ingestedAt: daysAgo(now, 0, 4),
    },
    {
      id: 'sig_cp_07',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_reddit',
      jobId: 'job_cp_01',
      source: 'reddit',
      externalId: 'reddit-cp-007',
      url: 'https://www.reddit.com/r/kubernetes/comments/cp007/logvault_retention_cost/',
      author: 'u/cluster_ops_maya',
      community: 'r/kubernetes',
      title: 'LogVault 30-day hot retention surcharge forced us to drop debug logs in staging',
      body: 'Whenever a regression slips into staging we are flying blind because LogVault overage fees forced aggressive sampling. Any OpenTelemetry stack with flat per-GB ingestion?',
      matchedKeywords: ['log ingestion', 'opentelemetry'],
      competitorMentions: ['LogVault'],
      engagementScore: 76,
      publishedAt: daysAgo(now, 4, 3),
      ingestedAt: daysAgo(now, 4, 2),
    },
    {
      id: 'sig_cp_08',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_github',
      jobId: 'job_cp_02',
      source: 'github_issues',
      externalId: 'gh-cp-008',
      url: 'https://github.com/open-telemetry/opentelemetry-js/issues/78211',
      author: 'dpatel-cloud',
      community: 'open-telemetry/opentelemetry-js',
      title: 'Node 22 OTLP gRPC exporter latency spikes when streaming to TraceGrid',
      body: 'We are evaluating alternatives to TraceGrid because their OTLP collector ingest adds 400ms tail overhead on our GraphQL gateway pods during peak traffic.',
      matchedKeywords: ['otel collector', 'trace sampling'],
      competitorMentions: ['TraceGrid'],
      engagementScore: 81,
      publishedAt: daysAgo(now, 2, 1),
      ingestedAt: daysAgo(now, 2, 0),
    },
    {
      id: 'sig_cp_09',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_github',
      jobId: 'job_cp_02',
      source: 'github_issues',
      externalId: 'gh-cp-009',
      url: 'https://github.com/prometheus/alertmanager/issues/55190',
      author: 'hannah-ops',
      community: 'prometheus/alertmanager',
      title: 'Need multi-tenant RBAC and audit trails beyond self-hosted Alertmanager + AlertStack',
      body: 'Enterprise customers are asking for workspace-level isolation and read-only audit exports. Maintaining AlertStack webhooks alongside Prometheus is slowing our infra team down.',
      matchedKeywords: ['trace sampling'],
      competitorMentions: ['AlertStack'],
      engagementScore: 72,
      publishedAt: daysAgo(now, 8, 2),
      ingestedAt: daysAgo(now, 8, 1),
    },
    {
      id: 'sig_cp_10',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_hn',
      jobId: null,
      source: 'hacker_news',
      externalId: 'hn-cp-010',
      url: 'https://news.ycombinator.com/item?id=42910010',
      author: 'infra_cto_cobalt',
      community: 'Hacker News',
      title: 'Show HN follow-up: Why we are replacing TraceGrid before our annual contract auto-renews',
      body: 'TraceGrid quoted a 42% seat + ingest uplift for 2027. We have 30 days to benchmark OTel-compatible platforms that give engineering leads hard monthly spend caps.',
      matchedKeywords: ['observability pricing', 'distributed tracing'],
      competitorMentions: ['TraceGrid'],
      engagementScore: 95,
      publishedAt: daysAgo(now, 1, 9),
      ingestedAt: daysAgo(now, 1, 8),
    },
    {
      id: 'sig_cp_11',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_ph',
      jobId: null,
      source: 'product_hunt',
      externalId: 'ph-cp-011',
      url: 'https://www.producthunt.com/discussions/incident-response-devtools-2026',
      author: 'marcus_eng_vp',
      community: 'Product Hunt',
      title: 'Recommendations for unified trace debugging + incident response for a 60-person SaaS team?',
      body: 'Currently stitching together LogVault for logs and AlertStack for paging. Looking for a single modern observability workbench with predictable pricing and clean Terraform providers.',
      matchedKeywords: ['incident response', 'telemetry'],
      competitorMentions: ['LogVault', 'AlertStack'],
      engagementScore: 77,
      publishedAt: daysAgo(now, 9, 4),
      ingestedAt: daysAgo(now, 9, 3),
    },
    {
      id: 'sig_cp_12',
      tenantId: DEFAULT_TENANT_ID,
      monitorId: 'mon_cp_web',
      jobId: 'job_cp_03',
      source: 'web_community',
      externalId: 'web-cp-012',
      url: 'https://platformengineering.org/community/threads/logvault-vs-otel-native',
      author: 'claire_staff_sre',
      community: 'Platform Engineering Forum',
      title: 'Evaluating OTel-native log retention platforms after LogVault indexing latency degraded',
      body: 'During our Black Friday load test LogVault query latency exceeded 25 seconds across 18 microservices. Our CTO approved a fast-track evaluation for a low-latency replacement.',
      matchedKeywords: ['platform observability', 'log retention'],
      competitorMentions: ['LogVault'],
      engagementScore: 89,
      publishedAt: daysAgo(now, 11, 2),
      ingestedAt: daysAgo(now, 11, 1),
    },
  ];
  signals.push(...cpSignals);

  // CloudPulse 5 AI Triages (2 credits each -> 10 credits committed)
  const triageCost = getAiActionCreditCost('ai_triage');
  const cpTriageSpecs: Array<{
    triageId: string;
    reservationId: string;
    resLedgerId: string;
    comLedgerId: string;
    signalId: string;
    intentScore: number;
    buyingStage: AiTriageRecord['buyingStage'];
    priority: AiTriageRecord['priority'];
    confidence: number;
    painPoints: string[];
    recommendedAngle: string;
    draftReply: string;
    approved: boolean;
  }> = [
    {
      triageId: 'tri_cp_01',
      reservationId: 'res_cp_tri1',
      resLedgerId: 'led_cp_res_tri1',
      comLedgerId: 'led_cp_com_tri1',
      signalId: 'sig_cp_01',
      intentScore: 93,
      buyingStage: 'decision',
      priority: 'urgent',
      confidence: 0.94,
      painPoints: [
        'TraceGrid custom metric overages tripled monthly spend to $18k',
        'Needs predictable OpenTelemetry span sampling before next-month renewal',
        'Requires workspace-grade RBAC for a 90-engineer fintech platform',
      ],
      recommendedAngle:
        'Lead with deterministic per-month spend caps, native OTLP tail sampling, and a 48-hour parallel cost benchmark against TraceGrid.',
      draftReply:
        'We saw similar OTel cardinality spikes push TraceGrid bills 3x on fintech clusters. If helpful, we can share a side-by-side OTLP tail-sampling config and hard monthly budget cap breakdown so your team can benchmark ingestion costs before renewal.',
      approved: true,
    },
    {
      triageId: 'tri_cp_02',
      reservationId: 'res_cp_tri2',
      resLedgerId: 'led_cp_res_tri2',
      comLedgerId: 'led_cp_com_tri2',
      signalId: 'sig_cp_02',
      intentScore: 87,
      buyingStage: 'evaluation',
      priority: 'high',
      confidence: 0.9,
      painPoints: [
        '30% checkout trace loss during 120k spans/sec deploy bursts',
        'LogVault bills raw bytes even when spans are dropped',
        'Wants native tail sampling without operating custom proxy clusters',
      ],
      recommendedAngle:
        'Highlight burst-tolerant OTLP ingestion and built-in error-preserving tail sampling that protects checkout spans.',
      draftReply:
        'Dropping 30% of checkout traces during deploy bursts makes post-release triage painful. Happy to share how our managed OTLP collector preserves 100% of error and high-latency spans during traffic spikes without standing up extra sampling proxies.',
      approved: true,
    },
    {
      triageId: 'tri_cp_03',
      reservationId: 'res_cp_tri3',
      resLedgerId: 'led_cp_res_tri3',
      comLedgerId: 'led_cp_com_tri3',
      signalId: 'sig_cp_03',
      intentScore: 89,
      buyingStage: 'evaluation',
      priority: 'high',
      confidence: 0.91,
      painPoints: [
        '47 duplicate AlertStack pages during a single upstream DNS blip',
        'Needs correlated trace-to-alert deduplication across regions',
        'Requires deterministic escalation policies and SOC2 audit logs',
      ],
      recommendedAngle:
        'Position trace-correlated incident grouping that collapses cascading DNS failures into one actionable page with full audit history.',
      draftReply:
        'Forty-seven pages from one DNS incident is classic symptom-level alerting. If you are evaluating alternatives to AlertStack, we can walk through how trace-topology grouping collapses downstream noise into a single root-cause alert with exportable audit logs.',
      approved: false,
    },
    {
      triageId: 'tri_cp_04',
      reservationId: 'res_cp_tri4',
      resLedgerId: 'led_cp_res_tri4',
      comLedgerId: 'led_cp_com_tri4',
      signalId: 'sig_cp_04',
      intentScore: 74,
      buyingStage: 'consideration',
      priority: 'medium',
      confidence: 0.84,
      painPoints: [
        'Combined LogVault and AlertStack bills exceed AWS compute spend',
        'Needs unified traces and structured logs deployable in one afternoon',
      ],
      recommendedAngle:
        'Offer a consolidated Series A telemetry starter architecture replacing two overlapping tools with one predictable invoice.',
      draftReply:
        'Paying more for LogVault plus AlertStack than core AWS compute is a common inflection point at Series A. Happy to share a lightweight OTLP quickstart that consolidates structured logs, traces, and alerting under one flat tier.',
      approved: false,
    },
    {
      triageId: 'tri_cp_05',
      reservationId: 'res_cp_tri5',
      resLedgerId: 'led_cp_res_tri5',
      comLedgerId: 'led_cp_com_tri5',
      signalId: 'sig_cp_05',
      intentScore: 91,
      buyingStage: 'decision',
      priority: 'urgent',
      confidence: 0.92,
      painPoints: [
        'Finance mandated a 50% observability cost reduction across 40 microservices',
        'Active vendor shortlist happening this week',
        'Requires per-team retention budgets and SLO burn-rate alerts',
      ],
      recommendedAngle:
        'Provide a concrete migration checklist for 40 OTLP microservices with hard per-team retention ceilings and native burn-rate alerting.',
      draftReply:
        'Cutting TraceGrid spend in half across 40 microservices usually comes down to per-service retention caps and native OTLP routing. If your shortlist is still open this week, we can share a migration calculator and SLO burn-rate template.',
      approved: true,
    },
  ];

  for (const spec of cpTriageSpecs) {
    const resAt = cpLedger.reserve(
      spec.resLedgerId,
      spec.reservationId,
      'ai_triage',
      triageCost,
      `Reserved credits for AI triage on ${spec.signalId}`,
    );
    const comAt = cpLedger.commit(
      spec.comLedgerId,
      spec.reservationId,
      'ai_triage',
      triageCost,
      `Committed credits for completed AI triage on ${spec.signalId}`,
    );
    creditReservations.push({
      id: spec.reservationId,
      tenantId: DEFAULT_TENANT_ID,
      actionType: 'ai_triage',
      amount: triageCost,
      status: 'committed',
      monthlyPeriod,
      referenceType: 'ai_triage',
      referenceId: `treq_seed_${spec.signalId}`,
      targetSignalId: spec.signalId,
      expiresAt: new Date(resAt.getTime() + 60_000),
      createdAt: resAt,
      settledAt: comAt,
    });
    aiTriages.push({
      id: spec.triageId,
      tenantId: DEFAULT_TENANT_ID,
      signalId: spec.signalId,
      intentScore: spec.intentScore,
      buyingStage: spec.buyingStage,
      priority: spec.priority,
      confidence: spec.confidence,
      painPoints: spec.painPoints,
      recommendedAngle: spec.recommendedAngle,
      humanReviewDraftReply: spec.draftReply,
      editedDraftReply: spec.approved ? spec.draftReply : null,
      modelMode: 'zero_key',
      modelId: 'signalflow-zero-key-v1',
      creditCost: triageCost,
      reservationId: spec.reservationId,
      humanApprovedAt: spec.approved ? comAt : null,
      humanApprovedByRole: spec.approved ? 'Owner' : null,
      replyCopiedAt: spec.approved ? comAt : null,
      createdAt: comAt,
      updatedAt: comAt,
    });
  }

  // CloudPulse 5 CRM Leads covering all 5 stages (New, Qualified, Contacted, Booked, Archived)
  crmLeads.push(
    {
      id: 'lead_cp_01',
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_04',
      triageId: 'tri_cp_04',
      companyOrHandle: 'Veridian Cloud (elena_cto_veridian)',
      title: 'Series A telemetry stack consolidation off LogVault + AlertStack',
      source: 'product_hunt',
      stage: 'New',
      estimatedValueUsd: 24000,
      notes: 'CTO evaluating consolidated OTLP trace + log stack for Series A engineering org.',
      nextAction: 'Review draft reply and share Series A benchmark sheet',
      approvedReplySnapshot: null,
      replyApprovedAt: null,
      replyCopiedAt: null,
      createdAt: daysAgo(now, 4),
      updatedAt: daysAgo(now, 4),
    },
    {
      id: 'lead_cp_02',
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_03',
      triageId: 'tri_cp_03',
      companyOrHandle: 'Northstar Payments (vpoeng_northstar)',
      title: 'AlertStack replacement with trace-correlated incident deduplication',
      source: 'hacker_news',
      stage: 'Qualified',
      estimatedValueUsd: 48000,
      notes: 'High urgency following 47-page DNS storm. Requires SOC2 exportable audit logs.',
      nextAction: 'Prepare multi-region alert correlation demo environment',
      approvedReplySnapshot: null,
      replyApprovedAt: null,
      replyCopiedAt: null,
      createdAt: daysAgo(now, 3),
      updatedAt: daysAgo(now, 2),
    },
    {
      id: 'lead_cp_03',
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_02',
      triageId: 'tri_cp_02',
      companyOrHandle: 'CartPulse Commerce (mchen-sre)',
      title: 'OTel tail-sampling migration off LogVault collector pipeline',
      source: 'github_issues',
      stage: 'Contacted',
      estimatedValueUsd: 36000,
      notes: 'Human-approved reply sent manually on GitHub discussion; SRE lead requested collector sizing guide.',
      nextAction: 'Send 120k spans/sec tail-sampling architecture brief',
      approvedReplySnapshot: cpTriageSpecs[1]!.draftReply,
      replyApprovedAt: daysAgo(now, 2),
      replyCopiedAt: daysAgo(now, 2),
      createdAt: daysAgo(now, 2),
      updatedAt: daysAgo(now, 1),
    },
    {
      id: 'lead_cp_04',
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_01',
      triageId: 'tri_cp_01',
      companyOrHandle: 'FinLedger Core (u/k8s_platform_lead)',
      title: 'TraceGrid 90-engineer OTel renewal displacement',
      source: 'reddit',
      stage: 'Booked',
      estimatedValueUsd: 72000,
      notes: 'Technical discovery call booked with VP Platform & FinOps lead for next Tuesday.',
      nextAction: 'Run 48-hour OTLP cost parity simulation prior to discovery call',
      approvedReplySnapshot: cpTriageSpecs[0]!.draftReply,
      replyApprovedAt: daysAgo(now, 1),
      replyCopiedAt: daysAgo(now, 1),
      createdAt: daysAgo(now, 1),
      updatedAt: hoursAgo(now, 6),
    },
    {
      id: 'lead_cp_05',
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_05',
      triageId: 'tri_cp_05',
      companyOrHandle: 'Helios Freight Systems (rajiv_infra_architect)',
      title: '40-microservice TraceGrid migration (deferred to Q3 budget cycle)',
      source: 'web_community',
      stage: 'Archived',
      estimatedValueUsd: 54000,
      notes: 'Procurement paused vendor switches until Q3; archived with reminder to revisit.',
      nextAction: null,
      approvedReplySnapshot: cpTriageSpecs[4]!.draftReply,
      replyApprovedAt: daysAgo(now, 5),
      replyCopiedAt: daysAgo(now, 5),
      createdAt: daysAgo(now, 6),
      updatedAt: daysAgo(now, 3),
    },
  );

  crmAuditLogs.push(
    {
      id: 'aud_cp_01',
      tenantId: DEFAULT_TENANT_ID,
      actorRole: 'Owner',
      entityType: 'lead',
      entityId: 'lead_cp_04',
      action: 'lead_promoted',
      fromState: null,
      toState: 'Qualified',
      metadata: { signalId: 'sig_cp_01' },
      createdAt: daysAgo(now, 1, 1),
    },
    {
      id: 'aud_cp_02',
      tenantId: DEFAULT_TENANT_ID,
      actorRole: 'Owner',
      entityType: 'triage',
      entityId: 'tri_cp_01',
      action: 'reply_approved',
      fromState: 'unapproved',
      toState: 'approved_manual_copy',
      metadata: { signalId: 'sig_cp_01', deliveryChannel: 'manual_copy' },
      createdAt: daysAgo(now, 1),
    },
    {
      id: 'aud_cp_03',
      tenantId: DEFAULT_TENANT_ID,
      actorRole: 'Analyst',
      entityType: 'lead',
      entityId: 'lead_cp_04',
      action: 'stage_changed',
      fromState: 'Qualified',
      toState: 'Booked',
      metadata: { estimatedValueUsd: 72000 },
      createdAt: hoursAgo(now, 6),
    },
  );

  // =========================================================================
  // MetricForge Analytics Ledger Builder (15 events -> final available=120, reserved=0)
  // =========================================================================
  const mfLedger = createLedgerBuilder(METRICFORGE_TENANT_ID, monthlyPeriod, now, 15);
  mfLedger.grant('led_mf_grant_01', 131, 'Initial workspace credit allocation');

  // MetricForge Job 1: completed (reddit, cost 3)
  const mfJob1Cost = getSourceCreditCost('reddit');
  const mfResJob1At = mfLedger.reserve(
    'led_mf_res_job1',
    'res_mf_job1',
    'reddit',
    mfJob1Cost,
    'Reserved credits for MetricForge Reddit monitor run',
  );
  const mfComJob1At = mfLedger.commit(
    'led_mf_com_job1',
    'res_mf_job1',
    'reddit',
    mfJob1Cost,
    'Committed credits for completed MetricForge Reddit monitor run',
  );
  creditReservations.push({
    id: 'res_mf_job1',
    tenantId: METRICFORGE_TENANT_ID,
    actionType: 'reddit',
    amount: mfJob1Cost,
    status: 'committed',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_mf_01',
    targetSignalId: null,
    expiresAt: null,
    createdAt: mfResJob1At,
    settledAt: mfComJob1At,
  });

  // MetricForge Job 2: completed (hacker_news, cost 2)
  const mfJob2Cost = getSourceCreditCost('hacker_news');
  const mfResJob2At = mfLedger.reserve(
    'led_mf_res_job2',
    'res_mf_job2',
    'hacker_news',
    mfJob2Cost,
    'Reserved credits for MetricForge Hacker News monitor run',
  );
  const mfComJob2At = mfLedger.commit(
    'led_mf_com_job2',
    'res_mf_job2',
    'hacker_news',
    mfJob2Cost,
    'Committed credits for completed MetricForge Hacker News monitor run',
  );
  creditReservations.push({
    id: 'res_mf_job2',
    tenantId: METRICFORGE_TENANT_ID,
    actionType: 'hacker_news',
    amount: mfJob2Cost,
    status: 'committed',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_mf_02',
    targetSignalId: null,
    expiresAt: null,
    createdAt: mfResJob2At,
    settledAt: mfComJob2At,
  });

  // MetricForge Job 3: failed (github_issues, cost 2, refunded)
  const mfJob3Cost = getSourceCreditCost('github_issues');
  const mfResJob3At = mfLedger.reserve(
    'led_mf_res_job3',
    'res_mf_job3',
    'github_issues',
    mfJob3Cost,
    'Reserved credits for MetricForge GitHub Issues monitor run',
  );
  const mfRefJob3At = mfLedger.refund(
    'led_mf_ref_job3',
    'res_mf_job3',
    'github_issues',
    mfJob3Cost,
    'Refunded credits after MetricForge GitHub connector failure',
  );
  creditReservations.push({
    id: 'res_mf_job3',
    tenantId: METRICFORGE_TENANT_ID,
    actionType: 'github_issues',
    amount: mfJob3Cost,
    status: 'refunded',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_mf_03',
    targetSignalId: null,
    expiresAt: null,
    createdAt: mfResJob3At,
    settledAt: mfRefJob3At,
  });

  // MetricForge Job 4: dead_letter (product_hunt, cost 3, refunded)
  const mfJob4Cost = getSourceCreditCost('product_hunt');
  const mfResJob4At = mfLedger.reserve(
    'led_mf_res_job4',
    'res_mf_job4',
    'product_hunt',
    mfJob4Cost,
    'Reserved credits for MetricForge Product Hunt monitor run',
  );
  const mfRefJob4At = mfLedger.refund(
    'led_mf_ref_job4',
    'res_mf_job4',
    'product_hunt',
    mfJob4Cost,
    'Refunded credits after MetricForge Product Hunt monitor dead-lettered',
  );
  creditReservations.push({
    id: 'res_mf_job4',
    tenantId: METRICFORGE_TENANT_ID,
    actionType: 'product_hunt',
    amount: mfJob4Cost,
    status: 'refunded',
    monthlyPeriod,
    referenceType: 'job',
    referenceId: 'job_mf_04',
    targetSignalId: null,
    expiresAt: null,
    createdAt: mfResJob4At,
    settledAt: mfRefJob4At,
  });

  jobQueue.push(
    {
      id: 'job_mf_01',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_reddit',
      jobType: 'monitor_run',
      status: 'completed',
      priority: 10,
      payload: { monitorId: 'mon_mf_reddit', source: 'reddit' },
      idempotencyKey: null,
      reservationId: 'res_mf_job1',
      retriedByJobId: null,
      creditCost: mfJob1Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: mfResJob1At,
      lockedAt: mfResJob1At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: null,
      resultSummary: { fetched: 3, inserted: 3, deduplicated: 0 },
      startedAt: mfResJob1At,
      completedAt: mfComJob1At,
      createdAt: mfResJob1At,
      updatedAt: mfComJob1At,
    },
    {
      id: 'job_mf_02',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_hn',
      jobType: 'monitor_run',
      status: 'completed',
      priority: 10,
      payload: { monitorId: 'mon_mf_hn', source: 'hacker_news' },
      idempotencyKey: null,
      reservationId: 'res_mf_job2',
      retriedByJobId: null,
      creditCost: mfJob2Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: mfResJob2At,
      lockedAt: mfResJob2At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: null,
      resultSummary: { fetched: 3, inserted: 3, deduplicated: 0 },
      startedAt: mfResJob2At,
      completedAt: mfComJob2At,
      createdAt: mfResJob2At,
      updatedAt: mfComJob2At,
    },
    {
      id: 'job_mf_03',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_github',
      jobType: 'monitor_run',
      status: 'failed',
      priority: 5,
      payload: { monitorId: 'mon_mf_github', source: 'github_issues' },
      idempotencyKey: null,
      reservationId: 'res_mf_job3',
      retriedByJobId: null,
      creditCost: mfJob3Cost,
      attempts: 1,
      maxAttempts: 3,
      runAt: mfResJob3At,
      lockedAt: mfResJob3At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-1',
      lastError: 'Upstream repository search returned HTTP 422 validation error.',
      resultSummary: null,
      startedAt: mfResJob3At,
      completedAt: mfRefJob3At,
      createdAt: mfResJob3At,
      updatedAt: mfRefJob3At,
    },
    {
      id: 'job_mf_04',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_ph',
      jobType: 'monitor_run',
      status: 'dead_letter',
      priority: 5,
      payload: { monitorId: 'mon_mf_ph', source: 'product_hunt' },
      idempotencyKey: null,
      reservationId: 'res_mf_job4',
      retriedByJobId: null,
      creditCost: mfJob4Cost,
      attempts: 3,
      maxAttempts: 3,
      runAt: mfResJob4At,
      lockedAt: mfResJob4At,
      leaseExpiresAt: null,
      workerId: 'seed-worker-2',
      lastError: 'Rate-limited by upstream feed across 3 attempts; credits refunded.',
      resultSummary: null,
      startedAt: mfResJob4At,
      completedAt: mfRefJob4At,
      createdAt: mfResJob4At,
      updatedAt: mfRefJob4At,
    },
  );

  // MetricForge 9 Signals (zero CloudPulse references)
  const mfSignals: SignalRecord[] = [
    {
      id: 'sig_mf_01',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_reddit',
      jobId: 'job_mf_01',
      source: 'reddit',
      externalId: 'reddit-mf-001',
      url: 'https://www.reddit.com/r/ProductManagement/comments/mf001/chartvortex_mtu_pricing/',
      author: 'u/growth_pm_clara',
      community: 'r/ProductManagement',
      title: 'ChartVortex MTU overages doubled our renewal quote — looking for warehouse-native analytics',
      body: 'All of our activation events already live in Snowflake. Paying ChartVortex twice to re-ingest identical event streams no longer makes sense for our B2B SaaS growth team.',
      matchedKeywords: ['product analytics', 'warehouse native'],
      competitorMentions: ['ChartVortex'],
      engagementScore: 92,
      publishedAt: daysAgo(now, 1, 2),
      ingestedAt: daysAgo(now, 1, 1),
    },
    {
      id: 'sig_mf_02',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_hn',
      jobId: 'job_mf_02',
      source: 'hacker_news',
      externalId: 'hn-mf-002',
      url: 'https://news.ycombinator.com/item?id=42920002',
      author: 'data_lead_kestrel',
      community: 'Hacker News',
      title: 'Ask HN: Replacing HeapPulse autocapture with clean SQL funnel models',
      body: 'HeapPulse DOM autocapture breaks every frontend release and PMs cannot trust retention numbers. Evaluating warehouse-native tools that let analysts govern canonical event definitions.',
      matchedKeywords: ['self-serve analytics', 'sql funnels'],
      competitorMentions: ['HeapPulse'],
      engagementScore: 87,
      publishedAt: daysAgo(now, 2, 4),
      ingestedAt: daysAgo(now, 2, 3),
    },
    {
      id: 'sig_mf_03',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_ph',
      jobId: null,
      source: 'product_hunt',
      externalId: 'ph-mf-003',
      url: 'https://www.producthunt.com/posts/funneliq-alternatives-thread',
      author: 'samir_head_of_growth',
      community: 'Product Hunt',
      title: 'Looking for a FunnelIQ alternative with cohort retention and account-level rollups',
      body: 'FunnelIQ handles basic pageviews well, but our PLG sales team needs organization-level PQL scoring and retention heatmaps straight from BigQuery.',
      matchedKeywords: ['activation metrics', 'cohort dashboards'],
      competitorMentions: ['FunnelIQ'],
      engagementScore: 84,
      publishedAt: daysAgo(now, 3, 5),
      ingestedAt: daysAgo(now, 3, 4),
    },
    {
      id: 'sig_mf_04',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_reddit',
      jobId: 'job_mf_01',
      source: 'reddit',
      externalId: 'reddit-mf-004',
      url: 'https://www.reddit.com/r/analytics/comments/mf004/heappulse_vs_warehouse/',
      author: 'u/bi_architect_nina',
      community: 'r/analytics',
      title: 'Migrating cohort retention reporting off HeapPulse to eliminate data drift',
      body: 'Finance and Product report different 30-day retention rates because HeapPulse numbers diverge from our dbt warehouse models by 8%.',
      matchedKeywords: ['retention cohort', 'warehouse native'],
      competitorMentions: ['HeapPulse'],
      engagementScore: 78,
      publishedAt: daysAgo(now, 4, 2),
      ingestedAt: daysAgo(now, 4, 1),
    },
    {
      id: 'sig_mf_05',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_github',
      jobId: null,
      source: 'github_issues',
      externalId: 'gh-mf-005',
      url: 'https://github.com/analytics-schemas/event-contracts/issues/4105',
      author: 'devon-dataeng',
      community: 'analytics-schemas/event-contracts',
      title: 'Snowflake reverse-ETL sync stalls when exporting ChartVortex user traits',
      body: 'Our growth engineering squad wants a zero-copy Snowflake analytics layer instead of maintaining brittle ChartVortex export jobs.',
      matchedKeywords: ['event schema', 'snowflake sync'],
      competitorMentions: ['ChartVortex'],
      engagementScore: 81,
      publishedAt: daysAgo(now, 5, 3),
      ingestedAt: daysAgo(now, 5, 2),
    },
    {
      id: 'sig_mf_06',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_hn',
      jobId: 'job_mf_02',
      source: 'hacker_news',
      externalId: 'hn-mf-006',
      url: 'https://news.ycombinator.com/item?id=42920006',
      author: 'founder_b2b_loom',
      community: 'Hacker News',
      title: 'Why MTU pricing in ChartVortex punishes freemium B2B products',
      body: 'Our free tier grew 4x and ChartVortex immediately bumped us into an enterprise MTU bracket. Seeking SQL-backed product analytics priced on query compute.',
      matchedKeywords: ['mtu pricing', 'self-serve analytics'],
      competitorMentions: ['ChartVortex'],
      engagementScore: 90,
      publishedAt: daysAgo(now, 6, 1),
      ingestedAt: daysAgo(now, 6, 0),
    },
    {
      id: 'sig_mf_07',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_reddit',
      jobId: 'job_mf_01',
      source: 'reddit',
      externalId: 'reddit-mf-007',
      url: 'https://www.reddit.com/r/SaaS/comments/mf007/funneliq_onboarding_dropoff/',
      author: 'u/plg_ops_jordan',
      community: 'r/SaaS',
      title: 'FunnelIQ cannot stitch anonymous docs traffic to signed-up workspace accounts',
      body: 'We need reliable session stitching across marketing site, interactive sandbox, and multi-user workspace onboarding funnels.',
      matchedKeywords: ['funnel dropoff', 'product analytics'],
      competitorMentions: ['FunnelIQ'],
      engagementScore: 73,
      publishedAt: daysAgo(now, 8, 4),
      ingestedAt: daysAgo(now, 8, 3),
    },
    {
      id: 'sig_mf_08',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_github',
      jobId: null,
      source: 'github_issues',
      externalId: 'gh-mf-008',
      url: 'https://github.com/analytics-schemas/event-contracts/issues/4188',
      author: 'sofia-analytics',
      community: 'analytics-schemas/event-contracts',
      title: 'Cross-device session stitching gaps in HeapPulse mobile web SDK',
      body: 'Looking for an analytics tool with deterministic identity graphs built directly on top of our warehouse user tables.',
      matchedKeywords: ['session stitching', 'event schema'],
      competitorMentions: ['HeapPulse'],
      engagementScore: 75,
      publishedAt: daysAgo(now, 10, 2),
      ingestedAt: daysAgo(now, 10, 1),
    },
    {
      id: 'sig_mf_09',
      tenantId: METRICFORGE_TENANT_ID,
      monitorId: 'mon_mf_ph',
      jobId: null,
      source: 'product_hunt',
      externalId: 'ph-mf-009',
      url: 'https://www.producthunt.com/discussions/ab-testing-warehouse-metrics',
      author: 'tomas_vp_product',
      community: 'Product Hunt',
      title: 'Best experimentation & cohort dashboard layer for BigQuery teams?',
      body: 'Replacing FunnelIQ and ad-hoc spreadsheets before our Q2 launch. Need clean A/B significance checks and executive retention views.',
      matchedKeywords: ['ab testing', 'cohort dashboards'],
      competitorMentions: ['FunnelIQ'],
      engagementScore: 80,
      publishedAt: daysAgo(now, 12, 3),
      ingestedAt: daysAgo(now, 12, 2),
    },
  ];
  signals.push(...mfSignals);

  // MetricForge 3 AI Triages (2 credits each -> 6 credits committed)
  const mfTriageSpecs: Array<{
    triageId: string;
    reservationId: string;
    resLedgerId: string;
    comLedgerId: string;
    signalId: string;
    intentScore: number;
    buyingStage: AiTriageRecord['buyingStage'];
    priority: AiTriageRecord['priority'];
    confidence: number;
    painPoints: string[];
    recommendedAngle: string;
    draftReply: string;
    approved: boolean;
  }> = [
    {
      triageId: 'tri_mf_01',
      reservationId: 'res_mf_tri1',
      resLedgerId: 'led_mf_res_tri1',
      comLedgerId: 'led_mf_com_tri1',
      signalId: 'sig_mf_01',
      intentScore: 91,
      buyingStage: 'decision',
      priority: 'urgent',
      confidence: 0.93,
      painPoints: [
        'ChartVortex MTU overages doubled annual renewal cost',
        'Duplicate event ingestion when Snowflake already stores canonical events',
      ],
      recommendedAngle:
        'Emphasize zero-copy Snowflake querying that eliminates duplicate MTU billing while preserving self-serve PM funnels.',
      draftReply:
        'Paying twice for events already modeled in Snowflake is the main reason teams move off ChartVortex. Happy to share how zero-copy warehouse funnels keep PM self-serve workflows intact without MTU overage tiers.',
      approved: true,
    },
    {
      triageId: 'tri_mf_02',
      reservationId: 'res_mf_tri2',
      resLedgerId: 'led_mf_res_tri2',
      comLedgerId: 'led_mf_com_tri2',
      signalId: 'sig_mf_02',
      intentScore: 86,
      buyingStage: 'evaluation',
      priority: 'high',
      confidence: 0.89,
      painPoints: [
        'HeapPulse autocapture breaks on frontend deploys',
        'PMs lack trust in retention charts due to ungoverned definitions',
      ],
      recommendedAngle:
        'Lead with governed SQL metric definitions backed by git-reviewed warehouse tables.',
      draftReply:
        'Fragile DOM autocapture erodes stakeholder trust fast. If you are evaluating SQL-backed funnel models, we can share a governed metric layer blueprint that keeps retention definitions synced with your dbt repo.',
      approved: false,
    },
    {
      triageId: 'tri_mf_03',
      reservationId: 'res_mf_tri3',
      resLedgerId: 'led_mf_res_tri3',
      comLedgerId: 'led_mf_com_tri3',
      signalId: 'sig_mf_03',
      intentScore: 82,
      buyingStage: 'evaluation',
      priority: 'high',
      confidence: 0.87,
      painPoints: [
        'FunnelIQ lacks organization-level PQL rollups',
        'Needs direct BigQuery retention heatmaps for PLG sales',
      ],
      recommendedAngle:
        'Highlight account-level cohort rollups and native BigQuery PQL exports.',
      draftReply:
        'Account-level rollups are essential once PLG motions scale beyond individual signups. Happy to share a BigQuery cohort template showing workspace-level activation and retention heatmaps.',
      approved: false,
    },
  ];

  for (const spec of mfTriageSpecs) {
    const resAt = mfLedger.reserve(
      spec.resLedgerId,
      spec.reservationId,
      'ai_triage',
      triageCost,
      `Reserved credits for MetricForge AI triage on ${spec.signalId}`,
    );
    const comAt = mfLedger.commit(
      spec.comLedgerId,
      spec.reservationId,
      'ai_triage',
      triageCost,
      `Committed credits for completed MetricForge AI triage on ${spec.signalId}`,
    );
    creditReservations.push({
      id: spec.reservationId,
      tenantId: METRICFORGE_TENANT_ID,
      actionType: 'ai_triage',
      amount: triageCost,
      status: 'committed',
      monthlyPeriod,
      referenceType: 'ai_triage',
      referenceId: `treq_seed_${spec.signalId}`,
      targetSignalId: spec.signalId,
      expiresAt: new Date(resAt.getTime() + 60_000),
      createdAt: resAt,
      settledAt: comAt,
    });
    aiTriages.push({
      id: spec.triageId,
      tenantId: METRICFORGE_TENANT_ID,
      signalId: spec.signalId,
      intentScore: spec.intentScore,
      buyingStage: spec.buyingStage,
      priority: spec.priority,
      confidence: spec.confidence,
      painPoints: spec.painPoints,
      recommendedAngle: spec.recommendedAngle,
      humanReviewDraftReply: spec.draftReply,
      editedDraftReply: spec.approved ? spec.draftReply : null,
      modelMode: 'zero_key',
      modelId: 'signalflow-zero-key-v1',
      creditCost: triageCost,
      reservationId: spec.reservationId,
      humanApprovedAt: spec.approved ? comAt : null,
      humanApprovedByRole: spec.approved ? 'Owner' : null,
      replyCopiedAt: spec.approved ? comAt : null,
      createdAt: comAt,
      updatedAt: comAt,
    });
  }

  // MetricForge 4 CRM Leads
  crmLeads.push(
    {
      id: 'lead_mf_01',
      tenantId: METRICFORGE_TENANT_ID,
      signalId: 'sig_mf_03',
      triageId: 'tri_mf_03',
      companyOrHandle: 'BeaconFlow SaaS (samir_head_of_growth)',
      title: 'FunnelIQ replacement with BigQuery account-level cohorts',
      source: 'product_hunt',
      stage: 'New',
      estimatedValueUsd: 28000,
      notes: 'Head of Growth evaluating BigQuery-native PQL cohort rollups.',
      nextAction: 'Review draft reply and confirm BigQuery dataset schema',
      approvedReplySnapshot: null,
      replyApprovedAt: null,
      replyCopiedAt: null,
      createdAt: daysAgo(now, 3),
      updatedAt: daysAgo(now, 3),
    },
    {
      id: 'lead_mf_02',
      tenantId: METRICFORGE_TENANT_ID,
      signalId: 'sig_mf_02',
      triageId: 'tri_mf_02',
      companyOrHandle: 'Kestrel Workspaces (data_lead_kestrel)',
      title: 'HeapPulse displacement with governed SQL funnel layer',
      source: 'hacker_news',
      stage: 'Qualified',
      estimatedValueUsd: 44000,
      notes: 'Data engineering lead wants dbt-governed metrics to end autocapture breakage.',
      nextAction: 'Share dbt semantic integration guide',
      approvedReplySnapshot: null,
      replyApprovedAt: null,
      replyCopiedAt: null,
      createdAt: daysAgo(now, 2),
      updatedAt: daysAgo(now, 2),
    },
    {
      id: 'lead_mf_03',
      tenantId: METRICFORGE_TENANT_ID,
      signalId: 'sig_mf_01',
      triageId: 'tri_mf_01',
      companyOrHandle: 'SummitPay Growth (u/growth_pm_clara)',
      title: 'ChartVortex MTU renewal displacement on Snowflake',
      source: 'reddit',
      stage: 'Contacted',
      estimatedValueUsd: 52000,
      notes: 'Approved reply copied and shared; PM requested Snowflake cost comparison.',
      nextAction: 'Schedule Snowflake zero-copy sandbox walkthrough',
      approvedReplySnapshot: mfTriageSpecs[0]!.draftReply,
      replyApprovedAt: daysAgo(now, 1),
      replyCopiedAt: daysAgo(now, 1),
      createdAt: daysAgo(now, 1),
      updatedAt: hoursAgo(now, 8),
    },
    {
      id: 'lead_mf_04',
      tenantId: METRICFORGE_TENANT_ID,
      signalId: null,
      triageId: null,
      companyOrHandle: 'HarborGrid Commerce',
      title: 'Inbound executive retention analytics pilot',
      source: 'manual',
      stage: 'Booked',
      estimatedValueUsd: 60000,
      notes: 'Outbound referral from Snowflake partner summit; pilot kickoff scheduled.',
      nextAction: 'Confirm pilot success metrics with VP Analytics',
      approvedReplySnapshot: null,
      replyApprovedAt: null,
      replyCopiedAt: null,
      createdAt: daysAgo(now, 5),
      updatedAt: daysAgo(now, 1),
    },
  );

  crmAuditLogs.push(
    {
      id: 'aud_mf_01',
      tenantId: METRICFORGE_TENANT_ID,
      actorRole: 'Owner',
      entityType: 'lead',
      entityId: 'lead_mf_03',
      action: 'lead_promoted',
      fromState: null,
      toState: 'Qualified',
      metadata: { signalId: 'sig_mf_01' },
      createdAt: daysAgo(now, 1, 1),
    },
    {
      id: 'aud_mf_02',
      tenantId: METRICFORGE_TENANT_ID,
      actorRole: 'Owner',
      entityType: 'lead',
      entityId: 'lead_mf_03',
      action: 'stage_changed',
      fromState: 'Qualified',
      toState: 'Contacted',
      metadata: { estimatedValueUsd: 52000 },
      createdAt: hoursAgo(now, 8),
    },
  );

  const cpState = cpLedger.getState();
  const mfState = mfLedger.getState();

  const creditAccounts: CreditAccountRecord[] = [
    {
      tenantId: DEFAULT_TENANT_ID,
      availableBalance: cpState.available,
      reservedBalance: cpState.reserved,
      monthlySpent: cpState.monthlySpent,
      monthlyPeriod,
      updatedAt: now,
    },
    {
      tenantId: METRICFORGE_TENANT_ID,
      availableBalance: mfState.available,
      reservedBalance: mfState.reserved,
      monthlySpent: mfState.monthlySpent,
      monthlyPeriod,
      updatedAt: now,
    },
  ];

  return {
    tenants,
    tenantSettings,
    creditAccounts,
    creditReservations,
    creditLedger: [...cpState.entries, ...mfState.entries],
    monitors,
    jobQueue,
    signals,
    aiTriages,
    crmLeads,
    crmAuditLogs,
  };
}
