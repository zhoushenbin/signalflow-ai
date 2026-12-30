const REDACTED = '[REDACTED]';

const BEARER_REGEX = /Bearer\s+\S+/gi;
const OPENAI_KEY_REGEX = /sk-[A-Za-z0-9_-]{8,}/g;
const GROQ_KEY_REGEX = /gsk_[A-Za-z0-9_-]{8,}/g;
const GOOGLE_KEY_REGEX = /AIza[0-9A-Za-z_-]{20,}/g;
const MASKED_CREDENTIAL_REGEX =
  /\b(?:sk-|gsk_|AIza)[A-Za-z0-9_-]{1,}(?:\*{2,}|•{2,}|\.{3})[A-Za-z0-9_-]*/g;
const URI_USERINFO_REGEX =
  /\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi;

function isWordTokenChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 || // _
    code === 45 // -
  );
}

function matchMaskSequenceLength(input: string, start: number): number {
  const ch = input[start];
  if (ch === '*' || ch === '•') {
    let end = start;
    while (end < input.length && input[end] === ch) {
      end += 1;
    }
    return end - start >= 2 ? end - start : 0;
  }
  if (ch === '.') {
    let end = start;
    while (end < input.length && input[end] === '.') {
      end += 1;
    }
    return end - start >= 3 ? end - start : 0;
  }
  return 0;
}

function scrubMaskedSecretEchoes(
  input: string,
  secrets: ReadonlyArray<string | undefined>,
): string {
  if (
    !input.includes('**') &&
    !input.includes('••') &&
    !input.includes('...')
  ) {
    return input;
  }

  const candidates = new Set<string>();
  for (const raw of secrets) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (trimmed.length >= 8) {
      candidates.add(trimmed);
      const jsonEscaped = JSON.stringify(trimmed).slice(1, -1);
      if (jsonEscaped.length >= 8) {
        candidates.add(jsonEscaped);
      }
    }
  }
  if (candidates.size === 0) {
    return input;
  }

  let result = input;
  for (const secret of candidates) {
    const prefix4 = secret.slice(0, 4);
    let searchFrom = 0;
    while (searchFrom < result.length) {
      const idx = result.indexOf(prefix4, searchFrom);
      if (idx === -1) {
        break;
      }

      let prefixLen = 4;
      while (
        idx + prefixLen < result.length &&
        prefixLen < secret.length &&
        result[idx + prefixLen] === secret[prefixLen]
      ) {
        prefixLen += 1;
      }

      const maskLen = matchMaskSequenceLength(result, idx + prefixLen);
      if (maskLen === 0) {
        searchFrom = idx + 1;
        continue;
      }

      const afterMask = idx + prefixLen + maskLen;
      let secretSuffixEnd = afterMask;
      const maxSuffixLen = Math.min(
        secret.length - prefixLen,
        result.length - afterMask,
      );
      for (let len = maxSuffixLen; len >= 1; len -= 1) {
        const suffix = secret.slice(secret.length - len);
        if (result.startsWith(suffix, afterMask)) {
          secretSuffixEnd = afterMask + len;
          break;
        }
      }

      let alnumSuffixEnd = afterMask;
      while (
        alnumSuffixEnd < result.length &&
        isWordTokenChar(result.charCodeAt(alnumSuffixEnd))
      ) {
        alnumSuffixEnd += 1;
      }

      const endIdx = Math.max(secretSuffixEnd, alnumSuffixEnd);
      result = result.slice(0, idx) + REDACTED + result.slice(endIdx);
      searchFrom = idx + REDACTED.length;
    }
  }

  return result;
}

export function expandSecretVariants(
  secrets: ReadonlyArray<string | undefined>,
): string[] {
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
      const jsonEscaped = JSON.stringify(candidate).slice(1, -1);
      if (jsonEscaped.length > 0) {
        variants.add(jsonEscaped);
        if (candidate.includes('/')) {
          variants.add(jsonEscaped.replace(/\//g, '\\/'));
        }
      }
    }
  }
  return Array.from(variants).sort((a, b) => b.length - a.length);
}

export function getMaxSecretVariantLength(
  secrets: ReadonlyArray<string | undefined>,
): number {
  const variants = expandSecretVariants(secrets);
  return variants[0]?.length ?? 0;
}

/**
 * Scrubs literal secret values (raw, trimmed, URI-encoded, and JSON-escaped
 * forms) via split/join to avoid regex metacharacter bugs or ReDoS, scrubs
 * masked secret echoes and URI userinfo passwords, and applies pattern-based
 * redaction for common API credential formats.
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

  result = scrubMaskedSecretEchoes(result, secrets);
  result = result.replace(BEARER_REGEX, `Bearer ${REDACTED}`);
  result = result.replace(MASKED_CREDENTIAL_REGEX, REDACTED);
  result = result.replace(OPENAI_KEY_REGEX, REDACTED);
  result = result.replace(GROQ_KEY_REGEX, REDACTED);
  result = result.replace(GOOGLE_KEY_REGEX, REDACTED);
  result = result.replace(URI_USERINFO_REGEX, `$1${REDACTED}$3`);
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
