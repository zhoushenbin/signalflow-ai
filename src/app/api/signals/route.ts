import {
  BUYING_STAGES,
  MonitorService,
  PRIORITIES,
  SIGNAL_SOURCES,
  ValidationError,
  assertPermission,
} from '@/core';
import {
  errorResponse,
  jsonResponse,
  parseQueryEnum,
  parseQueryInt,
} from '@/lib/api/http';
import { getApiRuntimeOverrides, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TRIAGE_STATUSES = ['all', 'triaged', 'untriaged'] as const;

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const source = parseQueryEnum(
      url.searchParams.get('source'),
      SIGNAL_SOURCES,
      'source',
    );
    const priority = parseQueryEnum(
      url.searchParams.get('priority'),
      PRIORITIES,
      'priority',
    );
    const buyingStage = parseQueryEnum(
      url.searchParams.get('buyingStage'),
      BUYING_STAGES,
      'buyingStage',
    );
    const triageStatus = parseQueryEnum(
      url.searchParams.get('triageStatus'),
      TRIAGE_STATUSES,
      'triageStatus',
    );

    const rawCompetitor = url.searchParams.get('competitor');
    if (rawCompetitor !== null && rawCompetitor.length > 100) {
      throw new ValidationError('competitor filter must be at most 100 characters.', {
        field: 'competitor',
      });
    }
    const competitor =
      rawCompetitor && rawCompetitor.trim().length > 0
        ? rawCompetitor.trim()
        : undefined;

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
    assertPermission(ctx.role, 'signals:read');

    const overrides = getApiRuntimeOverrides();
    const monitorService = new MonitorService({
      storage: ctx.storage,
      clock: ctx.clock,
      dnsLookup: overrides?.dnsLookup,
    });
    const signals = await monitorService.listSignals(ctx.tenantId, {
      ...(source !== undefined ? { source } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(buyingStage !== undefined ? { buyingStage } : {}),
      ...(triageStatus !== undefined ? { triageStatus } : {}),
      ...(competitor !== undefined ? { competitor } : {}),
      ...(q !== undefined ? { q } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {}),
    });

    return jsonResponse({ signals }, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
