import {
  ForbiddenError,
  RBAC_MATRIX,
  TenantService,
  assertPermission,
  getPermissionsForRole,
} from '@/core';
import {
  assertEmptyOrBoundedBody,
  assertSameOrigin,
  errorResponse,
  jsonResponse,
} from '@/lib/api/http';
import { resetApiSession, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  try {
    await assertEmptyOrBoundedBody(request);
    assertSameOrigin(request);
    const ctx = await resolveApiSession(request);

    if (ctx.driver === 'postgres') {
      if (process.env.ALLOW_DEMO_RESET !== 'true') {
        throw new ForbiddenError(
          'Demo reset is disabled in PostgreSQL mode unless ALLOW_DEMO_RESET=true.',
        );
      }
      assertPermission(ctx.role, 'session:reset:postgres');
    } else {
      assertPermission(ctx.role, 'session:reset:memory');
    }

    const resetCtx = await resetApiSession(request, ctx);
    const tenantService = new TenantService(resetCtx.storage, resetCtx.clock);
    const [detail, tenants] = await Promise.all([
      tenantService.getWorkspaceDetail(resetCtx.tenantId),
      tenantService.listWorkspaces(),
    ]);

    return jsonResponse(
      {
        reset: true,
        driver: resetCtx.driver,
        activeTenantId: resetCtx.tenantId,
        activeRole: resetCtx.role,
        tenant: detail.tenant,
        settings: detail.settings,
        creditAccount: {
          ...detail.creditAccount,
          effectiveMonthlySpent: detail.effectiveMonthlySpent,
        },
        permissions: getPermissionsForRole(resetCtx.role),
        tenants,
        rbacMatrix: RBAC_MATRIX,
      },
      { setCookie: resetCtx.setCookieHeader },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
