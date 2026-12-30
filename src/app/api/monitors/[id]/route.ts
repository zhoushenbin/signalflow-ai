import { z } from 'zod';
import {
  MAX_CADENCE_MINUTES,
  MAX_MONITOR_LIST_ITEMS,
  MAX_MONITOR_NAME_LENGTH,
  MAX_MONITOR_TERM_LENGTH,
  MAX_TARGET_URL_LENGTH,
  MIN_CADENCE_MINUTES,
  MonitorService,
  NotFoundError,
  RateLimiter,
  ValidationError,
  assertPermission,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonBody,
} from '@/lib/api/http';
import { getApiRuntimeOverrides, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UpdateMonitorSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_MONITOR_NAME_LENGTH).optional(),
    keywords: z
      .array(z.string().trim().min(1).max(MAX_MONITOR_TERM_LENGTH))
      .min(1)
      .max(MAX_MONITOR_LIST_ITEMS)
      .optional(),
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
      .optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.keywords !== undefined ||
      data.competitors !== undefined ||
      data.targetUrl !== undefined ||
      data.isActive !== undefined ||
      data.cadenceMinutes !== undefined,
    { message: 'At least one updatable monitor field must be provided.' },
  );

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    // 1. Body cap + Zod validation
    const body = await parseJsonBody(request, UpdateMonitorSchema);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403 before lookup/rate-limit)
    assertPermission(ctx.role, 'monitors:update');

    // 4. Tenant-scoped lookup (404 on missing or cross-tenant ID)
    const existing = await ctx.storage.getMonitorById(ctx.tenantId, id);
    if (!existing) {
      throw new NotFoundError('Monitor not found.', { monitorId: id });
    }

    if (
      existing.source === 'http_feed' &&
      body.targetUrl !== undefined &&
      (!body.targetUrl || body.targetUrl.trim().length === 0)
    ) {
      throw new ValidationError(
        'targetUrl is required when monitor source is http_feed.',
        { field: 'targetUrl', source: 'http_feed' },
      );
    }

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 6-7. SSRF -> HTTP_FEED_DISABLED + atomic update
    const overrides = getApiRuntimeOverrides();
    const monitorService = new MonitorService({
      storage: ctx.storage,
      clock: ctx.clock,
      dnsLookup: overrides?.dnsLookup,
    });
    const monitor = await monitorService.updateMonitor(
      ctx.tenantId,
      ctx.role,
      id,
      body,
    );

    return jsonResponse({ monitor }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
