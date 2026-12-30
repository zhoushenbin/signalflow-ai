import { z } from 'zod';
import {
  CrmService,
  MAX_APPROVED_DRAFT_REPLY_LENGTH,
  NotFoundError,
  RateLimiter,
  assertPermission,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonBody,
} from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ApproveReplySchema = z.object({
  draftReply: z
    .string()
    .min(1)
    .max(MAX_APPROVED_DRAFT_REPLY_LENGTH)
    .refine((val) => val.trim().length > 0, {
      message: 'draftReply must not be blank.',
    }),
  humanConfirmed: z.literal(true, {
    errorMap: () => ({
      message:
        'Explicit human confirmation (humanConfirmed: true) is required.',
    }),
  }),
  deliveryChannel: z.literal('manual_copy').default('manual_copy'),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    // 1. Body cap + Zod validation
    const body = await parseJsonBody(request, ApproveReplySchema);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'signals:approve_reply');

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

    // 7. Atomic HITL approval + audit log + linked lead sync
    const crmService = new CrmService(ctx.storage, ctx.clock);
    const result = await crmService.approveReply(
      ctx.tenantId,
      id,
      ctx.role,
      body,
    );

    return jsonResponse(result, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
