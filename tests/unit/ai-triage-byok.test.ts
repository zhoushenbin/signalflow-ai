import { describe, expect, it, vi } from 'vitest';
import {
  findBannedPlaceholder,
  TriageResultSchema,
  validateByokModel,
  validateTriageSemantics,
  type TriageResult,
  type TriageSseEvent,
} from '@/core/ai/schema';
import { AiTriageService } from '@/core/ai/service';
import { RateLimiter } from '@/core/credits/rate-limit';
import { CreditService } from '@/core/credits/service';
import { FakeClock } from '@/core/shared/clock';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '@/core/shared/errors';
import { createLogger } from '@/core/shared/logger';
import type { DnsLookupFn, SafeTransport } from '@/core/shared/ssrf';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';

const PUBLIC_DNS: DnsLookupFn = async () => [
  { address: '93.184.216.34', family: 4 },
];

const SYNTHETIC_SK_KEY = 'sk-test-eval-5555';
const CUSTOM_NON_SK_KEY = '  custom-gw-tok+42(a)[b]  ';

function createValidTriagePayload(
  overrides: Partial<TriageResult> = {},
): TriageResult {
  return {
    intentScore: 89,
    buyingStage: 'evaluation',
    priority: 'high',
    confidence: 0.91,
    painPoints: [
      'Unpredictable observability overage charges across production clusters',
      'Alert fatigue from cascading symptom-level pages during incidents',
    ],
    recommendedAngle:
      'Position CloudPulse DevTools around flat-tier OTLP ingestion and trace-correlated alert deduplication.',
    humanReviewDraftReply:
      'Thanks for breaking down the operational trade-offs here. Teams migrating off noisy alerting stacks typically start with trace-topology grouping and enforceable monthly ingestion ceilings. Happy to share a concise benchmark checklist if helpful.',
    ...overrides,
  };
}

function makeTextStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeOpenAiSseStream(payloadObj: unknown): ReadableStream<Uint8Array> {
  const jsonText = JSON.stringify(payloadObj);
  const mid = Math.floor(jsonText.length / 2);
  const part1 = jsonText.slice(0, mid);
  const part2 = jsonText.slice(mid);
  return makeTextStream([
    `data: ${JSON.stringify({ choices: [{ delta: { content: part1 } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: part2 } }] })}\n\n`,
    'data: [DONE]\n\n',
  ]);
}

async function readReadableStreamText(
  stream: ReadableStream<Uint8Array>,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let out = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return out;
}

function assertNoSecretLeak(haystack: string, secrets: readonly string[]): void {
  for (const secret of secrets) {
    const trimmed = secret.trim();
    expect(haystack).not.toContain(secret);
    if (trimmed.length > 0) {
      expect(haystack).not.toContain(trimmed);
      expect(haystack).not.toContain(encodeURIComponent(trimmed));
    }
    expect(haystack).not.toContain(encodeURIComponent(secret));
  }
}

describe('AI Triage Schema, Semantics & x-byok-model Validation', () => {
  it('enforces intent-to-priority consistency and rejects all banned placeholder tokens', () => {
    const valid = createValidTriagePayload();
    expect(TriageResultSchema.parse(valid)).toEqual(valid);
    expect(validateTriageSemantics(valid).valid).toBe(true);

    // intentScore >= 85 requires high|urgent
    expect(
      validateTriageSemantics(
        createValidTriagePayload({ intentScore: 95, priority: 'low' }),
      ).valid,
    ).toBe(false);
    expect(
      validateTriageSemantics(
        createValidTriagePayload({ intentScore: 85, priority: 'medium' }),
      ).valid,
    ).toBe(false);

    // intentScore >= 65 requires medium|high|urgent
    expect(
      validateTriageSemantics(
        createValidTriagePayload({ intentScore: 70, priority: 'low' }),
      ).valid,
    ).toBe(false);

    // intentScore < 40 requires low|medium
    expect(
      validateTriageSemantics(
        createValidTriagePayload({ intentScore: 30, priority: 'high' }),
      ).valid,
    ).toBe(false);
    expect(
      validateTriageSemantics(
        createValidTriagePayload({ intentScore: 30, priority: 'urgent' }),
      ).valid,
    ).toBe(false);
    expect(
      validateTriageSemantics(
        createValidTriagePayload({ intentScore: 30, priority: 'low' }),
      ).valid,
    ).toBe(true);

    // Placeholder checks
    for (const token of [
      'TODO',
      'TBD',
      '[Insert company]',
      '{{name}}',
      '<company>',
      'Lorem ipsum dolor',
    ]) {
      expect(findBannedPlaceholder(token)).not.toBeNull();
      const check = validateTriageSemantics(
        createValidTriagePayload({
          humanReviewDraftReply: `Helpful context here with ${token} embedded inside draft reply.`,
        }),
      );
      expect(check.valid).toBe(false);
    }
  });

  it('TC-UNIT-15: validateByokModel accepts valid model IDs and rejects API keys or malformed values with 400', () => {
    expect(validateByokModel('gpt-4o-mini', SYNTHETIC_SK_KEY)).toBe(
      'gpt-4o-mini',
    );
    expect(validateByokModel('openai/gpt-4.1:latest', CUSTOM_NON_SK_KEY)).toBe(
      'openai/gpt-4.1:latest',
    );

    const rejectedModels = [
      SYNTHETIC_SK_KEY,
      'gsk_test_1234567890',
      'AIzaTest12345678901234567',
      'Bearer some-token',
      'gpt 4o invalid space',
      '',
      'a'.repeat(65),
    ];

    for (const badModel of rejectedModels) {
      expect(() => validateByokModel(badModel, SYNTHETIC_SK_KEY)).toThrow(
        ValidationError,
      );
    }

    // Rejects model matching non-sk custom key (trimmed)
    expect(() =>
      validateByokModel('custom-gw-tok', '  custom-gw-tok  '),
    ).toThrow(ValidationError);
  });
});

describe('AI Streaming Triage Service (Zero-Key + BYOK SafeTransport)', () => {
  it('TC-EVAL-01..05: Zero-Key streaming passes strict SSE frame order, Zod, semantic, zero-placeholder, and exact 2-credit accounting across all 5 core sources', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const rateLimiter = new RateLimiter(storage, clock);
    const service = new AiTriageService({
      storage,
      creditService,
      rateLimiter,
      clock,
      zeroKeyChunkDelayMs: 0,
      logger: createLogger({ component: 'test-ai', sink: () => {} }),
    });

    // Untriaged seeded CloudPulse signals covering all 5 core sources:
    // sig_cp_06 (reddit), sig_cp_08 (github_issues), sig_cp_10 (hacker_news),
    // sig_cp_11 (product_hunt), sig_cp_12 (web_community)
    const signalIds = [
      'sig_cp_06',
      'sig_cp_08',
      'sig_cp_10',
      'sig_cp_11',
      'sig_cp_12',
    ];

    for (const signalId of signalIds) {
      const before = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
      const prepared = await service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId,
        actorRole: 'Analyst',
      });

      const events: TriageSseEvent[] = [];
      const outcome = await prepared.run((evt) => events.push(evt));

      expect(outcome.ok).toBe(true);
      expect(outcome.refunded).toBe(false);
      expect(outcome.triage).not.toBeNull();
      expect(outcome.result).not.toBeNull();

      // Strict SSE frame order: meta (1st) -> delta+ -> result -> done (last)
      expect(events[0]?.type).toBe('meta');
      expect(events[events.length - 2]?.type).toBe('result');
      expect(events[events.length - 1]?.type).toBe('done');
      expect(events.some((e) => e.type === 'error')).toBe(false);
      const deltas = events.filter((e) => e.type === 'delta');
      expect(deltas.length).toBeGreaterThanOrEqual(2);
      expect(deltas.some((d) => d.data.channel === 'reasoning')).toBe(true);
      expect(deltas.some((d) => d.data.channel === 'draft')).toBe(true);

      // Strict Zod + semantic + zero-placeholder invariants
      const parsed = TriageResultSchema.parse(outcome.result);
      expect(validateTriageSemantics(parsed).valid).toBe(true);

      // Exact 2-credit accounting & reconciliation
      const after = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
      expect(after.availableBalance).toBe(before.availableBalance - 2);
      expect(after.reservedBalance).toBe(0);

      const ledger = await creditService.getLedger(DEFAULT_TENANT_ID);
      expect(ledger.reconciliation.availableMatches).toBe(true);
      expect(ledger.reconciliation.reservedMatches).toBe(true);
    }

    // Verify MetricForge signal also works cleanly
    const mfPrepared = await service.prepareTriageStream({
      tenantId: METRICFORGE_TENANT_ID,
      signalId: 'sig_mf_04',
      actorRole: 'Owner',
    });
    const mfOutcome = await mfPrepared.run(() => {});
    expect(mfOutcome.ok).toBe(true);
    expect(
      validateTriageSemantics(TriageResultSchema.parse(mfOutcome.result)).valid,
    ).toBe(true);

    // Regression: untrusted http_feed signal.community containing banned placeholders
    // (TODO / {{...}}) must be sanitized so Zero-Key triage still succeeds cleanly.
    const inserted = await storage.insertSignals(DEFAULT_TENANT_ID, [
      {
        id: 'sig_cp_untrusted_feed',
        tenantId: DEFAULT_TENANT_ID,
        monitorId: null,
        jobId: null,
        source: 'http_feed',
        externalId: 'feed-placeholder-community-01',
        url: 'https://feeds.example.com/otel-post',
        author: 'feed_author',
        community: 'TODO {{untrusted-feed}} Feed',
        title: 'TraceGrid ingestion pricing spikes during OTel rollout',
        body: 'Looking for predictable OpenTelemetry ingestion alternatives before renewal.',
        matchedKeywords: ['opentelemetry'],
        competitorMentions: ['TraceGrid'],
        engagementScore: 80,
        publishedAt: clock.now(),
        ingestedAt: clock.now(),
      },
    ]);
    expect(inserted.insertedCount).toBe(1);

    const feedPrepared = await service.prepareTriageStream({
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_untrusted_feed',
      actorRole: 'Owner',
    });
    const feedOutcome = await feedPrepared.run(() => {});
    expect(feedOutcome.ok).toBe(true);
    expect(
      validateTriageSemantics(TriageResultSchema.parse(feedOutcome.result)).valid,
    ).toBe(true);
    expect(JSON.stringify(feedOutcome.result)).not.toContain('TODO');
    expect(JSON.stringify(feedOutcome.result)).not.toContain('{{');
  });

  it('enforces RBAC (403), cross-tenant signal isolation (404), x-byok-model secret check (400), and BYOK query/SSRF check (422) before deducting credits', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const rateLimiter = new RateLimiter(storage, clock);
    const service = new AiTriageService({
      storage,
      creditService,
      rateLimiter,
      clock,
      byokDnsLookup: PUBLIC_DNS,
      logger: createLogger({ component: 'test-ai', sink: () => {} }),
    });

    const before = await creditService.getCreditSummary(DEFAULT_TENANT_ID);

    // Viewer -> 403
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Viewer',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Cross-tenant signal -> 404
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_mf_01',
        actorRole: 'Owner',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    // Secret in x-byok-model -> 400
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
        byok: {
          apiKey: SYNTHETIC_SK_KEY,
          model: SYNTHETIC_SK_KEY,
        },
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Query smuggling on x-byok-base-url -> 422 SSRF_BLOCKED
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
        byok: {
          apiKey: SYNTHETIC_SK_KEY,
          baseUrl: 'https://api.example.com/v1?redirect=evil',
          model: 'gpt-4o-mini',
        },
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'SSRF_BLOCKED' });

    // Private IP base URL -> 422 SSRF_BLOCKED
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
        byok: {
          apiKey: SYNTHETIC_SK_KEY,
          baseUrl: 'https://169.254.169.254/v1',
          model: 'gpt-4o-mini',
        },
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'SSRF_BLOCKED' });

    // Single-label internal host -> 422 SSRF_BLOCKED
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
        byok: {
          apiKey: SYNTHETIC_SK_KEY,
          baseUrl: 'https://postgres/v1',
          model: 'gpt-4o-mini',
        },
      }),
    ).rejects.toMatchObject({ statusCode: 422, code: 'SSRF_BLOCKED' });

    const after = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
    expect(after.availableBalance).toBe(before.availableBalance);
    expect(after.reservedBalance).toBe(0);
  });

  it('TC-UNIT-04: rejects concurrent same-signal triage with 409 TRIAGE_IN_PROGRESS, unblocks after expires_at sweep, and refuses to persist free ai_triages if reservation was already refunded', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const rateLimiter = new RateLimiter(storage, clock);
    const service = new AiTriageService({
      storage,
      creditService,
      rateLimiter,
      clock,
      zeroKeyChunkDelayMs: 0,
      logger: createLogger({ component: 'test-ai', sink: () => {} }),
    });

    // Reserve first triage on sig_cp_06 (not yet run)
    const first = await service.prepareTriageStream({
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_06',
      actorRole: 'Owner',
    });

    // Concurrent second request on same signal -> 409 TRIAGE_IN_PROGRESS
    await expect(
      service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'TRIAGE_IN_PROGRESS',
    });
    expect(ConflictError).toBeDefined();

    // Advance past 60_000ms TTL -> expiry sweep refunds first reservation!
    clock.advanceMs(61_000);
    const sweep = await creditService.sweepExpiredReservations({
      tenantId: DEFAULT_TENANT_ID,
    });
    expect(sweep.refundedCount).toBe(1);
    expect(sweep.refundedReservationIds).toEqual([first.reservationId]);

    // Running the stale `first` stream whose reservation is already refunded
    // MUST NOT persist a free ai_triages row!
    const staleEvents: TriageSseEvent[] = [];
    const staleOutcome = await first.run((e) => staleEvents.push(e));
    expect(staleOutcome.ok).toBe(false);
    expect(staleOutcome.triage).toBeNull();
    expect(staleOutcome.refunded).toBe(true);
    expect(
      await storage.getAiTriageBySignalId(DEFAULT_TENANT_ID, 'sig_cp_06'),
    ).toBeNull();

    // Signal is immediately unblocked for a fresh triage
    const second = await service.prepareTriageStream({
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_06',
      actorRole: 'Owner',
    });
    const secondOutcome = await second.run(() => {});
    expect(secondOutcome.ok).toBe(true);
    expect(
      await storage.getAiTriageBySignalId(DEFAULT_TENANT_ID, 'sig_cp_06'),
    ).not.toBeNull();
  });

  it('streams BYOK OpenAI-compatible SSE and JSON completions cleanly through SafeTransport underneath safeFetch', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const rateLimiter = new RateLimiter(storage, clock);

    let capturedHeaders: Record<string, string> = {};
    let capturedUrl = '';
    let upstreamCanceledOnDone = false;

    const sseTransport: SafeTransport = async (req) => {
      capturedHeaders = req.headers;
      capturedUrl = req.url.toString();
      const encoder = new TextEncoder();
      const jsonText = JSON.stringify(createValidTriagePayload());
      const mid = Math.floor(jsonText.length / 2);
      const chunks = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(0, mid) } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(mid) } }] })}\n\n`,
        'data: [DONE]\n\n',
      ];
      let idx = 0;
      const keepAliveStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (idx < chunks.length) {
            controller.enqueue(encoder.encode(chunks[idx]!));
            idx += 1;
          }
          // Intentionally keep stream open after [DONE] to verify client cancels cleanly.
        },
        cancel() {
          upstreamCanceledOnDone = true;
        },
      });
      return {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        body: keepAliveStream,
      };
    };

    const service = new AiTriageService({
      storage,
      creditService,
      rateLimiter,
      clock,
      byokTransport: sseTransport,
      byokDnsLookup: PUBLIC_DNS,
      logger: createLogger({ component: 'test-ai', sink: () => {} }),
    });

    const before = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
    const prepared = await service.prepareTriageStream({
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_06',
      actorRole: 'Owner',
      byok: {
        apiKey: SYNTHETIC_SK_KEY,
        baseUrl: 'https://gateway.example.com/v1',
        model: 'gpt-4o-mini',
      },
    });

    const sseOutput = await readReadableStreamText(prepared.toReadableStream());
    expect(upstreamCanceledOnDone).toBe(true);
    expect(capturedUrl).toBe('https://gateway.example.com/v1/chat/completions');
    expect(capturedHeaders['Accept-Encoding']).toBe('identity');
    expect(capturedHeaders['Authorization']).toBe(`Bearer ${SYNTHETIC_SK_KEY}`);
    expect(sseOutput).toContain('event: meta\n');
    expect(sseOutput).toContain('event: delta\n');
    expect(sseOutput).toContain('event: result\n');
    expect(sseOutput).toContain('event: done\n');
    assertNoSecretLeak(sseOutput, [SYNTHETIC_SK_KEY]);

    const after = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
    expect(after.availableBalance).toBe(before.availableBalance - 2);
    expect(after.reservedBalance).toBe(0);

    // JSON completion fallback (application/json)
    const jsonTransport: SafeTransport = async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: makeTextStream([
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(createValidTriagePayload()),
              },
            },
          ],
        }),
      ]),
    });

    const jsonService = new AiTriageService({
      storage,
      creditService,
      rateLimiter,
      clock,
      byokTransport: jsonTransport,
      byokDnsLookup: PUBLIC_DNS,
      logger: createLogger({ component: 'test-ai', sink: () => {} }),
    });

    const prepJson = await jsonService.prepareTriageStream({
      tenantId: DEFAULT_TENANT_ID,
      signalId: 'sig_cp_07',
      actorRole: 'Analyst',
      byok: {
        apiKey: CUSTOM_NON_SK_KEY,
        baseUrl: 'https://gateway.example.com/v1',
        model: 'custom-model-v1',
      },
    });
    const jsonOutcome = await prepJson.run(() => {});
    expect(jsonOutcome.ok).toBe(true);
    expect(jsonOutcome.triage?.modelMode).toBe('byok');
    expect(jsonOutcome.triage?.modelId).toBe('custom-model-v1');
  });

  it('TC-UNIT-15 regression: scrubs BYOK 200 OK JSON output echoing sk- and custom non-sk keys before SSE emission and ai_triages DB persistence', async () => {
    const bothKeys = [SYNTHETIC_SK_KEY, CUSTOM_NON_SK_KEY];

    for (const [idx, apiKey] of bothKeys.entries()) {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const storage = new MemoryStorageAdapter({ clock });
      const creditService = new CreditService(storage, clock);
      const rateLimiter = new RateLimiter(storage, clock);

      const echoingPayload = createValidTriagePayload({
        painPoints: [
          `Upstream echoed token ${apiKey} inside pain point diagnostics`,
          `Encoded credential ${encodeURIComponent(apiKey.trim())} echoed alongside billing overages`,
        ],
        recommendedAngle: `Lead with predictable OTLP spend caps while scrubbing ${apiKey.trim()} from gateway metadata.`,
        humanReviewDraftReply: `Thanks for sharing your migration constraints around ${apiKey} and OpenTelemetry collector scaling. Happy to share a benchmark checklist tailored to your setup.`,
      });

      const echoTransport: SafeTransport = async () => ({
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        body: makeOpenAiSseStream(echoingPayload),
      });

      const service = new AiTriageService({
        storage,
        creditService,
        rateLimiter,
        clock,
        byokTransport: echoTransport,
        byokDnsLookup: PUBLIC_DNS,
        logger: createLogger({ component: 'test-byok-200-scrub', sink: () => {} }),
      });

      const signalId = idx === 0 ? 'sig_cp_06' : 'sig_cp_07';
      const prepared = await service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId,
        actorRole: 'Owner',
        byok: {
          apiKey,
          baseUrl: 'https://gateway.example.com/v1',
          model: 'gpt-4o-mini',
        },
      });

      const events: TriageSseEvent[] = [];
      const outcome = await prepared.run((evt) => events.push(evt));
      expect(outcome.ok).toBe(true);
      expect(outcome.triage).not.toBeNull();

      // Assert zero leakage across ALL SSE frames (meta, delta, result, done)
      assertNoSecretLeak(JSON.stringify(events), [apiKey]);
      expect(JSON.stringify(events)).toContain('[REDACTED]');

      // Assert zero leakage in persisted ai_triages DB record
      const persisted = await storage.getAiTriageBySignalId(
        DEFAULT_TENANT_ID,
        signalId,
      );
      expect(persisted).not.toBeNull();
      assertNoSecretLeak(JSON.stringify(persisted), [apiKey]);
      expect(persisted!.painPoints.join(' ')).toContain('[REDACTED]');
      expect(persisted!.recommendedAngle).toContain('[REDACTED]');
      expect(persisted!.humanReviewDraftReply).toContain('[REDACTED]');
    }
  });

  it('TC-EVAL-06 & TC-UNIT-15: atomically refunds credits & scrubs BOTH sk- and non-sk custom keys across HTTP 401/500, 302 redirect (0 follow-up), 200 text/html, oversize >256 KiB, timeout, malformed JSON, semantic/placeholder errors, aborts, double-fire cancel, and post-commit cancel no-op', async () => {
    const capturedLogs: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        capturedLogs.push(String(chunk));
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        capturedLogs.push(String(chunk));
        return true;
      });
    const consoleErrSpy = vi
      .spyOn(console, 'error')
      .mockImplementation((...args: unknown[]) => {
        capturedLogs.push(args.map(String).join(' '));
      });

    try {
      const bothKeys = [SYNTHETIC_SK_KEY, CUSTOM_NON_SK_KEY];
      let redirectCalls = 0;

      const faultScenarios: Array<{
        name: string;
        apiKey: string;
        transport: SafeTransport;
        extraAssert?: () => void;
      }> = [
        {
          name: 'HTTP 401 echoing sk- key',
          apiKey: SYNTHETIC_SK_KEY,
          transport: async () => ({
            status: 401,
            headers: { 'content-type': 'application/json' },
            body: makeTextStream([
              `Invalid auth key ${SYNTHETIC_SK_KEY} and encoded ${encodeURIComponent(SYNTHETIC_SK_KEY)}`,
            ]),
          }),
        },
        {
          name: 'HTTP 500 echoing arbitrary non-sk custom gateway key with whitespace & regex metachars',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => ({
            status: 500,
            headers: { 'content-type': 'application/json' },
            body: makeTextStream([
              `Upstream error for key "${CUSTOM_NON_SK_KEY}" trimmed=${CUSTOM_NON_SK_KEY.trim()} encoded=${encodeURIComponent(CUSTOM_NON_SK_KEY.trim())}`,
            ]),
          }),
        },
        {
          name: 'HTTP 401 error body with non-sk custom key spanning 300-char slice boundary',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => ({
            status: 401,
            headers: { 'content-type': 'application/json' },
            body: makeTextStream([
              `${'A'.repeat(288)}${CUSTOM_NON_SK_KEY.trim()} trailing diagnostics after offset 300`,
            ]),
          }),
        },
        {
          name: 'HTTP 500 error body with sk- key spanning 300-char slice boundary',
          apiKey: SYNTHETIC_SK_KEY,
          transport: async () => ({
            status: 500,
            headers: { 'content-type': 'application/json' },
            body: makeTextStream([
              `${'B'.repeat(290)}${SYNTHETIC_SK_KEY} trailing diagnostics after offset 300`,
            ]),
          }),
        },
        {
          name: '302 redirect (0 follow-up, 0 auth forward)',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => {
            redirectCalls += 1;
            return {
              status: 302,
              headers: {
                location: 'https://evil.example/steal-auth',
              },
              body: makeTextStream([]),
            };
          },
          extraAssert: () => {
            expect(redirectCalls).toBe(1);
          },
        },
        {
          name: '200 text/html Content-Type mismatch',
          apiKey: SYNTHETIC_SK_KEY,
          transport: async () => ({
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
            body: makeTextStream([
              `<html><body>Error page ${SYNTHETIC_SK_KEY}</body></html>`,
            ]),
          }),
        },
        {
          name: 'Oversize stream > 256 KiB',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => ({
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
            body: makeTextStream([
              'data: ' + 'x'.repeat(150 * 1024) + '\n\n',
              'data: ' + 'y'.repeat(150 * 1024) + '\n\n',
            ]),
          }),
        },
        {
          name: 'Upstream timeout error echoing key',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => {
            throw new Error(
              `ETIMEDOUT connecting with bearer ${CUSTOM_NON_SK_KEY.trim()}`,
            );
          },
        },
        {
          name: 'Malformed SSE JSON',
          apiKey: SYNTHETIC_SK_KEY,
          transport: async () => ({
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
            body: makeTextStream(['data: {not-valid-json\n\n']),
          }),
        },
        {
          name: 'Invalid Zod schema output',
          apiKey: SYNTHETIC_SK_KEY,
          transport: async () => ({
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
            body: makeOpenAiSseStream({ intentScore: 999, priority: 'high' }),
          }),
        },
        {
          name: 'Semantic violation (intentScore 95 with priority low)',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => ({
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
            body: makeOpenAiSseStream(
              createValidTriagePayload({ intentScore: 95, priority: 'low' }),
            ),
          }),
        },
        {
          name: 'Placeholder violation (TODO inside draft)',
          apiKey: CUSTOM_NON_SK_KEY,
          transport: async () => ({
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
            body: makeOpenAiSseStream(
              createValidTriagePayload({
                humanReviewDraftReply:
                  'TODO: replace this draft reply before sharing with the buyer.',
              }),
            ),
          }),
        },
      ];

      for (const scenario of faultScenarios) {
        const clock = new FakeClock('2026-12-30T12:00:00.000Z');
        const storage = new MemoryStorageAdapter({ clock });
        const creditService = new CreditService(storage, clock);
        const rateLimiter = new RateLimiter(storage, clock);
        const logger = createLogger({ component: 'test-byok-fault' });

        const service = new AiTriageService({
          storage,
          creditService,
          rateLimiter,
          clock,
          logger,
          byokTransport: scenario.transport,
          byokDnsLookup: PUBLIC_DNS,
        });

        const before = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
        const prepared = await service.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
          byok: {
            apiKey: scenario.apiKey,
            baseUrl: 'https://gateway.example.com/v1',
            model: 'gpt-4o-mini',
          },
        });

        const events: TriageSseEvent[] = [];
        const outcome = await prepared.run((evt) => events.push(evt));

        expect(outcome.ok, scenario.name).toBe(false);
        expect(outcome.refunded, scenario.name).toBe(true);
        expect(outcome.triage, scenario.name).toBeNull();

        const errorEvt = events.find((e) => e.type === 'error');
        expect(errorEvt, scenario.name).toBeDefined();
        if (errorEvt && errorEvt.type === 'error') {
          expect(errorEvt.data.refunded).toBe(true);
        }

        const after = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
        expect(after.availableBalance, scenario.name).toBe(
          before.availableBalance,
        );
        expect(after.reservedBalance, scenario.name).toBe(0);
        expect(after.effectiveMonthlySpent, scenario.name).toBe(
          before.effectiveMonthlySpent,
        );

        // Zero ai_triages row persisted
        expect(
          await storage.getAiTriageBySignalId(DEFAULT_TENANT_ID, 'sig_cp_06'),
          scenario.name,
        ).toBeNull();

        // Zero secret leaks across SSE frames, ledger metadata, and audit logs
        const serializedFrames = JSON.stringify(events);
        assertNoSecretLeak(serializedFrames, bothKeys);
        // Also ensure no partial prefix of the 300-char-boundary secrets leaked!
        expect(serializedFrames).not.toContain('custom-gw-to');
        expect(serializedFrames).not.toContain('sk-test-ev');

        const ledger = await creditService.getLedger(DEFAULT_TENANT_ID);
        assertNoSecretLeak(JSON.stringify(ledger.entries), bothKeys);

        const auditLogs = await storage.listAuditLogs(DEFAULT_TENANT_ID);
        assertNoSecretLeak(JSON.stringify(auditLogs), bothKeys);

        scenario.extraAssert?.();
      }

      // Check captured stdout/stderr/console logs contain ZERO secret occurrences or boundary prefixes
      const joinedLogs = capturedLogs.join('\n');
      assertNoSecretLeak(joinedLogs, bothKeys);
      expect(joinedLogs).not.toContain('custom-gw-to');
      expect(joinedLogs).not.toContain('sk-test-ev');

      // --- BYOK mid-stream AbortController.abort() regression (TC-EVAL-06(e)) ---
      {
        const clock = new FakeClock('2026-12-30T12:00:00.000Z');
        const storage = new MemoryStorageAdapter({ clock });
        const creditService = new CreditService(storage, clock);
        const rateLimiter = new RateLimiter(storage, clock);
        let capturedUpstreamSignal: AbortSignal | undefined;

        const slowByokTransport: SafeTransport = async (req) => {
          capturedUpstreamSignal = req.signal;
          const encoder = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: '{"intentScore":88,' } }] })}\n\n`,
                ),
              );
              const onAbort = (): void => {
                controller.error(
                  new Error(
                    `Upstream aborted with token ${CUSTOM_NON_SK_KEY.trim()}`,
                  ),
                );
              };
              if (req.signal?.aborted) {
                onAbort();
              } else {
                req.signal?.addEventListener('abort', onAbort, { once: true });
              }
            },
          });
          return {
            status: 200,
            headers: { 'content-type': 'text/event-stream; charset=utf-8' },
            body,
          };
        };

        const byokAbortService = new AiTriageService({
          storage,
          creditService,
          rateLimiter,
          clock,
          byokTransport: slowByokTransport,
          byokDnsLookup: PUBLIC_DNS,
          logger: createLogger({ component: 'test-byok-abort' }),
        });

        const beforeByokAbort = await creditService.getCreditSummary(
          DEFAULT_TENANT_ID,
        );
        const prepByokAbort = await byokAbortService.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
          byok: {
            apiKey: CUSTOM_NON_SK_KEY,
            baseUrl: 'https://gateway.example.com/v1',
            model: 'gpt-4o-mini',
          },
        });

        const byokAc = new AbortController();
        const byokAbortEvents: TriageSseEvent[] = [];
        const byokAbortOutcome = await prepByokAbort.run(
          (evt) => {
            byokAbortEvents.push(evt);
            if (evt.type === 'delta' && evt.data.seq === 1) {
              byokAc.abort();
            }
          },
          { abortSignal: byokAc.signal },
        );

        expect(capturedUpstreamSignal?.aborted).toBe(true);
        expect(byokAbortOutcome.ok).toBe(false);
        expect(byokAbortOutcome.refunded).toBe(true);
        expect(
          await storage.getAiTriageBySignalId(DEFAULT_TENANT_ID, 'sig_cp_06'),
        ).toBeNull();

        const afterByokAbort = await creditService.getCreditSummary(
          DEFAULT_TENANT_ID,
        );
        expect(afterByokAbort.availableBalance).toBe(
          beforeByokAbort.availableBalance,
        );
        expect(afterByokAbort.reservedBalance).toBe(0);
        assertNoSecretLeak(JSON.stringify(byokAbortEvents), [CUSTOM_NON_SK_KEY]);
        assertNoSecretLeak(capturedLogs.join('\n'), [CUSTOM_NON_SK_KEY]);
      }

      // --- Abort scenarios: Zero-Key mid-stream abort, double-fire abort+cancel, post-commit cancel no-op ---
      {
        const clock = new FakeClock('2026-12-30T12:00:00.000Z');
        const storage = new MemoryStorageAdapter({ clock });
        const creditService = new CreditService(storage, clock);
        const rateLimiter = new RateLimiter(storage, clock);
        const service = new AiTriageService({
          storage,
          creditService,
          rateLimiter,
          clock,
          zeroKeyChunkDelayMs: 25,
          logger: createLogger({ component: 'test-abort', sink: () => {} }),
        });

        // 1. Zero-Key mid-stream abort refunds 2 credits, writes zero triage, signal remains immediately re-triageable
        const beforeAbort = await creditService.getCreditSummary(
          DEFAULT_TENANT_ID,
        );
        const prepAbort = await service.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
        });

        const abortController = new AbortController();
        const abortEvents: TriageSseEvent[] = [];
        const abortOutcome = await prepAbort.run(
          (evt) => {
            abortEvents.push(evt);
            if (evt.type === 'delta' && evt.data.seq === 1) {
              abortController.abort();
            }
          },
          { abortSignal: abortController.signal },
        );

        expect(abortOutcome.ok).toBe(false);
        expect(abortOutcome.refunded).toBe(true);
        expect(
          await storage.getAiTriageBySignalId(DEFAULT_TENANT_ID, 'sig_cp_06'),
        ).toBeNull();

        const afterAbort = await creditService.getCreditSummary(
          DEFAULT_TENANT_ID,
        );
        expect(afterAbort.availableBalance).toBe(beforeAbort.availableBalance);
        expect(afterAbort.reservedBalance).toBe(0);

        // 2. Double-fire: request.signal abort + ReadableStream.cancel() writes strictly ONE refund ledger row
        const prepDouble = await service.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
        });
        const doubleAc = new AbortController();
        const readable = prepDouble.toReadableStream({
          abortSignal: doubleAc.signal,
        });
        const reader = readable.getReader();
        // Read first frame (meta), then fire BOTH abort and stream cancel simultaneously
        await reader.read();
        doubleAc.abort();
        await Promise.all([
          reader.cancel(),
          prepDouble.settleOrRefundOnce('Explicit secondary cancel'),
        ]);

        const ledgerAfterDouble = await creditService.getLedger(
          DEFAULT_TENANT_ID,
          { entryType: 'refund' },
        );
        const doubleRefunds = ledgerAfterDouble.entries.filter(
          (e) => e.reservationId === prepDouble.reservationId,
        );
        expect(doubleRefunds).toHaveLength(1);
        expect(
          (await creditService.getCreditSummary(DEFAULT_TENANT_ID))
            .availableBalance,
        ).toBe(beforeAbort.availableBalance);

        // 3. Post-commit ReadableStream.cancel() / settleOrRefundOnce() is a safe no-op
        const fastService = new AiTriageService({
          storage,
          creditService,
          rateLimiter,
          clock,
          zeroKeyChunkDelayMs: 0,
          logger: createLogger({ component: 'test-noop', sink: () => {} }),
        });

        const prepCommit = await fastService.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
        });
        const commitText = await readReadableStreamText(
          prepCommit.toReadableStream(),
        );
        expect(commitText).toContain('event: result\n');
        expect(commitText).toContain('event: done\n');

        // Calling settleOrRefundOnce AFTER commit must be a safe no-op!
        const postCommitRefund = await prepCommit.settleOrRefundOnce(
          'Late disconnect after done',
        );
        expect(postCommitRefund).toBe(false);

        const resAfterCommit = await storage.getCreditReservation(
          DEFAULT_TENANT_ID,
          prepCommit.reservationId,
        );
        expect(resAfterCommit?.status).toBe('committed');
        expect(
          (await creditService.getCreditSummary(DEFAULT_TENANT_ID))
            .availableBalance,
        ).toBe(beforeAbort.availableBalance - 2);
        expect(
          await storage.getAiTriageBySignalId(DEFAULT_TENANT_ID, 'sig_cp_06'),
        ).not.toBeNull();
      }

      // Ensure UnprocessableEntityError import is exercised cleanly
      expect(UnprocessableEntityError).toBeDefined();
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      consoleErrSpy.mockRestore();
    }
  });

  it('FIX-05 regression: scrubs sk- and non-sk custom keys split across 3-character SSE token deltas across deltas, result, and DB', async () => {
    const fragmentedSecrets = [
      'sk-test-7777-frag',
      'custom-gw-tok+42(a)[b]',
      'gw-"quoted"\\secret/val',
    ];

    for (const secret of fragmentedSecrets) {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const storage = new MemoryStorageAdapter({ clock });
      const creditService = new CreditService(storage, clock);
      const rateLimiter = new RateLimiter(storage, clock);

      const jsonPayload = JSON.stringify(
        createValidTriagePayload({
          painPoints: [
            `Raw key leak ${secret}`,
            `URI encoded leak ${encodeURIComponent(secret)}`,
          ],
          recommendedAngle: `Address buyer issue without echoing ${secret}`,
          humanReviewDraftReply: `Happy to help your team evaluate deterministic observability (ref ${secret}).`,
        }),
      );

      // Slice entire JSON payload into 3-character BPE-style SSE deltas so every
      // secret is fractured across multiple frames.
      const sseFrames: string[] = [];
      for (let i = 0; i < jsonPayload.length; i += 3) {
        const piece = jsonPayload.slice(i, i + 3);
        sseFrames.push(
          `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
        );
      }
      sseFrames.push('data: [DONE]\n\n');

      const service = new AiTriageService({
        storage,
        creditService,
        rateLimiter,
        clock,
        byokDnsLookup: PUBLIC_DNS,
        byokTransport: async () => ({
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
          body: makeTextStream(sseFrames),
        }),
        logger: createLogger({ component: 'test-fix05', sink: () => {} }),
      });

      const prepared = await service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
        byok: {
          apiKey: secret,
          baseUrl: 'https://gateway.example.com/v1',
          model: 'gpt-4o-mini',
        },
      });

      const events: TriageSseEvent[] = [];
      const outcome = await prepared.run((evt) => events.push(evt));
      expect(outcome.ok).toBe(true);
      expect(outcome.triage).not.toBeNull();

      const deltaTextConcat = events
        .filter(
          (e): e is Extract<TriageSseEvent, { type: 'delta' }> =>
            e.type === 'delta',
        )
        .map((e) => e.data.text)
        .join('');

      const jsonEscaped = JSON.stringify(secret).slice(1, -1);
      const serializedEvents = JSON.stringify(events);
      const persisted = await storage.getAiTriageBySignalId(
        DEFAULT_TENANT_ID,
        'sig_cp_06',
      );
      const serializedPersisted = JSON.stringify(persisted);

      for (const blob of [deltaTextConcat, serializedEvents, serializedPersisted]) {
        expect(blob).not.toContain(secret);
        expect(blob).not.toContain(secret.trim());
        expect(blob).not.toContain(encodeURIComponent(secret.trim()));
        expect(blob).not.toContain(jsonEscaped);
      }
      expect(deltaTextConcat).toContain('[REDACTED]');
    }
  });

  it('FIX-06 regression: emits deterministic HTTP status/code error without echoing masked upstream error body to SSE or stderr', async () => {
    const capturedStderr: string[] = [];
    const stderrSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        capturedStderr.push(String(chunk));
        return true;
      });

    try {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const storage = new MemoryStorageAdapter({ clock });
      const creditService = new CreditService(storage, clock);
      const rateLimiter = new RateLimiter(storage, clock);

      const service = new AiTriageService({
        storage,
        creditService,
        rateLimiter,
        clock,
        byokDnsLookup: PUBLIC_DNS,
        byokTransport: async () => ({
          status: 401,
          headers: { 'content-type': 'application/json' },
          body: makeTextStream([
            JSON.stringify({
              error: {
                message: 'Incorrect API key provided: sk-ab****7890.',
                type: 'invalid_request_error',
                code: 'invalid_api_key',
              },
            }),
          ]),
        }),
        logger: createLogger({ component: 'test-fix06' }),
      });

      const prepared = await service.prepareTriageStream({
        tenantId: DEFAULT_TENANT_ID,
        signalId: 'sig_cp_06',
        actorRole: 'Owner',
        byok: {
          apiKey: 'sk-abcdef1234567890',
          baseUrl: 'https://gateway.example.com/v1',
          model: 'gpt-4o-mini',
        },
      });

      const events: TriageSseEvent[] = [];
      const outcome = await prepared.run((evt) => events.push(evt));
      expect(outcome.ok).toBe(false);
      expect(outcome.refunded).toBe(true);

      const errEvent = events.find(
        (e): e is Extract<TriageSseEvent, { type: 'error' }> =>
          e.type === 'error',
      );
      expect(errEvent?.data.message).toBe(
        'BYOK upstream provider returned HTTP 401 (invalid_api_key).',
      );

      const combinedOutput = `${JSON.stringify(events)}\n${capturedStderr.join('\n')}`;
      expect(combinedOutput).not.toContain('sk-ab');
      expect(combinedOutput).not.toContain('7890');
      expect(combinedOutput).not.toContain('Incorrect API key provided');
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('FIX-14 regression: rejects control-character and >512-char BYOK apiKey pre-flight with 400 VALIDATION_ERROR and 0 credit deduction', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const storage = new MemoryStorageAdapter({ clock });
    const creditService = new CreditService(storage, clock);
    const rateLimiter = new RateLimiter(storage, clock);
    const service = new AiTriageService({
      storage,
      creditService,
      rateLimiter,
      clock,
      byokDnsLookup: PUBLIC_DNS,
      logger: createLogger({ component: 'test-fix14', sink: () => {} }),
    });

    const beforeBalance = (
      await creditService.getCreditSummary(DEFAULT_TENANT_ID)
    ).availableBalance;

    const badKeys = [
      'sk-test-valid\r\nX-Injected: 1',
      'sk-test-newline\nvalue',
      'sk-test-null\u0000byte',
      `sk-test-${'x'.repeat(510)}`,
    ];

    for (const badKey of badKeys) {
      await expect(
        service.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
          byok: {
            apiKey: badKey,
            baseUrl: 'https://gateway.example.com/v1',
            model: 'gpt-4o-mini',
          },
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
    }

    const afterSummary = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
    expect(afterSummary.availableBalance).toBe(beforeBalance);
    expect(afterSummary.reservedBalance).toBe(0);
  });
});
