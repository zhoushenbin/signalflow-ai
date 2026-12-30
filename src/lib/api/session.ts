import crypto from 'node:crypto';
import {
  DEFAULT_TENANT_ID,
  ROLES,
  SystemClock,
  ValidationError,
  getGlobalPostgresClient,
  getMemorySessionStore,
  getPostgresStorageAdapter,
  getStorageDriver,
  resetPostgresDemoData,
  type Clock,
  type ConnectorRegistry,
  type DnsLookupFn,
  type MemorySessionEntry,
  type Role,
  type SafeTransport,
  type StorageAdapter,
  type StorageDriver,
} from '@/core';

// IMPORTANT: Never import `cookies()` or `headers()` from `next/headers` here.
// Reading directly from `request.headers` and emitting `Set-Cookie` on Response
// guarantees Route Handlers execute identically in Next.js 15 and Vitest.

export const DEMO_SESSION_COOKIE = 'sf_demo_session';
export const PG_CONTEXT_COOKIE = 'sf_pg_ctx';
export const DEMO_SESSION_HEADER = 'x-demo-session-id';
export const DEMO_SESSION_ID_REGEX = /^[A-Za-z0-9_-]{8,64}$/;
export const MINTED_SESSION_COOKIE_REGEX = /^[0-9a-f]{32}$/;
const COOKIE_SESSION_PREFIX = 'cookie:';
export const PG_PREFS_MAX_ENTRIES = 200;

export interface ApiRuntimeOverrides {
  postgresAdapter?: StorageAdapter;
  postgresResetFn?: () => Promise<void>;
  clock?: Clock;
  byokTransport?: SafeTransport;
  byokDnsLookup?: DnsLookupFn;
  byokTimeoutMs?: number;
  byokMaxBytes?: number;
  zeroKeyChunkDelayMs?: number;
  connectorRegistry?: ConnectorRegistry;
  dnsLookup?: DnsLookupFn;
}

interface PgSessionPreference {
  activeTenantId: string;
  activeRole: Role;
  lastAccessedAt: number;
}

const RUNTIME_OVERRIDES_SYMBOL = Symbol.for('signalflow.apiRuntimeOverrides');
const PG_PREFS_SYMBOL = Symbol.for('signalflow.pgSessionPrefs');

type GlobalWithApiRuntime = typeof globalThis & {
  [RUNTIME_OVERRIDES_SYMBOL]?: ApiRuntimeOverrides;
  [PG_PREFS_SYMBOL]?: Map<string, PgSessionPreference>;
};

export function getApiRuntimeOverrides(): ApiRuntimeOverrides | undefined {
  return (globalThis as GlobalWithApiRuntime)[RUNTIME_OVERRIDES_SYMBOL];
}

export function setApiRuntimeOverrides(
  overrides: ApiRuntimeOverrides | null,
): void {
  const g = globalThis as GlobalWithApiRuntime;
  if (overrides === null) {
    delete g[RUNTIME_OVERRIDES_SYMBOL];
  } else {
    g[RUNTIME_OVERRIDES_SYMBOL] = overrides;
  }
}

export function clearPgPreferenceMapForTests(): void {
  const g = globalThis as GlobalWithApiRuntime;
  g[PG_PREFS_SYMBOL]?.clear();
}

function getPgPreferenceMap(): Map<string, PgSessionPreference> {
  const g = globalThis as GlobalWithApiRuntime;
  if (!g[PG_PREFS_SYMBOL]) {
    g[PG_PREFS_SYMBOL] = new Map<string, PgSessionPreference>();
  }
  return g[PG_PREFS_SYMBOL];
}

function getPgPreference(sessionId: string): PgSessionPreference | null {
  const map = getPgPreferenceMap();
  const existing = map.get(sessionId);
  if (!existing) {
    return null;
  }
  existing.lastAccessedAt = Date.now();
  map.delete(sessionId);
  map.set(sessionId, existing);
  return existing;
}

function setPgPreference(
  sessionId: string,
  pref: { activeTenantId: string; activeRole: Role },
): void {
  const map = getPgPreferenceMap();
  if (map.has(sessionId)) {
    map.delete(sessionId);
  } else {
    while (map.size >= PG_PREFS_MAX_ENTRIES) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      map.delete(oldestKey);
    }
  }
  map.set(sessionId, {
    activeTenantId: pref.activeTenantId,
    activeRole: pref.activeRole,
    lastAccessedAt: Date.now(),
  });
}

export function getActivePostgresAdapter(): StorageAdapter {
  const overrides = getApiRuntimeOverrides();
  if (overrides?.postgresAdapter) {
    return overrides.postgresAdapter;
  }
  return getPostgresStorageAdapter();
}

export function getActiveClock(): Clock {
  return getApiRuntimeOverrides()?.clock ?? new SystemClock();
}

export function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const rawValue = trimmed.slice(eqIndex + 1).trim();
    if (key.length === 0) {
      continue;
    }
    let decoded = rawValue;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      decoded = rawValue;
    }
    if (!cookies.has(key)) {
      cookies.set(key, decoded);
    }
  }
  return cookies;
}

export function isSecureRequest(request: Request): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    const primaryProto = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (primaryProto === 'https') {
      return true;
    }
    if (primaryProto === 'http') {
      return false;
    }
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildHttpOnlyCookie(
  name: string,
  value: string,
  secure: boolean,
): string {
  const parts = [`${name}=${value}`, 'HttpOnly', 'SameSite=Lax', 'Path=/'];
  if (secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function isValidRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function encodePgContextCookieValue(ctx: {
  activeTenantId: string;
  activeRole: Role;
}): string {
  return Buffer.from(
    JSON.stringify({ t: ctx.activeTenantId, r: ctx.activeRole }),
    'utf8',
  ).toString('base64url');
}

export function decodePgContextCookieValue(
  raw: string | undefined,
): { activeTenantId?: string; activeRole?: Role; validFormat: boolean } {
  if (!raw || raw.length === 0 || raw.length > 512) {
    return { validFormat: false };
  }
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { validFormat: false };
    }
    const obj = parsed as { t?: unknown; r?: unknown };
    const activeTenantId =
      typeof obj.t === 'string' && obj.t.length > 0 && obj.t.length <= 64
        ? obj.t
        : undefined;
    const activeRole = isValidRole(obj.r) ? obj.r : undefined;
    return {
      activeTenantId,
      activeRole,
      validFormat: activeTenantId !== undefined && activeRole !== undefined,
    };
  } catch {
    return { validFormat: false };
  }
}

export function validateDemoSessionHeader(request: Request): string | null {
  const raw = request.headers.get(DEMO_SESSION_HEADER);
  if (raw === null) {
    return null;
  }
  if (!DEMO_SESSION_ID_REGEX.test(raw)) {
    throw new ValidationError(
      'x-demo-session-id must be 8-64 characters using letters, digits, "_", or "-".',
      { field: DEMO_SESSION_HEADER },
    );
  }
  return raw;
}

export interface ApiSessionContext {
  driver: StorageDriver;
  storage: StorageAdapter;
  tenantId: string;
  role: Role;
  sessionId: string | null;
  authSource: 'header' | 'cookie' | 'minted';
  setCookieHeader: string | null;
  memoryEntry: MemorySessionEntry | null;
  capturedEpoch: number | null;
  sessionAbortSignal: AbortSignal | undefined;
  clock: Clock;
}

async function resolveValidatedTenantId(
  storage: StorageAdapter,
  candidate: string | undefined,
): Promise<{ tenantId: string; fellBack: boolean }> {
  if (candidate) {
    const found = await storage.getTenantById(candidate);
    if (found) {
      return { tenantId: found.id, fellBack: false };
    }
  }
  const fallback = await storage.getTenantById(DEFAULT_TENANT_ID);
  if (fallback) {
    return { tenantId: fallback.id, fellBack: candidate !== undefined };
  }
  const tenants = await storage.listTenants();
  if (tenants.length > 0 && tenants[0]) {
    return { tenantId: tenants[0].id, fellBack: true };
  }
  return { tenantId: DEFAULT_TENANT_ID, fellBack: true };
}

export async function resolveApiSession(
  request: Request,
): Promise<ApiSessionContext> {
  const headerSessionId = validateDemoSessionHeader(request);
  const driver = getStorageDriver();
  const clock = getActiveClock();
  const cookies = parseCookieHeader(request.headers.get('cookie'));
  const secure = isSecureRequest(request);

  if (driver === 'postgres') {
    // STRICT INVARIANT: Never allocate MemoryWorld or touch MemorySessionStore in postgres mode.
    const storage = getActivePostgresAdapter();

    if (headerSessionId !== null) {
      const pref = getPgPreference(headerSessionId);
      const { tenantId } = await resolveValidatedTenantId(
        storage,
        pref?.activeTenantId,
      );
      const role: Role = pref && isValidRole(pref.activeRole) ? pref.activeRole : 'Owner';
      return {
        driver,
        storage,
        tenantId,
        role,
        sessionId: headerSessionId,
        authSource: 'header',
        setCookieHeader: null,
        memoryEntry: null,
        capturedEpoch: null,
        sessionAbortSignal: undefined,
        clock,
      };
    }

    const rawPgCookie = cookies.get(PG_CONTEXT_COOKIE);
    const decoded = decodePgContextCookieValue(rawPgCookie);
    const { tenantId, fellBack } = await resolveValidatedTenantId(
      storage,
      decoded.activeTenantId,
    );
    const role: Role = decoded.activeRole ?? 'Owner';
    const needsCookieSync =
      rawPgCookie === undefined || !decoded.validFormat || fellBack;
    const setCookieHeader = needsCookieSync
      ? buildHttpOnlyCookie(
          PG_CONTEXT_COOKIE,
          encodePgContextCookieValue({ activeTenantId: tenantId, activeRole: role }),
          secure,
        )
      : null;

    return {
      driver,
      storage,
      tenantId,
      role,
      sessionId: null,
      authSource: rawPgCookie !== undefined ? 'cookie' : 'minted',
      setCookieHeader,
      memoryEntry: null,
      capturedEpoch: null,
      sessionAbortSignal: undefined,
      clock,
    };
  }

  // Memory mode (session-isolated Zero-DB Live Demo)
  const store = getMemorySessionStore();
  if (headerSessionId !== null) {
    const entry = store.getOrCreateSession(headerSessionId);
    return {
      driver,
      storage: entry.adapter,
      tenantId: entry.activeTenantId,
      role: entry.activeRole,
      sessionId: entry.sessionId,
      authSource: 'header',
      // Never echo x-demo-session-id into Set-Cookie.
      setCookieHeader: null,
      memoryEntry: entry,
      capturedEpoch: entry.epoch,
      sessionAbortSignal: entry.abortController.signal,
      clock,
    };
  }

  const cookieSessionId = cookies.get(DEMO_SESSION_COOKIE);
  if (cookieSessionId && MINTED_SESSION_COOKIE_REGEX.test(cookieSessionId)) {
    const existingEntry = store.getSession(
      `${COOKIE_SESSION_PREFIX}${cookieSessionId}`,
    );
    if (existingEntry) {
      return {
        driver,
        storage: existingEntry.adapter,
        tenantId: existingEntry.activeTenantId,
        role: existingEntry.activeRole,
        sessionId: existingEntry.sessionId,
        authSource: 'cookie',
        setCookieHeader: null,
        memoryEntry: existingEntry,
        capturedEpoch: existingEntry.epoch,
        sessionAbortSignal: existingEntry.abortController.signal,
        clock,
      };
    }
  }

  // Mint strictly random 32-hex session ID via crypto.randomBytes(16) and store
  // under a dedicated `cookie:` namespace so browser cookies cannot collide
  // with `x-demo-session-id` header sessions or be fixed by an attacker.
  const mintedId = crypto.randomBytes(16).toString('hex');
  const entry = store.getOrCreateSession(`${COOKIE_SESSION_PREFIX}${mintedId}`);
  return {
    driver,
    storage: entry.adapter,
    tenantId: entry.activeTenantId,
    role: entry.activeRole,
    sessionId: entry.sessionId,
    authSource: 'minted',
    setCookieHeader: buildHttpOnlyCookie(DEMO_SESSION_COOKIE, mintedId, secure),
    memoryEntry: entry,
    capturedEpoch: entry.epoch,
    sessionAbortSignal: entry.abortController.signal,
    clock,
  };
}

export async function updateApiSessionContext(
  request: Request,
  ctx: ApiSessionContext,
  patch: { activeTenantId?: string; activeRole?: Role },
): Promise<ApiSessionContext> {
  const nextTenantId = patch.activeTenantId ?? ctx.tenantId;
  const nextRole = patch.activeRole ?? ctx.role;
  const secure = isSecureRequest(request);

  if (ctx.driver === 'postgres') {
    if (ctx.authSource === 'header' && ctx.sessionId) {
      setPgPreference(ctx.sessionId, {
        activeTenantId: nextTenantId,
        activeRole: nextRole,
      });
      return {
        ...ctx,
        tenantId: nextTenantId,
        role: nextRole,
        setCookieHeader: null,
      };
    }

    const cookieVal = encodePgContextCookieValue({
      activeTenantId: nextTenantId,
      activeRole: nextRole,
    });
    return {
      ...ctx,
      tenantId: nextTenantId,
      role: nextRole,
      setCookieHeader: buildHttpOnlyCookie(PG_CONTEXT_COOKIE, cookieVal, secure),
    };
  }

  const store = getMemorySessionStore();
  const entry = store.updateSessionContext(ctx.sessionId!, {
    activeTenantId: nextTenantId,
    activeRole: nextRole,
  });

  return {
    ...ctx,
    storage: entry.adapter,
    tenantId: entry.activeTenantId,
    role: entry.activeRole,
    memoryEntry: entry,
    capturedEpoch: entry.epoch,
    sessionAbortSignal: entry.abortController.signal,
  };
}

export async function resetApiSession(
  request: Request,
  ctx: ApiSessionContext,
): Promise<ApiSessionContext> {
  const secure = isSecureRequest(request);

  if (ctx.driver === 'postgres') {
    const overrides = getApiRuntimeOverrides();
    if (overrides?.postgresResetFn) {
      await overrides.postgresResetFn();
    } else {
      const { db } = getGlobalPostgresClient();
      await resetPostgresDemoData(db, ctx.clock);
    }

    if (ctx.authSource === 'header' && ctx.sessionId) {
      setPgPreference(ctx.sessionId, {
        activeTenantId: DEFAULT_TENANT_ID,
        activeRole: 'Owner',
      });
      return {
        ...ctx,
        tenantId: DEFAULT_TENANT_ID,
        role: 'Owner',
        setCookieHeader: null,
      };
    }

    const cookieVal = encodePgContextCookieValue({
      activeTenantId: DEFAULT_TENANT_ID,
      activeRole: 'Owner',
    });
    return {
      ...ctx,
      tenantId: DEFAULT_TENANT_ID,
      role: 'Owner',
      setCookieHeader: buildHttpOnlyCookie(PG_CONTEXT_COOKIE, cookieVal, secure),
    };
  }

  const store = getMemorySessionStore();
  const freshEntry = store.resetSession(ctx.sessionId!);
  return {
    ...ctx,
    storage: freshEntry.adapter,
    tenantId: freshEntry.activeTenantId,
    role: freshEntry.activeRole,
    memoryEntry: freshEntry,
    capturedEpoch: freshEntry.epoch,
    sessionAbortSignal: freshEntry.abortController.signal,
  };
}
