import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { AnalyticsService } from '@/core/analytics/service';
import { CreditService } from '@/core/credits/service';
import { MonitorService } from '@/core/monitors/service';
import { FakeClock } from '@/core/shared/clock';
import {
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '@/core/shared/errors';
import { createId } from '@/core/shared/ids';
import { getSourceCreditCost } from '@/core/shared/pricing';
import type { DnsLookupFn } from '@/core/shared/ssrf';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import { PostgresStorageAdapter } from '@/core/storage/postgres/adapter';
import * as schema from '@/core/storage/postgres/schema';
import { seedPostgresIfEmpty } from '@/core/storage/postgres/seed';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';
import type { StorageAdapter } from '@/core/storage/types';
import { TenantService } from '@/core/tenant/service';

const MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'drizzle');

const publicDnsLookup: DnsLookupFn = async () => [
  { address: '93.184.216.34', family: 4 },
];

const privateDnsLookup: DnsLookupFn = async () => [
  { address: '169.254.169.254', family: 4 },
];

async function createDualStorageFixture(
  driver: 'memory' | 'postgres',
  clock: FakeClock,
): Promise<{ adapter: StorageAdapter; close: () => Promise<void> } | null> {
  if (driver === 'memory') {
    return {
      adapter: new MemoryStorageAdapter({ clock }),
      close: async () => {},
    };
  }

  const nodeMajor = Number(process.versions.node.split('.')[0] ?? '0');
  const isCi = process.env.CI === 'true';

  let pglite: PGlite | null = null;
  try {
    pglite = new PGlite();
    await pglite.waitReady;
  } catch (error) {
    if (pglite) {
      await pglite.close().catch(() => {});
    }
    if (isCi || nodeMajor < 25) {
      throw error;
    }
    return null;
  }

  const db = drizzlePglite(pglite, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER });
  await seedPostgresIfEmpty(db, clock);
  return {
    adapter: new PostgresStorageAdapter(db),
    close: async () => {
      await pglite!.close();
    },
  };
}

describe.each(['memory', 'postgres'] as const)(
  'MonitorService & AnalyticsService (%s)',
  (driver) => {
    it('TC-UNIT-16: enforces http_feed validation order (400 missing URL -> 422 SSRF_BLOCKED before 422 HTTP_FEED_DISABLED) and escapes ILIKE wildcards', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const tenantService = new TenantService(adapter, clock);
        const monitorService = new MonitorService({
          storage: adapter,
          clock,
          dnsLookup: publicDnsLookup,
        });

        // Default allow_http_feed is false.
        const settings = await tenantService.getSettings(DEFAULT_TENANT_ID);
        expect(settings.allowHttpFeed).toBe(false);

        // 1. Missing targetUrl -> 400 VALIDATION_ERROR.
        await expect(
          monitorService.createMonitor(DEFAULT_TENANT_ID, 'Owner', {
            name: 'Missing URL Feed',
            source: 'http_feed',
            keywords: ['opentelemetry'],
            targetUrl: '   ',
          }),
        ).rejects.toMatchObject({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
        });

        // 2. SSRF targetUrl while allow_http_feed=false -> 422 SSRF_BLOCKED FIRST (not HTTP_FEED_DISABLED).
        await expect(
          monitorService.createMonitor(DEFAULT_TENANT_ID, 'Owner', {
            name: 'SSRF Metadata Feed',
            source: 'http_feed',
            keywords: ['opentelemetry'],
            targetUrl: 'https://169.254.169.254/latest/meta-data/',
          }),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: 'SSRF_BLOCKED',
        });

        // DNS-resolved private IP while allow_http_feed=false -> 422 SSRF_BLOCKED FIRST.
        const ssrfMonitorService = new MonitorService({
          storage: adapter,
          clock,
          dnsLookup: privateDnsLookup,
        });
        await expect(
          ssrfMonitorService.createMonitor(DEFAULT_TENANT_ID, 'Owner', {
            name: 'DNS Rebind Feed',
            source: 'http_feed',
            keywords: ['opentelemetry'],
            targetUrl: 'https://feeds.internal.example/rss.xml',
          }),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: 'SSRF_BLOCKED',
        });

        // 3. Valid public targetUrl while allow_http_feed=false -> 422 HTTP_FEED_DISABLED.
        await expect(
          monitorService.createMonitor(DEFAULT_TENANT_ID, 'Owner', {
            name: 'Valid Feed Blocked',
            source: 'http_feed',
            keywords: ['opentelemetry'],
            targetUrl: 'https://feeds.public.example/rss.xml',
          }),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: 'HTTP_FEED_DISABLED',
        });

        // Enable allow_http_feed as Owner -> create succeeds.
        await tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
          allowHttpFeed: true,
        });

        const created = await monitorService.createMonitor(
          DEFAULT_TENANT_ID,
          'Owner',
          {
            name: 'Engineering RSS Feed',
            source: 'http_feed',
            keywords: ['opentelemetry', 'tracing'],
            competitors: ['TraceGrid'],
            targetUrl: 'https://feeds.public.example/rss.xml',
          },
        );
        expect(created.source).toBe('http_feed');
        expect(created.creditCost).toBe(getSourceCreditCost('http_feed'));
        expect(created.targetUrl).toBe('https://feeds.public.example/rss.xml');

        // Update with empty targetUrl -> 400 VALIDATION_ERROR.
        await expect(
          monitorService.updateMonitor(DEFAULT_TENANT_ID, 'Owner', created.id, {
            targetUrl: '',
          }),
        ).rejects.toBeInstanceOf(ValidationError);

        // Disable allow_http_feed, then update with SSRF URL -> 422 SSRF_BLOCKED FIRST.
        await tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
          allowHttpFeed: false,
        });
        await expect(
          monitorService.updateMonitor(DEFAULT_TENANT_ID, 'Owner', created.id, {
            targetUrl: 'http://127.0.0.1/feed.xml',
          }),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: 'SSRF_BLOCKED',
        });

        // Update with valid URL while disabled -> 422 HTTP_FEED_DISABLED.
        await expect(
          monitorService.updateMonitor(DEFAULT_TENANT_ID, 'Owner', created.id, {
            targetUrl: 'https://feeds.public.example/atom.xml',
          }),
        ).rejects.toBeInstanceOf(UnprocessableEntityError);
        await expect(
          monitorService.updateMonitor(DEFAULT_TENANT_ID, 'Owner', created.id, {
            targetUrl: 'https://feeds.public.example/atom.xml',
          }),
        ).rejects.toMatchObject({ code: 'HTTP_FEED_DISABLED' });

        // ILIKE wildcard escaping (literal `%`, `_`, `\`) across both Memory and Postgres/PGlite.
        const now = clock.now();
        await adapter.insertSignals(DEFAULT_TENANT_ID, [
          {
            id: createId('sig'),
            tenantId: DEFAULT_TENANT_ID,
            source: 'web_community',
            externalId: 'ilike-literal-percent',
            url: 'https://community.example.com/1',
            author: 'ops_a',
            community: 'Ops',
            title: 'Latency spike 100% reproducible on deploy',
            body: 'Exact literal percent token check.',
            matchedKeywords: ['latency'],
            competitorMentions: [],
            engagementScore: 40,
            publishedAt: now,
            ingestedAt: now,
          },
          {
            id: createId('sig'),
            tenantId: DEFAULT_TENANT_ID,
            source: 'web_community',
            externalId: 'ilike-literal-underscore',
            url: 'https://community.example.com/2',
            author: 'ops_b',
            community: 'Ops',
            title: 'Metric alert_rule_v2 drops traces',
            body: 'Exact literal underscore token check.',
            matchedKeywords: ['alert'],
            competitorMentions: [],
            engagementScore: 41,
            publishedAt: now,
            ingestedAt: now,
          },
          {
            id: createId('sig'),
            tenantId: DEFAULT_TENANT_ID,
            source: 'web_community',
            externalId: 'ilike-literal-backslash',
            url: 'https://community.example.com/3',
            author: 'ops_c',
            community: 'Ops',
            title: 'Windows collector path C:\\otel\\config.yaml fails',
            body: 'Exact literal backslash token check.',
            matchedKeywords: ['collector'],
            competitorMentions: [],
            engagementScore: 42,
            publishedAt: now,
            ingestedAt: now,
          },
          {
            id: createId('sig'),
            tenantId: DEFAULT_TENANT_ID,
            source: 'web_community',
            externalId: 'ilike-decoy-no-special',
            url: 'https://community.example.com/4',
            author: 'ops_d',
            community: 'Ops',
            title: 'Metric alertXruleXv2 healthy baseline',
            body: 'No special wildcard characters here.',
            matchedKeywords: ['metric'],
            competitorMentions: [],
            engagementScore: 43,
            publishedAt: now,
            ingestedAt: now,
          },
        ]);

        const pctMatches = await monitorService.listSignals(DEFAULT_TENANT_ID, {
          q: '100%',
        });
        expect(pctMatches.map((s) => s.externalId)).toEqual([
          'ilike-literal-percent',
        ]);

        const allSignals = await monitorService.listSignals(DEFAULT_TENANT_ID);
        const barePctMatches = await monitorService.listSignals(
          DEFAULT_TENANT_ID,
          { q: '%' },
        );
        expect(barePctMatches.length).toBeGreaterThan(0);
        expect(barePctMatches.length).toBeLessThan(allSignals.length);
        expect(barePctMatches.map((s) => s.externalId)).toContain(
          'ilike-literal-percent',
        );
        expect(barePctMatches.map((s) => s.externalId)).not.toContain(
          'ilike-decoy-no-special',
        );
        for (const sig of barePctMatches) {
          const combined = `${sig.title} ${sig.body} ${sig.author} ${sig.community}`;
          expect(combined.includes('%')).toBe(true);
        }

        const underscoreMatches = await monitorService.listSignals(
          DEFAULT_TENANT_ID,
          { q: 'alert_rule_v2' },
        );
        expect(underscoreMatches.map((s) => s.externalId)).toEqual([
          'ilike-literal-underscore',
        ]);

        const backslashMatches = await monitorService.listSignals(
          DEFAULT_TENANT_ID,
          { q: 'C:\\otel\\' },
        );
        expect(backslashMatches.map((s) => s.externalId)).toEqual([
          'ilike-literal-backslash',
        ]);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-19: supports monitor CRUD, enriched listSignals, manual-run pre-flight (zero credit deduction), Overview KPIs, and Competitor Radar', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const tenantService = new TenantService(adapter, clock);
        const monitorService = new MonitorService({
          storage: adapter,
          clock,
          dnsLookup: publicDnsLookup,
        });
        const analyticsService = new AnalyticsService(adapter, clock);

        // RBAC check on mutations.
        await expect(
          monitorService.createMonitor(DEFAULT_TENANT_ID, 'Viewer', {
            name: 'Viewer Denied',
            source: 'reddit',
            keywords: ['tracing'],
          }),
        ).rejects.toBeInstanceOf(ForbiddenError);

        // Monitor list enriched with weighted credit cost and last job summary.
        const monitors = await monitorService.listMonitors(DEFAULT_TENANT_ID);
        expect(monitors.length).toBeGreaterThanOrEqual(5);
        for (const m of monitors) {
          expect(m.creditCost).toBe(getSourceCreditCost(m.source));
        }

        // Cross-tenant monitor lookup returns 404 NOT_FOUND.
        await expect(
          monitorService.getMonitorById(METRICFORGE_TENANT_ID, monitors[0]!.id),
        ).rejects.toBeInstanceOf(NotFoundError);

        // Create and update a standard monitor as Analyst.
        const createdReddit = await monitorService.createMonitor(
          DEFAULT_TENANT_ID,
          'Analyst',
          {
            name: 'OTel Pricing Watch',
            source: 'reddit',
            keywords: ['otel', 'pricing'],
            competitors: ['TraceGrid'],
            cadenceMinutes: 30,
          },
        );
        expect(createdReddit.creditCost).toBe(3);

        const updatedReddit = await monitorService.updateMonitor(
          DEFAULT_TENANT_ID,
          'Analyst',
          createdReddit.id,
          { name: 'OTel Pricing Watch v2', isActive: false },
        );
        expect(updatedReddit.name).toBe('OTel Pricing Watch v2');
        expect(updatedReddit.isActive).toBe(false);

        // Manual run pre-flight on http_feed after disabling allow_http_feed -> 422 HTTP_FEED_DISABLED and ZERO credit deduction.
        const accountBefore = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        await tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
          allowHttpFeed: true,
        });
        const feedMonitor = await monitorService.createMonitor(
          DEFAULT_TENANT_ID,
          'Owner',
          {
            name: 'Partner Feed',
            source: 'http_feed',
            keywords: ['alerting'],
            targetUrl: 'https://feeds.public.example/partner.xml',
          },
        );
        await tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
          allowHttpFeed: false,
        });

        await expect(
          monitorService.getMonitorForManualRun(
            DEFAULT_TENANT_ID,
            'Owner',
            feedMonitor.id,
          ),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: 'HTTP_FEED_DISABLED',
        });

        // Verify SSRF runs before HTTP_FEED_DISABLED on manual-run pre-flight too.
        const ssrfService = new MonitorService({
          storage: adapter,
          clock,
          dnsLookup: privateDnsLookup,
        });
        await expect(
          ssrfService.getMonitorForManualRun(
            DEFAULT_TENANT_ID,
            'Owner',
            feedMonitor.id,
          ),
        ).rejects.toMatchObject({
          statusCode: 422,
          code: 'SSRF_BLOCKED',
        });

        const accountAfter = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        expect(accountAfter?.availableBalance).toBe(
          accountBefore?.availableBalance,
        );
        expect(accountAfter?.reservedBalance).toBe(
          accountBefore?.reservedBalance,
        );

        // Enriched listSignals joins triage & promotedLeadId.
        const enrichedSignals =
          await monitorService.listSignals(DEFAULT_TENANT_ID);
        expect(enrichedSignals.length).toBe(12);
        expect(enrichedSignals.some((s) => s.triage !== null)).toBe(true);
        expect(enrichedSignals.some((s) => s.triage === null)).toBe(true);
        expect(enrichedSignals.some((s) => s.promotedLeadId !== null)).toBe(
          true,
        );

        // Overview KPIs match Section 2.3 formulas exactly.
        const [rawSignals, rawLeads, rawJobs, rawAccount, rawSettings] =
          await Promise.all([
            adapter.listSignals(DEFAULT_TENANT_ID),
            adapter.listLeads(DEFAULT_TENANT_ID),
            adapter.listJobs(DEFAULT_TENANT_ID),
            adapter.getCreditAccount(DEFAULT_TENANT_ID),
            adapter.getTenantSettings(DEFAULT_TENANT_ID),
          ]);
        const expectedQualified = rawLeads.filter((l) =>
          ['Qualified', 'Contacted', 'Booked'].includes(l.stage),
        ).length;
        const expectedPipeline = rawLeads
          .filter((l) => l.stage !== 'Archived')
          .reduce((sum, l) => sum + l.estimatedValueUsd, 0);

        const overview = await analyticsService.getOverview(DEFAULT_TENANT_ID);
        expect(overview.activeSignals).toBe(rawSignals.length);
        expect(overview.qualifiedLeads).toBe(expectedQualified);
        expect(overview.pipelineValueUsd).toBe(expectedPipeline);
        expect(overview.creditsRemaining).toBe(rawAccount!.availableBalance);
        expect(overview.monthlyCap).toBe(rawSettings!.monthlyCreditCap);
        expect(overview.effectiveMonthlySpent).toBe(rawAccount!.monthlySpent);
        expect(overview.signalVolume14d).toHaveLength(14);
        expect(overview.sourceMix.reduce((s, e) => s + e.count, 0)).toBe(
          rawSignals.length,
        );
        expect(overview.queueHealth.total).toBe(rawJobs.length);
        expect(overview.queueHealth.completed).toBe(3);
        expect(overview.queueHealth.failed).toBe(1);
        expect(overview.queueHealth.dead_letter).toBe(1);
        expect(overview.topHighIntentSignals.length).toBeLessThanOrEqual(5);
        for (let i = 1; i < overview.topHighIntentSignals.length; i += 1) {
          expect(
            overview.topHighIntentSignals[i - 1]!.intentScore,
          ).toBeGreaterThanOrEqual(
            overview.topHighIntentSignals[i]!.intentScore,
          );
        }

        // Lazy effectiveMonthlySpent rolls over to 0 when clock moves to next UTC month.
        clock.set('2027-01-02T00:05:00.000Z');
        const nextMonthOverview =
          await analyticsService.getOverview(DEFAULT_TENANT_ID);
        expect(nextMonthOverview.monthlyPeriod).toBe('2027-01');
        expect(nextMonthOverview.effectiveMonthlySpent).toBe(0);

        // Reset clock and verify Competitor Radar aggregations.
        clock.set('2026-12-30T12:00:00.000Z');
        const radar =
          await analyticsService.getCompetitorRadar(DEFAULT_TENANT_ID);
        expect(radar.totalSignalsAnalyzed).toBe(rawSignals.length);
        const competitorNames = radar.competitors.map((c) => c.name);
        expect(competitorNames).toContain('TraceGrid');
        expect(competitorNames).toContain('AlertStack');
        expect(competitorNames).toContain('LogVault');
        expect(radar.comparisonSeries).toHaveLength(radar.competitors.length);
        expect(radar.painPointClusters.length).toBeGreaterThan(0);
        for (const cluster of radar.painPointClusters) {
          expect(cluster.mentionCount).toBe(cluster.signalIds.length);
          expect(cluster.signalIds.length).toBeGreaterThan(0);
        }
        // Tenant isolation on analytics.
        const mfRadar = await analyticsService.getCompetitorRadar(
          METRICFORGE_TENANT_ID,
        );
        expect(mfRadar.competitors.map((c) => c.name)).toContain('ChartVortex');
        expect(mfRadar.competitors.map((c) => c.name)).not.toContain(
          'TraceGrid',
        );
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-05: supports single-tx Idempotency-Key replay and hash conflict on MonitorService.createMonitorIdempotent', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const monitorService = new MonitorService({
          storage: adapter,
          clock,
          dnsLookup: publicDnsLookup,
        });

        const beforeCount = (await adapter.listMonitors(DEFAULT_TENANT_ID))
          .length;
        const key = 'mon-create-key-001';

        const first = await monitorService.createMonitorIdempotent(
          DEFAULT_TENANT_ID,
          'Owner',
          {
            name: 'Idempotent Reddit Monitor',
            source: 'reddit',
            keywords: ['opentelemetry', 'pricing'],
            competitors: ['TraceGrid'],
            idempotencyKey: key,
          },
        );
        expect(first.status).toBe(201);
        expect(first.replayed).toBe(false);
        expect(first.monitor.createdAt).toBeInstanceOf(Date);

        // Repeat with identical payload replays 200 and does NOT insert a second row.
        const replay = await monitorService.createMonitorIdempotent(
          DEFAULT_TENANT_ID,
          'Owner',
          {
            name: 'Idempotent Reddit Monitor',
            source: 'reddit',
            keywords: ['opentelemetry', 'pricing'],
            competitors: ['TraceGrid'],
            idempotencyKey: key,
          },
        );
        expect(replay.status).toBe(200);
        expect(replay.replayed).toBe(true);
        expect(replay.monitor.id).toBe(first.monitor.id);
        expect(replay.monitor.createdAt).toBeInstanceOf(Date);
        expect(replay.monitor.updatedAt).toBeInstanceOf(Date);

        const afterCount = (await adapter.listMonitors(DEFAULT_TENANT_ID))
          .length;
        expect(afterCount).toBe(beforeCount + 1);

        // Repeat with modified payload throws 409 IDEMPOTENCY_KEY_CONFLICT.
        await expect(
          monitorService.createMonitorIdempotent(DEFAULT_TENANT_ID, 'Owner', {
            name: 'Different Monitor Name',
            source: 'reddit',
            keywords: ['opentelemetry', 'pricing'],
            competitors: ['TraceGrid'],
            idempotencyKey: key,
          }),
        ).rejects.toMatchObject({
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_CONFLICT',
        });

        // Malformed idempotency key rejects with 400 VALIDATION_ERROR without inserting.
        await expect(
          monitorService.createMonitorIdempotent(DEFAULT_TENANT_ID, 'Owner', {
            name: 'Bad Key Monitor',
            source: 'reddit',
            keywords: ['otel'],
            idempotencyKey: 'x',
          }),
        ).rejects.toMatchObject({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
        });
        expect((await adapter.listMonitors(DEFAULT_TENANT_ID)).length).toBe(
          beforeCount + 1,
        );
      } finally {
        await fixture.close();
      }
    });

    it('FIX-12 & FIX-16 regression: sweeps expired reservations across getWorkspaceDetail/getOverview/getLedger and scopes MonitorService reads accurately', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);
        const tenantService = new TenantService(adapter, clock);
        const analyticsService = new AnalyticsService(adapter, clock);
        const monitorService = new MonitorService({
          storage: adapter,
          clock,
          dnsLookup: publicDnsLookup,
        });

        const baseline = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .availableBalance;

        // 1. FIX-12: Expired triage reservation swept by getWorkspaceDetail
        await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Owner',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_06',
          expiresAt: new Date(clock.now().getTime() + 60_000),
          reason: 'FIX-12 workspace detail sweep test',
        });
        clock.advanceMs(61_000);
        const workspaceDetail =
          await tenantService.getWorkspaceDetail(DEFAULT_TENANT_ID);
        expect(workspaceDetail.creditAccount.availableBalance).toBe(baseline);
        expect(workspaceDetail.creditAccount.reservedBalance).toBe(0);

        // 2. FIX-12: Expired triage reservation swept by getOverview
        await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Owner',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_07',
          expiresAt: new Date(clock.now().getTime() + 60_000),
          reason: 'FIX-12 overview sweep test',
        });
        clock.advanceMs(61_000);
        const overview = await analyticsService.getOverview(DEFAULT_TENANT_ID);
        expect(overview.creditsRemaining).toBe(baseline);
        expect(overview.reservedCredits).toBe(0);

        // 3. FIX-12: Expired triage reservation swept by getLedger
        await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Owner',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_08',
          expiresAt: new Date(clock.now().getTime() + 60_000),
          reason: 'FIX-12 ledger sweep test',
        });
        clock.advanceMs(61_000);
        const ledger = await creditService.getLedger(DEFAULT_TENANT_ID);
        expect(ledger.reconciliation.availableBalance).toBe(baseline);
        expect(ledger.reconciliation.reservedBalance).toBe(0);
        expect(ledger.reconciliation.availableMatches).toBe(true);
        expect(ledger.reconciliation.reservedMatches).toBe(true);

        // 4. FIX-16: MonitorService.listMonitors returns exact latest job per monitor
        const newerJobId = createId('job');
        const newerCreatedAt = new Date(clock.now().getTime() + 5_000);
        await adapter.createJob({
          id: newerJobId,
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          jobType: 'monitor_run',
          status: 'completed',
          creditCost: 3,
          runAt: newerCreatedAt,
          completedAt: newerCreatedAt,
          createdAt: newerCreatedAt,
          updatedAt: newerCreatedAt,
        });

        const monitors = await monitorService.listMonitors(DEFAULT_TENANT_ID);
        const redditMonitor = monitors.find((m) => m.id === 'mon_cp_reddit');
        expect(redditMonitor?.lastJob?.id).toBe(newerJobId);

        // 5. FIX-16: MonitorService.listSignals preserves exact promotedLeadId bindings when scoped
        const filteredSignals = await monitorService.listSignals(
          DEFAULT_TENANT_ID,
          { source: 'reddit' },
        );
        expect(filteredSignals.length).toBeGreaterThan(0);
        const allLeads = await adapter.listLeads(DEFAULT_TENANT_ID);
        const expectedLeadBySignal = new Map(
          allLeads
            .filter((l) => l.signalId !== null)
            .map((l) => [l.signalId!, l.id]),
        );
        for (const sig of filteredSignals) {
          expect(sig.promotedLeadId).toBe(
            expectedLeadBySignal.get(sig.id) ?? null,
          );
        }
      } finally {
        await fixture.close();
      }
    });
  },
);
