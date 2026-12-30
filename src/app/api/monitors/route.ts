import { z } from 'zod';
import {
  DEFAULT_CADENCE_MINUTES,
  MAX_CADENCE_MINUTES,
  MAX_MONITOR_LIST_ITEMS,
  MAX_MONITOR_NAME_LENGTH,
  MAX_MONITOR_TERM_LENGTH,
  MAX_TARGET_URL_LENGTH,
  MIN_CADENCE_MINUTES,
  MonitorService,
  RateLimiter,
  SIGNAL_SOURCES,
  assertPermission,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  getOptionalIdempotencyKey,
  jsonResponse,
  parseJsonBody,
  parseQueryBoolean,
  parseQueryEnum,
} from '@/lib/api/http';
import { getApiRuntimeOverrides, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CreateMonitorSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_MONITOR_NAME_LENGTH),
    source: z.enum(SIGNAL_SOURCES),
    keywords: z
      .array(z.string().trim().min(1).max(MAX_MONITOR_TERM_LENGTH))
      .min(1)
      .max(MAX_MONITOR_LIST_ITEMS),
    competitors: z
      .array(z.string().trim().min(1).max(MAX_MONITOR_TERM_LENGTH))
      .max(MAX_MONITOR_LIST_ITEMS)
      .optional(),
    targetUrl: z.string().trim().max(MAX_TARGET_URL_LENGTH).nullable().optional(),
    isActive: z.boolean().optional(),
    cadenceMinutes: z
      .number()
      .int()
      .min(MIN_CADENCE_MINUTES)
      .max(MAX_CADENCE_MINUTES)
      .default(DEFAULT_CADENCE_MINUTES),
  })
  .superRefine((data, ctx) => {
    if (
      data.source === 'http_feed' &&
      (!data.targetUrl || data.targetUrl.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetUrl'],
        message: 'targetUrl is required when monitor source is http_feed.',
      });
    }
  });

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const isActive = parseQueryBoolean(
      url.searchParams.get('isActive'),
      'isActive',
    );
    const source = parseQueryEnum(
      url.searchParams.get('source'),
      SIGNAL_SOURCES,
      'source',
    );

    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'monitors:read');

    const overrides = getApiRuntimeOverrides();
    const monitorService = new MonitorService({
      storage: ctx.storage,
      clock: ctx.clock,
      dnsLookup: overrides?.dnsLookup,
    });
    const monitors = await monitorService.listMonitors(ctx.tenantId, {
      ...(isActive !== undefined ? { isActive } : {}),
      ...(source !== undefined ? { source } : {}),
    });

    return jsonResponse({ monitors }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    // 1. Body cap + Zod validation + Idempotency-Key syntax check
    const idempotencyKey = getOptionalIdempotencyKey(request);
    const body = await parseJsonBody(request, CreateMonitorSchema);
    // 2. Same-Origin guard (403 before rate-limit/credits)
    assertSameOrigin(request);
    // Resolve session context
    const ctx = await resolveApiSession(request);
    // 3. Server-side RBAC (403 before rate-limit/credits)
    assertPermission(ctx.role, 'monitors:create');

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 6-7. SSRF -> HTTP_FEED_DISABLED pre-flight + atomic DB tx with optional Idempotency-Key
    const overrides = getApiRuntimeOverrides();
    const monitorService = new MonitorService({
      storage: ctx.storage,
      clock: ctx.clock,
      dnsLookup: overrides?.dnsLookup,
    });
    const result = await monitorService.createMonitorIdempotent(
      ctx.tenantId,
      ctx.role,
      {
        name: body.name,
        source: body.source,
        keywords: body.keywords,
        competitors: body.competitors,
        targetUrl: body.targetUrl ?? null,
        isActive: body.isActive,
        cadenceMinutes: body.cadenceMinutes,
        idempotencyKey,
        idempotencyScope: 'POST /api/monitors',
        requestPayload: body,
      },
    );

    return jsonResponse(
      { monitor: result.monitor },
      {
        status: result.status,
        headers: result.replayed
          ? { 'X-Idempotency-Replayed': 'true' }
          : undefined,
        setCookie: ctx.setCookieHeader,
      },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
