import {
  CreditService,
  NotFoundError,
  QueueEngine,
  RateLimiter,
  assertPermission,
} from '@/core';
import {
  assertEmptyOrBoundedBody,
  assertSameOrigin,
  errorResponse,
  jsonResponse,
} from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    // 1. Body cap check
    await assertEmptyOrBoundedBody(request);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'jobs:cancel');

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

    // 7. Atomic cancel + refund
    const creditService = new CreditService(ctx.storage, ctx.clock);
    const queueEngine = new QueueEngine({
      storage: ctx.storage,
      creditService,
      rateLimiter,
      clock: ctx.clock,
    });
    const result = await queueEngine.cancelJob(ctx.tenantId, id, ctx.role);

    return jsonResponse(
      {
        job: result.job,
        creditRefunded: result.creditRefunded,
        refundedCredits: result.creditRefunded ? result.job.creditCost : 0,
      },
      { setCookie: ctx.setCookieHeader },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
