import { z } from 'zod';
import {
  CreditService,
  MonitorService,
  NotFoundError,
  QueueEngine,
  RateLimiter,
  assertPermission,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  getOptionalIdempotencyKey,
  jsonResponse,
  parseJsonBody,
  parseQueryEnum,
} from '@/lib/api/http';
import { scheduleMemorySessionDrain } from '@/lib/api/memory-worker';
import { getApiRuntimeOverrides, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const RunMonitorBodySchema = z.object({
  priority: z.number().int().min(-10).max(100).optional(),
  maxAttempts: z.number().int().min(1).max(5).optional(),
});

const RUN_MODES = ['auto', 'enqueue_only'] as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    const mode =
      parseQueryEnum(url.searchParams.get('mode'), RUN_MODES, 'mode') ?? 'auto';

    // 1. Body cap + Zod validation + Idempotency-Key syntax check
    const idempotencyKey = getOptionalIdempotencyKey(request);
    const body = await parseJsonBody(request, RunMonitorBodySchema, {
      optional: true,
    });
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'monitors:run');

    // 4. Tenant-scoped lookup (404 on missing/cross-tenant ID)
    const existing = await ctx.storage.getMonitorById(ctx.tenantId, id);
    if (!existing) {
      throw new NotFoundError('Monitor not found.', { monitorId: id });
    }

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 6. Outbound SSRF -> HTTP_FEED_DISABLED pre-flight (422, 0 credit deduction)
    const overrides = getApiRuntimeOverrides();
    const monitorService = new MonitorService({
      storage: ctx.storage,
      clock: ctx.clock,
      dnsLookup: overrides?.dnsLookup,
    });
    await monitorService.getMonitorForManualRun(ctx.tenantId, ctx.role, id);

    // 7. Atomic DB tx (idempotency claim + credit reserve + enqueue)
    const creditService = new CreditService(ctx.storage, ctx.clock);
    const queueEngine = new QueueEngine({
      storage: ctx.storage,
      creditService,
      rateLimiter,
      clock: ctx.clock,
    });
    const result = await queueEngine.enqueueMonitorRunJob({
      tenantId: ctx.tenantId,
      monitorId: id,
      actorRole: ctx.role,
      priority: body.priority,
      maxAttempts: body.maxAttempts,
      idempotencyKey,
      idempotencyScope: `POST /api/monitors/${id}/run`,
      requestPayload: {
        monitorId: id,
        priority: body.priority ?? 0,
        maxAttempts: body.maxAttempts ?? 3,
      },
      skipRateLimit: true,
    });

    if (
      ctx.driver === 'memory' &&
      ctx.memoryEntry &&
      !result.replayed &&
      mode !== 'enqueue_only'
    ) {
      scheduleMemorySessionDrain(ctx.memoryEntry);
    }

    return jsonResponse(
      {
        job: result.job,
        reservation: result.reservation,
        account: result.account,
      },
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
