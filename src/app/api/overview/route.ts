import { AnalyticsService, assertPermission } from '@/core';
import { errorResponse, jsonResponse } from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'overview:read');
    const overview = await new AnalyticsService(
      ctx.storage,
      ctx.clock,
    ).getOverview(ctx.tenantId);
    return jsonResponse(overview, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
