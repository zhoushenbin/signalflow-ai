import { CreditService, assertPermission } from '@/core';
import { errorResponse, jsonResponse } from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'workspace:credits:read');
    const summary = await new CreditService(
      ctx.storage,
      ctx.clock,
    ).getCreditSummary(ctx.tenantId);
    return jsonResponse(summary, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
