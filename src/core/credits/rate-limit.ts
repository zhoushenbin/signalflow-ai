import { SystemClock, type Clock } from '../shared/clock';
import { NotFoundError, RateLimitedError } from '../shared/errors';
import type { RateLimitCheckResult, StorageAdapter } from '../storage/types';

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

export interface RateLimitConsumeInput {
  tenantId: string;
  bucket?: string;
  limitOverride?: number;
  windowMs?: number;
}

/**
 * Sliding-window rate limiter executing inside its own short committed
 * transaction locked under `tenant_settings FOR UPDATE`.
 *
 * Committing the hit independently ensures concurrent bursts serialize cleanly
 * and downstream `402` / `422` failures cannot roll back consumed hits.
 */
export class RateLimiter {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly clock: Clock = new SystemClock(),
    private readonly defaultWindowMs: number = DEFAULT_RATE_LIMIT_WINDOW_MS,
  ) {}

  async checkAndConsume(
    input: RateLimitConsumeInput,
  ): Promise<RateLimitCheckResult> {
    const bucket = input.bucket ?? 'api_mutations';
    const windowMs = input.windowMs ?? this.defaultWindowMs;

    const result = await this.storage.runInTransaction(async (tx) => {
      const settings = await tx.lockTenantSettings(input.tenantId);
      if (!settings) {
        throw new NotFoundError('Workspace settings not found.', {
          tenantId: input.tenantId,
        });
      }

      const limit = input.limitOverride ?? settings.rateLimitPerMinute;
      return tx.recordRateLimitHitAndCount({
        tenantId: input.tenantId,
        bucket,
        now: this.clock.now(),
        windowMs,
        limit,
      });
    });

    if (!result.allowed) {
      throw new RateLimitedError(
        'Workspace rate limit exceeded. Please retry later.',
        {
          retryAfterSeconds: result.retryAfterSeconds,
          limit: result.limit,
          remaining: 0,
        },
      );
    }

    return result;
  }
}
