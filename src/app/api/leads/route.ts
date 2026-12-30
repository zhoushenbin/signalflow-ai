import { z } from 'zod';
import {
  CrmService,
  LEAD_STAGES,
  MAX_COMPANY_OR_HANDLE_LENGTH,
  MAX_ESTIMATED_VALUE_USD,
  MAX_LEAD_NEXT_ACTION_LENGTH,
  MAX_LEAD_NOTES_LENGTH,
  MAX_LEAD_SOURCE_LENGTH,
  MAX_LEAD_TITLE_LENGTH,
  PRIORITIES,
  RateLimiter,
  ValidationError,
  assertPermission,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  getOptionalIdempotencyKey,
  jsonResponse,
  parseJsonBody,
  parseQueryEnum,
  parseQueryInt,
} from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Explicit allowlist schema: Zod strips any client-supplied tenantId, signalId,
// triageId, or other unauthorized fields automatically.
// Note: We intentionally do NOT trim companyOrHandle/title/notes/nextAction so
// leading whitespace/control chars are preserved verbatim and neutralized on CSV export.
const CreateLeadSchema = z.object({
  companyOrHandle: z
    .string()
    .min(1)
    .max(MAX_COMPANY_OR_HANDLE_LENGTH)
    .refine((val) => val.trim().length > 0, {
      message: 'companyOrHandle must not be blank.',
    }),
  title: z
    .string()
    .min(1)
    .max(MAX_LEAD_TITLE_LENGTH)
    .refine((val) => val.trim().length > 0, {
      message: 'title must not be blank.',
    }),
  source: z
    .string()
    .trim()
    .min(1)
    .max(MAX_LEAD_SOURCE_LENGTH)
    .optional(),
  stage: z.enum(LEAD_STAGES).optional(),
  estimatedValueUsd: z
    .number()
    .int()
    .min(0)
    .max(MAX_ESTIMATED_VALUE_USD)
    .optional(),
  notes: z.string().max(MAX_LEAD_NOTES_LENGTH).optional(),
  nextAction: z.string().max(MAX_LEAD_NEXT_ACTION_LENGTH).nullable().optional(),
});

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const stage = parseQueryEnum(
      url.searchParams.get('stage'),
      LEAD_STAGES,
      'stage',
    );
    const priority = parseQueryEnum(
      url.searchParams.get('priority'),
      PRIORITIES,
      'priority',
    );
    const rawQ = url.searchParams.get('q');
    if (rawQ !== null && rawQ.length > 200) {
      throw new ValidationError('Search query q must be at most 200 characters.', {
        field: 'q',
      });
    }
    const q = rawQ !== null && rawQ.length > 0 ? rawQ : undefined;
    const limit = parseQueryInt(url.searchParams.get('limit'), {
      field: 'limit',
      min: 1,
      max: 100,
    });
    const offset = parseQueryInt(url.searchParams.get('offset'), {
      field: 'offset',
      min: 0,
      max: 10_000,
    });

    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'leads:read');

    const crmService = new CrmService(ctx.storage, ctx.clock);
    const leads = await crmService.listLeads(ctx.tenantId, ctx.role, {
      ...(stage !== undefined ? { stage } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(q !== undefined ? { q } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });

    return jsonResponse({ leads }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    // 1. Body cap + Zod allowlist validation + Idempotency-Key syntax check
    const idempotencyKey = getOptionalIdempotencyKey(request);
    const body = await parseJsonBody(request, CreateLeadSchema);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'leads:create');

    // 5. Committed sliding-window rate limit (429)
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    await rateLimiter.checkAndConsume({
      tenantId: ctx.tenantId,
      bucket: 'api_mutations',
    });

    // 7. Atomic DB tx (idempotency claim + manual lead creation + audit log)
    const crmService = new CrmService(ctx.storage, ctx.clock);
    const result = await crmService.createManualLead(ctx.tenantId, ctx.role, {
      companyOrHandle: body.companyOrHandle,
      title: body.title,
      source: body.source,
      stage: body.stage,
      estimatedValueUsd: body.estimatedValueUsd,
      notes: body.notes,
      nextAction: body.nextAction,
      idempotencyKey,
      idempotencyScope: 'POST /api/leads',
      requestPayload: body,
    });

    return jsonResponse(
      { lead: result.lead },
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
