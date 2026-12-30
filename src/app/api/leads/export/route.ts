import { CrmService, assertPermission } from '@/core';
import { errorResponse, parseQueryEnum } from '@/lib/api/http';
import { resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EXPORT_FORMATS = ['csv', 'json'] as const;

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    // Validate query format statelessly BEFORE resolving/allocating a session.
    const format =
      parseQueryEnum(url.searchParams.get('format'), EXPORT_FORMATS, 'format') ??
      'csv';

    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'leads:export');

    const crmService = new CrmService(ctx.storage, ctx.clock);
    const exported = await crmService.exportLeads(ctx.tenantId, ctx.role, format);

    const headers = new Headers(exported.headers);
    if (ctx.setCookieHeader) {
      headers.append('Set-Cookie', ctx.setCookieHeader);
    }

    return new Response(exported.body, {
      status: 200,
      headers,
    });
  } catch (error) {
    return errorResponse(error);
  }
}
