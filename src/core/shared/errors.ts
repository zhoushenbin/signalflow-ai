export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'INSUFFICIENT_CREDITS'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'IDEMPOTENCY_IN_PROGRESS'
  | 'TRIAGE_IN_PROGRESS'
  | 'JOB_NOT_CANCELABLE'
  | 'JOB_NOT_RETRYABLE'
  | 'STALE_LEASE_CONFLICT'
  | 'PER_RUN_CAP_EXCEEDED'
  | 'MONTHLY_CAP_EXCEEDED'
  | 'SSRF_BLOCKED'
  | 'HTTP_FEED_DISABLED'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'SERVICE_UNAVAILABLE';

export type ConflictErrorCode =
  | 'IDEMPOTENCY_KEY_CONFLICT'
  | 'IDEMPOTENCY_IN_PROGRESS'
  | 'TRIAGE_IN_PROGRESS'
  | 'JOB_NOT_CANCELABLE'
  | 'JOB_NOT_RETRYABLE'
  | 'STALE_LEASE_CONFLICT';

export type UnprocessableEntityErrorCode =
  | 'PER_RUN_CAP_EXCEEDED'
  | 'MONTHLY_CAP_EXCEEDED'
  | 'SSRF_BLOCKED'
  | 'HTTP_FEED_DISABLED';

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION_ERROR', 400, message, details);
  }
}

export class PayloadTooLargeError extends DomainError {
  constructor(
    message = 'Request payload exceeds maximum allowed size.',
    details?: Record<string, unknown>,
  ) {
    super('VALIDATION_ERROR', 413, message, details);
  }
}

export class InsufficientCreditsError extends DomainError {
  constructor(
    message = 'Insufficient credits available for this action.',
    details?: Record<string, unknown>,
  ) {
    super('INSUFFICIENT_CREDITS', 402, message, details);
  }
}

export class ForbiddenError extends DomainError {
  constructor(
    message = 'You do not have permission to perform this action.',
    details?: Record<string, unknown>,
  ) {
    super('FORBIDDEN', 403, message, details);
  }
}

export class NotFoundError extends DomainError {
  constructor(
    message = 'Requested resource was not found.',
    details?: Record<string, unknown>,
  ) {
    super('NOT_FOUND', 404, message, details);
  }
}

export class ConflictError extends DomainError {
  constructor(
    code: ConflictErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, 409, message, details);
  }
}

export class UnprocessableEntityError extends DomainError {
  constructor(
    code: UnprocessableEntityErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(code, 422, message, details);
  }
}

export class RateLimitedError extends DomainError {
  readonly retryAfterSeconds: number;
  readonly limit: number;
  readonly remaining: number;

  constructor(
    message = 'Rate limit exceeded. Please retry later.',
    options: { retryAfterSeconds: number; limit: number; remaining?: number },
  ) {
    super('RATE_LIMITED', 429, message, {
      retryAfterSeconds: options.retryAfterSeconds,
      limit: options.limit,
      remaining: options.remaining ?? 0,
    });
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.limit = options.limit;
    this.remaining = options.remaining ?? 0;
  }
}

export class UpstreamError extends DomainError {
  constructor(
    message = 'Upstream provider request failed.',
    details?: Record<string, unknown>,
  ) {
    super('UPSTREAM_ERROR', 502, message, details);
  }
}

export class ServiceUnavailableError extends DomainError {
  constructor(
    message = 'Service is temporarily unavailable.',
    details?: Record<string, unknown>,
  ) {
    super('SERVICE_UNAVAILABLE', 503, message, details);
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError;
}
