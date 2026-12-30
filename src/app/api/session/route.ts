import { z } from 'zod';
import {
  RBAC_MATRIX,
  ROLES,
  TenantService,
  ValidationError,
  assertPermission,
  getPermissionsForRole,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonBody,
} from '@/lib/api/http';
import {
  resolveApiSession,
  updateApiSessionContext,
  type ApiSessionContext,
} from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PatchSessionSchema = z
  .object({
    activeTenantId: z.string().trim().min(1).max(64).optional(),
    activeRole: z.enum(ROLES).optional(),
  })
  .refine(
    (data) =>
      data.activeTenantId !== undefined || data.activeRole !== undefined,
    {
      message: 'At least one of activeTenantId or activeRole is required.',
    },
  );

async function buildSessionPayload(ctx: ApiSessionContext) {
  const tenantService = new TenantService(ctx.storage, ctx.clock);
  const [detail, tenants] = await Promise.all([
    tenantService.getWorkspaceDetail(ctx.tenantId),
    tenantService.listWorkspaces(),
  ]);

  return {
    driver: ctx.driver,
    activeTenantId: ctx.tenantId,
    activeRole: ctx.role,
    tenant: detail.tenant,
    settings: detail.settings,
    creditAccount: {
      ...detail.creditAccount,
      effectiveMonthlySpent: detail.effectiveMonthlySpent,
    },
    permissions: getPermissionsForRole(ctx.role),
    tenants,
    rbacMatrix: RBAC_MATRIX,
  };
}

export async function GET(request: Request): Promise<Response> {
  try {
    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'session:read');
    const payload = await buildSessionPayload(ctx);
    return jsonResponse(payload, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    const body = await parseJsonBody(request, PatchSessionSchema);
    assertSameOrigin(request);
    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'session:switch');

    if (body.activeTenantId !== undefined) {
      const targetTenant = await ctx.storage.getTenantById(body.activeTenantId);
      if (!targetTenant) {
        throw new ValidationError('Invalid activeTenantId.', {
          field: 'activeTenantId',
        });
      }
    }

    const updatedCtx = await updateApiSessionContext(request, ctx, {
      activeTenantId: body.activeTenantId,
      activeRole: body.activeRole,
    });
    const payload = await buildSessionPayload(updatedCtx);
    return jsonResponse(payload, { setCookie: updatedCtx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
