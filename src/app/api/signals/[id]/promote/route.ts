import {
  CrmService,
  NotFoundError,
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
    // 1. Body size cap
    await assertEmptyOrBoundedBody(request);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'signals:promote');

    // 4. Tenant-scoped signal lookup (404 on missing/cross-tenant ID)
    const signal = await ctx.storage.getSignalById(ctx.tenantId, id);
    if (!signal) {
      throw new NotFoundError('Signal not found in active workspace.', {
        signalId: id,
      });
    }

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 7. Race-safe atomic promote (201 created, 200 alreadyPromoted: true)
    const crmService = new CrmService(ctx.storage, ctx.clock);
    const result = await crmService.promoteSignal(ctx.tenantId, id, ctx.role);

    return jsonResponse(
      {
        lead: result.lead,
        leadId: result.lead.id,
        alreadyPromoted: result.alreadyPromoted,
      },
      {
        status: result.alreadyPromoted ? 200 : 201,
        setCookie: ctx.setCookieHeader,
      },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
