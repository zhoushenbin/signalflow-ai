import { AnalyticsService, assertPermission } from '@/core';
import { errorResponse, jsonResponse } from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'competitors:read');
    const radar = await new AnalyticsService(
      ctx.storage,
      ctx.clock,
    ).getCompetitorRadar(ctx.tenantId);
    return jsonResponse(radar, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
