import { describe, expect, it } from 'vitest';
import { createDemoConnectors } from '@/core/connectors/demo-connectors';
import {
  HTTP_FEED_MAX_ITEMS,
  createHttpFeedConnector,
  parseJsonFeed,
  parseRssOrAtomFeed,
  sanitizeItemUrl,
  stripHtmlLinear,
} from '@/core/connectors/http-feed';
import {
  ConnectorRegistry,
  createDefaultConnectorRegistry,
} from '@/core/connectors/registry';
import type { SignalConnector } from '@/core/connectors/types';
import { CreditService } from '@/core/credits/service';
import { QueueEngine } from '@/core/queue/engine';
import {
  QueueProcessor,
  drainQueuedJobs,
} from '@/core/queue/processor';
import { FakeClock } from '@/core/shared/clock';
import { UnprocessableEntityError } from '@/core/shared/errors';
import { createId } from '@/core/shared/ids';
import type {
  DnsLookupFn,
  SafeTransport,
  SafeTransportResponse,
} from '@/core/shared/ssrf';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';
import type { MonitorRecord } from '@/core/storage/types';
import { TenantService } from '@/core/tenant/service';

const publicDns: DnsLookupFn = async () => [
  { address: '93.184.216.34', family: 4 },
];

function makeStream(content: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(content);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function makeResponse(
  status: number,
  body: string,
  contentType: string,
): SafeTransportResponse {
  return {
    status,
    headers: { 'content-type': contentType },
    body: makeStream(body),
  };
}

function buildMonitor(
  overrides: Partial<MonitorRecord> = {},
): MonitorRecord {
  const now = new Date('2026-12-30T12:00:00.000Z');
  return {
    id: createId('mon'),
    tenantId: DEFAULT_TENANT_ID,
    name: 'Test Monitor',
    source: 'http_feed',
    keywords: ['opentelemetry', 'tracegrid'],
    competitors: ['TraceGrid', 'LogVault'],
    targetUrl: 'https://feeds.public.example/feed.xml',
    isActive: true,
    cadenceMinutes: 60,
    lastRunAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Connectors & QueueProcessor (TC-UNIT-05, TC-UNIT-08, TC-UNIT-16, TC-UNIT-19)', () => {
  it('TC-UNIT-19: executes all 5 deterministic demo connectors for both workspaces', async () => {
    const now = new Date('2026-12-30T12:00:00.000Z');
    const connectors = createDemoConnectors();
    expect(connectors.map((c) => c.source)).toEqual([
      'reddit',
      'github_issues',
      'hacker_news',
      'product_hunt',
      'web_community',
    ]);

    for (const connector of connectors) {
      const cpResult = await connector.fetchSignals({
        tenantId: DEFAULT_TENANT_ID,
        tenantSlug: 'cloudpulse-devtools',
        monitor: buildMonitor({ source: connector.source }),
        jobId: 'job_test_cp',
        now,
      });
      expect(cpResult.items.length).toBeGreaterThanOrEqual(2);
      for (const item of cpResult.items) {
        expect(item.externalId).toMatch(/^demo-/);
        expect(item.url.startsWith('https://')).toBe(true);
        expect(item.title.length).toBeGreaterThan(0);
        expect(item.body.length).toBeGreaterThan(0);
      }

      const mfResult = await connector.fetchSignals({
        tenantId: METRICFORGE_TENANT_ID,
        tenantSlug: 'metricforge-analytics',
        monitor: buildMonitor({
          tenantId: METRICFORGE_TENANT_ID,
          source: connector.source,
          keywords: ['warehouse native', 'retention'],
          competitors: ['ChartVortex', 'HeapPulse'],
        }),
        jobId: 'job_test_mf',
        now,
      });
      expect(mfResult.items.length).toBeGreaterThanOrEqual(2);
      expect(mfResult.items[0]!.externalId).not.toBe(
        cpResult.items[0]!.externalId,
      );
    }
  });

  it('TC-UNIT-16: strips HTML in linear time (<100ms on 50k unclosed tag), blocks XXE, sanitizes URLs, and caps at 50 items', () => {
    // Pathological unclosed HTML tag must complete in linear time (< 100ms).
    const malicious = '<' + 'a'.repeat(50_000);
    const start = performance.now();
    const stripped = stripHtmlLinear(malicious);
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(100);
    expect(stripped).toBe('');

    expect(
      stripHtmlLinear(
        '<p>Hello <b>TraceGrid</b><script>alert(1)</script> &amp; teams</p>',
      ),
    ).toBe('Hello TraceGrid & teams');

    // Mixed-case / padded dangerous URI schemes must fall back to the validated feed URL.
    const fallback = 'https://feeds.public.example/rss.xml';
    expect(sanitizeItemUrl('JaVaScRiPt:alert(1)', fallback)).toBe(fallback);
    expect(sanitizeItemUrl('  data:text/html,<script>x</script>', fallback)).toBe(
      fallback,
    );
    expect(sanitizeItemUrl('vbscript:msgbox(1)', fallback)).toBe(fallback);
    expect(sanitizeItemUrl('file:///etc/passwd', fallback)).toBe(fallback);
    expect(sanitizeItemUrl('  https://news.example.com/post?id=1  ', fallback)).toBe(
      'https://news.example.com/post?id=1',
    );
    expect(sanitizeItemUrl('http://blog.example.com/entry', fallback)).toBe(
      'http://blog.example.com/entry',
    );

    // XXE DOCTYPE/ENTITY declarations must never expand local files or external entities.
    const xxeRss = `<?xml version="1.0"?>
<!DOCTYPE rss [
  <!ELEMENT rss ANY>
  <!ENTITY xxe SYSTEM "file:///etc/passwd">
]>
<rss version="2.0">
  <channel>
    <title>Sec Feed</title>
    <item>
      <guid>xxe-1</guid>
      <title>Alert &xxe; TraceGrid</title>
      <link>JaVaScRiPt:alert(1)</link>
      <description><![CDATA[<img src=x onerror=alert(1)>Evaluating OpenTelemetry alternatives]]></description>
      <pubDate>Tue, 29 Dec 2026 10:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;
    const now = new Date('2026-12-30T12:00:00.000Z');
    const xxeItems = parseRssOrAtomFeed(xxeRss, fallback, now, {
      keywords: ['opentelemetry'],
      competitors: ['TraceGrid'],
    });
    expect(xxeItems).toHaveLength(1);
    expect(xxeItems[0]!.url).toBe(fallback);
    expect(xxeItems[0]!.title).not.toContain('root:');
    expect(xxeItems[0]!.body).toBe('Evaluating OpenTelemetry alternatives');
    expect(xxeItems[0]!.matchedKeywords).toEqual(['opentelemetry']);
    expect(xxeItems[0]!.competitorMentions).toEqual(['TraceGrid']);

    // 60-item RSS feed must be capped at strictly 50 items.
    const sixtyItems = Array.from({ length: 60 }, (_, idx) => `
      <item>
        <guid>rss-${idx}</guid>
        <title>Signal ${idx}</title>
        <link>https://public.example.com/items/${idx}</link>
        <description>Item body ${idx}</description>
      </item>
    `).join('\n');
    const cappedRss = parseRssOrAtomFeed(
      `<rss><channel><title>Bulk</title>${sixtyItems}</channel></rss>`,
      fallback,
      now,
    );
    expect(cappedRss).toHaveLength(HTTP_FEED_MAX_ITEMS);

    // Atom feed parsing + dangerous URI sanitization.
    const atomXml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Platform Atom</title>
  <entry>
    <id>atom-entry-1</id>
    <title>Migrating off LogVault</title>
    <link rel="alternate" href="  data:text/html,evil" />
    <author><name>Sam Chen</name></author>
    <summary>Comparing OpenTelemetry tracing stacks.</summary>
    <updated>2026-12-29T08:00:00Z</updated>
  </entry>
</feed>`;
    const atomItems = parseRssOrAtomFeed(atomXml, fallback, now);
    expect(atomItems).toHaveLength(1);
    expect(atomItems[0]!.externalId).toBe('feed:atom-entry-1');
    expect(atomItems[0]!.url).toBe(fallback);
    expect(atomItems[0]!.author).toBe('Sam Chen');

    // JSON Feed 1.1 parsing + 50-item cap + dangerous URI sanitization.
    const jsonFeed = JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: 'DevTools JSON Feed',
      items: Array.from({ length: 60 }, (_, idx) => ({
        id: `json-${idx}`,
        title: `JSON Entry ${idx}`,
        url: idx === 0 ? 'vbscript:bad()' : `https://json.example.com/${idx}`,
        content_html: '<p>Switching from <strong>AlertStack</strong></p>',
        authors: [{ name: 'Alex' }],
        date_published: '2026-12-28T15:00:00Z',
      })),
    });
    const jsonItems = parseJsonFeed(jsonFeed, fallback, now, {
      competitors: ['AlertStack'],
    });
    expect(jsonItems).toHaveLength(HTTP_FEED_MAX_ITEMS);
    expect(jsonItems[0]!.url).toBe(fallback);
    expect(jsonItems[0]!.body).toBe('Switching from AlertStack');
    expect(jsonItems[0]!.competitorMentions).toEqual(['AlertStack']);

    // Strictly O(n) XML/entity parsing regression tests (300 KB unclosed <item> + 100k '&').
    const unclosedItemsStart = performance.now();
    const unclosedResult = parseRssOrAtomFeed(
      '<item>'.repeat(50_000),
      fallback,
      now,
    );
    expect(performance.now() - unclosedItemsStart).toBeLessThan(100);
    expect(unclosedResult).toHaveLength(0);

    const trailingCloseStart = performance.now();
    const trailingCloseResult = parseRssOrAtomFeed(
      `${'<item>'.repeat(50_000)}</item>`,
      fallback,
      now,
    );
    expect(performance.now() - trailingCloseStart).toBeLessThan(100);
    expect(trailingCloseResult).toHaveLength(1);

    const cdataEofStart = performance.now();
    const cdataEofResult = parseRssOrAtomFeed(
      `${'<item>'.repeat(50_000)}<![CDATA[</item>]]>`,
      fallback,
      now,
    );
    expect(performance.now() - cdataEofStart).toBeLessThan(100);
    expect(cdataEofResult).toHaveLength(0);

    const truncatedCloseStart = performance.now();
    const truncatedCloseResult = parseRssOrAtomFeed(
      `${'<item>'.repeat(50_000)}</item`,
      fallback,
      now,
    );
    expect(performance.now() - truncatedCloseStart).toBeLessThan(100);
    expect(truncatedCloseResult).toHaveLength(0);

    const ampersandsStart = performance.now();
    const ampersandsResult = stripHtmlLinear('&'.repeat(100_000));
    expect(performance.now() - ampersandsStart).toBeLessThan(100);
    expect(ampersandsResult.length).toBe(100_000);

    // RSS <link> inner text decodes XML entities before URL validation (CDATA stays literal).
    const entityLinkRss = `<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Entity Link Feed</title>
    <item>
      <guid>ent-1</guid>
      <title>Entity link item</title>
      <link>https://public.example.com/post?a=1&amp;b=2&#38;c=3</link>
      <description>Checking RSS link entity decoding.</description>
    </item>
    <item>
      <guid>ent-2</guid>
      <title>CDATA link item</title>
      <link><![CDATA[https://public.example.com/post?raw=1&amp;keep=2]]></link>
      <description>Checking CDATA preservation.</description>
    </item>
  </channel>
</rss>`;
    const entityLinkItems = parseRssOrAtomFeed(entityLinkRss, fallback, now);
    expect(entityLinkItems).toHaveLength(2);
    expect(entityLinkItems[0]!.url).toBe(
      'https://public.example.com/post?a=1&b=2&c=3',
    );
    expect(entityLinkItems[1]!.url).toBe(
      'https://public.example.com/post?raw=1&amp;keep=2',
    );
  });

  it('TC-UNIT-16 / TC-UNIT-19: fetches http_feed through pinned safeFetch and rejects SSRF targets', async () => {
    let seenAcceptEncoding: string | undefined;
    let seenPinnedAddress: string | undefined;
    const mockTransport: SafeTransport = async (req) => {
      seenAcceptEncoding = req.headers['Accept-Encoding'];
      seenPinnedAddress = req.pinnedAddress;
      return makeResponse(
        200,
        JSON.stringify({
          title: 'Trusted Feed',
          items: [
            {
              id: 'live-1',
              title: 'TraceGrid alternative evaluation',
              url: 'https://blog.example.com/tracegrid-alt',
              content_text: 'Looking for predictable OpenTelemetry billing.',
            },
          ],
        }),
        'application/feed+json',
      );
    };

    const connector = createHttpFeedConnector({
      dnsLookup: publicDns,
      transport: mockTransport,
    });

    const result = await connector.fetchSignals({
      tenantId: DEFAULT_TENANT_ID,
      monitor: buildMonitor(),
      jobId: 'job_live',
      now: new Date('2026-12-30T12:00:00.000Z'),
    });

    expect(seenAcceptEncoding).toBe('identity');
    expect(seenPinnedAddress).toBe('93.184.216.34');
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.externalId).toBe('feed:live-1');

    // SSRF target rejected before transport is called.
    let transportCalled = false;
    const ssrfConnector = createHttpFeedConnector({
      dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      transport: async () => {
        transportCalled = true;
        return makeResponse(200, '{}', 'application/json');
      },
    });
    await expect(
      ssrfConnector.fetchSignals({
        tenantId: DEFAULT_TENANT_ID,
        monitor: buildMonitor({
          targetUrl: 'https://internal.example.com/rss.xml',
        }),
        jobId: 'job_ssrf',
        now: new Date('2026-12-30T12:00:00.000Z'),
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'SSRF_BLOCKED',
    });
    expect(transportCalled).toBe(false);
  });

  it('TC-UNIT-05: deduplicates repeated demo connector runs via tenantId + source + externalId', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const engine = new QueueEngine({ storage, clock });
    const registry = createDefaultConnectorRegistry();

    const monitors = await storage.listMonitors(DEFAULT_TENANT_ID);
    const redditMonitor = monitors.find((m) => m.source === 'reddit')!;

    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: redditMonitor.id,
      actorRole: 'Owner',
    });
    const run1 = await drainQueuedJobs(storage, {
      engine,
      registry,
      clock,
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(run1.completedCount).toBe(1);
    expect(run1.results[0]!.fetchedCount).toBe(2);
    expect(run1.results[0]!.insertedCount).toBe(2);
    expect(run1.results[0]!.deduplicatedCount).toBe(0);

    // Repeat run must deduplicate both canonical signals.
    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: redditMonitor.id,
      actorRole: 'Owner',
    });
    const run2 = await drainQueuedJobs(storage, {
      engine,
      registry,
      clock,
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(run2.completedCount).toBe(1);
    expect(run2.results[0]!.fetchedCount).toBe(2);
    expect(run2.results[0]!.insertedCount).toBe(0);
    expect(run2.results[0]!.deduplicatedCount).toBe(2);
  });

  it('TC-UNIT-08 / TC-UNIT-19: handles retryable backoff -> dead_letter refund, permanent SSRF immediate refund, and AbortSignal cancellation', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const engine = new QueueEngine({
      storage,
      creditService,
      clock,
      backoffOptions: { baseDelayMs: 1_000, maxDelayMs: 10_000, jitterRatio: 0 },
    });
    const tenantService = new TenantService(storage, clock);
    await tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
      allowHttpFeed: true,
    });

    const monitors = await storage.listMonitors(DEFAULT_TENANT_ID);
    const redditMonitor = monitors.find((m) => m.source === 'reddit')!;
    const balanceStart = (await storage.getCreditAccount(DEFAULT_TENANT_ID))!
      .availableBalance;

    // 1. Retryable transient failure: attempts 1 & 2 requeue with backoff, attempt 3 dead-letters + refunds.
    const transientRegistry = new ConnectorRegistry();
    transientRegistry.register({
      source: 'reddit',
      async fetchSignals() {
        throw Object.assign(new Error('Upstream 503'), { statusCode: 503 });
      },
    });
    const transientProcessor = new QueueProcessor({
      storage,
      engine,
      registry: transientRegistry,
      clock,
    });

    const enqueued = await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: redditMonitor.id,
      actorRole: 'Owner',
      maxAttempts: 3,
      skipRateLimit: true,
    });
    const cost = enqueued.job.creditCost;
    expect(
      (await storage.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
    ).toBe(balanceStart - cost);

    // Attempt 1 -> requeued with backoff, zero refund.
    const claim1 = (await engine.claimNextJob({
      workerId: 'w-1',
      tenantId: DEFAULT_TENANT_ID,
    }))!;
    const res1 = await transientProcessor.processClaimedJob(claim1, {
      workerId: 'w-1',
    });
    expect(res1.outcome).toBe('requeued');
    expect(res1.creditRefunded).toBe(false);
    expect(res1.job.runAt.getTime()).toBeGreaterThan(clock.now().getTime());

    // Advance past backoff for Attempt 2.
    clock.advanceMs(5_000);
    const claim2 = (await engine.claimNextJob({
      workerId: 'w-1',
      tenantId: DEFAULT_TENANT_ID,
    }))!;
    const res2 = await transientProcessor.processClaimedJob(claim2, {
      workerId: 'w-1',
    });
    expect(res2.outcome).toBe('requeued');
    expect(res2.creditRefunded).toBe(false);

    // Advance past backoff for Attempt 3 -> dead_letter + refund.
    clock.advanceMs(10_000);
    const claim3 = (await engine.claimNextJob({
      workerId: 'w-1',
      tenantId: DEFAULT_TENANT_ID,
    }))!;
    const res3 = await transientProcessor.processClaimedJob(claim3, {
      workerId: 'w-1',
    });
    expect(res3.outcome).toBe('dead_letter');
    expect(res3.creditRefunded).toBe(true);
    expect(
      (await storage.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
    ).toBe(balanceStart);

    // 2. Permanent SSRF_BLOCKED error -> immediate failed + refund on attempt 1.
    const feedMonitor = await storage.createMonitor({
      id: createId('mon'),
      tenantId: DEFAULT_TENANT_ID,
      name: 'SSRF Test Monitor',
      source: 'http_feed',
      keywords: ['otel'],
      competitors: [],
      targetUrl: 'https://feeds.public.example/rss.xml',
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    const ssrfRegistry = new ConnectorRegistry();
    ssrfRegistry.register({
      source: 'http_feed',
      async fetchSignals() {
        throw new UnprocessableEntityError(
          'SSRF_BLOCKED',
          'Redirected to private IP range.',
        );
      },
    });
    const ssrfProcessor = new QueueProcessor({
      storage,
      engine,
      registry: ssrfRegistry,
      clock,
    });

    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: feedMonitor.id,
      actorRole: 'Owner',
      skipRateLimit: true,
    });
    const ssrfClaim = (await engine.claimNextJob({
      workerId: 'w-ssrf',
      tenantId: DEFAULT_TENANT_ID,
    }))!;
    const ssrfResult = await ssrfProcessor.processClaimedJob(ssrfClaim, {
      workerId: 'w-ssrf',
    });
    expect(ssrfResult.outcome).toBe('failed');
    expect(ssrfResult.job.status).toBe('failed');
    expect(ssrfResult.creditRefunded).toBe(true);
    expect(
      (await storage.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
    ).toBe(balanceStart);

    // 3. Per-job AbortSignal forwarded into connector halts cleanly.
    const abortController = new AbortController();
    let receivedAbortSignal = false;
    const abortRegistry = new ConnectorRegistry();
    const slowConnector: SignalConnector = {
      source: 'reddit',
      async fetchSignals(ctx) {
        return new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener(
            'abort',
            () => {
              receivedAbortSignal = true;
              reject(
                Object.assign(new Error('Aborted by test'), {
                  name: 'AbortError',
                }),
              );
            },
            { once: true },
          );
          abortController.abort(
            Object.assign(new Error('Aborted by test'), { name: 'AbortError' }),
          );
        });
      },
    };
    abortRegistry.register(slowConnector);
    const abortProcessor = new QueueProcessor({
      storage,
      engine,
      registry: abortRegistry,
      clock,
    });

    await engine.enqueueMonitorRunJob({
      tenantId: DEFAULT_TENANT_ID,
      monitorId: redditMonitor.id,
      actorRole: 'Owner',
      skipRateLimit: true,
    });
    const abortClaim = (await engine.claimNextJob({
      workerId: 'w-abort',
      tenantId: DEFAULT_TENANT_ID,
    }))!;
    const abortResult = await abortProcessor.processClaimedJob(abortClaim, {
      workerId: 'w-abort',
      signal: abortController.signal,
    });
    expect(receivedAbortSignal).toBe(true);
    expect(abortResult.outcome).toBe('requeued');
  });
});
