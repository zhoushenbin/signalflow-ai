import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET as getCompetitors } from '@/app/api/competitors/route';
import { GET as getHealth } from '@/app/api/health/route';
import { POST as cancelJobRoute } from '@/app/api/jobs/[id]/cancel/route';
import { POST as retryJobRoute } from '@/app/api/jobs/[id]/retry/route';
import { POST as processJobsRoute } from '@/app/api/jobs/process/route';
import { GET as getJobs } from '@/app/api/jobs/route';
import {
  GET as getLeadDetail,
  PATCH as patchLead,
} from '@/app/api/leads/[id]/route';
import { GET as exportLeadsRoute } from '@/app/api/leads/export/route';
import { GET as getLeads, POST as postLead } from '@/app/api/leads/route';
import { PATCH as patchMonitor } from '@/app/api/monitors/[id]/route';
import { POST as runMonitorRoute } from '@/app/api/monitors/[id]/run/route';
import { GET as getMonitors, POST as postMonitor } from '@/app/api/monitors/route';
import { GET as getOverview } from '@/app/api/overview/route';
import { POST as resetSessionRoute } from '@/app/api/session/reset/route';
import { GET as getSession, PATCH as patchSession } from '@/app/api/session/route';
import { POST as approveReplyRoute } from '@/app/api/signals/[id]/approve-reply/route';
import { POST as promoteSignalRoute } from '@/app/api/signals/[id]/promote/route';
import { POST as streamTriageRoute } from '@/app/api/signals/[id]/triage/stream/route';
import { GET as getSignals } from '@/app/api/signals/route';
import { GET as getCredits } from '@/app/api/workspace/credits/route';
import { GET as getLedger } from '@/app/api/workspace/ledger/route';
import { PATCH as patchSettings } from '@/app/api/workspace/settings/route';
import {
  ConnectorRegistry,
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
  MemoryStorageAdapter,
  PostgresStorageAdapter,
  QueueEngine,
  TriageResultSchema,
  UpstreamError,
  createDefaultConnectorRegistry,
  getMemorySessionStore,
  resetGlobalMemorySessionStoreForTests,
  resetPostgresDemoData,
  seedPostgresIfEmpty,
  type AppDatabase,
  type DnsLookupFn,
  type SafeTransport,
  type SignalConnector,
  type StorageAdapter,
} from '@/core';
import * as schema from '@/core/storage/postgres/schema';
import { scheduleMemorySessionDrain } from '@/lib/api/memory-worker';
import {
  DEMO_SESSION_COOKIE,
  MINTED_SESSION_COOKIE_REGEX,
  PG_CONTEXT_COOKIE,
  clearPgPreferenceMapForTests,
  encodePgContextCookieValue,
  parseCookieHeader,
  setApiRuntimeOverrides,
} from '@/lib/api/session';

const BASE_URL = 'http://127.0.0.1:3101';
const CUSTOM_NON_SK_KEY = '  custom-gw-tok+42(a)[b]  ';
const SYNTHETIC_SK_KEY = 'sk-test-api-7777';

const publicDnsLookup: DnsLookupFn = async () => [
  { address: '93.184.216.34', family: 4 },
];

function makeReq(
  pathname: string,
  options: {
    method?: string;
    sessionId?: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
    signal?: AbortSignal;
    originUrl?: string;
  } = {},
): Request {
  const headers = new Headers(options.headers);
  if (options.sessionId !== undefined) {
    headers.set('x-demo-session-id', options.sessionId);
  }
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
  }
  const base = options.originUrl ?? BASE_URL;
  return new Request(`${base}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body,
    signal: options.signal,
  });
}

function routeParams(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

interface ParsedSseFrame {
  event: string;
  data: Record<string, unknown>;
}

async function readAllSseFrames(response: Response): Promise<{
  rawText: string;
  frames: ParsedSseFrame[];
}> {
  const rawText = await response.text();
  const frames: ParsedSseFrame[] = [];
  const blocks = rawText.split('\n\n').filter((b) => b.trim().length > 0);
  for (const block of blocks) {
    let event = '';
    let dataLine = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLine += line.slice(5).trim();
      }
    }
    if (event && dataLine) {
      frames.push({
        event,
        data: JSON.parse(dataLine) as Record<string, unknown>,
      });
    }
  }
  return { rawText, frames };
}

function assertNoSecretLeak(text: string, secret: string): void {
  const trimmed = secret.trim();
  const encodedRaw = encodeURIComponent(secret);
  const encodedTrimmed = encodeURIComponent(trimmed);
  expect(text).not.toContain(secret);
  expect(text).not.toContain(trimmed);
  expect(text).not.toContain(encodedRaw);
  expect(text).not.toContain(encodedTrimmed);
}

async function createPgliteAdapter(): Promise<{
  pglite: PGlite;
  db: AppDatabase;
  adapter: PostgresStorageAdapter;
}> {
  const pglite = new PGlite();
  const db = drizzlePglite(pglite, { schema }) as unknown as AppDatabase;
  await migratePglite(drizzlePglite(pglite, { schema }), {
    migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
  });
  await seedPostgresIfEmpty(db);
  const adapter = new PostgresStorageAdapter(db);
  return { pglite, db, adapter };
}

const savedEnv = {
  STORAGE_DRIVER: process.env.STORAGE_DRIVER,
  ALLOW_DEMO_RESET: process.env.ALLOW_DEMO_RESET,
  ALLOW_TEST_QUEUE_PROCESS: process.env.ALLOW_TEST_QUEUE_PROCESS,
  DEMO_WORKER_AUTO_PROCESS: process.env.DEMO_WORKER_AUTO_PROCESS,
  DEMO_JOB_DELAY_MS: process.env.DEMO_JOB_DELAY_MS,
};

function restoreEnv(): void {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

beforeEach(() => {
  restoreEnv();
  process.env.STORAGE_DRIVER = 'memory';
  process.env.DEMO_WORKER_AUTO_PROCESS = 'false';
  setApiRuntimeOverrides({ zeroKeyChunkDelayMs: 5 });
  resetGlobalMemorySessionStoreForTests();
  clearPgPreferenceMapForTests();
});

afterEach(() => {
  setApiRuntimeOverrides(null);
  resetGlobalMemorySessionStoreForTests();
  clearPgPreferenceMapForTests();
  restoreEnv();
});

// ============================================================================
// TC-UNIT-17 — Postgres-Mode Route Handler Security Gates & Static Hygiene
// ============================================================================
describe('TC-UNIT-17: Postgres-mode route gates, sf_pg_ctx hygiene & no-store headers', () => {
  it('never imports next/headers anywhere in src/lib/api/session.ts', () => {
    const sessionSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/api/session.ts'),
      'utf8',
    );
    expect(sessionSource).not.toMatch(/from\s+['"]next\/headers['"]/);
    expect(sessionSource).not.toMatch(/require\(['"]next\/headers['"]\)/);
  });

  it('scrubs /api/health 503 failures with zero connection-string leakage and zero MemoryWorld allocation', async () => {
    process.env.STORAGE_DRIVER = 'postgres';
    const syntheticConnStr = 'postgres://user:pass@db.internal:5432/sf';
    const brokenAdapter = {
      driver: 'postgres' as const,
      async checkHealth(): Promise<boolean> {
        throw new Error(`connect ECONNREFUSED ${syntheticConnStr}`);
      },
    } as unknown as PostgresStorageAdapter;

    setApiRuntimeOverrides({ postgresAdapter: brokenAdapter });

    const res = await getHealth();
    expect(res.status).toBe(503);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = (await res.json()) as {
      error: { code: string; message: string; requestId: string };
    };
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    expect(body.error.message).toBe('Database connectivity check failed');
    const raw = JSON.stringify(body);
    expect(raw).not.toContain('postgres://');
    expect(raw).not.toContain('db.internal');
    expect(raw).not.toContain('user:pass');
    expect(getMemorySessionStore().getSessionCount()).toBe(0);
  });

  it('validates sf_pg_ctx safely, gates session/reset (Owner + ALLOW_DEMO_RESET) & jobs/process, and sets Cache-Control: private, no-store', async () => {
    process.env.STORAGE_DRIVER = 'postgres';
    const { pglite, db, adapter } = await createPgliteAdapter();
    try {
      setApiRuntimeOverrides({
        postgresAdapter: adapter,
        postgresResetFn: async () => {
          await resetPostgresDemoData(db);
        },
      });

      // Healthy /api/health in postgres mode
      const healthRes = await getHealth();
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get('cache-control')).toBe('private, no-store');
      const healthJson = (await healthRes.json()) as {
        status: string;
        driver: string;
        dbConnected: boolean;
      };
      expect(healthJson.status).toBe('ok');
      expect(healthJson.driver).toBe('postgres');
      expect(healthJson.dbConnected).toBe(true);

      // Absent sf_pg_ctx defaults safely to CloudPulse / Owner without MemoryWorld
      const defaultRes = await getSession(makeReq('/api/session'));
      expect(defaultRes.status).toBe(200);
      expect(defaultRes.headers.get('cache-control')).toBe('private, no-store');
      const defaultJson = (await defaultRes.json()) as {
        driver: string;
        activeTenantId: string;
        activeRole: string;
      };
      expect(defaultJson.driver).toBe('postgres');
      expect(defaultJson.activeTenantId).toBe(DEFAULT_TENANT_ID);
      expect(defaultJson.activeRole).toBe('Owner');
      expect(defaultRes.headers.get('set-cookie')).toContain(
        `${PG_CONTEXT_COOKIE}=`,
      );
      expect(defaultRes.headers.get('set-cookie')).toContain('HttpOnly');

      // Forged tenantId + valid Viewer role: falls back tenantId to CloudPulse WITHOUT escalating Viewer to Owner!
      const forgedTenantCookie = encodePgContextCookieValue({
        activeTenantId: 'tenant_evil_forged',
        activeRole: 'Viewer',
      });
      const forgedTenantRes = await getSession(
        makeReq('/api/session', {
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${forgedTenantCookie}` },
        }),
      );
      expect(forgedTenantRes.status).toBe(200);
      const forgedTenantJson = (await forgedTenantRes.json()) as {
        activeTenantId: string;
        activeRole: string;
      };
      expect(forgedTenantJson.activeTenantId).toBe(DEFAULT_TENANT_ID);
      expect(forgedTenantJson.activeRole).toBe('Viewer');

      // Tampered invalid role ('SuperAdmin') falls back safely to valid Role enum
      const forgedRoleRaw = Buffer.from(
        JSON.stringify({ t: METRICFORGE_TENANT_ID, r: 'SuperAdmin' }),
        'utf8',
      ).toString('base64url');
      const forgedRoleRes = await getSession(
        makeReq('/api/session', {
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${forgedRoleRaw}` },
        }),
      );
      expect(forgedRoleRes.status).toBe(200);
      const forgedRoleJson = (await forgedRoleRes.json()) as {
        activeTenantId: string;
        activeRole: string;
      };
      expect(forgedRoleJson.activeTenantId).toBe(METRICFORGE_TENANT_ID);
      expect(forgedRoleJson.activeRole).toBe('Owner');

      // Corrupted garbage sf_pg_ctx falls back cleanly
      const corruptRes = await getSession(
        makeReq('/api/session', {
          headers: { cookie: `${PG_CONTEXT_COOKIE}=%%%not-base64%%%` },
        }),
      );
      expect(corruptRes.status).toBe(200);

      // x-demo-session-id works via bounded preference map in postgres mode
      const headerPatch = await patchSession(
        makeReq('/api/session', {
          method: 'PATCH',
          sessionId: 'pg-headless-0001',
          body: { activeTenantId: METRICFORGE_TENANT_ID, activeRole: 'Analyst' },
        }),
      );
      expect(headerPatch.status).toBe(200);
      expect(headerPatch.headers.get('set-cookie')).toBeNull();

      // POST /api/session/reset -> 403 when ALLOW_DEMO_RESET is unset/false
      delete process.env.ALLOW_DEMO_RESET;
      const resetDisabledRes = await resetSessionRoute(
        makeReq('/api/session/reset', { method: 'POST' }),
      );
      expect(resetDisabledRes.status).toBe(403);

      // ALLOW_DEMO_RESET=true: Analyst & Viewer STILL get 403; Owner succeeds (200)
      process.env.ALLOW_DEMO_RESET = 'true';
      const analystCookie = encodePgContextCookieValue({
        activeTenantId: DEFAULT_TENANT_ID,
        activeRole: 'Analyst',
      });
      const viewerCookie = encodePgContextCookieValue({
        activeTenantId: DEFAULT_TENANT_ID,
        activeRole: 'Viewer',
      });
      const ownerCookie = encodePgContextCookieValue({
        activeTenantId: DEFAULT_TENANT_ID,
        activeRole: 'Owner',
      });

      const resetAnalystRes = await resetSessionRoute(
        makeReq('/api/session/reset', {
          method: 'POST',
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${analystCookie}` },
        }),
      );
      expect(resetAnalystRes.status).toBe(403);

      const resetViewerRes = await resetSessionRoute(
        makeReq('/api/session/reset', {
          method: 'POST',
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${viewerCookie}` },
        }),
      );
      expect(resetViewerRes.status).toBe(403);

      const resetOwnerRes = await resetSessionRoute(
        makeReq('/api/session/reset', {
          method: 'POST',
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${ownerCookie}` },
        }),
      );
      expect(resetOwnerRes.status).toBe(200);

      // POST /api/jobs/process -> 403 unless ALLOW_TEST_QUEUE_PROCESS=true
      delete process.env.ALLOW_TEST_QUEUE_PROCESS;
      const procDenied = await processJobsRoute(
        makeReq('/api/jobs/process', {
          method: 'POST',
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${ownerCookie}` },
          body: { maxJobs: 2 },
        }),
      );
      expect(procDenied.status).toBe(403);

      process.env.ALLOW_TEST_QUEUE_PROCESS = 'true';
      const procAllowed = await processJobsRoute(
        makeReq('/api/jobs/process', {
          method: 'POST',
          headers: { cookie: `${PG_CONTEXT_COOKIE}=${ownerCookie}` },
          body: { maxJobs: 2 },
        }),
      );
      expect(procAllowed.status).toBe(200);
      expect(procAllowed.headers.get('cache-control')).toBe('private, no-store');

      // Check Cache-Control: private, no-store across read JSON routes
      for (const res of await Promise.all([
        getOverview(makeReq('/api/overview')),
        getMonitors(makeReq('/api/monitors')),
        getJobs(makeReq('/api/jobs')),
        getCompetitors(makeReq('/api/competitors')),
        getSignals(makeReq('/api/signals')),
        getLeads(makeReq('/api/leads')),
        getCredits(makeReq('/api/workspace/credits')),
        getLedger(makeReq('/api/workspace/ledger')),
      ])) {
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('private, no-store');
      }

      // STRICT: zero MemoryWorld sessions ever allocated in postgres mode
      expect(getMemorySessionStore().getSessionCount()).toBe(0);
    } finally {
      await pglite.close();
    }
  });
});

// ============================================================================
// TC-API-01 — Health, Session Cookie Hygiene & Non-Fixation
// ============================================================================
describe('TC-API-01: Health check, cookie hygiene, Secure flag & zero-allocation guards', () => {
  it('returns /api/health without allocating MemoryWorld and enforces session cookie hygiene', async () => {
    const healthRes = await getHealth();
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('cache-control')).toBe('private, no-store');
    expect(healthRes.headers.get('set-cookie')).toBeNull();
    const health = (await healthRes.json()) as {
      status: string;
      driver: string;
      port: number;
      dbConnected: boolean;
    };
    expect(health.status).toBe('ok');
    expect(health.driver).toBe('memory');
    expect(health.port).toBe(3101);
    expect(health.dbConnected).toBe(true);
    expect(getMemorySessionStore().getSessionCount()).toBe(0);

    // Malformed x-demo-session-id -> 400 with zero MemoryWorld allocation
    const badHeaderRes = await getSession(
      makeReq('/api/session', { sessionId: 'bad/id' }),
    );
    expect(badHeaderRes.status).toBe(400);
    expect(getMemorySessionStore().getSessionCount()).toBe(0);

    // Valid x-demo-session-id -> never echoed into Set-Cookie
    const headerRes = await getSession(
      makeReq('/api/session', { sessionId: 'api-test-session-01' }),
    );
    expect(headerRes.status).toBe(200);
    expect(headerRes.headers.get('set-cookie')).toBeNull();

    // Cookie minting over HTTP: HttpOnly; SameSite=Lax; Path=/, NO Secure flag
    const httpCookieRes = await getSession(makeReq('/api/session'));
    expect(httpCookieRes.status).toBe(200);
    const httpSetCookie = httpCookieRes.headers.get('set-cookie') ?? '';
    expect(httpSetCookie).toMatch(/^sf_demo_session=[a-f0-9]{32};/);
    expect(httpSetCookie).toContain('HttpOnly');
    expect(httpSetCookie).toContain('SameSite=Lax');
    expect(httpSetCookie).toContain('Path=/');
    expect(httpSetCookie).not.toContain('Secure');

    // Cookie minting over HTTPS (via x-forwarded-proto): adds Secure
    const httpsCookieRes = await getSession(
      makeReq('/api/session', {
        headers: { 'x-forwarded-proto': 'https' },
      }),
    );
    expect(httpsCookieRes.status).toBe(200);
    expect(httpsCookieRes.headers.get('set-cookie')).toContain('Secure');
  });
});

// ============================================================================
// TC-API-02 — Strict Zod 400, Body Cap (>64 KiB), int4 Bounds & Field Stripping
// ============================================================================
describe('TC-API-02: Strict Zod 400, >64 KiB body cap, two-way settings caps & lead field stripping', () => {
  const sid = 'tc-api-02-session';

  it('enforces body size cap, malformed JSON, int4/cap bounds, field allowlisting & stage rules', async () => {
    // Malformed JSON -> 400
    const badJsonRes = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        rawBody: '{not valid json',
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(badJsonRes.status).toBe(400);

    // >64 KiB body cap -> 413
    const hugeBody = JSON.stringify({
      companyOrHandle: 'Acme',
      title: 'Oversize',
      notes: 'x'.repeat(70_000),
    });
    const tooLargeRes = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        rawBody: hugeBody,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(tooLargeRes.status).toBe(413);

    // Malformed Idempotency-Key -> 400
    const badKeyRes = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'a' },
        body: { companyOrHandle: 'Acme', title: 'Valid Lead' },
      }),
    );
    expect(badKeyRes.status).toBe(400);

    // Two-way partial PATCH /api/workspace/settings (CloudPulse defaults: perRun=25, monthly=500)
    const perRunTooHigh = await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { perRunCreditCap: 501 },
      }),
    );
    expect(perRunTooHigh.status).toBe(400);

    const monthlyTooLow = await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { monthlyCreditCap: 10 },
      }),
    );
    expect(monthlyTooLow.status).toBe(400);

    // Zero, negative, and float settings -> 400
    for (const invalidBody of [
      { perRunCreditCap: 0 },
      { monthlyCreditCap: -1 },
      { rateLimitPerMinute: 2.5 },
      { perRunCreditCap: 999_999_999 },
    ]) {
      const r = await patchSettings(
        makeReq('/api/workspace/settings', {
          method: 'PATCH',
          sessionId: sid,
          body: invalidBody,
        }),
      );
      expect(r.status).toBe(400);
    }

    // int4 overflow on POST /api/leads -> 400
    const overflowLead = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        body: {
          companyOrHandle: 'BigCo',
          title: 'Overflow value',
          estimatedValueUsd: 999_999_999_999,
        },
      }),
    );
    expect(overflowLead.status).toBe(400);

    // POST /api/monitors source=http_feed missing targetUrl -> 400
    const missingUrlRes = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        body: {
          name: 'Missing URL Feed',
          source: 'http_feed',
          keywords: ['otel'],
        },
      }),
    );
    expect(missingUrlRes.status).toBe(400);

    // POST /api/leads strips client-supplied tenantId / signalId / triageId
    const strippedLeadRes = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        body: {
          tenantId: METRICFORGE_TENANT_ID,
          signalId: 'sig_cp_01',
          triageId: 'tri_injected',
          companyOrHandle: 'Northstar Ops',
          title: 'Manual evaluation lead',
          estimatedValueUsd: 25_000,
        },
      }),
    );
    expect(strippedLeadRes.status).toBe(201);
    const { lead } = (await strippedLeadRes.json()) as {
      lead: { id: string; tenantId: string; signalId: string | null; triageId: string | null };
    };
    expect(lead.tenantId).toBe(DEFAULT_TENANT_ID);
    expect(lead.signalId).toBeNull();
    expect(lead.triageId).toBeNull();

    // x-byok-model containing sk- secret -> 400 VALIDATION_ERROR without secret echo
    const badModelRes = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: sid,
        headers: {
          'x-byok-api-key': SYNTHETIC_SK_KEY,
          'x-byok-model': SYNTHETIC_SK_KEY,
        },
      }),
      routeParams('sig_cp_06'),
    );
    expect(badModelRes.status).toBe(400);
    const badModelText = await badModelRes.text();
    assertNoSecretLeak(badModelText, SYNTHETIC_SK_KEY);

    // Invalid CRM stage transition (New -> Booked) -> 400
    const badStageRes = await patchLead(
      makeReq(`/api/leads/${lead.id}`, {
        method: 'PATCH',
        sessionId: sid,
        body: { stage: 'Booked' },
      }),
      routeParams(lead.id),
    );
    expect(badStageRes.status).toBe(400);
  });
});

// ============================================================================
// TC-API-03 — Multi-Tenant 404 (No 409 Oracle), Filter/Export & Session Isolation
// ============================================================================
describe('TC-API-03: Multi-tenant 404 isolation (no 409 oracle) and invalid session 400', () => {
  it('returns 404 for every cross-tenant resource including actionable/non-actionable jobs', async () => {
    const sidA = 'tc-api-03-sess-a';
    const sidB = 'tc-api-03-sess-b';

    // Switch session A to MetricForge temporarily to discover IDs & enqueue a queued job
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sidA,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );

    const mfMonitorsRes = await getMonitors(
      makeReq('/api/monitors', { sessionId: sidA }),
    );
    const mfMonitors = (
      (await mfMonitorsRes.json()) as { monitors: Array<{ id: string }> }
    ).monitors;
    const mfMonitorId = mfMonitors[0]!.id;

    const mfQueuedRunRes = await runMonitorRoute(
      makeReq(`/api/monitors/${mfMonitorId}/run?mode=enqueue_only`, {
        method: 'POST',
        sessionId: sidA,
      }),
      routeParams(mfMonitorId),
    );
    expect(mfQueuedRunRes.status).toBe(201);
    const mfQueuedJobId = (
      (await mfQueuedRunRes.json()) as { job: { id: string } }
    ).job.id;

    const mfJobsRes = await getJobs(makeReq('/api/jobs', { sessionId: sidA }));
    const mfJobs = (
      (await mfJobsRes.json()) as { jobs: Array<{ id: string; status: string }> }
    ).jobs;
    const mfDeadJobId = mfJobs.find((j) => j.status === 'dead_letter')!.id;
    const mfCompletedJobId = mfJobs.find((j) => j.status === 'completed')!.id;

    const mfSignalsRes = await getSignals(
      makeReq('/api/signals', { sessionId: sidA }),
    );
    const mfSignalId = (
      (await mfSignalsRes.json()) as { signals: Array<{ id: string }> }
    ).signals[0]!.id;

    const mfLeadsRes = await getLeads(makeReq('/api/leads', { sessionId: sidA }));
    const mfLeadId = (
      (await mfLeadsRes.json()) as { leads: Array<{ id: string }> }
    ).leads[0]!.id;

    // Switch session A back to CloudPulse
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sidA,
        body: { activeTenantId: DEFAULT_TENANT_ID },
      }),
    );

    const beforeCredits = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sidA }))
      ).json()) as { availableBalance: number }
    ).availableBalance;

    // Every cross-tenant lookup MUST unconditionally return 404 (never 409)
    expect(
      (
        await patchMonitor(
          makeReq(`/api/monitors/${mfMonitorId}`, {
            method: 'PATCH',
            sessionId: sidA,
            body: { name: 'Hijack' },
          }),
          routeParams(mfMonitorId),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await runMonitorRoute(
          makeReq(`/api/monitors/${mfMonitorId}/run`, {
            method: 'POST',
            sessionId: sidA,
          }),
          routeParams(mfMonitorId),
        )
      ).status,
    ).toBe(404);

    for (const jobId of [mfQueuedJobId, mfDeadJobId, mfCompletedJobId]) {
      expect(
        (
          await cancelJobRoute(
            makeReq(`/api/jobs/${jobId}/cancel`, {
              method: 'POST',
              sessionId: sidA,
            }),
            routeParams(jobId),
          )
        ).status,
      ).toBe(404);

      expect(
        (
          await retryJobRoute(
            makeReq(`/api/jobs/${jobId}/retry`, {
              method: 'POST',
              sessionId: sidA,
            }),
            routeParams(jobId),
          )
        ).status,
      ).toBe(404);
    }

    expect(
      (
        await streamTriageRoute(
          makeReq(`/api/signals/${mfSignalId}/triage/stream`, {
            method: 'POST',
            sessionId: sidA,
          }),
          routeParams(mfSignalId),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await approveReplyRoute(
          makeReq(`/api/signals/${mfSignalId}/approve-reply`, {
            method: 'POST',
            sessionId: sidA,
            body: {
              draftReply: 'Helpful response to evaluate',
              humanConfirmed: true,
              deliveryChannel: 'manual_copy',
            },
          }),
          routeParams(mfSignalId),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await promoteSignalRoute(
          makeReq(`/api/signals/${mfSignalId}/promote`, {
            method: 'POST',
            sessionId: sidA,
          }),
          routeParams(mfSignalId),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await getLeadDetail(
          makeReq(`/api/leads/${mfLeadId}`, { sessionId: sidA }),
          routeParams(mfLeadId),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await patchLead(
          makeReq(`/api/leads/${mfLeadId}`, {
            method: 'PATCH',
            sessionId: sidA,
            body: { notes: 'Hijack' },
          }),
          routeParams(mfLeadId),
        )
      ).status,
    ).toBe(404);

    // Zero credits deducted on cross-tenant triage/run attempts
    const afterCredits = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sidA }))
      ).json()) as { availableBalance: number }
    ).availableBalance;
    expect(afterCredits).toBe(beforeCredits);

    // GET /api/jobs?monitorId=<mfMonitorId> returns []
    const filteredJobsRes = await getJobs(
      makeReq(`/api/jobs?monitorId=${mfMonitorId}`, { sessionId: sidA }),
    );
    expect(
      ((await filteredJobsRes.json()) as { jobs: unknown[] }).jobs,
    ).toEqual([]);

    // GET /api/leads/export contains zero MetricForge leads
    const exportJsonRes = await exportLeadsRoute(
      makeReq('/api/leads/export?format=json', { sessionId: sidA }),
    );
    const exportPayload = (await exportJsonRes.json()) as {
      leads: Array<{ id: string }>;
    };
    expect(exportPayload.leads.some((l) => l.id === mfLeadId)).toBe(false);

    // Invalid PATCH /api/session -> 400 VALIDATION_ERROR
    expect(
      (
        await patchSession(
          makeReq('/api/session', {
            method: 'PATCH',
            sessionId: sidA,
            body: { activeTenantId: 'tenant_does_not_exist' },
          }),
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await patchSession(
          makeReq('/api/session', {
            method: 'PATCH',
            sessionId: sidA,
            body: { activeRole: 'SuperAdmin' },
          }),
        )
      ).status,
    ).toBe(400);

    // Actionable MetricForge queued job was untouched, and session B is isolated from session A
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sidA,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );
    const mfJobsAfter = (
      (await (await getJobs(makeReq('/api/jobs', { sessionId: sidA }))).json()) as {
        jobs: Array<{ id: string; status: string }>;
      }
    ).jobs;
    expect(mfJobsAfter.find((j) => j.id === mfQueuedJobId)?.status).toBe('queued');

    // Session B does not see session A's MetricForge queued job
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sidB,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );
    const sidBJobs = (
      (await (await getJobs(makeReq('/api/jobs', { sessionId: sidB }))).json()) as {
        jobs: Array<{ id: string }>;
      }
    ).jobs;
    expect(sidBJobs.some((j) => j.id === mfQueuedJobId)).toBe(false);
  });
});

// ============================================================================
// TC-API-04 — RBAC 403, Same-Origin Spoof Vectors & Zero-Cost Pre-Flight
// ============================================================================
describe('TC-API-04: RBAC 403, Same-Origin guard (null/prefix/scheme) & zero-cost pre-flight', () => {
  it('blocks Viewer/Analyst mutations and spoofed Origin headers before rate-limit or credit deduction', async () => {
    const sid = 'tc-api-04-session';

    // Set tight rateLimitPerMinute = 1 so ANY accidental rate-limit hit on 403 would break the later legit call!
    const setTightLimit = await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { rateLimitPerMinute: 1 },
      }),
    );
    expect(setTightLimit.status).toBe(200);

    // Switch to Viewer
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeRole: 'Viewer' },
      }),
    );

    const viewerDenials = await Promise.all([
      postMonitor(
        makeReq('/api/monitors', {
          method: 'POST',
          sessionId: sid,
          body: { name: 'Blocked', source: 'reddit', keywords: ['otel'] },
        }),
      ),
      patchMonitor(
        makeReq('/api/monitors/mon_cp_reddit', {
          method: 'PATCH',
          sessionId: sid,
          body: { name: 'Blocked' },
        }),
        routeParams('mon_cp_reddit'),
      ),
      runMonitorRoute(
        makeReq('/api/monitors/mon_cp_reddit/run', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('mon_cp_reddit'),
      ),
      processJobsRoute(
        makeReq('/api/jobs/process', {
          method: 'POST',
          sessionId: sid,
          body: { maxJobs: 1 },
        }),
      ),
      retryJobRoute(
        makeReq('/api/jobs/job_cp_05/retry', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('job_cp_05'),
      ),
      cancelJobRoute(
        makeReq('/api/jobs/job_cp_05/cancel', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('job_cp_05'),
      ),
      streamTriageRoute(
        makeReq('/api/signals/sig_cp_06/triage/stream', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('sig_cp_06'),
      ),
      approveReplyRoute(
        makeReq('/api/signals/sig_cp_01/approve-reply', {
          method: 'POST',
          sessionId: sid,
          body: {
            draftReply: 'Blocked viewer approval',
            humanConfirmed: true,
            deliveryChannel: 'manual_copy',
          },
        }),
        routeParams('sig_cp_01'),
      ),
      promoteSignalRoute(
        makeReq('/api/signals/sig_cp_06/promote', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('sig_cp_06'),
      ),
      postLead(
        makeReq('/api/leads', {
          method: 'POST',
          sessionId: sid,
          body: { companyOrHandle: 'Blocked', title: 'Blocked' },
        }),
      ),
      patchSettings(
        makeReq('/api/workspace/settings', {
          method: 'PATCH',
          sessionId: sid,
          body: { perRunCreditCap: 10 },
        }),
      ),
    ]);
    for (const res of viewerDenials) {
      expect(res.status).toBe(403);
    }

    // Viewer CAN switch role (never trapped) and CAN reset in memory mode
    const viewerToAnalyst = await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeRole: 'Analyst' },
      }),
    );
    expect(viewerToAnalyst.status).toBe(200);

    // Analyst is DENIED PATCH /api/workspace/settings (Owner-only)
    const analystSettings = await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { allowHttpFeed: true },
      }),
    );
    expect(analystSettings.status).toBe(403);

    // Spoofed Origin headers on cookie-authenticated mutations -> 403 before rate-limit/credits
    const sessionInit = await getSession(makeReq('/api/session'));
    const rawCookie = (sessionInit.headers.get('set-cookie') ?? '').split(';')[0]!;
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        headers: { cookie: rawCookie },
        body: { rateLimitPerMinute: 1 },
      }),
    );

    const badOrigins = [
      'https://evil.example',
      'null',
      'http://127.0.0.1:3101.evil.example',
      'https://127.0.0.1:3101',
    ];
    for (const origin of badOrigins) {
      const spoofed = await runMonitorRoute(
        makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
          method: 'POST',
          headers: { cookie: rawCookie, origin },
        }),
        routeParams('mon_cp_reddit'),
      );
      expect(spoofed.status).toBe(403);
    }

    // Matching Origin succeeds (proving 403s consumed 0 rate-limit hits and 0 credits!)
    const legitWithOrigin = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
        method: 'POST',
        headers: { cookie: rawCookie, origin: BASE_URL },
      }),
      routeParams('mon_cp_reddit'),
    );
    expect(legitWithOrigin.status).toBe(201);

    // Viewer can reset memory session cleanly
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeRole: 'Viewer' },
      }),
    );
    const viewerReset = await resetSessionRoute(
      makeReq('/api/session/reset', { method: 'POST', sessionId: sid }),
    );
    expect(viewerReset.status).toBe(200);
  });
});

// ============================================================================
// TC-API-05 — Idempotency Across All 4 Routes, Cross-Tenant/Scope & 409 Rules
// ============================================================================
describe('TC-API-05: Idempotency replay/conflict across all 4 routes & job state conflicts', () => {
  it('enforces replay (200 + X-Idempotency-Replayed), hash conflict (409), cross-tenant/scope reuse & cancel/retry 409', async () => {
    const sid = 'tc-api-05-session';
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { rateLimitPerMinute: 100 },
      }),
    );

    // 1. POST /api/monitors idempotency
    const monBody = {
      name: 'Idempotent Reddit Monitor',
      source: 'reddit',
      keywords: ['opentelemetry'],
    };
    const m1 = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
        body: monBody,
      }),
    );
    expect(m1.status).toBe(201);
    const m1Id = ((await m1.json()) as { monitor: { id: string } }).monitor.id;

    const m2 = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
        body: monBody,
      }),
    );
    expect(m2.status).toBe(200);
    expect(m2.headers.get('x-idempotency-replayed')).toBe('true');
    expect(((await m2.json()) as { monitor: { id: string } }).monitor.id).toBe(
      m1Id,
    );

    const mConflict = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
        body: { ...monBody, name: 'Different Payload' },
      }),
    );
    expect(mConflict.status).toBe(409);

    // 2. POST /api/monitors/[id]/run idempotency + cross-monitor scope isolation
    const beforeBal = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
      ).json()) as { availableBalance: number }
    ).availableBalance;

    const r1 = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
      }),
      routeParams('mon_cp_reddit'),
    );
    expect(r1.status).toBe(201);
    const r1JobId = ((await r1.json()) as { job: { id: string } }).job.id;

    const r2 = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
      }),
      routeParams('mon_cp_reddit'),
    );
    expect(r2.status).toBe(200);
    expect(r2.headers.get('x-idempotency-replayed')).toBe('true');
    expect(((await r2.json()) as { job: { id: string } }).job.id).toBe(r1JobId);

    const afterReplayBal = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
      ).json()) as { availableBalance: number }
    ).availableBalance;
    expect(afterReplayBal).toBe(beforeBal - 3);

    // Same key on a DIFFERENT monitorId executes independently (201)
    const rDiffMonitor = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_github/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
      }),
      routeParams('mon_cp_github'),
    );
    expect(rDiffMonitor.status).toBe(201);

    // 3. POST /api/jobs/[id]/retry idempotency + second retry without key -> 409 JOB_NOT_RETRYABLE
    const retry1 = await retryJobRoute(
      makeReq('/api/jobs/job_cp_05/retry?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
      }),
      routeParams('job_cp_05'),
    );
    expect(retry1.status).toBe(201);

    const retryReplay = await retryJobRoute(
      makeReq('/api/jobs/job_cp_05/retry?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
      }),
      routeParams('job_cp_05'),
    );
    expect(retryReplay.status).toBe(200);
    expect(retryReplay.headers.get('x-idempotency-replayed')).toBe('true');

    const retryAgain = await retryJobRoute(
      makeReq('/api/jobs/job_cp_05/retry?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('job_cp_05'),
    );
    expect(retryAgain.status).toBe(409);

    // Cancel on non-queued job -> 409 JOB_NOT_CANCELABLE
    const cancelCompleted = await cancelJobRoute(
      makeReq('/api/jobs/job_cp_01/cancel', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('job_cp_01'),
    );
    expect(cancelCompleted.status).toBe(409);

    // 4. POST /api/leads idempotency + cross-tenant key reuse
    const leadPayload = { companyOrHandle: 'Vanguard SaaS', title: 'Pipeline deal' };
    const l1 = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
        body: leadPayload,
      }),
    );
    expect(l1.status).toBe(201);
    const l2 = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
        body: leadPayload,
      }),
    );
    expect(l2.status).toBe(200);
    expect(l2.headers.get('x-idempotency-replayed')).toBe('true');

    // Cross-tenant key reuse executes cleanly (201)
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );
    const mfLead = await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        headers: { 'Idempotency-Key': 'idem-shared-key-01' },
        body: leadPayload,
      }),
    );
    expect(mfLead.status).toBe(201);
  });
});

// ============================================================================
// TC-API-06 — Credit Caps (422), Balance Exhaustion (402) & Rate Limit (429)
// ============================================================================
describe('TC-API-06: Credit caps (422), balance exhaustion (402) & rate limits (429)', () => {
  it('enforces per-run cap, monthly cap, balance exhaustion across run/retry/triage, and 429 headers', async () => {
    // Session 1: Cap Session
    const capSid = 'tc-api-06-caps-01';
    const initialSummary = (await (
      await getCredits(makeReq('/api/workspace/credits', { sessionId: capSid }))
    ).json()) as { effectiveMonthlySpent: number };
    const spent = initialSummary.effectiveMonthlySpent;

    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: capSid,
        body: {
          rateLimitPerMinute: 100,
          perRunCreditCap: 2,
          monthlyCreditCap: spent + 4,
        },
      }),
    );

    // reddit (cost 3) > perRunCreditCap (2) -> 422 PER_RUN_CAP_EXCEEDED
    const perRunMonitor = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: capSid,
      }),
      routeParams('mon_cp_reddit'),
    );
    expect(perRunMonitor.status).toBe(422);
    expect(((await perRunMonitor.json()) as { error: { code: string } }).error.code).toBe(
      'PER_RUN_CAP_EXCEEDED',
    );

    // Retry product_hunt dead_letter (cost 3) > perRunCreditCap (2) -> 422 PER_RUN_CAP_EXCEEDED
    const perRunRetry = await retryJobRoute(
      makeReq('/api/jobs/job_cp_05/retry?mode=enqueue_only', {
        method: 'POST',
        sessionId: capSid,
      }),
      routeParams('job_cp_05'),
    );
    expect(perRunRetry.status).toBe(422);
    expect(((await perRunRetry.json()) as { error: { code: string } }).error.code).toBe(
      'PER_RUN_CAP_EXCEEDED',
    );

    // Raise perRunCreditCap to 4, spend 3 on reddit, then github_issues (cost 2) exceeds monthly cap
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: capSid,
        body: { perRunCreditCap: 4 },
      }),
    );
    expect(
      (
        await runMonitorRoute(
          makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
            method: 'POST',
            sessionId: capSid,
          }),
          routeParams('mon_cp_reddit'),
        )
      ).status,
    ).toBe(201);

    const monthlyMonitor = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_github/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: capSid,
      }),
      routeParams('mon_cp_github'),
    );
    expect(monthlyMonitor.status).toBe(422);
    expect(
      ((await monthlyMonitor.json()) as { error: { code: string } }).error.code,
    ).toBe('MONTHLY_CAP_EXCEEDED');

    // Triage (cost 2) also hits 422 MONTHLY_CAP_EXCEEDED pre-stream JSON
    const monthlyTriage = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: capSid,
      }),
      routeParams('sig_cp_06'),
    );
    expect(monthlyTriage.status).toBe(422);
    expect(
      ((await monthlyTriage.json()) as { error: { code: string } }).error.code,
    ).toBe('MONTHLY_CAP_EXCEEDED');

    // Lowering monthlyCreditCap below current effectiveMonthlySpent blocks new reservations
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: capSid,
        body: { perRunCreditCap: 2, monthlyCreditCap: Math.max(2, spent) },
      }),
    );
    const loweredCapTriage = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: capSid,
      }),
      routeParams('sig_cp_06'),
    );
    expect(loweredCapTriage.status).toBe(422);
    expect(
      ((await loweredCapTriage.json()) as { error: { code: string } }).error.code,
    ).toBe('MONTHLY_CAP_EXCEEDED');

    // Session 2: Balance Exhaustion Session (MetricForge = 120 credits)
    const balSid = 'tc-api-06-bal-002';
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: balSid,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: balSid,
        body: {
          rateLimitPerMinute: 100,
          perRunCreditCap: 25,
          monthlyCreditCap: 500,
        },
      }),
    );
    const createWebMon = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: balSid,
        body: {
          name: 'Drain Web Monitor',
          source: 'web_community',
          keywords: ['analytics'],
        },
      }),
    );
    expect(createWebMon.status).toBe(201);
    const webMonId = (
      (await createWebMon.json()) as { monitor: { id: string } }
    ).monitor.id;

    for (let i = 0; i < 30; i += 1) {
      const r = await runMonitorRoute(
        makeReq(`/api/monitors/${webMonId}/run?mode=enqueue_only`, {
          method: 'POST',
          sessionId: balSid,
        }),
        routeParams(webMonId),
      );
      expect(r.status).toBe(201);
    }

    const exhaustedRun = await runMonitorRoute(
      makeReq(`/api/monitors/${webMonId}/run?mode=enqueue_only`, {
        method: 'POST',
        sessionId: balSid,
      }),
      routeParams(webMonId),
    );
    expect(exhaustedRun.status).toBe(402);

    const mfJobs = (
      (await (await getJobs(makeReq('/api/jobs', { sessionId: balSid }))).json()) as {
        jobs: Array<{ id: string; status: string }>;
      }
    ).jobs;
    const mfDeadId = mfJobs.find((j) => j.status === 'dead_letter')!.id;
    const exhaustedRetry = await retryJobRoute(
      makeReq(`/api/jobs/${mfDeadId}/retry?mode=enqueue_only`, {
        method: 'POST',
        sessionId: balSid,
      }),
      routeParams(mfDeadId),
    );
    expect(exhaustedRetry.status).toBe(402);

    const mfSignals = (
      (await (
        await getSignals(makeReq('/api/signals', { sessionId: balSid }))
      ).json()) as { signals: Array<{ id: string }> }
    ).signals;
    const exhaustedTriage = await streamTriageRoute(
      makeReq(`/api/signals/${mfSignals[0]!.id}/triage/stream`, {
        method: 'POST',
        sessionId: balSid,
      }),
      routeParams(mfSignals[0]!.id),
    );
    expect(exhaustedTriage.status).toBe(402);

    // Session 3: Rate-Limit Session (rateLimitPerMinute = 2)
    const rlSid = 'tc-api-06-rate-03';
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: rlSid,
        body: { rateLimitPerMinute: 2 },
      }),
    );

    expect(
      (
        await runMonitorRoute(
          makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
            method: 'POST',
            sessionId: rlSid,
          }),
          routeParams('mon_cp_reddit'),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await runMonitorRoute(
          makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
            method: 'POST',
            sessionId: rlSid,
          }),
          routeParams('mon_cp_reddit'),
        )
      ).status,
    ).toBe(201);

    const rateLimited = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: rlSid,
      }),
      routeParams('mon_cp_reddit'),
    );
    expect(rateLimited.status).toBe(429);
    const retryAfter = Number(rateLimited.headers.get('retry-after'));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(rateLimited.headers.get('x-ratelimit-limit')).toBe('2');
    expect(rateLimited.headers.get('x-ratelimit-remaining')).toBe('0');
  });
});

// ============================================================================
// TC-API-07 — http_feed Toggle, SSRF-before-HTTP_FEED_DISABLED & Run Pre-Flight
// ============================================================================
describe('TC-API-07: http_feed toggle & SSRF validation order across create/update/run/triage', () => {
  it('evaluates SSRF_BLOCKED before HTTP_FEED_DISABLED and blocks disabled http_feed runs with 0 credit deduction', async () => {
    const sid = 'tc-api-07-ssrf-01';
    setApiRuntimeOverrides({
      dnsLookup: publicDnsLookup,
      byokDnsLookup: publicDnsLookup,
    });
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { rateLimitPerMinute: 100 },
      }),
    );

    const ssrfUrls = [
      'http://127.0.0.1/feed.xml',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::ffff:127.0.0.1]/feed.xml',
      'https://postgres/',
      'https://postgres./',
      'https://example.com:5432/feed.xml',
      'file:///etc/passwd',
    ];

    for (const targetUrl of ssrfUrls) {
      const res = await postMonitor(
        makeReq('/api/monitors', {
          method: 'POST',
          sessionId: sid,
          body: {
            name: 'SSRF Probe',
            source: 'http_feed',
            keywords: ['otel'],
            targetUrl,
          },
        }),
      );
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'SSRF_BLOCKED',
      );
    }

    // Valid public HTTPS URL while allowHttpFeed=false -> 422 HTTP_FEED_DISABLED
    const disabledCreate = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        body: {
          name: 'Public Feed',
          source: 'http_feed',
          keywords: ['otel'],
          targetUrl: 'https://feeds.example.com/rss.xml',
        },
      }),
    );
    expect(disabledCreate.status).toBe(422);
    expect(
      ((await disabledCreate.json()) as { error: { code: string } }).error.code,
    ).toBe('HTTP_FEED_DISABLED');

    // Enable allowHttpFeed, create http_feed monitor, then disable allowHttpFeed
    expect(
      (
        await patchSettings(
          makeReq('/api/workspace/settings', {
            method: 'PATCH',
            sessionId: sid,
            body: { allowHttpFeed: true },
          }),
        )
      ).status,
    ).toBe(200);

    const enabledCreate = await postMonitor(
      makeReq('/api/monitors', {
        method: 'POST',
        sessionId: sid,
        body: {
          name: 'Public Feed',
          source: 'http_feed',
          keywords: ['otel'],
          targetUrl: 'https://feeds.example.com/rss.xml',
        },
      }),
    );
    expect(enabledCreate.status).toBe(201);
    const feedMonId = (
      (await enabledCreate.json()) as { monitor: { id: string } }
    ).monitor.id;

    // PATCH with SSRF URL -> 422 SSRF_BLOCKED
    const patchSsrf = await patchMonitor(
      makeReq(`/api/monitors/${feedMonId}`, {
        method: 'PATCH',
        sessionId: sid,
        body: { targetUrl: 'https://169.254.169.254/latest' },
      }),
      routeParams(feedMonId),
    );
    expect(patchSsrf.status).toBe(422);
    expect(((await patchSsrf.json()) as { error: { code: string } }).error.code).toBe(
      'SSRF_BLOCKED',
    );

    // Disable allowHttpFeed and attempt manual run -> 422 HTTP_FEED_DISABLED with 0 credits deducted
    await patchSettings(
      makeReq('/api/workspace/settings', {
        method: 'PATCH',
        sessionId: sid,
        body: { allowHttpFeed: false },
      }),
    );

    const balBefore = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
      ).json()) as { availableBalance: number }
    ).availableBalance;

    const disabledRun = await runMonitorRoute(
      makeReq(`/api/monitors/${feedMonId}/run`, {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams(feedMonId),
    );
    expect(disabledRun.status).toBe(422);
    expect(
      ((await disabledRun.json()) as { error: { code: string } }).error.code,
    ).toBe('HTTP_FEED_DISABLED');

    const balAfter = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
      ).json()) as { availableBalance: number }
    ).availableBalance;
    expect(balAfter).toBe(balBefore);

    // BYOK query smuggling -> 422 SSRF_BLOCKED
    const byokQueryRes = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: sid,
        headers: {
          'x-byok-api-key': SYNTHETIC_SK_KEY,
          'x-byok-base-url': 'https://api.example.com/v1?x=1',
        },
      }),
      routeParams('sig_cp_06'),
    );
    expect(byokQueryRes.status).toBe(422);
    expect(
      ((await byokQueryRes.json()) as { error: { code: string } }).error.code,
    ).toBe('SSRF_BLOCKED');
  });
});

// ============================================================================
// TC-API-08 & TC-EVAL-06 — SSE Triage, Abort/Cancel Refunds, 409 & Scrubbing
// ============================================================================
describe('TC-API-08 & TC-EVAL-06: SSE triage, abort/cancel single-refund, 409 lock & BYOK scrubbing', () => {
  it('completes Zero-Key SSE stream, preserves post-commit cancel no-op, and refunds single entry on double-fire abort+cancel', async () => {
    const sid = 'tc-eval-06-zk-01';
    setApiRuntimeOverrides({ zeroKeyChunkDelayMs: 5 });

    const beforeCredits = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
      ).json()) as { availableBalance: number }
    ).availableBalance;

    // 1. Happy path Zero-Key SSE + post-commit ReadableStream.cancel() no-op
    const res = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_06'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const { frames } = await readAllSseFrames(res);
    expect(frames[0]?.event).toBe('meta');
    expect(frames.some((f) => f.event === 'delta')).toBe(true);
    const resultFrame = frames.find((f) => f.event === 'result');
    expect(resultFrame).toBeDefined();
    TriageResultSchema.parse(resultFrame?.data.result);
    expect(frames[frames.length - 1]?.event).toBe('done');
    expect(frames[frames.length - 1]?.data.ok).toBe(true);

    // Post-commit cancel on a fresh completed stream is a safe no-op
    const res2 = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_07/triage/stream', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_07'),
    );
    const reader2 = res2.body!.getReader();
    let seenDone = false;
    while (!seenDone) {
      const { done, value } = await reader2.read();
      if (done) break;
      const chunkText = new TextDecoder().decode(value);
      if (chunkText.includes('event: done')) {
        seenDone = true;
      }
    }
    await reader2.cancel(); // Post-commit cancel must be a safe no-op

    const creditsAfterTwo = (
      (await (
        await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
      ).json()) as { availableBalance: number; reservedBalance: number }
    );
    expect(creditsAfterTwo.availableBalance).toBe(beforeCredits - 4);
    expect(creditsAfterTwo.reservedBalance).toBe(0);

    // 2. Zero-Key mid-stream abort via request.signal + ReadableStream.cancel() double-fire
    setApiRuntimeOverrides({ zeroKeyChunkDelayMs: 40 });
    const abortCtrl = new AbortController();
    const abortRes = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_08/triage/stream', {
        method: 'POST',
        sessionId: sid,
        signal: abortCtrl.signal,
      }),
      routeParams('sig_cp_08'),
    );
    expect(abortRes.status).toBe(200);

    const abortReader = abortRes.body!.getReader();
    // Read initial meta frame, then double-fire abort + cancel
    const firstChunk = await abortReader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toContain('event: meta');
    abortCtrl.abort(new Error('client closed tab'));
    await abortReader.cancel();
    await new Promise((r) => setTimeout(r, 80));

    const creditsAfterAbort = (await (
      await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
    ).json()) as { availableBalance: number; reservedBalance: number };
    expect(creditsAfterAbort.availableBalance).toBe(beforeCredits - 4);
    expect(creditsAfterAbort.reservedBalance).toBe(0);

    // Strictly ONE refund ledger entry for sig_cp_08 and zero ai_triages persisted
    const ledgerAfterAbort = (await (
      await getLedger(
        makeReq('/api/workspace/ledger?entryType=refund', { sessionId: sid }),
      )
    ).json()) as {
      entries: Array<{ metadata: Record<string, unknown> }>;
    };
    const sig8Refunds = ledgerAfterAbort.entries.filter(
      (e) => e.metadata.signalId === 'sig_cp_08',
    );
    expect(sig8Refunds).toHaveLength(1);

    const signalsAfterAbort = (await (
      await getSignals(makeReq('/api/signals', { sessionId: sid }))
    ).json()) as {
      signals: Array<{ id: string; triage: unknown }>;
    };
    expect(
      signalsAfterAbort.signals.find((s) => s.id === 'sig_cp_08')?.triage,
    ).toBeNull();

    // Signal sig_cp_08 is immediately re-triageable!
    setApiRuntimeOverrides({ zeroKeyChunkDelayMs: 5 });
    const retryStream = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_08/triage/stream', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_08'),
    );
    expect(retryStream.status).toBe(200);
    const { frames: retryFrames } = await readAllSseFrames(retryStream);
    expect(retryFrames[retryFrames.length - 1]?.data.ok).toBe(true);

    // 3. Standalone request.signal abort (without ReadableStream.cancel()) refunds cleanly
    setApiRuntimeOverrides({ zeroKeyChunkDelayMs: 40 });
    const reqOnlyAbortCtrl = new AbortController();
    const reqOnlyAbortRes = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_11/triage/stream', {
        method: 'POST',
        sessionId: sid,
        signal: reqOnlyAbortCtrl.signal,
      }),
      routeParams('sig_cp_11'),
    );
    expect(reqOnlyAbortRes.status).toBe(200);
    reqOnlyAbortCtrl.abort(new Error('standalone request abort'));
    const reqOnlyParsed = await readAllSseFrames(reqOnlyAbortRes);
    expect(
      reqOnlyParsed.frames.some(
        (f) => f.event === 'error' && f.data.refunded === true,
      ),
    ).toBe(true);
    const creditsAfterReqAbort = (await (
      await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
    ).json()) as { availableBalance: number; reservedBalance: number };
    expect(creditsAfterReqAbort.availableBalance).toBe(beforeCredits - 6);
    expect(creditsAfterReqAbort.reservedBalance).toBe(0);
  });

  it('rejects concurrent same-signal triage with 409 TRIAGE_IN_PROGRESS and scrubs both sk- and non-sk- BYOK keys everywhere', async () => {
    const sid = 'tc-eval-06-byok-02';
    const capturedLogs: string[] = [];
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    const origStderrWrite = process.stderr.write.bind(process.stderr);
    const origConsoleError = console.error;
    const origConsoleWarn = console.warn;

    process.stdout.write = ((chunk: string | Uint8Array) => {
      capturedLogs.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      );
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      capturedLogs.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      );
      return true;
    }) as typeof process.stderr.write;
    console.error = (...args: unknown[]) => {
      capturedLogs.push(args.map(String).join(' '));
    };
    console.warn = (...args: unknown[]) => {
      capturedLogs.push(args.map(String).join(' '));
    };

    try {
      // 1. Concurrent 409 TRIAGE_IN_PROGRESS
      setApiRuntimeOverrides({ zeroKeyChunkDelayMs: 80 });
      const firstStream = await streamTriageRoute(
        makeReq('/api/signals/sig_cp_09/triage/stream', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('sig_cp_09'),
      );
      expect(firstStream.status).toBe(200);

      const concurrentRes = await streamTriageRoute(
        makeReq('/api/signals/sig_cp_09/triage/stream', {
          method: 'POST',
          sessionId: sid,
        }),
        routeParams('sig_cp_09'),
      );
      expect(concurrentRes.status).toBe(409);
      expect(
        ((await concurrentRes.json()) as { error: { code: string } }).error.code,
      ).toBe('TRIAGE_IN_PROGRESS');

      await firstStream.body!.cancel();
      await new Promise((r) => setTimeout(r, 40));

      // 2. BYOK upstream failures with BOTH sk- key and non-sk- custom gateway key
      for (const secretKey of [SYNTHETIC_SK_KEY, CUSTOM_NON_SK_KEY]) {
        const balBefore = (
          (await (
            await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
          ).json()) as { availableBalance: number }
        ).availableBalance;

        // 2a. Pre-flight blocked endpoint (422 SSRF_BLOCKED)
        const ssrfRes = await streamTriageRoute(
          makeReq('/api/signals/sig_cp_10/triage/stream', {
            method: 'POST',
            sessionId: sid,
            headers: {
              'x-byok-api-key': secretKey,
              'x-byok-base-url': 'https://169.254.169.254/v1',
            },
          }),
          routeParams('sig_cp_10'),
        );
        expect(ssrfRes.status).toBe(422);
        const ssrfText = await ssrfRes.text();
        assertNoSecretLeak(ssrfText, secretKey);

        // 2b. Mid-stream 401 echoing secret + encoded secret (SafeTransport underneath safeFetch)
        const failingTransport: SafeTransport = async () => ({
          status: 401,
          headers: { 'content-type': 'application/json' },
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `Invalid key ${secretKey} and ${encodeURIComponent(secretKey.trim())}`,
                ),
              );
              controller.close();
            },
          }),
        });

        setApiRuntimeOverrides({
          byokTransport: failingTransport,
          byokDnsLookup: publicDnsLookup,
        });

        const byokFailRes = await streamTriageRoute(
          makeReq('/api/signals/sig_cp_10/triage/stream', {
            method: 'POST',
            sessionId: sid,
            headers: {
              'x-byok-api-key': secretKey,
              'x-byok-base-url': 'https://gateway.example.com/v1',
              'x-byok-model': 'gpt-4o-mini',
            },
          }),
          routeParams('sig_cp_10'),
        );
        expect(byokFailRes.status).toBe(200);
        const { rawText, frames } = await readAllSseFrames(byokFailRes);
        assertNoSecretLeak(rawText, secretKey);
        const errFrame = frames.find((f) => f.event === 'error');
        expect(errFrame?.data.refunded).toBe(true);

        // 2c. 302 redirect rejected without auth forwarding + refunded
        let transportCallCount = 0;
        const redirectTransport: SafeTransport = async () => {
          transportCallCount += 1;
          return {
            status: 302,
            headers: {
              location: 'https://other.example.com/v1/chat/completions',
            },
            body: new ReadableStream({
              start(c) {
                c.close();
              },
            }),
          };
        };
        setApiRuntimeOverrides({
          byokTransport: redirectTransport,
          byokDnsLookup: publicDnsLookup,
        });
        const redirectRes = await streamTriageRoute(
          makeReq('/api/signals/sig_cp_10/triage/stream', {
            method: 'POST',
            sessionId: sid,
            headers: {
              'x-byok-api-key': secretKey,
              'x-byok-base-url': 'https://gateway.example.com/v1',
            },
          }),
          routeParams('sig_cp_10'),
        );
        const redirectParsed = await readAllSseFrames(redirectRes);
        expect(transportCallCount).toBe(1);
        expect(
          redirectParsed.frames.find((f) => f.event === 'error')?.data.refunded,
        ).toBe(true);
        assertNoSecretLeak(redirectParsed.rawText, secretKey);

        // 2d. 200 text/html Content-Type mismatch -> refunded
        const htmlTransport: SafeTransport = async () => ({
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: new ReadableStream({
            start(c) {
              c.enqueue(
                new TextEncoder().encode(`<html>Error ${secretKey}</html>`),
              );
              c.close();
            },
          }),
        });
        setApiRuntimeOverrides({
          byokTransport: htmlTransport,
          byokDnsLookup: publicDnsLookup,
        });
        const htmlRes = await streamTriageRoute(
          makeReq('/api/signals/sig_cp_10/triage/stream', {
            method: 'POST',
            sessionId: sid,
            headers: {
              'x-byok-api-key': secretKey,
              'x-byok-base-url': 'https://gateway.example.com/v1',
            },
          }),
          routeParams('sig_cp_10'),
        );
        const htmlParsed = await readAllSseFrames(htmlRes);
        expect(
          htmlParsed.frames.find((f) => f.event === 'error')?.data.refunded,
        ).toBe(true);
        assertNoSecretLeak(htmlParsed.rawText, secretKey);

        // 2e. Semantic violation (intentScore: 95 with priority: 'low') -> refunded, zero triage saved
        const badSemanticTransport: SafeTransport = async () => ({
          status: 200,
          headers: { 'content-type': 'application/json' },
          body: new ReadableStream({
            start(c) {
              c.enqueue(
                new TextEncoder().encode(
                  JSON.stringify({
                    choices: [
                      {
                        message: {
                          content: JSON.stringify({
                            intentScore: 95,
                            buyingStage: 'decision',
                            priority: 'low',
                            confidence: 0.9,
                            painPoints: [
                              'High observability overage costs',
                              'Span sampling drops in production',
                            ],
                            recommendedAngle:
                              'Offer predictable OpenTelemetry ingestion pricing and benchmark.',
                            humanReviewDraftReply:
                              'Thanks for sharing your migration constraints. Happy to share a benchmark checklist.',
                          }),
                        },
                      },
                    ],
                  }),
                ),
              );
              c.close();
            },
          }),
        });
        setApiRuntimeOverrides({
          byokTransport: badSemanticTransport,
          byokDnsLookup: publicDnsLookup,
        });
        const badSemRes = await streamTriageRoute(
          makeReq('/api/signals/sig_cp_10/triage/stream', {
            method: 'POST',
            sessionId: sid,
            headers: {
              'x-byok-api-key': secretKey,
              'x-byok-base-url': 'https://gateway.example.com/v1',
            },
          }),
          routeParams('sig_cp_10'),
        );
        const badSemParsed = await readAllSseFrames(badSemRes);
        expect(
          badSemParsed.frames.find((f) => f.event === 'error')?.data.refunded,
        ).toBe(true);
        assertNoSecretLeak(badSemParsed.rawText, secretKey);

        const balAfter = (
          (await (
            await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
          ).json()) as { availableBalance: number }
        ).availableBalance;
        expect(balAfter).toBe(balBefore);

        // Verify zero secret leakage in ledger metadata & captured stdout/stderr/console
        const ledgerRes = await getLedger(
          makeReq('/api/workspace/ledger', { sessionId: sid }),
        );
        assertNoSecretLeak(await ledgerRes.text(), secretKey);
        assertNoSecretLeak(capturedLogs.join('\n'), secretKey);
      }
    } finally {
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
      console.error = origConsoleError;
      console.warn = origConsoleWarn;
    }
  });
});

// ============================================================================
// TC-API-09, TC-API-10, TC-API-11, TC-API-12 & TC-UNIT-16 Epoch Reset Isolation
// ============================================================================
describe('TC-API-09..12 & TC-UNIT-16: HITL, export, tenant-scoped process, ILIKE & Reset Demo epoch isolation', () => {
  it('enforces TC-API-09 HITL approval gate, idempotent promote & lead snapshot sync', async () => {
    const sid = 'tc-api-09-hitl-01';

    // 1. Untriaged signal approve-reply -> 400
    const untriagedApprove = await approveReplyRoute(
      makeReq('/api/signals/sig_cp_06/approve-reply', {
        method: 'POST',
        sessionId: sid,
        body: {
          draftReply: 'Helpful reply draft for team.',
          humanConfirmed: true,
          deliveryChannel: 'manual_copy',
        },
      }),
      routeParams('sig_cp_06'),
    );
    expect(untriagedApprove.status).toBe(400);

    // Triage sig_cp_06 so it is triaged & unpromoted
    const triageRes = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_06'),
    );
    await readAllSseFrames(triageRes);

    // 2. Invalid approvals -> 400
    for (const invalidBody of [
      { draftReply: 'Valid reply draft', humanConfirmed: false },
      { draftReply: 'Valid reply draft' },
      {
        draftReply: 'TODO customize before sending',
        humanConfirmed: true,
        deliveryChannel: 'manual_copy',
      },
    ]) {
      const r = await approveReplyRoute(
        makeReq('/api/signals/sig_cp_06/approve-reply', {
          method: 'POST',
          sessionId: sid,
          body: invalidBody,
        }),
        routeParams('sig_cp_06'),
      );
      expect(r.status).toBe(400);
    }

    // 3. Promote twice -> 201 then 200 alreadyPromoted: true
    const p1 = await promoteSignalRoute(
      makeReq('/api/signals/sig_cp_06/promote', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_06'),
    );
    expect(p1.status).toBe(201);
    const p1Json = (await p1.json()) as {
      leadId: string;
      alreadyPromoted: boolean;
    };
    expect(p1Json.alreadyPromoted).toBe(false);

    const p2 = await promoteSignalRoute(
      makeReq('/api/signals/sig_cp_06/promote', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_06'),
    );
    expect(p2.status).toBe(200);
    const p2Json = (await p2.json()) as {
      leadId: string;
      alreadyPromoted: boolean;
    };
    expect(p2Json.alreadyPromoted).toBe(true);
    expect(p2Json.leadId).toBe(p1Json.leadId);

    // 4. Valid approve-reply -> 200 and synced onto linked lead detail
    const approvedDraft =
      'Thanks for sharing the alerting constraints. Happy to walk through trace-correlated paging.';
    const okApprove = await approveReplyRoute(
      makeReq('/api/signals/sig_cp_06/approve-reply', {
        method: 'POST',
        sessionId: sid,
        body: {
          draftReply: approvedDraft,
          humanConfirmed: true,
          deliveryChannel: 'manual_copy',
        },
      }),
      routeParams('sig_cp_06'),
    );
    expect(okApprove.status).toBe(200);

    const leadDetailRes = await getLeadDetail(
      makeReq(`/api/leads/${p1Json.leadId}`, { sessionId: sid }),
      routeParams(p1Json.leadId),
    );
    expect(leadDetailRes.status).toBe(200);
    const detail = (await leadDetailRes.json()) as {
      lead: {
        approvedReplySnapshot: string | null;
        replyApprovedAt: string | null;
        replyCopiedAt: string | null;
      };
    };
    expect(detail.lead.approvedReplySnapshot).toBe(approvedDraft);
    expect(detail.lead.replyApprovedAt).not.toBeNull();
    expect(detail.lead.replyCopiedAt).not.toBeNull();
  });

  it('enforces TC-API-10 CSV/JSON export headers, formula neutralization (\\tcmd, \\rcmd, =CMD) & format=xml 400', async () => {
    const sid = 'tc-api-10-export';

    await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        body: {
          companyOrHandle: "=CMD|' /C calc'!A0",
          title: '\rcmd',
          notes: '\tcmd',
          nextAction: '  @SUM(A1)',
        },
      }),
    );
    await postLead(
      makeReq('/api/leads', {
        method: 'POST',
        sessionId: sid,
        body: {
          companyOrHandle: '\n=1+1',
          title: ' =1',
          notes: '+SUM(1,1)',
        },
      }),
    );

    const xmlRes = await exportLeadsRoute(
      makeReq('/api/leads/export?format=xml', { sessionId: sid }),
    );
    expect(xmlRes.status).toBe(400);

    const csvRes = await exportLeadsRoute(
      makeReq('/api/leads/export?format=csv', { sessionId: sid }),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-disposition')).toBe(
      'attachment; filename="signalflow-leads-cloudpulse-devtools.csv"',
    );
    expect(csvRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(csvRes.headers.get('cache-control')).toBe('private, no-store');

    const csvBody = await csvRes.text();
    expect(csvBody).toContain("\"'=CMD|' /C calc'!A0\"");
    expect(csvBody).toContain("\"'\ncmd\"");
    expect(csvBody).toContain("\"'\tcmd\"");
    expect(csvBody).toContain("\"'  @SUM(A1)\"");
    expect(csvBody).toContain("\"'\n=1+1\"");
    expect(csvBody).toContain("\"' =1\"");
    expect(csvBody).toContain("\"'+SUM(1,1)\"");
    expect(csvBody).toContain('\r\n');

    const jsonRes = await exportLeadsRoute(
      makeReq('/api/leads/export?format=json', { sessionId: sid }),
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get('content-disposition')).toBe(
      'attachment; filename="signalflow-leads-cloudpulse-devtools.json"',
    );
    expect(jsonRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(jsonRes.headers.get('cache-control')).toBe('private, no-store');
  });

  it('enforces TC-API-11 same-session tenant-scoped POST /api/jobs/process & TC-API-12 ILIKE + reconciliation', async () => {
    const sid = 'tc-api-11-proc-01';

    // Enqueue 3 jobs in CloudPulse
    for (let i = 0; i < 3; i += 1) {
      expect(
        (
          await runMonitorRoute(
            makeReq('/api/monitors/mon_cp_reddit/run?mode=enqueue_only', {
              method: 'POST',
              sessionId: sid,
            }),
            routeParams('mon_cp_reddit'),
          )
        ).status,
      ).toBe(201);
    }

    // Switch SAME session to MetricForge and enqueue 2 jobs:
    // 1 remains queued, 1 is claimed with an already-expired lease (running)
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );
    const mfRunRes = await runMonitorRoute(
      makeReq('/api/monitors/mon_mf_reddit/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('mon_mf_reddit'),
    );
    expect(mfRunRes.status).toBe(201);
    const mfJobId = ((await mfRunRes.json()) as { job: { id: string } }).job.id;

    const mfExpiredRunRes = await runMonitorRoute(
      makeReq('/api/monitors/mon_mf_reddit/run?mode=enqueue_only', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('mon_mf_reddit'),
    );
    expect(mfExpiredRunRes.status).toBe(201);
    const sessionEntry = getMemorySessionStore().getSession(sid)!;
    const claimedExpiredMf = await sessionEntry.adapter.claimNextQueuedJobRow({
      workerId: 'mf-stalled-worker',
      now: new Date(),
      leaseExpiresAt: new Date(Date.now() - 60_000),
      tenantId: METRICFORGE_TENANT_ID,
    });
    expect(claimedExpiredMf).not.toBeNull();
    const mfExpiredJobId = claimedExpiredMf!.id;
    const mfRemainingQueuedId =
      mfExpiredJobId === mfJobId
        ? ((await mfExpiredRunRes.json()) as { job: { id: string } }).job.id
        : mfJobId;

    // Switch back to CloudPulse and run invalid maxJobs -> 400
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeTenantId: DEFAULT_TENANT_ID },
      }),
    );
    expect(
      (
        await processJobsRoute(
          makeReq('/api/jobs/process', {
            method: 'POST',
            sessionId: sid,
            body: { maxJobs: 50 },
          }),
        )
      ).status,
    ).toBe(400);

    // Process maxJobs: 2 in CloudPulse
    const procRes = await processJobsRoute(
      makeReq('/api/jobs/process', {
        method: 'POST',
        sessionId: sid,
        body: { maxJobs: 2 },
      }),
    );
    expect(procRes.status).toBe(200);
    const procJson = (await procRes.json()) as {
      processedCount: number;
      reclaimedCount: number;
    };
    expect(procJson.processedCount).toBe(2);
    expect(procJson.reclaimedCount).toBe(0);

    // BOTH MetricForge queued job AND expired-lease running job MUST remain strictly untouched
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeTenantId: METRICFORGE_TENANT_ID },
      }),
    );
    const mfJobs = (
      (await (await getJobs(makeReq('/api/jobs', { sessionId: sid }))).json()) as {
        jobs: Array<{ id: string; status: string }>;
      }
    ).jobs;
    expect(mfJobs.find((j) => j.id === mfRemainingQueuedId)?.status).toBe('queued');
    expect(mfJobs.find((j) => j.id === mfExpiredJobId)?.status).toBe('running');

    // TC-API-12: ILIKE wildcard escaping (%, _), overview, competitors, reconciliation
    await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        sessionId: sid,
        body: { activeTenantId: DEFAULT_TENANT_ID },
      }),
    );
    const pctSignals = (
      (await (
        await getSignals(makeReq('/api/signals?q=%25', { sessionId: sid }))
      ).json()) as { signals: Array<{ title: string; body: string }> }
    ).signals;
    for (const s of pctSignals) {
      expect(`${s.title} ${s.body}`).toContain('%');
    }

    const underscoreLeads = (
      (await (
        await getLeads(makeReq('/api/leads?q=_', { sessionId: sid }))
      ).json()) as { leads: Array<{ companyOrHandle: string; title: string; notes: string }> }
    ).leads;
    for (const l of underscoreLeads) {
      expect(`${l.companyOrHandle} ${l.title} ${l.notes}`).toContain('_');
    }

    const overviewRes = await getOverview(
      makeReq('/api/overview', { sessionId: sid }),
    );
    expect(overviewRes.status).toBe(200);
    const compRes = await getCompetitors(
      makeReq('/api/competitors', { sessionId: sid }),
    );
    expect(compRes.status).toBe(200);

    const ledgerRes = await getLedger(
      makeReq('/api/workspace/ledger', { sessionId: sid }),
    );
    const ledger = (await ledgerRes.json()) as {
      reconciliation: { availableMatches: boolean; reservedMatches: boolean };
    };
    expect(ledger.reconciliation.availableMatches).toBe(true);
    expect(ledger.reconciliation.reservedMatches).toBe(true);
  });

  it('enforces TC-UNIT-16 Reset Demo epoch isolation against mid-flight drain timer, async connector & SSE stream', async () => {
    const sid = 'tc-unit-16-epoch';
    process.env.DEMO_WORKER_AUTO_PROCESS = 'true';
    process.env.DEMO_JOB_DELAY_MS = '10';

    let resolveSlowConnector!: () => void;
    let connectorStartedResolve!: () => void;
    const connectorStarted = new Promise<void>((r) => {
      connectorStartedResolve = r;
    });

    const slowRedditConnector: SignalConnector = {
      source: 'reddit',
      async fetchSignals() {
        connectorStartedResolve();
        await new Promise<void>((resolve) => {
          resolveSlowConnector = resolve;
        });
        return {
          items: [
            {
              externalId: 'late-post-reset-signal',
              url: 'https://example.com/late',
              author: 'u/late',
              community: 'r/devops',
              title: 'Late signal that must never touch fresh epoch',
              body: 'Must never appear after Reset Demo',
              matchedKeywords: ['otel'],
              competitorMentions: [],
              engagementScore: 99,
              publishedAt: new Date(),
            },
          ],
        };
      },
    };

    const customRegistry: ConnectorRegistry = createDefaultConnectorRegistry();
    customRegistry.register(slowRedditConnector);

    setApiRuntimeOverrides({
      connectorRegistry: customRegistry,
      zeroKeyChunkDelayMs: 60,
    });

    // 1. Trigger a monitor run so coalesced memory-worker starts our slow async connector
    const runRes = await runMonitorRoute(
      makeReq('/api/monitors/mon_cp_reddit/run', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('mon_cp_reddit'),
    );
    expect(runRes.status).toBe(201);
    await connectorStarted;

    // 2. Also start an active SSE triage stream on the same session
    const sseRes = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        sessionId: sid,
      }),
      routeParams('sig_cp_06'),
    );
    expect(sseRes.status).toBe(200);
    const sseReader = sseRes.body!.getReader();
    await sseReader.read(); // read meta frame while stream is actively mid-flight

    // 3. Fire Reset Demo WHILE BOTH the async connector AND SSE stream are mid-flight!
    const resetRes = await resetSessionRoute(
      makeReq('/api/session/reset', {
        method: 'POST',
        sessionId: sid,
      }),
    );
    expect(resetRes.status).toBe(200);

    // 4. Resolve the old mid-flight connector late & drain old SSE reader
    resolveSlowConnector();
    await sseReader.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 80));

    // 5. Verify fresh epoch+1 session is 100% clean: 250 balance, 0 reserved, no late signal, no rescheduled timer
    const freshEntry = getMemorySessionStore().getSession(sid)!;
    expect(freshEntry.epoch).toBe(2);
    expect(freshEntry.drainTimer).toBeNull();

    const freshCredits = (await (
      await getCredits(makeReq('/api/workspace/credits', { sessionId: sid }))
    ).json()) as { availableBalance: number; reservedBalance: number };
    expect(freshCredits.availableBalance).toBe(250);
    expect(freshCredits.reservedBalance).toBe(0);

    const freshSignals = (await (
      await getSignals(makeReq('/api/signals', { sessionId: sid }))
    ).json()) as { signals: Array<{ externalId: string; id: string; triage: unknown }> };
    expect(
      freshSignals.signals.some((s) => s.externalId === 'late-post-reset-signal'),
    ).toBe(false);
    expect(
      freshSignals.signals.find((s) => s.id === 'sig_cp_06')?.triage,
    ).toBeNull();
  });

  it('allocates zero MemoryWorld sessions on cookieless malformed export format and malformed BYOK headers', async () => {
    expect(getMemorySessionStore().getSessionCount()).toBe(0);

    // Cookieless invalid export format -> 400 with zero MemoryWorld allocated
    const badExport = await exportLeadsRoute(
      makeReq('/api/leads/export?format=xml'),
    );
    expect(badExport.status).toBe(400);
    expect(getMemorySessionStore().getSessionCount()).toBe(0);

    // Cookieless invalid x-byok-model -> 400 with zero MemoryWorld allocated
    const badModel = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        headers: {
          'x-byok-api-key': SYNTHETIC_SK_KEY,
          'x-byok-model': SYNTHETIC_SK_KEY,
        },
      }),
      routeParams('sig_cp_06'),
    );
    expect(badModel.status).toBe(400);
    assertNoSecretLeak(await badModel.text(), SYNTHETIC_SK_KEY);
    expect(getMemorySessionStore().getSessionCount()).toBe(0);

    // Cookieless syntactically malformed x-byok-base-url -> 422 SSRF_BLOCKED with zero MemoryWorld allocated
    const badBaseUrl = await streamTriageRoute(
      makeReq('/api/signals/sig_cp_06/triage/stream', {
        method: 'POST',
        headers: {
          'x-byok-api-key': CUSTOM_NON_SK_KEY,
          'x-byok-base-url': 'not a valid url',
        },
      }),
      routeParams('sig_cp_06'),
    );
    expect(badBaseUrl.status).toBe(422);
    expect(
      ((await badBaseUrl.json()) as { error: { code: string } }).error.code,
    ).toBe('SSRF_BLOCKED');
    expect(getMemorySessionStore().getSessionCount()).toBe(0);
  });

  it('produces zero unhandledRejection events and scrubs secrets when storage fails during SSE abort refund teardown', async () => {
    process.env.STORAGE_DRIVER = 'postgres';
    const backing = new MemoryStorageAdapter();
    let failTransactions = false;

    const faultInjectingAdapter = new Proxy(backing, {
      get(target, prop, receiver) {
        if (prop === 'driver') {
          return 'postgres';
        }
        if (prop === 'runInTransaction') {
          return async <T>(
            fn: Parameters<StorageAdapter['runInTransaction']>[0],
          ): Promise<T> => {
            if (failTransactions) {
              throw new Error(
                `Simulated pool disconnect during refund for ${CUSTOM_NON_SK_KEY}`,
              );
            }
            return target.runInTransaction(fn) as Promise<T>;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as StorageAdapter;

    const unhandledRejections: unknown[] = [];
    const capturedLogs: string[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandledRejections.push(reason);
    };
    const origStderrWrite = process.stderr.write.bind(process.stderr);

    process.on('unhandledRejection', onUnhandled);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      capturedLogs.push(
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'),
      );
      return true;
    }) as typeof process.stderr.write;

    try {
      setApiRuntimeOverrides({
        postgresAdapter: faultInjectingAdapter,
        byokDnsLookup: publicDnsLookup,
        byokTransport: async () => ({
          status: 500,
          headers: { 'content-type': 'application/json' },
          body: new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(`upstream fail ${CUSTOM_NON_SK_KEY}`));
              c.close();
            },
          }),
        }),
      });

      const abortCtrl = new AbortController();
      const res = await streamTriageRoute(
        makeReq('/api/signals/sig_cp_06/triage/stream', {
          method: 'POST',
          sessionId: 'sse-refund-fault-01',
          headers: {
            'x-byok-api-key': CUSTOM_NON_SK_KEY,
            'x-byok-base-url': 'https://gateway.example.com/v1',
          },
          signal: abortCtrl.signal,
        }),
        routeParams('sig_cp_06'),
      );
      expect(res.status).toBe(200);

      // Inject storage fault right before client aborts and cancels SSE stream
      failTransactions = true;
      abortCtrl.abort(new Error('client dropped connection'));
      await res.body!.cancel();
      await new Promise((r) => setTimeout(r, 80));

      expect(unhandledRejections).toHaveLength(0);
      const joinedLogs = capturedLogs.join('\n');
      expect(joinedLogs).toContain('Failed to refund triage reservation');
      assertNoSecretLeak(joinedLogs, CUSTOM_NON_SK_KEY);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      process.stderr.write = origStderrWrite;
    }
  });

  it('FIX-03 regression: drains >10 job bursts, schedules automatic backoff retries, preempts long backoff timers, and preserves Reset Demo epoch isolation', async () => {
    process.env.DEMO_WORKER_AUTO_PROCESS = 'true';
    process.env.DEMO_JOB_DELAY_MS = '10';

    const waitUntil = async (
      predicate: () => Promise<boolean>,
      timeoutMs = 5_000,
    ): Promise<void> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await predicate()) {
          return;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Condition not met within ${timeoutMs}ms`);
    };

    // (a) Burst of 12 jobs with maxJobs: 10 drains all 12 to completed with reservedBalance === 0
    {
      const sid = 'fix03-burst-drain-01';
      const store = getMemorySessionStore();
      const entry = store.getOrCreateSession(sid);
      const engine = new QueueEngine({ storage: entry.adapter });
      const enqueuedIds: string[] = [];

      for (let i = 0; i < 12; i += 1) {
        const res = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_hn',
          actorRole: 'Owner',
          skipRateLimit: true,
        });
        enqueuedIds.push(res.job.id);
      }

      scheduleMemorySessionDrain(entry, { delayMs: 5, maxJobs: 10 });

      await waitUntil(async () => {
        const jobs = await entry.adapter.listJobs(DEFAULT_TENANT_ID);
        return enqueuedIds.every(
          (id) => jobs.find((j) => j.id === id)?.status === 'completed',
        );
      });

      const account = (await entry.adapter.getCreditAccount(DEFAULT_TENANT_ID))!;
      expect(account.reservedBalance).toBe(0);
    }

    // (b) Transient retryable failure on attempt 1 automatically retries after backoff and completes,
    //     and (c) a fresh job enqueue preempts a pending backoff timer.
    {
      const sid = 'fix03-backoff-preempt';
      const store = getMemorySessionStore();
      const entry = store.getOrCreateSession(sid);

      let redditAttempts = 0;
      const flakyReddit: SignalConnector = {
        source: 'reddit',
        async fetchSignals() {
          redditAttempts += 1;
          if (redditAttempts === 1) {
            throw new UpstreamError('Transient 503 on attempt 1');
          }
          return { items: [] };
        },
      };
      const registry = createDefaultConnectorRegistry();
      registry.register(flakyReddit);
      setApiRuntimeOverrides({ connectorRegistry: registry });

      const engine = new QueueEngine({ storage: entry.adapter });
      const flakyJob = await engine.enqueueMonitorRunJob({
        tenantId: DEFAULT_TENANT_ID,
        monitorId: 'mon_cp_reddit',
        actorRole: 'Owner',
        skipRateLimit: true,
      });

      scheduleMemorySessionDrain(entry, { delayMs: 5, maxJobs: 10 });

      // Wait until attempt 1 requeues with future runAt (backoff ~2000ms)
      await waitUntil(async () => {
        const j = await entry.adapter.getJobById(
          DEFAULT_TENANT_ID,
          flakyJob.job.id,
        );
        return j?.status === 'queued' && j.attempts === 1;
      });
      expect(entry.drainTimer).not.toBeNull();

      // (c) Enqueue a fresh HN job while flakyJob is waiting on its ~2s backoff timer;
      //     scheduling immediate drain MUST preempt the long timer and complete HN fast!
      const preemptStart = Date.now();
      const urgentJob = await engine.enqueueMonitorRunJob({
        tenantId: DEFAULT_TENANT_ID,
        monitorId: 'mon_cp_hn',
        actorRole: 'Owner',
        skipRateLimit: true,
      });
      scheduleMemorySessionDrain(entry, { delayMs: 10, maxJobs: 10 });

      await waitUntil(async () => {
        const j = await entry.adapter.getJobById(
          DEFAULT_TENANT_ID,
          urgentJob.job.id,
        );
        return j?.status === 'completed';
      }, 1_000);
      expect(Date.now() - preemptStart).toBeLessThan(1_000);

      // (b) Flaky job still wakes up after its backoff window (~4-6s) and completes automatically!
      await waitUntil(async () => {
        const j = await entry.adapter.getJobById(
          DEFAULT_TENANT_ID,
          flakyJob.job.id,
        );
        return j?.status === 'completed';
      }, 8_000);
      expect(redditAttempts).toBe(2);
      expect(
        (await entry.adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .reservedBalance,
      ).toBe(0);
    }

    // (d) Reset Demo during a scheduled backoff timer blocks late rescheduling on epoch+1
    {
      const sid = 'fix03-reset-backoff';
      const store = getMemorySessionStore();
      const entry = store.getOrCreateSession(sid);
      const flakyAlways: SignalConnector = {
        source: 'reddit',
        async fetchSignals() {
          throw new UpstreamError('Transient failure before reset');
        },
      };
      const registry = createDefaultConnectorRegistry();
      registry.register(flakyAlways);
      setApiRuntimeOverrides({ connectorRegistry: registry });

      const engine = new QueueEngine({ storage: entry.adapter });
      const job = await engine.enqueueMonitorRunJob({
        tenantId: DEFAULT_TENANT_ID,
        monitorId: 'mon_cp_reddit',
        actorRole: 'Owner',
        skipRateLimit: true,
      });
      scheduleMemorySessionDrain(entry, { delayMs: 5, maxJobs: 10 });

      await waitUntil(async () => {
        const j = await entry.adapter.getJobById(DEFAULT_TENANT_ID, job.job.id);
        return j?.status === 'queued' && j.attempts === 1;
      });
      expect(entry.drainTimer).not.toBeNull();

      const fresh = store.resetSession(sid);
      expect(fresh.epoch).toBe(2);
      expect(fresh.drainTimer).toBeNull();
      expect(entry.abortController.signal.aborted).toBe(true);
    }
  }, 15_000);

  it('FIX-07 regression: enforces first-wins cookie parsing, cookie session rotation/isolation from headers, and Sec-Fetch-Site CSRF guard', async () => {
    // (a) Duplicate Cookie header uses first-wins precedence (RFC 6265 §5.4)
    const parsedCookies = parseCookieHeader(
      `${DEMO_SESSION_COOKIE}=first_cookie_val; other=1; ${DEMO_SESSION_COOKIE}=tossed_shadow_val`,
    );
    expect(parsedCookies.get(DEMO_SESSION_COOKIE)).toBe('first_cookie_val');

    // (b) Arbitrary or unknown sf_demo_session cookie is NOT adopted; server mints a fresh 32-hex cookie
    const attackerFixedCookie = 'a'.repeat(32);
    const firstCookieRes = await getSession(
      makeReq('/api/session', {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${attackerFixedCookie}` },
      }),
    );
    expect(firstCookieRes.status).toBe(200);
    const setCookieHeader = firstCookieRes.headers.get('set-cookie');
    expect(setCookieHeader).not.toBeNull();
    const match = /sf_demo_session=([^;]+)/.exec(setCookieHeader!);
    expect(match).not.toBeNull();
    const mintedCookieId = match![1]!;
    expect(MINTED_SESSION_COOKIE_REGEX.test(mintedCookieId)).toBe(true);
    expect(mintedCookieId).not.toBe(attackerFixedCookie);

    // Subsequent request with the server-minted cookie reuses that session without re-minting
    const patchVictimRes = await patchSession(
      makeReq('/api/session', {
        method: 'PATCH',
        headers: { cookie: `${DEMO_SESSION_COOKIE}=${mintedCookieId}` },
        body: { activeTenantId: METRICFORGE_TENANT_ID, activeRole: 'Viewer' },
      }),
    );
    expect(patchVictimRes.status).toBe(200);

    // Duplicate tossed cookie appended AFTER host-only minted cookie cannot shadow it
    const verifyFirstWinsRes = await getSession(
      makeReq('/api/session', {
        headers: {
          cookie: `${DEMO_SESSION_COOKIE}=${mintedCookieId}; ${DEMO_SESSION_COOKIE}=${attackerFixedCookie}`,
        },
      }),
    );
    expect(verifyFirstWinsRes.status).toBe(200);
    expect(verifyFirstWinsRes.headers.get('set-cookie')).toBeNull();
    const verifyFirstWinsBody = (await verifyFirstWinsRes.json()) as {
      activeTenantId: string;
      activeRole: string;
    };
    expect(verifyFirstWinsBody.activeTenantId).toBe(METRICFORGE_TENANT_ID);
    expect(verifyFirstWinsBody.activeRole).toBe('Viewer');

    // (c) Passing a live browser cookie's 32-hex value in x-demo-session-id accesses
    //     an isolated header namespace session rather than the victim's cookie session
    const headerCollisionRes = await getSession(
      makeReq('/api/session', {
        sessionId: mintedCookieId,
      }),
    );
    expect(headerCollisionRes.status).toBe(200);
    const headerCollisionBody = (await headerCollisionRes.json()) as {
      activeTenantId: string;
      activeRole: string;
    };
    expect(headerCollisionBody.activeTenantId).toBe(DEFAULT_TENANT_ID);
    expect(headerCollisionBody.activeRole).toBe('Owner');

    // (d) Absent Origin + Sec-Fetch-Site: cross-site or same-site -> 403 FORBIDDEN;
    //     same-origin, none, or absent Sec-Fetch-Site -> allowed
    for (const blockedSite of ['cross-site', 'same-site', '']) {
      const blockedRes = await patchSession(
        makeReq('/api/session', {
          method: 'PATCH',
          sessionId: 'fix07-fetch-meta-01',
          headers: { 'sec-fetch-site': blockedSite },
          body: { activeRole: 'Analyst' },
        }),
      );
      expect(blockedRes.status, `sec-fetch-site=${blockedSite}`).toBe(403);
      const errBody = (await blockedRes.json()) as {
        error: { code: string; details?: { reason?: string } };
      };
      expect(errBody.error.code).toBe('FORBIDDEN');
      expect(errBody.error.details?.reason).toBe('CROSS_SITE_FETCH_METADATA');
    }

    for (const allowedSite of ['same-origin', 'none', undefined]) {
      const allowedRes = await patchSession(
        makeReq('/api/session', {
          method: 'PATCH',
          sessionId: 'fix07-fetch-meta-01',
          headers:
            allowedSite !== undefined ? { 'sec-fetch-site': allowedSite } : {},
          body: { activeRole: 'Analyst' },
        }),
      );
      expect(allowedRes.status, `sec-fetch-site=${String(allowedSite)}`).toBe(
        200,
      );
    }
  });
});
