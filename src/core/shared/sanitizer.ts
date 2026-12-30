const REDACTED = '[REDACTED]';

const BEARER_REGEX = /Bearer\s+\S+/gi;
const OPENAI_KEY_REGEX = /sk-[A-Za-z0-9_-]{8,}/g;
const GROQ_KEY_REGEX = /gsk_[A-Za-z0-9_-]{8,}/g;
const GOOGLE_KEY_REGEX = /AIza[0-9A-Za-z_-]{20,}/g;

function expandSecretVariants(secrets: ReadonlyArray<string | undefined>): string[] {
  const variants = new Set<string>();
  for (const raw of secrets) {
    if (!raw) {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const candidates = [raw, trimmed];
    for (const candidate of candidates) {
      if (candidate.length === 0) {
        continue;
      }
      variants.add(candidate);
      try {
        const encoded = encodeURIComponent(candidate);
        if (encoded.length > 0) {
          variants.add(encoded);
        }
      } catch {
        // Ignore malformed surrogate sequences when encoding.
      }
    }
  }
  return Array.from(variants).sort((a, b) => b.length - a.length);
}

/**
 * Scrubs literal secret values (raw, trimmed, and URI-encoded forms) via
 * split/join to avoid regex metacharacter bugs or ReDoS, then applies
 * pattern-based redaction for common API credential formats.
 */
export function sanitizeText(
  input: string,
  secrets: ReadonlyArray<string | undefined> = [],
): string {
  let result = input;
  const variants = expandSecretVariants(secrets);
  for (const variant of variants) {
    if (result.includes(variant)) {
      result = result.split(variant).join(REDACTED);
    }
  }

  result = result.replace(BEARER_REGEX, `Bearer ${REDACTED}`);
  result = result.replace(OPENAI_KEY_REGEX, REDACTED);
  result = result.replace(GROQ_KEY_REGEX, REDACTED);
  result = result.replace(GOOGLE_KEY_REGEX, REDACTED);
  return result;
}

export interface SanitizeValueOptions {
  secrets?: ReadonlyArray<string | undefined>;
  maxDepth?: number;
}

export function sanitizeValue(
  value: unknown,
  options: SanitizeValueOptions = {},
): unknown {
  const secrets = options.secrets ?? [];
  const maxDepth = options.maxDepth ?? 5;
  const seen = new WeakSet<object>();

  function walk(current: unknown, depth: number): unknown {
    if (typeof current === 'string') {
      return sanitizeText(current, secrets);
    }
    if (
      current === null ||
      current === undefined ||
      typeof current === 'number' ||
      typeof current === 'boolean'
    ) {
      return current;
    }
    if (typeof current === 'bigint') {
      return current.toString();
    }
    if (typeof current === 'symbol' || typeof current === 'function') {
      return `[${typeof current}]`;
    }
    if (current instanceof Date) {
      return current.toISOString();
    }
    if (depth >= maxDepth) {
      return '[Truncated]';
    }
    if (seen.has(current)) {
      return '[Circular]';
    }
    seen.add(current);

    if (current instanceof Error) {
      const serialized: Record<string, unknown> = {
        name: sanitizeText(current.name, secrets),
        message: sanitizeText(current.message, secrets),
      };
      if (current.stack) {
        serialized.stack = sanitizeText(current.stack, secrets);
      }
      if ('cause' in current && current.cause !== undefined) {
        serialized.cause = walk(current.cause, depth + 1);
      }
      if ('code' in current && current.code !== undefined) {
        serialized.code = walk(current.code, depth + 1);
      }
      return serialized;
    }

    if (Array.isArray(current)) {
      return current.map((item) => walk(item, depth + 1));
    }

    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(current as Record<string, unknown>)) {
      out[sanitizeText(key, secrets)] = walk(val, depth + 1);
    }
    return out;
  }

  return walk(value, 0);
}
