import crypto from 'node:crypto';
import { SystemClock, type Clock } from '../shared/clock';
import { ConflictError, ValidationError } from '../shared/errors';
import type { StorageAdapter, TransactionalUnitOfWork } from '../storage/types';

export const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{4,128}$/;
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export function validateIdempotencyKey(rawKey: string): string {
  if (typeof rawKey !== 'string' || !IDEMPOTENCY_KEY_REGEX.test(rawKey)) {
    throw new ValidationError(
      'Idempotency-Key must be 4-128 characters using letters, digits, ".", "_", ":", or "-".',
      { field: 'Idempotency-Key' },
    );
  }
  return rawKey;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const sorted: Record<string, unknown> = {};
  const keys = Object.keys(value as Record<string, unknown>).sort();
  for (const key of keys) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

export function canonicalJsonStringify(payload: unknown): string {
  return JSON.stringify(canonicalizeValue(payload ?? null));
}

export function computeRequestHash(payload: unknown): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(payload))
    .digest('hex');
}

export interface ExecuteIdempotentOptions<T> {
  storage: StorageAdapter;
  tenantId: string;
  scope: string;
  key: string;
  requestPayload: unknown;
  ttlMs?: number;
  clock?: Clock;
  execute: (
    tx: TransactionalUnitOfWork,
  ) => Promise<{ status: number; body: T; resourceId?: string | null }>;
}

export interface ExecuteIdempotentResult<T> {
  status: number;
  originalStatus: number;
  body: T;
  resourceId: string | null;
  replayed: boolean;
}

/**
 * Executes a mutating domain operation inside a single atomic DB transaction
 * guarded by `(tenantId, scope, key)` idempotency semantics.
 *
 * Stateless Zod, RBAC, and network SSRF checks MUST complete before calling
 * this function so no DB transaction or lock is held across network I/O.
 */
export async function executeIdempotent<T>(
  options: ExecuteIdempotentOptions<T>,
): Promise<ExecuteIdempotentResult<T>> {
  const key = validateIdempotencyKey(options.key);
  const requestHash = computeRequestHash(options.requestPayload);
  const clock = options.clock ?? new SystemClock();
  const ttlMs = options.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;

  return options.storage.runInTransaction(async (tx) => {
    const now = clock.now();
    const expiresAt = new Date(now.getTime() + ttlMs);

    const claim = await tx.tryClaimIdempotencyKey({
      tenantId: options.tenantId,
      scope: options.scope,
      key,
      requestHash,
      createdAt: now,
      expiresAt,
    });

    if (!claim.claimed) {
      const existing = claim.existing;
      if (existing.requestHash !== requestHash) {
        throw new ConflictError(
          'IDEMPOTENCY_KEY_CONFLICT',
          'Idempotency-Key was already used with a different request payload.',
          { scope: options.scope, key },
        );
      }
      if (existing.responseStatus === null) {
        throw new ConflictError(
          'IDEMPOTENCY_IN_PROGRESS',
          'A request with this Idempotency-Key is currently in progress.',
          { scope: options.scope, key },
        );
      }

      return {
        status: 200,
        originalStatus: existing.responseStatus,
        body: existing.responseBody as T,
        resourceId: existing.resourceId,
        replayed: true,
      };
    }

    const execution = await options.execute(tx);
    const resourceId = execution.resourceId ?? null;

    await tx.finalizeIdempotencyKey({
      tenantId: options.tenantId,
      scope: options.scope,
      key,
      responseStatus: execution.status,
      responseBody: execution.body,
      resourceId,
    });

    return {
      status: execution.status,
      originalStatus: execution.status,
      body: execution.body,
      resourceId,
      replayed: false,
    };
  });
}
