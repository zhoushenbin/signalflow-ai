import { JOB_STATUSES, assertPermission } from '@/core';
import {
  errorResponse,
  jsonResponse,
  parseQueryEnum,
  parseQueryInt,
} from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const status = parseQueryEnum(
      url.searchParams.get('status'),
      JOB_STATUSES,
      'status',
    );
    const rawMonitorId = url.searchParams.get('monitorId')?.trim();
    const monitorId =
      rawMonitorId && rawMonitorId.length > 0 ? rawMonitorId : undefined;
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
    assertPermission(ctx.role, 'jobs:read');

    const jobs = await ctx.storage.listJobs(ctx.tenantId, {
      ...(status !== undefined ? { status } : {}),
      ...(monitorId !== undefined ? { monitorId } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });

    return jsonResponse({ jobs }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
