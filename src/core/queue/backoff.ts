import type { BackoffOptions } from './types';

export const DEFAULT_BASE_DELAY_MS = 5_000;
export const DEFAULT_MAX_DELAY_MS = 300_000;
export const DEFAULT_JITTER_RATIO = 0.2;

/**
 * Computes a bounded exponential backoff delay in milliseconds with optional
 * symmetric jitter, guaranteed to stay finite and strictly within
 * `[1, maxDelayMs]` for any attempt count.
 */
export function computeBackoffDelayMs(
  attempt: number,
  options: BackoffOptions = {},
): number {
  const baseDelayMs = Math.max(
    1,
    Number.isFinite(options.baseDelayMs)
      ? Math.floor(options.baseDelayMs!)
      : DEFAULT_BASE_DELAY_MS,
  );
  const maxDelayMs = Math.max(
    baseDelayMs,
    Number.isFinite(options.maxDelayMs)
      ? Math.floor(options.maxDelayMs!)
      : DEFAULT_MAX_DELAY_MS,
  );
  const jitterRatio = Math.min(
    1,
    Math.max(
      0,
      Number.isFinite(options.jitterRatio)
        ? options.jitterRatio!
        : DEFAULT_JITTER_RATIO,
    ),
  );
  const randomFn = options.randomFn ?? Math.random;

  const safeAttempt = Math.max(
    1,
    Math.floor(Number.isFinite(attempt) ? attempt : 1),
  );
  // Clamp exponent to avoid floating-point overflow to Infinity.
  const exponent = Math.min(safeAttempt - 1, 30);
  const rawDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);

  if (jitterRatio === 0) {
    return Math.max(1, Math.min(maxDelayMs, Math.round(rawDelay)));
  }

  const rawSample = randomFn();
  const clampedSample = Number.isFinite(rawSample)
    ? Math.min(1, Math.max(0, rawSample))
    : 0.5;
  const jitterDelta = (clampedSample * 2 - 1) * rawDelay * jitterRatio;
  const delay = Math.round(rawDelay + jitterDelta);
  return Math.max(1, Math.min(maxDelayMs, delay));
}

export function computeNextRunAt(
  now: Date,
  attempt: number,
  options: BackoffOptions = {},
): Date {
  return new Date(now.getTime() + computeBackoffDelayMs(attempt, options));
}
