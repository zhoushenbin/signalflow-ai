import {
  AiTriageService,
  CreditService,
  MAX_TARGET_URL_LENGTH,
  RateLimiter,
  UnprocessableEntityError,
  formatSseEvent,
  logger,
  validateByokModel,
  type TriageSseEvent,
} from '@/core';
import {
  assertEmptyOrBoundedBody,
  assertSameOrigin,
  errorResponse,
} from '@/lib/api/http';
import { getApiRuntimeOverrides, resolveApiSession } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function assertStatelessByokHeaderFormats(
  model: string | undefined,
  baseUrl: string | undefined,
  apiKey: string | undefined,
): void {
  if (model !== undefined && model.length > 0) {
    validateByokModel(model, apiKey);
  }
  if (baseUrl !== undefined && baseUrl.trim().length > 0) {
    const trimmed = baseUrl.trim();
    if (trimmed.length > MAX_TARGET_URL_LENGTH) {
      throw new UnprocessableEntityError(
        'SSRF_BLOCKED',
        'External URL exceeds maximum allowed length.',
      );
    }
    try {
      new URL(trimmed);
    } catch {
      throw new UnprocessableEntityError(
        'SSRF_BLOCKED',
        'External URL is malformed.',
      );
    }
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const apiKey = request.headers.get('x-byok-api-key') ?? undefined;
  const baseUrl = request.headers.get('x-byok-base-url') ?? undefined;
  const model = request.headers.get('x-byok-model') ?? undefined;
  const secrets = apiKey ? [apiKey] : [];

  try {
    const { id } = await context.params;
    // 1. Body size cap + stateless BYOK header format validation BEFORE session allocation
    await assertEmptyOrBoundedBody(request);
    assertStatelessByokHeaderFormats(model, baseUrl, apiKey);
    // 2. Same-Origin guard (403 before rate-limit/credits)
    assertSameOrigin(request);
    // Resolve session
    const ctx = await resolveApiSession(request);

    const overrides = getApiRuntimeOverrides();
    const creditService = new CreditService(ctx.storage, ctx.clock);
    const rateLimiter = new RateLimiter(ctx.storage, ctx.clock);
    const triageService = new AiTriageService({
      storage: ctx.storage,
      creditService,
      rateLimiter,
      clock: ctx.clock,
      byokTransport: overrides?.byokTransport,
      byokDnsLookup: overrides?.byokDnsLookup ?? overrides?.dnsLookup,
      byokTimeoutMs: overrides?.byokTimeoutMs,
      byokMaxBytes: overrides?.byokMaxBytes,
      zeroKeyChunkDelayMs: overrides?.zeroKeyChunkDelayMs,
    });

    // Synchronous pre-flight: x-byok-model (400) -> RBAC (403) -> tenant (404)
    // -> committed rate-limit (429) -> BYOK SSRF (422) -> sweep/lock (409)
    // -> caps (422) -> balance (402) -> atomic reserve BEFORE opening SSE.
    const prepared = await triageService.prepareTriageStream({
      tenantId: ctx.tenantId,
      signalId: id,
      actorRole: ctx.role,
      byok:
        apiKey !== undefined || baseUrl !== undefined || model !== undefined
          ? { apiKey, baseUrl, model }
          : undefined,
      rateLimitBucket: 'api_mutations',
    });

    const streamAbortController = new AbortController();
    const requestSignal = request.signal;
    const sessionSignal = ctx.sessionAbortSignal;

    const triggerAbort = (reason: string): void => {
      if (!streamAbortController.signal.aborted) {
        streamAbortController.abort(new Error(reason));
      }
      void prepared.settleOrRefundOnce(reason).catch((err) => {
        logger.error(
          'Failed to refund triage reservation on stream abort',
          { tenantId: ctx.tenantId, signalId: id, err },
          secrets,
        );
      });
    };

    const onRequestAbort = (): void => {
      triggerAbort('Refunded credits after HTTP request was aborted');
    };
    const onSessionAbort = (): void => {
      triggerAbort('Refunded credits after demo session was reset');
    };

    if (requestSignal.aborted) {
      onRequestAbort();
    } else {
      requestSignal.addEventListener('abort', onRequestAbort, { once: true });
    }

    if (sessionSignal) {
      if (sessionSignal.aborted) {
        onSessionAbort();
      } else {
        sessionSignal.addEventListener('abort', onSessionAbort, { once: true });
      }
    }

    const cleanupAbortListeners = (): void => {
      requestSignal.removeEventListener('abort', onRequestAbort);
      if (sessionSignal) {
        sessionSignal.removeEventListener('abort', onSessionAbort);
      }
    };

    const encoder = new TextEncoder();
    let streamClosed = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (event: TriageSseEvent): void => {
          if (streamClosed) {
            return;
          }
          controller.enqueue(encoder.encode(formatSseEvent(event)));
        };

        void prepared
          .run(emit, { abortSignal: streamAbortController.signal })
          .catch(async (err) => {
            try {
              await prepared.settleOrRefundOnce(
                'Refunded credits after unexpected SSE failure',
              );
            } catch (refundErr) {
              logger.error(
                'Failed to refund triage reservation after stream error',
                { tenantId: ctx.tenantId, signalId: id, err: refundErr },
                secrets,
              );
            }
            logger.error(
              'Unexpected triage SSE stream error',
              { tenantId: ctx.tenantId, signalId: id, err },
              secrets,
            );
          })
          .finally(() => {
            cleanupAbortListeners();
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.close();
              } catch {
                // Ignore if already closed or canceled.
              }
            }
          });
      },
      async cancel() {
        streamClosed = true;
        cleanupAbortListeners();
        if (!streamAbortController.signal.aborted) {
          streamAbortController.abort(new Error('SSE stream canceled by client'));
        }
        try {
          await prepared.settleOrRefundOnce(
            'Refunded credits after SSE client disconnected',
          );
        } catch (refundErr) {
          logger.error(
            'Failed to refund triage reservation on stream cancel',
            { tenantId: ctx.tenantId, signalId: id, err: refundErr },
            secrets,
          );
        }
      },
    });

    const headers = new Headers({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (ctx.setCookieHeader) {
      headers.append('Set-Cookie', ctx.setCookieHeader);
    }

    return new Response(stream, {
      status: 200,
      headers,
    });
  } catch (error) {
    return errorResponse(error, { secrets });
  }
}
