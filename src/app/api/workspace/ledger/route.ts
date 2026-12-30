import {
  CreditService,
  LEDGER_ENTRY_TYPES,
  ValidationError,
  assertPermission,
} from '@/core';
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
    const entryType = parseQueryEnum(
      url.searchParams.get('entryType'),
      LEDGER_ENTRY_TYPES,
      'entryType',
    );
    const rawActionType = url.searchParams.get('actionType');
    if (rawActionType !== null && rawActionType.length > 64) {
      throw new ValidationError('actionType must be at most 64 characters.', {
        field: 'actionType',
      });
    }
    const actionType =
      rawActionType && rawActionType.trim().length > 0
        ? rawActionType.trim()
        : undefined;
    const limit = parseQueryInt(url.searchParams.get('limit'), {
      field: 'limit',
      min: 1,
      max: 200,
    });
    const offset = parseQueryInt(url.searchParams.get('offset'), {
      field: 'offset',
      min: 0,
      max: 10_000,
    });

    const ctx = await resolveApiSession(request);
    assertPermission(ctx.role, 'workspace:ledger:read');

    const ledger = await new CreditService(ctx.storage, ctx.clock).getLedger(
      ctx.tenantId,
      {
        ...(entryType !== undefined ? { entryType } : {}),
        ...(actionType !== undefined ? { actionType } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      },
    );

    return jsonResponse(ledger, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
