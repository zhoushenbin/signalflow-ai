import type { RateLimiter } from '../credits/rate-limit';
import type { CreditService } from '../credits/service';
import { SystemClock, type Clock } from '../shared/clock';
import type { ModelMode, Role } from '../shared/domain-types';
import {
  ConflictError,
  DomainError,
  NotFoundError,
} from '../shared/errors';
import { createId } from '../shared/ids';
import { logger as defaultLogger, type Logger } from '../shared/logger';
import { getAiActionCreditCost } from '../shared/pricing';
import { sanitizeText } from '../shared/sanitizer';
import type { DnsLookupFn, SafeTransport } from '../shared/ssrf';
import type {
  AiTriageRecord,
  RateLimitCheckResult,
  StorageAdapter,
} from '../storage/types';
import { assertPermission } from '../tenant/rbac';
import {
  streamByokTriage,
  validateByokConfig,
  type ByokConfig,
} from './byok-client';
import {
  formatSseEvent,
  validateByokModel,
  type TriageResult,
  type TriageSseEvent,
} from './schema';
import { streamZeroKeyTriage, ZERO_KEY_MODEL_ID } from './zero-key-engine';

export const TRIAGE_RESERVATION_TTL_MS = 60_000;

export interface AiTriageServiceOptions {
  storage: StorageAdapter;
  creditService: CreditService;
  rateLimiter: RateLimiter;
  clock?: Clock;
  logger?: Logger;
  byokTransport?: SafeTransport;
  byokDnsLookup?: DnsLookupFn;
  byokTimeoutMs?: number;
  byokMaxBytes?: number;
  zeroKeyChunkDelayMs?: number;
}

export interface StartTriageInput {
  tenantId: string;
  signalId: string;
  actorRole: Role;
  byok?: ByokConfig;
  rateLimitBucket?: string;
}

export interface TriageRunOutcome {
  ok: boolean;
  triage: AiTriageRecord | null;
  result: TriageResult | null;
  refunded: boolean;
  creditsRemaining: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PreparedTriageStream {
  readonly tenantId: string;
  readonly signalId: string;
  readonly reservationId: string;
  readonly mode: ModelMode;
  readonly modelId: string;
  readonly creditCost: number;
  readonly rateLimit: RateLimitCheckResult;
  run(
    emit: (event: TriageSseEvent) => void,
    options?: { abortSignal?: AbortSignal },
  ): Promise<TriageRunOutcome>;
  toReadableStream(options?: {
    abortSignal?: AbortSignal;
  }): ReadableStream<Uint8Array>;
  settleOrRefundOnce(reason?: string): Promise<boolean>;
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { name?: unknown };
  return err.name === 'AbortError';
}

export class AiTriageService {
  private readonly clock: Clock;
  private readonly log: Logger;

  constructor(private readonly options: AiTriageServiceOptions) {
    this.clock = options.clock ?? new SystemClock();
    this.log = options.logger ?? defaultLogger.child('ai-triage');
  }

  /**
   * Executes all synchronous pre-flight checks (validation, RBAC, tenant-scoped
   * lookup, committed rate limiting, BYOK SSRF check, expired-reservation sweep,
   * concurrent same-signal lock, credit caps/balance, and atomic reservation)
   * strictly BEFORE opening the SSE stream.
   */
  async prepareTriageStream(
    input: StartTriageInput,
  ): Promise<PreparedTriageStream> {
    const secrets = input.byok?.apiKey ? [input.byok.apiKey] : [];
    const log = this.log;

    // 1. Stateless model validation (rejects pasted secrets with 400 before DB/network)
    if (input.byok?.model !== undefined && input.byok.model.length > 0) {
      validateByokModel(input.byok.model, input.byok.apiKey);
    }

    // 2. Server-side RBAC enforcement (403 before rate-limit/credits)
    assertPermission(input.actorRole, 'signals:triage');

    // 3. Tenant-scoped signal existence check (404 on missing or cross-tenant ID)
    const [tenant, signal] = await Promise.all([
      this.options.storage.getTenantById(input.tenantId),
      this.options.storage.getSignalById(input.tenantId, input.signalId),
    ]);
    if (!tenant || !signal) {
      throw new NotFoundError('Signal not found in active workspace.', {
        signalId: input.signalId,
      });
    }

    // 4. Committed sliding-window rate limit (survives downstream 402/422)
    const rateLimit = await this.options.rateLimiter.checkAndConsume({
      tenantId: input.tenantId,
      bucket: input.rateLimitBucket ?? 'api_mutations',
    });

    // 5. Outbound BYOK URL SSRF validation (disallowQueryOrHash: true) outside DB tx
    const validatedByok = input.byok
      ? await validateByokConfig(input.byok, this.options.byokDnsLookup)
      : null;

    const mode: ModelMode = validatedByok ? 'byok' : 'zero_key';
    const modelId = validatedByok ? validatedByok.model : ZERO_KEY_MODEL_ID;
    const creditCost = getAiActionCreditCost('ai_triage');
    const requestRefId = createId('treq');
    const now = this.clock.now();

    // 6. Atomic reservation (lazily sweeps expired reservations, blocks
    //    concurrent same-signal triage with 409 TRIAGE_IN_PROGRESS, checks caps
    //    and balance). Strictly ZERO x-byok-* metadata stored.
    const reservationResult = await this.options.creditService.reserve({
      tenantId: input.tenantId,
      actionType: 'ai_triage',
      amount: creditCost,
      actorRole: input.actorRole,
      referenceType: 'ai_triage',
      referenceId: requestRefId,
      targetSignalId: input.signalId,
      expiresAt: new Date(now.getTime() + TRIAGE_RESERVATION_TTL_MS),
      reason: `Reserved credits for AI triage (${mode}) on signal ${input.signalId}`,
      metadata: {
        signalId: input.signalId,
        mode,
      },
    });

    const reservationId = reservationResult.reservation.id;
    const internalAbort = new AbortController();

    let committed = false;
    let refunded = false;
    let commitPromise: Promise<{
      committed: boolean;
      triage: AiTriageRecord | null;
      creditsRemaining: number | null;
    }> | null = null;
    let refundPromise: Promise<boolean> | null = null;

    const refundOnce = (reason: string): Promise<boolean> => {
      if (committed) {
        return Promise.resolve(false);
      }
      if (refundPromise) {
        return refundPromise;
      }

      internalAbort.abort(new Error(reason));

      refundPromise = (async () => {
        // If commit transaction is already in flight, wait for it so we never
        // race a commit against a refund.
        if (commitPromise) {
          const commitOutcome = await commitPromise.catch(() => ({
            committed: false,
            triage: null,
            creditsRemaining: null,
          }));
          if (commitOutcome.committed) {
            committed = true;
            return false;
          }
        }

        if (committed) {
          return false;
        }

        const settlement = await this.options.creditService.refundReservation({
          tenantId: input.tenantId,
          reservationId,
          actorRole: input.actorRole,
          reason: sanitizeText(reason, secrets),
          metadata: {
            signalId: input.signalId,
            mode,
          },
        });

        const wasRefunded =
          settlement.settled || settlement.reservation?.status === 'refunded';
        if (wasRefunded) {
          refunded = true;
        }
        return wasRefunded;
      })();

      return refundPromise;
    };

    const commitAndPersist = (
      result: TriageResult,
    ): Promise<{
      committed: boolean;
      triage: AiTriageRecord | null;
      creditsRemaining: number | null;
    }> => {
      if (refundPromise || internalAbort.signal.aborted) {
        return Promise.resolve({
          committed: false,
          triage: null,
          creditsRemaining: null,
        });
      }
      if (commitPromise) {
        return commitPromise;
      }

      commitPromise = this.options.storage.runInTransaction(async (tx) => {
        const commitNow = this.clock.now();
        const commitResult = await this.options.creditService.commitReservationInTx(
          tx,
          {
            tenantId: input.tenantId,
            reservationId,
            actorRole: input.actorRole,
            reason: `Committed credits for completed AI triage (${mode}) on signal ${input.signalId}`,
            metadata: {
              signalId: input.signalId,
              mode,
            },
          },
        );

        // CRITICAL: Never persist a free ai_triages row if the reservation was
        // already refunded (for example by sweepExpiredReservations or abort).
        if (!commitResult.settled) {
          return {
            committed: false,
            triage: null,
            creditsRemaining: commitResult.account.availableBalance,
          };
        }

        const triage = await tx.upsertAiTriage({
          id: createId('tri'),
          tenantId: input.tenantId,
          signalId: input.signalId,
          intentScore: result.intentScore,
          buyingStage: result.buyingStage,
          priority: result.priority,
          confidence: result.confidence,
          painPoints: result.painPoints,
          recommendedAngle: result.recommendedAngle,
          humanReviewDraftReply: result.humanReviewDraftReply,
          editedDraftReply: null,
          modelMode: mode,
          modelId,
          creditCost,
          reservationId,
          humanApprovedAt: null,
          humanApprovedByRole: null,
          replyCopiedAt: null,
          createdAt: commitNow,
          updatedAt: commitNow,
        });

        // Clear any stale approval snapshot on a linked tenant CRM lead and
        // backfill triageId for leads promoted before AI triage ran.
        await tx.clearLeadReplyApprovalBySignalId(
          input.tenantId,
          input.signalId,
          commitNow,
          triage.id,
        );

        await tx.appendAuditLog({
          id: createId('aud'),
          tenantId: input.tenantId,
          actorRole: input.actorRole,
          entityType: 'triage',
          entityId: triage.id,
          action: 'triage_completed',
          fromState: null,
          toState: result.priority,
          metadata: {
            signalId: input.signalId,
            mode,
            intentScore: result.intentScore,
            buyingStage: result.buyingStage,
          },
          createdAt: commitNow,
        });

        committed = true;
        return {
          committed: true,
          triage,
          creditsRemaining: commitResult.account.availableBalance,
        };
      });

      return commitPromise;
    };

    const run = async (
      emit: (event: TriageSseEvent) => void,
      runOptions?: { abortSignal?: AbortSignal },
    ): Promise<TriageRunOutcome> => {
      const externalSignal = runOptions?.abortSignal;
      const onExternalAbort = (): void => {
        internalAbort.abort(
          externalSignal?.reason instanceof Error
            ? externalSignal.reason
            : new Error('Client aborted AI triage stream.'),
        );
      };

      if (externalSignal) {
        if (externalSignal.aborted) {
          onExternalAbort();
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, {
            once: true,
          });
        }
      }

      const safeEmit = (event: TriageSseEvent): void => {
        try {
          emit(event);
        } catch {
          // Swallow consumer stream-closed errors cleanly during teardown.
        }
      };

      let seq = 0;

      safeEmit({
        type: 'meta',
        data: {
          signalId: input.signalId,
          mode,
          modelId,
          reservationId,
          creditCost,
          startedAt: this.clock.now().toISOString(),
        },
      });

      try {
        if (internalAbort.signal.aborted) {
          const abortErr = new Error('AI triage stream was aborted.');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        let finalResult: TriageResult;
        if (validatedByok) {
          const generator = streamByokTriage({
            config: validatedByok,
            signal,
            tenant,
            abortSignal: internalAbort.signal,
            clientOptions: {
              transport: this.options.byokTransport,
              dnsLookup: this.options.byokDnsLookup,
              timeoutMs: this.options.byokTimeoutMs,
              maxBytes: this.options.byokMaxBytes,
            },
          });

          while (true) {
            const step = await generator.next();
            if (step.done) {
              finalResult = step.value;
              break;
            }
            seq += 1;
            safeEmit({
              type: 'delta',
              data: {
                channel: step.value.channel,
                text: sanitizeText(step.value.text, secrets),
                seq,
              },
            });
          }
        } else {
          const generator = streamZeroKeyTriage({
            signal,
            tenant,
            chunkDelayMs: this.options.zeroKeyChunkDelayMs,
            abortSignal: internalAbort.signal,
          });

          while (true) {
            const step = await generator.next();
            if (step.done) {
              finalResult = step.value;
              break;
            }
            seq += 1;
            safeEmit({
              type: 'delta',
              data: {
                channel: step.value.channel,
                text: step.value.text,
                seq,
              },
            });
          }
        }

        if (internalAbort.signal.aborted) {
          const abortErr = new Error('AI triage stream was aborted.');
          abortErr.name = 'AbortError';
          throw abortErr;
        }

        const commitOutcome = await commitAndPersist(finalResult);
        if (!commitOutcome.committed || !commitOutcome.triage) {
          const wasRefunded = await refundOnce(
            'AI triage reservation was already expired or refunded prior to commit.',
          );
          const errorCode = 'TRIAGE_RESERVATION_SETTLED';
          const errorMessage =
            'AI triage reservation expired or was already refunded before completion.';
          safeEmit({
            type: 'error',
            data: {
              code: errorCode,
              message: errorMessage,
              refunded: wasRefunded || refunded,
            },
          });
          safeEmit({
            type: 'done',
            data: {
              ok: false,
              signalId: input.signalId,
              mode,
              modelId,
              refunded: wasRefunded || refunded,
              completedAt: this.clock.now().toISOString(),
            },
          });
          return {
            ok: false,
            triage: null,
            result: null,
            refunded: wasRefunded || refunded,
            creditsRemaining: commitOutcome.creditsRemaining,
            errorCode,
            errorMessage,
          };
        }

        safeEmit({
          type: 'result',
          data: {
            triage: commitOutcome.triage,
            result: finalResult,
            creditCost,
            creditsRemaining: commitOutcome.creditsRemaining ?? 0,
          },
        });
        safeEmit({
          type: 'done',
          data: {
            ok: true,
            signalId: input.signalId,
            mode,
            modelId,
            refunded: false,
            completedAt: this.clock.now().toISOString(),
          },
        });

        return {
          ok: true,
          triage: commitOutcome.triage,
          result: finalResult,
          refunded: false,
          creditsRemaining: commitOutcome.creditsRemaining,
          errorCode: null,
          errorMessage: null,
        };
      } catch (error) {
        const wasRefunded = await refundOnce(
          isAbortError(error) || internalAbort.signal.aborted
            ? 'Refunded credits after AI triage stream was aborted'
            : 'Refunded credits after AI triage execution failure',
        );

        const errorCode =
          error instanceof DomainError
            ? error.code
            : isAbortError(error) || internalAbort.signal.aborted
              ? 'STREAM_ABORTED'
              : 'UPSTREAM_ERROR';

        const rawMessage =
          error instanceof Error ? error.message : 'AI triage execution failed.';
        const scrubbedMessage = sanitizeText(rawMessage, secrets);

        this.log.error(
          'AI triage stream failed and refunded reservation',
          {
            tenantId: input.tenantId,
            signalId: input.signalId,
            mode,
            errorCode,
            refunded: wasRefunded || refunded,
            error,
          },
          secrets,
        );

        safeEmit({
          type: 'error',
          data: {
            code: errorCode,
            message: scrubbedMessage,
            refunded: wasRefunded || refunded,
          },
        });
        safeEmit({
          type: 'done',
          data: {
            ok: false,
            signalId: input.signalId,
            mode,
            modelId,
            refunded: wasRefunded || refunded,
            completedAt: this.clock.now().toISOString(),
          },
        });

        return {
          ok: false,
          triage: null,
          result: null,
          refunded: wasRefunded || refunded,
          creditsRemaining: null,
          errorCode,
          errorMessage: scrubbedMessage,
        };
      } finally {
        if (externalSignal) {
          externalSignal.removeEventListener('abort', onExternalAbort);
        }
      }
    };

    const toReadableStream = (streamOptions?: {
      abortSignal?: AbortSignal;
    }): ReadableStream<Uint8Array> => {
      const encoder = new TextEncoder();
      let streamClosed = false;

      return new ReadableStream<Uint8Array>({
        start(controller) {
          const emit = (event: TriageSseEvent): void => {
            if (streamClosed) {
              return;
            }
            controller.enqueue(encoder.encode(formatSseEvent(event)));
          };

          void run(emit, streamOptions)
            .catch(async (err) => {
              await refundOnce(
                'Refunded credits after unexpected SSE stream failure',
              );
              log.error(
                'Unexpected SSE stream error',
                { tenantId: input.tenantId, signalId: input.signalId, err },
                secrets,
              );
            })
            .finally(() => {
              if (!streamClosed) {
                streamClosed = true;
                try {
                  controller.close();
                } catch {
                  // Ignore if already closed/canceled.
                }
              }
            });
        },
        async cancel() {
          streamClosed = true;
          await refundOnce('Refunded credits after SSE client disconnected');
        },
      });
    };

    return {
      tenantId: input.tenantId,
      signalId: input.signalId,
      reservationId,
      mode,
      modelId,
      creditCost,
      rateLimit,
      run,
      toReadableStream,
      settleOrRefundOnce: (reason = 'Refunded credits after stream cancellation') =>
        refundOnce(reason),
    };
  }
}

export { ConflictError };
