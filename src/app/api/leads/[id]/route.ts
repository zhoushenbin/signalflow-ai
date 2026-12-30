import { z } from 'zod';
import {
  CrmService,
  LEAD_STAGES,
  MAX_ESTIMATED_VALUE_USD,
  MAX_LEAD_NEXT_ACTION_LENGTH,
  MAX_LEAD_NOTES_LENGTH,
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

const UpdateLeadSchema = z
  .object({
    stage: z.enum(LEAD_STAGES).optional(),
    estimatedValueUsd: z
      .number()
      .int()
      .min(0)
      .max(MAX_ESTIMATED_VALUE_USD)
      .optional(),
    notes: z.string().max(MAX_LEAD_NOTES_LENGTH).optional(),
    nextAction: z.string().max(MAX_LEAD_NEXT_ACTION_LENGTH).nullable().optional(),
  })
  .refine(
    (data) =>
      data.stage !== undefined ||
      data.estimatedValueUsd !== undefined ||
      data.notes !== undefined ||
      data.nextAction !== undefined,
    {
      message:
        'At least one updatable field (stage, estimatedValueUsd, notes, nextAction) is required.',
    },
  );

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'leads:read');

    const crmService = new CrmService(ctx.storage, ctx.clock);
    const detail = await crmService.getLeadDetail(ctx.tenantId, id, ctx.role);

    return jsonResponse(detail, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const { id } = await context.params;
    // 1. Body cap + Zod validation
    const body = await parseJsonBody(request, UpdateLeadSchema);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'leads:update');

    // 4. Tenant-scoped lookup (404 on missing/cross-tenant ID)
    const existing = await ctx.storage.getLeadById(ctx.tenantId, id);
    if (!existing) {
      throw new NotFoundError('CRM lead not found in active workspace.', {
        leadId: id,
      });
    }

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 7. Atomic state transition validation + update + immutable audit log
    const crmService = new CrmService(ctx.storage, ctx.clock);
    const lead = await crmService.updateLead(ctx.tenantId, id, ctx.role, body);

    return jsonResponse({ lead }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
