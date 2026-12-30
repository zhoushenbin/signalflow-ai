import { z } from 'zod';
import {
  MAX_MONTHLY_CREDIT_CAP,
  MAX_PER_RUN_CREDIT_CAP,
  MAX_RATE_LIMIT_PER_MINUTE,
  TenantService,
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

const UpdateSettingsSchema = z
  .object({
    perRunCreditCap: z
      .number()
      .int()
      .min(1)
      .max(MAX_PER_RUN_CREDIT_CAP)
      .optional(),
    monthlyCreditCap: z
      .number()
      .int()
      .min(1)
      .max(MAX_MONTHLY_CREDIT_CAP)
      .optional(),
    rateLimitPerMinute: z
      .number()
      .int()
      .min(1)
      .max(MAX_RATE_LIMIT_PER_MINUTE)
      .optional(),
    lowBalanceThresholdPct: z.number().int().min(1).max(90).optional(),
    allowHttpFeed: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.perRunCreditCap !== undefined ||
      data.monthlyCreditCap !== undefined ||
      data.rateLimitPerMinute !== undefined ||
      data.lowBalanceThresholdPct !== undefined ||
      data.allowHttpFeed !== undefined,
    { message: 'At least one workspace setting field must be provided.' },
  );

export async function PATCH(request: Request): Promise<Response> {
  try {
    // 1. Body cap + Zod validation (int4-safe bounds, positive ints)
    const body = await parseJsonBody(request, UpdateSettingsSchema);
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. Server-side RBAC: strictly Owner ONLY (403 for Analyst/Viewer)
    assertPermission(ctx.role, 'workspace:settings:update');
    if (body.allowHttpFeed !== undefined) {
      assertPermission(ctx.role, 'workspace:http_feed:toggle');
    }

    // 7. Atomic DB tx (locks tenant_settings FOR UPDATE, validates two-way
    //    partial nextPerRunCap <= nextMonthlyCap, updates settings + audit log)
    const tenantService = new TenantService(ctx.storage, ctx.clock);
    const settings = await tenantService.updateSettings(
      ctx.tenantId,
      ctx.role,
      body,
    );

    return jsonResponse({ settings }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
