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

const RetryJobBodySchema = z.object({
  reason: z.string().trim().max(240).optional(),
});

const RETRY_MODES = ['auto', 'enqueue_only'] as const;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    const mode =
      parseQueryEnum(url.searchParams.get('mode'), RETRY_MODES, 'mode') ??
      'auto';

    // 1. Body cap + Zod validation + Idempotency-Key syntax check
    const idempotencyKey = getOptionalIdempotencyKey(request);
    const body = await parseJsonBody(request, RetryJobBodySchema, {
      optional: true,
    });
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'jobs:retry');

    // 4. Tenant-scoped lookup: unconditionally 404 on missing or cross-tenant ID
    const existing = await ctx.storage.getJobById(ctx.tenantId, id);
    if (!existing) {
      throw new NotFoundError('Job not found.', { jobId: id });
    }

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 6. Pre-flight SSRF & allow_http_feed check if retrying an http_feed monitor job
    if (existing.monitorId) {
      const monitor = await ctx.storage.getMonitorById(
        ctx.tenantId,
        existing.monitorId,
      );
      if (monitor && monitor.source === 'http_feed') {
        const overrides = getApiRuntimeOverrides();
        const monitorService = new MonitorService({
          storage: ctx.storage,
          clock: ctx.clock,
          dnsLookup: overrides?.dnsLookup,
        });
        await monitorService.getMonitorForManualRun(
          ctx.tenantId,
          ctx.role,
          monitor.id,
        );
      }
    }

    // 7. Atomic DB tx (idempotency claim + credit reserve + new queued job + retried_by_job_id)
    const creditService = new CreditService(ctx.storage, ctx.clock);
    const queueEngine = new QueueEngine({
      storage: ctx.storage,
      creditService,
      rateLimiter,
      clock: ctx.clock,
    });
    const result = await queueEngine.retryJob({
      tenantId: ctx.tenantId,
      jobId: id,
      actorRole: ctx.role,
      idempotencyKey,
      idempotencyScope: `POST /api/jobs/${id}/retry`,
      requestPayload: {
        jobId: id,
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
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
        originalJob: result.originalJob,
        job: result.newJob,
        newJob: result.newJob,
        reservation: result.reservation,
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
