import crypto from 'node:crypto';
import { z } from 'zod';
import {
  ForbiddenError,
  assertPermission,
  drainQueuedJobs,
} from '@/core';
import {
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonBody,
} from '@/lib/api/http';
import { getApiRuntimeOverrides, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ProcessJobsSchema = z.object({
  maxJobs: z.number().int().min(1).max(10).default(5),
});

export async function POST(request: Request): Promise<Response> {
  try {
    // 1. Body cap + Zod validation
    const body = await parseJsonBody(request, ProcessJobsSchema, {
      optional: true,
    });
    // 2. Same-Origin guard (403)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);
    // 3. RBAC (403)
    assertPermission(ctx.role, 'jobs:process');

    // 4. Postgres mode gate: 403 unless ALLOW_TEST_QUEUE_PROCESS=true
    if (
      ctx.driver === 'postgres' &&
      process.env.ALLOW_TEST_QUEUE_PROCESS !== 'true'
    ) {
      throw new ForbiddenError(
        'Manual queue processing endpoint is disabled in PostgreSQL mode.',
      );
    }

    const overrides = getApiRuntimeOverrides();
    const workerId = `api-worker-${crypto.randomUUID()}`;
    const result = await drainQueuedJobs(ctx.storage, {
      workerId,
      tenantId: ctx.tenantId,
      maxJobs: body.maxJobs,
      clock: ctx.clock,
      registry: overrides?.connectorRegistry,
      signal: ctx.sessionAbortSignal,
      actorRole: ctx.role,
      reclaimBeforeDrain: true,
    });

    return jsonResponse(result, { setCookie: ctx.setCookieHeader });
  } catch (error) {
    return errorResponse(error);
  }
}
