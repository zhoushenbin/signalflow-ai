import { describe, expect, it } from 'vitest';
import {
  BUYING_STAGES,
  JOB_STATUSES,
  LEAD_STAGES,
  LEDGER_ENTRY_TYPES,
  PRIORITIES,
  RESERVATION_STATUSES,
  ROLES,
  SIGNAL_SOURCES,
} from '@/core/shared/domain-types';
import {
  AI_ACTION_CREDIT_COSTS,
  SIGNAL_SOURCE_CREDIT_COSTS,
  getAiActionCreditCost,
  getCreditCost,
  getSourceCreditCost,
} from '@/core/shared/pricing';
import {
  ConflictError,
  ForbiddenError,
  InsufficientCreditsError,
  NotFoundError,
  PayloadTooLargeError,
  RateLimitedError,
  ServiceUnavailableError,
  UnprocessableEntityError,
  UpstreamError,
  ValidationError,
  isDomainError,
} from '@/core/shared/errors';
import { FakeClock, formatUtcMonthPeriod } from '@/core/shared/clock';
import { createId } from '@/core/shared/ids';
import { sanitizeText, sanitizeValue } from '@/core/shared/sanitizer';
import { createLogger, type LogLevel } from '@/core/shared/logger';

describe('TC-UNIT-01: Domain enums, pricing, errors, clock, and IDs', () => {
  it('defines all 8 canonical domain enum tuples with exact wire casing', () => {
    expect(ROLES).toEqual(['Owner', 'Analyst', 'Viewer']);
    expect(SIGNAL_SOURCES).toEqual([
      'reddit',
      'github_issues',
      'hacker_news',
      'product_hunt',
      'web_community',
      'http_feed',
    ]);
    expect(JOB_STATUSES).toEqual([
      'queued',
      'running',
      'completed',
      'failed',
      'dead_letter',
      'canceled',
    ]);
    expect(BUYING_STAGES).toEqual([
      'awareness',
      'consideration',
      'evaluation',
      'decision',
    ]);
    expect(PRIORITIES).toEqual(['low', 'medium', 'high', 'urgent']);
    expect(LEAD_STAGES).toEqual([
      'New',
      'Qualified',
      'Contacted',
      'Booked',
      'Archived',
    ]);
    expect(RESERVATION_STATUSES).toEqual(['reserved', 'committed', 'refunded']);
    expect(LEDGER_ENTRY_TYPES).toEqual([
      'grant',
      'reserve',
      'commit',
      'refund',
      'adjustment',
    ]);
  });

  it('defines exact integer weighted credit costs for sources and AI actions', () => {
    expect(SIGNAL_SOURCE_CREDIT_COSTS).toEqual({
      reddit: 3,
      github_issues: 2,
      hacker_news: 2,
      product_hunt: 3,
      web_community: 4,
      http_feed: 3,
    });
    expect(AI_ACTION_CREDIT_COSTS).toEqual({
      ai_triage: 2,
      ai_draft_reply: 1,
    });

    for (const source of SIGNAL_SOURCES) {
      expect(Number.isInteger(getSourceCreditCost(source))).toBe(true);
      expect(getCreditCost(source)).toBe(SIGNAL_SOURCE_CREDIT_COSTS[source]);
    }
    expect(getAiActionCreditCost('ai_triage')).toBe(2);
    expect(getAiActionCreditCost('ai_draft_reply')).toBe(1);
    expect(getCreditCost('ai_triage')).toBe(2);
    expect(getCreditCost('ai_draft_reply')).toBe(1);
  });

  it('maps every DomainError subclass 1:1 to its canonical HTTP status code', () => {
    const cases: Array<{ err: Error; status: number; code: string }> = [
      { err: new ValidationError('bad input'), status: 400, code: 'VALIDATION_ERROR' },
      { err: new InsufficientCreditsError(), status: 402, code: 'INSUFFICIENT_CREDITS' },
      { err: new ForbiddenError(), status: 403, code: 'FORBIDDEN' },
      { err: new NotFoundError(), status: 404, code: 'NOT_FOUND' },
      {
        err: new ConflictError('IDEMPOTENCY_KEY_CONFLICT', 'conflict'),
        status: 409,
        code: 'IDEMPOTENCY_KEY_CONFLICT',
      },
      { err: new PayloadTooLargeError(), status: 413, code: 'VALIDATION_ERROR' },
      {
        err: new UnprocessableEntityError('SSRF_BLOCKED', 'blocked'),
        status: 422,
        code: 'SSRF_BLOCKED',
      },
      {
        err: new RateLimitedError('too many', { retryAfterSeconds: 12, limit: 3 }),
        status: 429,
        code: 'RATE_LIMITED',
      },
      { err: new UpstreamError(), status: 502, code: 'UPSTREAM_ERROR' },
      { err: new ServiceUnavailableError(), status: 503, code: 'SERVICE_UNAVAILABLE' },
    ];

    for (const { err, status, code } of cases) {
      expect(isDomainError(err)).toBe(true);
      if (isDomainError(err)) {
        expect(err.statusCode).toBe(status);
        expect(err.code).toBe(code);
      }
    }
    expect(isDomainError(new Error('plain'))).toBe(false);
  });

  it('advances FakeClock deterministically and formats UTC YYYY-MM periods', () => {
    const clock = new FakeClock('2026-12-31T23:55:00.000Z');
    expect(formatUtcMonthPeriod(clock.now())).toBe('2026-12');

    clock.advanceMinutes(10);
    expect(clock.now().toISOString()).toBe('2027-01-01T00:05:00.000Z');
    expect(formatUtcMonthPeriod(clock.now())).toBe('2027-01');

    clock.advanceDays(31);
    expect(formatUtcMonthPeriod(clock.now())).toBe('2027-02');
  });

  it('generates prefixed unique IDs for all domain entities', () => {
    const prefixes = [
      'res',
      'led',
      'mon',
      'job',
      'sig',
      'tri',
      'lead',
      'aud',
      'treq',
    ] as const;

    for (const prefix of prefixes) {
      const idA = createId(prefix);
      const idB = createId(prefix);
      expect(idA.startsWith(`${prefix}_`)).toBe(true);
      expect(idB.startsWith(`${prefix}_`)).toBe(true);
      expect(idA).not.toBe(idB);
      expect(idA.length).toBeGreaterThan(prefix.length + 16);
    }
  });

  it('passes PGlite WASM runtime smoke gate (hard-fails in CI or Node < 25)', async (ctx) => {
    const nodeMajor = Number(process.versions.node.split('.')[0] ?? '0');
    const isCi = process.env.CI === 'true';

    let pglite: {
      waitReady: Promise<void>;
      query: (sql: string) => Promise<{ rows: Array<{ ok: number }> }>;
      close: () => Promise<void>;
    } | null = null;
    try {
      const mod = await import('@electric-sql/pglite');
      pglite = new mod.PGlite();
      await pglite.waitReady;
    } catch (error) {
      if (pglite) {
        await pglite.close().catch(() => {});
      }
      if (isCi || nodeMajor < 25) {
        throw error;
      }
      ctx.skip(
        `Pre-approved Node ${process.version} local fallback: PGlite WASM failed to initialize (${error instanceof Error ? error.message : String(error)})`,
      );
      return;
    }

    try {
      const result = await pglite.query('SELECT 1 AS ok');
      expect(result.rows[0]?.ok).toBe(1);
    } finally {
      await pglite.close();
    }
  });
});

describe('TC-UNIT-15: Unified secret sanitizer and recursive structured logger', () => {
  it('scrubs raw, trimmed, and URI-encoded secrets with regex metacharacters via literal matching', () => {
    const skSecret = 'sk-test-a+b(c)[d]';
    const customGatewaySecret = '  custom-gw-tok+42(a)[b]  ';
    const customTrimmed = customGatewaySecret.trim();

    const text = [
      `rawSk=${skSecret}`,
      `encSk=${encodeURIComponent(skSecret)}`,
      `rawGw=${customGatewaySecret}`,
      `trimGw=${customTrimmed}`,
      `encGw=${encodeURIComponent(customTrimmed)}`,
    ].join(' | ');

    const scrubbed = sanitizeText(text, [skSecret, customGatewaySecret]);
    expect(scrubbed).not.toContain(skSecret);
    expect(scrubbed).not.toContain(encodeURIComponent(skSecret));
    expect(scrubbed).not.toContain(customTrimmed);
    expect(scrubbed).not.toContain(encodeURIComponent(customTrimmed));
    expect(scrubbed).toContain('[REDACTED]');
  });

  it('leaves text unaltered when given empty or whitespace-only secrets', () => {
    const sample = 'Request failed with %20 encoded space';
    expect(sanitizeText(sample, ['', ' ', '   ', '\t\n', undefined])).toBe(sample);
  });

  it('redacts Bearer, sk-, gsk_, and AIza patterns without hardcoding live key literals', () => {
    const fakeBearer = 'Bearer ' + 'tok_' + 'sample123456';
    const fakeSk = 'sk-' + 'fake' + 'AbCdEf123456';
    const fakeGsk = 'gsk_' + 'fake' + 'AbCdEf123456';
    const fakeAiza = 'AIza' + 'X'.repeat(24);

    const input = `headers: ${fakeBearer}; k1=${fakeSk}; k2=${fakeGsk}; k3=${fakeAiza}`;
    const scrubbed = sanitizeText(input);

    expect(scrubbed).not.toContain('sample123456');
    expect(scrubbed).not.toContain(fakeSk);
    expect(scrubbed).not.toContain(fakeGsk);
    expect(scrubbed).not.toContain(fakeAiza);
    expect(scrubbed).toContain('Bearer [REDACTED]');
  });

  it('recursively sanitizes nested Error.cause chains, stacks, metadata, and circular references', () => {
    const customKey = '  custom-gw-tok+42(a)[b]  ';
    const rootCause = new Error(
      `Upstream rejected token ${customKey.trim()} (${encodeURIComponent(customKey.trim())})`,
    );
    const outerError = new Error(`Request failed with ${customKey}`, { cause: rootCause });
    const cyclic: Record<string, unknown> = { secret: customKey.trim() };
    cyclic.self = cyclic;

    const value = sanitizeValue(
      { error: outerError, cyclic },
      { secrets: [customKey], maxDepth: 6 },
    ) as Record<string, unknown>;

    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain(customKey.trim());
    expect(serialized).not.toContain(encodeURIComponent(customKey.trim()));
    expect(serialized).toContain('[Circular]');
    expect(serialized).toContain('[REDACTED]');

    const captured: Array<{ line: string; level: LogLevel }> = [];
    const testLogger = createLogger({
      level: 'debug',
      component: 'unit-test',
      secrets: [customKey],
      sink: (line, level) => captured.push({ line, level }),
    });

    testLogger.error(`Failed call with ${customKey.trim()}`, { err: outerError });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.level).toBe('error');
    const line = captured[0]?.line ?? '';
    expect(line).not.toContain(customKey.trim());
    expect(line).not.toContain(encodeURIComponent(customKey.trim()));
    const parsed = JSON.parse(line) as { level: string; component: string; message: string; meta: unknown };
    expect(parsed.level).toBe('error');
    expect(parsed.component).toBe('unit-test');
    expect(parsed.message).toContain('[REDACTED]');
  });

  it('FIX-06 regression: scrubs JSON-escaped custom keys, masked-prefix/suffix echoes, and URI userinfo passwords', () => {
    const jsonSpecialKey = 'gw-key-"quote"\\slash/end';
    const customKey = '  custom-gw-tok+42(a)[b]  ';
    const jsonEscapedKey = JSON.stringify(jsonSpecialKey).slice(1, -1);
    const jsonEscapedSlashKey = jsonEscapedKey.replace(/\//g, '\\/');

    const text = [
      `json=${jsonEscapedKey}`,
      `jsonSlash=${jsonEscapedSlashKey}`,
      'openaiMasked=Incorrect API key provided: sk-ab****7890.',
      'customMasked=Gateway rejected custom-g****a)[b] and custom-g...b]',
      'db=postgresql://dbadmin:supersecretpass@db.internal:5432/signalflow',
    ].join(' | ');

    const scrubbed = sanitizeText(text, [jsonSpecialKey, customKey]);
    expect(scrubbed).not.toContain(jsonEscapedKey);
    expect(scrubbed).not.toContain(jsonEscapedSlashKey);
    expect(scrubbed).not.toContain('sk-ab');
    expect(scrubbed).not.toContain('7890');
    expect(scrubbed).not.toContain('custom-g');
    expect(scrubbed).not.toContain('a)[b]');
    expect(scrubbed).not.toContain('supersecretpass');
    expect(scrubbed).toContain(
      'postgresql://dbadmin:[REDACTED]@db.internal:5432/signalflow',
    );
  });
});
