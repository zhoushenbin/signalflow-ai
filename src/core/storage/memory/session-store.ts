import { SystemClock, type Clock } from '../../shared/clock';
import type { Role } from '../../shared/domain-types';
import { DEFAULT_TENANT_ID } from '../seed-data';
import { MemoryStorageAdapter } from './adapter';

export const DEFAULT_MAX_SESSIONS = 200;
export const DEFAULT_SESSION_TTL_MS = 3_600_000;

export interface MemorySessionEntry {
  sessionId: string;
  adapter: MemoryStorageAdapter;
  activeTenantId: string;
  activeRole: Role;
  abortController: AbortController;
  drainTimer: ReturnType<typeof setTimeout> | null;
  epoch: number;
  createdAt: number;
  lastAccessedAt: number;
}

export interface MemorySessionStoreOptions {
  maxSessions?: number;
  sessionTtlMs?: number;
  clock?: Clock;
}

const SESSION_STORE_SYMBOL = Symbol.for('signalflow.sessionStore');

type GlobalWithSessionStore = typeof globalThis & {
  [SESSION_STORE_SYMBOL]?: MemorySessionStore;
};

export class MemorySessionStore {
  private readonly sessions = new Map<string, MemorySessionEntry>();
  private readonly maxSessions: number;
  private readonly sessionTtlMs: number;
  private readonly clock: Clock;

  constructor(options: MemorySessionStoreOptions = {}) {
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.clock = options.clock ?? new SystemClock();
  }

  getSessionCount(): number {
    this.pruneExpired();
    return this.sessions.size;
  }

  hasSession(sessionId: string): boolean {
    this.pruneExpired();
    return this.sessions.has(sessionId);
  }

  getSession(sessionId: string): MemorySessionEntry | null {
    this.pruneExpired();
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return null;
    }
    this.touch(entry);
    return entry;
  }

  getOrCreateSession(sessionId: string): MemorySessionEntry {
    this.pruneExpired();
    const existing = this.sessions.get(sessionId);
    if (existing) {
      this.touch(existing);
      return existing;
    }

    this.evictIfFull();
    const nowMs = this.clock.now().getTime();
    const entry: MemorySessionEntry = {
      sessionId,
      adapter: new MemoryStorageAdapter({ clock: this.clock }),
      activeTenantId: DEFAULT_TENANT_ID,
      activeRole: 'Owner',
      abortController: new AbortController(),
      drainTimer: null,
      epoch: 1,
      createdAt: nowMs,
      lastAccessedAt: nowMs,
    };
    this.sessions.set(sessionId, entry);
    return entry;
  }

  updateSessionContext(
    sessionId: string,
    patch: { activeTenantId?: string; activeRole?: Role },
  ): MemorySessionEntry {
    const entry = this.getOrCreateSession(sessionId);
    if (patch.activeTenantId !== undefined) {
      entry.activeTenantId = patch.activeTenantId;
    }
    if (patch.activeRole !== undefined) {
      entry.activeRole = patch.activeRole;
    }
    this.touch(entry);
    return entry;
  }

  /**
   * Cancels in-flight timers and aborts active async work for `sessionId`,
   * increments `epoch`, and swaps in a brand-new seeded MemoryStorageAdapter
   * + AbortController without mutating the previous world in place.
   */
  resetSession(sessionId: string): MemorySessionEntry {
    this.pruneExpired();
    const previous = this.sessions.get(sessionId);
    const nextEpoch = previous ? previous.epoch + 1 : 1;

    if (previous) {
      this.disposeEntry(previous, 'Session reset');
      this.sessions.delete(sessionId);
    } else {
      this.evictIfFull();
    }

    const nowMs = this.clock.now().getTime();
    const freshEntry: MemorySessionEntry = {
      sessionId,
      adapter: new MemoryStorageAdapter({ clock: this.clock }),
      activeTenantId: DEFAULT_TENANT_ID,
      activeRole: 'Owner',
      abortController: new AbortController(),
      drainTimer: null,
      epoch: nextEpoch,
      createdAt: nowMs,
      lastAccessedAt: nowMs,
    };
    this.sessions.set(sessionId, freshEntry);
    return freshEntry;
  }

  setDrainTimer(
    sessionId: string,
    expectedEpoch: number,
    timer: ReturnType<typeof setTimeout>,
  ): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.epoch !== expectedEpoch) {
      clearTimeout(timer);
      return false;
    }
    if (entry.drainTimer !== null) {
      clearTimeout(entry.drainTimer);
    }
    entry.drainTimer = timer;
    return true;
  }

  clearDrainTimer(sessionId: string, expectedEpoch?: number): void {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return;
    }
    if (expectedEpoch !== undefined && entry.epoch !== expectedEpoch) {
      return;
    }
    if (entry.drainTimer !== null) {
      clearTimeout(entry.drainTimer);
      entry.drainTimer = null;
    }
  }

  deleteSession(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return false;
    }
    this.disposeEntry(entry, 'Session deleted');
    this.sessions.delete(sessionId);
    return true;
  }

  pruneExpired(): number {
    const nowMs = this.clock.now().getTime();
    let evicted = 0;
    for (const [sessionId, entry] of this.sessions.entries()) {
      if (nowMs - entry.lastAccessedAt > this.sessionTtlMs) {
        this.disposeEntry(entry, 'Session expired');
        this.sessions.delete(sessionId);
        evicted += 1;
      }
    }
    return evicted;
  }

  clearAll(): void {
    for (const entry of this.sessions.values()) {
      this.disposeEntry(entry, 'Session store cleared');
    }
    this.sessions.clear();
  }

  private touch(entry: MemorySessionEntry): void {
    entry.lastAccessedAt = this.clock.now().getTime();
    this.sessions.delete(entry.sessionId);
    this.sessions.set(entry.sessionId, entry);
  }

  private evictIfFull(): void {
    while (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      const oldest = this.sessions.get(oldestKey);
      if (oldest) {
        this.disposeEntry(oldest, 'Session evicted by LRU limit');
      }
      this.sessions.delete(oldestKey);
    }
  }

  private disposeEntry(entry: MemorySessionEntry, reason: string): void {
    if (entry.drainTimer !== null) {
      clearTimeout(entry.drainTimer);
      entry.drainTimer = null;
    }
    if (!entry.abortController.signal.aborted) {
      entry.abortController.abort(new Error(reason));
    }
  }
}

export function getGlobalMemorySessionStore(): MemorySessionStore {
  const g = globalThis as GlobalWithSessionStore;
  if (!g[SESSION_STORE_SYMBOL]) {
    g[SESSION_STORE_SYMBOL] = new MemorySessionStore();
  }
  return g[SESSION_STORE_SYMBOL];
}

export function resetGlobalMemorySessionStoreForTests(): void {
  const g = globalThis as GlobalWithSessionStore;
  if (g[SESSION_STORE_SYMBOL]) {
    g[SESSION_STORE_SYMBOL].clearAll();
    delete g[SESSION_STORE_SYMBOL];
  }
}
