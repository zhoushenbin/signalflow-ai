import type { z } from 'zod';
import {
  ForbiddenError,
  PayloadTooLargeError,
  RateLimitedError,
  ValidationError,
  createId,
  isDomainError,
  logger,
  sanitizeText,
  sanitizeValue,
  validateIdempotencyKey,
} from '@/core';

export const MAX_JSON_BODY_BYTES = 64 * 1024; // 64 KiB
const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

export interface JsonResponseOptions {
  status?: number;
  headers?: Record<string, string>;
  setCookie?: string | null;
}

export function jsonResponse(
  body: unknown,
  options: JsonResponseOptions = {},
): Response {
  const headers = new Headers(options.headers);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'private, no-store');
  if (options.setCookie) {
    headers.append('Set-Cookie', options.setCookie);
  }
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers,
  });
}

export interface ErrorResponseOptions {
  requestId?: string;
  secrets?: ReadonlyArray<string | undefined>;
  setCookie?: string | null;
}

export function errorResponse(
  error: unknown,
  options: ErrorResponseOptions = {},
): Response {
  const requestId = options.requestId ?? createId('req');
  const secrets = options.secrets ?? [];
  const headers: Record<string, string> = {};

  if (isDomainError(error)) {
    if (error instanceof RateLimitedError) {
      headers['Retry-After'] = String(error.retryAfterSeconds);
      headers['X-RateLimit-Limit'] = String(error.limit);
      headers['X-RateLimit-Remaining'] = '0';
    }

    const payload: {
      error: {
        code: string;
        message: string;
        details?: unknown;
        requestId: string;
      };
    } = {
      error: {
        code: error.code,
        message: sanitizeText(error.message, secrets),
        requestId,
      },
    };

    if (error.details !== undefined) {
      payload.error.details = sanitizeValue(error.details, {
        secrets,
        maxDepth: 5,
      });
    }

    return jsonResponse(payload, {
      status: error.statusCode,
      headers,
      setCookie: options.setCookie,
    });
  }

  logger.error('Unhandled API route error', { requestId, error }, secrets);

  return jsonResponse(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
        requestId,
      },
    },
    {
      status: 500,
      headers,
      setCookie: options.setCookie,
    },
  );
}

function parseAllowedOriginsEnv(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS;
  const origins = new Set<string>();
  if (!raw) {
    return origins;
  }
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed entries in env config.
    }
  }
  return origins;
}

function resolveExpectedRequestOrigin(request: Request): string | null {
  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    parsedUrl = null;
  }

  const forwardedProto = request.headers.get('x-forwarded-proto');
  let scheme: string | null = null;
  if (forwardedProto) {
    const firstProto = forwardedProto.split(',')[0]?.trim().toLowerCase();
    if (firstProto === 'http' || firstProto === 'https') {
      scheme = firstProto;
    }
  }
  if (!scheme && parsedUrl) {
    scheme = parsedUrl.protocol.replace(/:$/, '').toLowerCase();
  }

  const forwardedHost = request.headers.get('x-forwarded-host');
  const rawHost =
    forwardedHost?.split(',')[0]?.trim() ||
    request.headers.get('host')?.trim() ||
    parsedUrl?.host;

  if (!scheme || !rawHost) {
    return null;
  }

  try {
    return new URL(`${scheme}://${rawHost}`).origin;
  } catch {
    return null;
  }
}

/**
 * Enforces strict Same-Origin validation when an `Origin` header is present on
 * a mutating request (rejecting `Origin: null`, prefix-spoofed origins, scheme
 * mismatches, and cross-host origins with `403 FORBIDDEN`).
 *
 * Allows absent `Origin` for non-browser API clients, Vitest, and Playwright Layer 2.
 */
export function assertSameOrigin(request: Request): void {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
    return;
  }

  const rawOrigin = request.headers.get('origin');
  if (rawOrigin === null) {
    const rawFetchSite = request.headers.get('sec-fetch-site');
    if (rawFetchSite !== null) {
      const normalizedFetchSite = rawFetchSite.trim().toLowerCase();
      if (
        normalizedFetchSite !== 'same-origin' &&
        normalizedFetchSite !== 'none'
      ) {
        throw new ForbiddenError(
          'Cross-site mutating request is not permitted.',
          { reason: 'CROSS_SITE_FETCH_METADATA' },
        );
      }
    }
    return;
  }

  const trimmedOrigin = rawOrigin.trim();
  if (trimmedOrigin.length === 0 || trimmedOrigin.toLowerCase() === 'null') {
    throw new ForbiddenError('Cross-origin mutating request is not permitted.', {
      reason: 'INVALID_ORIGIN',
    });
  }

  let originUrl: URL;
  try {
    originUrl = new URL(trimmedOrigin);
  } catch {
    throw new ForbiddenError('Cross-origin mutating request is not permitted.', {
      reason: 'MALFORMED_ORIGIN',
    });
  }

  if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
    throw new ForbiddenError('Cross-origin mutating request is not permitted.', {
      reason: 'INVALID_ORIGIN_SCHEME',
    });
  }

  const normalizedOrigin = originUrl.origin;
  const expectedOrigin = resolveExpectedRequestOrigin(request);
  if (expectedOrigin !== null && normalizedOrigin === expectedOrigin) {
    return;
  }

  const allowedOrigins = parseAllowedOriginsEnv();
  if (allowedOrigins.has(normalizedOrigin)) {
    return;
  }

  throw new ForbiddenError('Cross-origin mutating request is not permitted.', {
    reason: 'ORIGIN_MISMATCH',
  });
}

async function readBoundedBodyText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new PayloadTooLargeError(
        `Request body exceeds the ${maxBytes}-byte limit.`,
        { maxBytes },
      );
    }
  }

  if (!request.body) {
    const fallbackText = await request.text();
    const byteLength = Buffer.byteLength(fallbackText, 'utf8');
    if (byteLength > maxBytes) {
      throw new PayloadTooLargeError(
        `Request body exceeds the ${maxBytes}-byte limit.`,
        { maxBytes },
      );
    }
    return fallbackText;
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new PayloadTooLargeError(
            `Request body exceeds the ${maxBytes}-byte limit.`,
            { maxBytes },
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(combined);
}

export async function assertEmptyOrBoundedBody(
  request: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<void> {
  await readBoundedBodyText(request, maxBytes);
}

function formatZodIssues(error: z.ZodError): {
  message: string;
  issues: Array<{ path: string; message: string }>;
} {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join('.') || 'body',
    message: issue.message,
  }));
  const summary = issues
    .slice(0, 3)
    .map((i) => `${i.path}: ${i.message}`)
    .join('; ');
  return {
    message: summary || 'Request validation failed.',
    issues,
  };
}

export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  options: { optional?: boolean; maxBytes?: number } = {},
): Promise<T> {
  const maxBytes = options.maxBytes ?? MAX_JSON_BODY_BYTES;
  const rawText = await readBoundedBodyText(request, maxBytes);
  const trimmed = rawText.trim();

  let parsedRaw: unknown;
  if (trimmed.length === 0) {
    if (options.optional) {
      parsedRaw = {};
    } else {
      throw new ValidationError('Request body must be a valid JSON object.');
    }
  } else {
    try {
      parsedRaw = JSON.parse(trimmed);
    } catch {
      throw new ValidationError('Request body contains malformed JSON.');
    }
  }

  const result = schema.safeParse(parsedRaw);
  if (!result.success) {
    const formatted = formatZodIssues(result.error);
    throw new ValidationError(formatted.message, { issues: formatted.issues });
  }
  return result.data;
}

export function getOptionalIdempotencyKey(request: Request): string | undefined {
  const raw = request.headers.get('idempotency-key');
  if (raw === null) {
    return undefined;
  }
  return validateIdempotencyKey(raw);
}

export function parseQueryEnum<T extends string>(
  raw: string | null,
  allowed: readonly T[],
  field: string,
): T | undefined {
  if (raw === null || raw.length === 0) {
    return undefined;
  }
  if ((allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  throw new ValidationError(
    `Invalid query parameter '${field}'. Expected one of: ${allowed.join(', ')}.`,
    { field, allowed: [...allowed] },
  );
}

export function parseQueryInt(
  raw: string | null,
  options: { field: string; min: number; max: number },
): number | undefined {
  if (raw === null || raw.length === 0) {
    return undefined;
  }
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new ValidationError(
      `Query parameter '${options.field}' must be an integer between ${options.min} and ${options.max}.`,
      { field: options.field },
    );
  }
  const parsed = Number(raw.trim());
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < options.min ||
    parsed > options.max
  ) {
    throw new ValidationError(
      `Query parameter '${options.field}' must be an integer between ${options.min} and ${options.max}.`,
      { field: options.field, min: options.min, max: options.max },
    );
  }
  return parsed;
}

export function parseQueryBoolean(
  raw: string | null,
  field: string,
): boolean | undefined {
  if (raw === null || raw.length === 0) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  throw new ValidationError(
    `Query parameter '${field}' must be 'true' or 'false'.`,
    { field },
  );
}
