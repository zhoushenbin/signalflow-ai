import {
  UnprocessableEntityError,
  UpstreamError,
  ValidationError,
} from '../shared/errors';
import {
  expandSecretVariants,
  getMaxSecretVariantLength,
  sanitizeText,
  sanitizeValue,
} from '../shared/sanitizer';
import {
  safeFetch,
  validateExternalUrl,
  type DnsLookupFn,
  type SafeTransport,
} from '../shared/ssrf';
import type { SignalRecord, TenantRecord } from '../storage/types';
import {
  parseAndValidateTriageResult,
  validateByokModel,
  type TriageResult,
} from './schema';

export const DEFAULT_BYOK_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_BYOK_MODEL = 'gpt-4o-mini';
export const BYOK_TIMEOUT_MS = 20_000;
export const BYOK_MAX_BYTES = 256 * 1024; // 256 KiB cumulative cap
export const MAX_BYOK_API_KEY_LENGTH = 512;

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;
const SAFE_UPSTREAM_CODE_REGEX = /^[A-Za-z0-9_.-]{1,64}$/;

export interface ByokConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface ValidatedByokRequestConfig {
  apiKey: string;
  baseUrl: string;
  endpointUrl: string;
  model: string;
}

export interface ByokClientOptions {
  transport?: SafeTransport;
  dnsLookup?: DnsLookupFn;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface ByokStreamChunk {
  channel: 'reasoning' | 'draft';
  text: string;
}

export interface StreamByokTriageInput {
  config: ValidatedByokRequestConfig;
  signal: SignalRecord;
  tenant: TenantRecord;
  abortSignal?: AbortSignal;
  clientOptions?: ByokClientOptions;
}

function buildCompletionsEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

/**
 * Performs stateless model validation and SSRF base-URL validation (with
 * `disallowQueryOrHash: true`) strictly before any DB transaction or credit
 * reservation is opened.
 */
export async function validateByokConfig(
  config: ByokConfig,
  dnsLookup?: DnsLookupFn,
): Promise<ValidatedByokRequestConfig | null> {
  const rawApiKey = config.apiKey ?? '';
  if (rawApiKey.length > 0) {
    if (CONTROL_CHAR_REGEX.test(rawApiKey)) {
      throw new ValidationError(
        'x-byok-api-key must not contain control characters.',
        { field: 'x-byok-api-key' },
      );
    }
    if (rawApiKey.length > MAX_BYOK_API_KEY_LENGTH) {
      throw new ValidationError(
        `x-byok-api-key must be at most ${MAX_BYOK_API_KEY_LENGTH} characters.`,
        { field: 'x-byok-api-key', maxLength: MAX_BYOK_API_KEY_LENGTH },
      );
    }
  }

  const trimmedApiKey = rawApiKey.trim();
  const hasApiKey = trimmedApiKey.length > 0;

  // Always validate x-byok-model whenever explicitly supplied, even if no API
  // key was sent, so accidentally pasted keys are rejected with 400.
  const modelToCheck =
    config.model !== undefined && config.model.length > 0
      ? config.model
      : hasApiKey
        ? DEFAULT_BYOK_MODEL
        : undefined;

  let validatedModel = DEFAULT_BYOK_MODEL;
  if (modelToCheck !== undefined) {
    validatedModel = validateByokModel(modelToCheck, rawApiKey || undefined);
  }

  // Always SSRF-validate custom x-byok-base-url whenever supplied.
  const hasCustomBaseUrl =
    config.baseUrl !== undefined && config.baseUrl.trim().length > 0;

  if (!hasApiKey) {
    if (hasCustomBaseUrl) {
      await validateExternalUrl(config.baseUrl!, {
        disallowQueryOrHash: true,
        dnsLookup,
      });
    }
    return null;
  }

  const resolvedBaseUrl = hasCustomBaseUrl
    ? config.baseUrl!.trim()
    : DEFAULT_BYOK_BASE_URL;

  await validateExternalUrl(resolvedBaseUrl, {
    disallowQueryOrHash: true,
    dnsLookup,
  });

  const endpointUrl = buildCompletionsEndpoint(resolvedBaseUrl);
  await validateExternalUrl(endpointUrl, {
    disallowQueryOrHash: true,
    dnsLookup,
  });

  return {
    apiKey: rawApiKey,
    baseUrl: resolvedBaseUrl,
    endpointUrl,
    model: validatedModel,
  };
}

function buildTriageMessages(signal: SignalRecord, tenant: TenantRecord) {
  const systemPrompt = [
    'You are a B2B revenue-intelligence triage analyst.',
    'Return strictly a single JSON object matching this exact schema:',
    '{',
    '  "intentScore": integer 0..100,',
    '  "buyingStage": "awareness" | "consideration" | "evaluation" | "decision",',
    '  "priority": "low" | "medium" | "high" | "urgent",',
    '  "confidence": number 0..1,',
    '  "painPoints": array of 2 to 5 concrete English strings,',
    '  "recommendedAngle": concrete English string (10..500 chars),',
    '  "humanReviewDraftReply": helpful, human-reviewable English reply draft (20..1500 chars)',
    '}',
    'Invariants: intentScore >= 85 requires priority high|urgent; intentScore >= 65 requires medium|high|urgent; intentScore < 40 requires low|medium.',
    'Never include placeholder tokens such as TODO, TBD, [Insert, {{, }}, <company>, or Lorem ipsum.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    workspace: {
      name: tenant.name,
      industry: tenant.industry,
      productSummary: tenant.productSummary,
    },
    signal: {
      source: signal.source,
      community: signal.community,
      author: signal.author,
      title: signal.title,
      body: signal.body,
      matchedKeywords: signal.matchedKeywords,
      competitorMentions: signal.competitorMentions,
      engagementScore: signal.engagementScore,
    },
  });

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unfenced);
  } catch {
    const start = unfenced.indexOf('{');
    const end = unfenced.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(unfenced.slice(start, end + 1));
    }
    throw new UpstreamError(
      'BYOK upstream response did not contain a valid JSON triage object.',
    );
  }
}

function extractDeltaFromOpenAiChunk(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    return '';
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return '';
  }
  const first = choices[0] as {
    delta?: { content?: unknown };
    message?: { content?: unknown };
    text?: unknown;
  };
  if (typeof first?.delta?.content === 'string') {
    return first.delta.content;
  }
  if (typeof first?.message?.content === 'string') {
    return first.message.content;
  }
  if (typeof first?.text === 'string') {
    return first.text;
  }
  return '';
}

function createAbortError(abortSignal?: AbortSignal): Error {
  if (abortSignal?.reason instanceof Error) {
    return abortSignal.reason;
  }
  const err = new Error('BYOK triage request was aborted.');
  err.name = 'AbortError';
  return err;
}

function hasSecretPrefixOverlap(
  candidate: string,
  secrets: readonly string[],
): boolean {
  const lower = candidate.toLowerCase();
  if (
    lower.startsWith('sk-') ||
    lower.startsWith('gsk_') ||
    candidate.startsWith('AIza')
  ) {
    return true;
  }
  for (const raw of secrets) {
    const trimmed = raw.trim();
    if (trimmed.length < 4) continue;
    const prefix4 = trimmed.slice(0, 4);
    if (candidate.includes(prefix4) || trimmed.includes(candidate)) {
      return true;
    }
  }
  return false;
}

function adjustCutForSurrogate(text: string, cut: number): number {
  if (cut <= 0 || cut >= text.length) {
    return cut;
  }
  const prev = text.charCodeAt(cut - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) {
    return cut - 1;
  }
  return cut;
}

function adjustCutForRedactedToken(text: string, cut: number): number {
  const token = '[REDACTED]';
  const windowStart = Math.max(0, cut - token.length + 1);
  const windowEnd = Math.min(text.length, cut + token.length - 1);
  const idx = text.indexOf(token, windowStart);
  if (idx !== -1 && idx < cut && idx + token.length > cut && idx < windowEnd) {
    return idx;
  }
  return cut;
}

const MASKED_DELIM_REGEX = /[\s"',;}\]]/;
const PARTIAL_BEARER_REGEX = /^bearer\s+\S*$/i;
const PARTIAL_SK_REGEX = /^sk-[A-Za-z0-9_*•.-]*$/;
const PARTIAL_GSK_REGEX = /^gsk_[A-Za-z0-9_*•.-]*$/;
const PARTIAL_AIZA_REGEX = /^AIza[A-Za-z0-9_*•.-]*$/;
const PARTIAL_URI_USERINFO_REGEX = /^[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*$/i;

function isPotentialSecretOrCredentialSuffix(
  suffix: string,
  variants: readonly string[],
  trimmedSecrets: readonly string[],
): boolean {
  for (const variant of variants) {
    if (suffix.length <= variant.length && variant.startsWith(suffix)) {
      return true;
    }
  }

  for (const secret of trimmedSecrets) {
    if (
      secret.length >= 8 &&
      suffix.startsWith(secret.slice(0, 4)) &&
      !MASKED_DELIM_REGEX.test(suffix)
    ) {
      return true;
    }
  }

  const lower = suffix.toLowerCase();
  if (
    (lower.length <= 7 && 'bearer '.startsWith(lower)) ||
    PARTIAL_BEARER_REGEX.test(suffix)
  ) {
    return true;
  }

  if (
    (suffix.length <= 3 && 'sk-'.startsWith(suffix)) ||
    PARTIAL_SK_REGEX.test(suffix) ||
    (suffix.length <= 4 && 'gsk_'.startsWith(suffix)) ||
    PARTIAL_GSK_REGEX.test(suffix) ||
    (suffix.length <= 4 && 'AIza'.startsWith(suffix)) ||
    PARTIAL_AIZA_REGEX.test(suffix)
  ) {
    return true;
  }

  if (
    suffix === ':' ||
    suffix === ':/' ||
    PARTIAL_URI_USERINFO_REGEX.test(suffix)
  ) {
    return true;
  }

  return false;
}

function takeSafeReasoningChunk(
  pending: string,
  secrets: readonly string[],
  holdbackChars: number,
  flushAll: boolean,
): { emit: string; remaining: string } {
  if (pending.length === 0) {
    return { emit: '', remaining: '' };
  }
  if (flushAll) {
    return { emit: sanitizeText(pending, secrets), remaining: '' };
  }

  const variants = expandSecretVariants(secrets);
  const trimmedSecrets = secrets
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);

  const scanStart = Math.max(0, pending.length - holdbackChars);
  let safeEnd = pending.length;
  for (let i = scanStart; i < pending.length; i += 1) {
    const suffix = pending.slice(i);
    if (isPotentialSecretOrCredentialSuffix(suffix, variants, trimmedSecrets)) {
      safeEnd = i;
      break;
    }
  }

  safeEnd = adjustCutForSurrogate(pending, safeEnd);

  if (safeEnd > 0) {
    const prefixRaw = pending.slice(0, safeEnd);
    const tailRaw = pending.slice(safeEnd);
    const sanitizedFull = sanitizeText(pending, secrets);
    const sanitizedPrefix = sanitizeText(prefixRaw, secrets);
    const sanitizedTail = sanitizeText(tailRaw, secrets);

    if (sanitizedPrefix + sanitizedTail === sanitizedFull) {
      return { emit: sanitizedPrefix, remaining: tailRaw };
    }
  }

  // Fallback bound if a huge partial token keeps the buffer above 2 * holdbackChars.
  if (pending.length <= holdbackChars * 2) {
    return { emit: '', remaining: pending };
  }

  const sanitizedFull = sanitizeText(pending, secrets);
  let safeCut = sanitizedFull.length - holdbackChars;
  if (safeCut <= 0) {
    return { emit: '', remaining: pending };
  }
  safeCut = adjustCutForRedactedToken(sanitizedFull, safeCut);
  safeCut = adjustCutForSurrogate(sanitizedFull, safeCut);
  if (safeCut <= 0) {
    return { emit: '', remaining: pending };
  }
  return {
    emit: sanitizedFull.slice(0, safeCut),
    remaining: sanitizedFull.slice(safeCut),
  };
}

function scrubByokError(error: unknown, secrets: readonly string[]): Error {
  if (error instanceof UnprocessableEntityError) {
    return new UnprocessableEntityError(
      error.code as
        | 'PER_RUN_CAP_EXCEEDED'
        | 'MONTHLY_CAP_EXCEEDED'
        | 'SSRF_BLOCKED'
        | 'HTTP_FEED_DISABLED',
      sanitizeText(error.message, secrets),
    );
  }
  if (error instanceof UpstreamError) {
    return new UpstreamError(sanitizeText(error.message, secrets));
  }
  if (error instanceof ValidationError) {
    return new UpstreamError(
      sanitizeText(
        `BYOK upstream triage output failed validation: ${error.message}`,
        secrets,
      ),
    );
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      const abortErr = new Error(sanitizeText(error.message, secrets));
      abortErr.name = 'AbortError';
      return abortErr;
    }
    return new UpstreamError(sanitizeText(error.message, secrets));
  }
  return new UpstreamError(sanitizeText('BYOK upstream request failed.', secrets));
}

/**
 * Streams an OpenAI-compatible BYOK triage completion strictly through pinned
 * `safeFetch` (`redirect: 'error'`, `disallowQueryOrHash: true`, `20_000ms`
 * timeout, `256 KiB` cumulative byte cap, `Accept-Encoding: identity`),
 * validates `Content-Type`, parses SSE or JSON completions, validates strict
 * Zod + semantic invariants, and scrubs all secrets from every emitted chunk
 * and error.
 */
export async function* streamByokTriage(
  input: StreamByokTriageInput,
): AsyncGenerator<ByokStreamChunk, TriageResult, void> {
  const { config, signal, tenant, abortSignal, clientOptions } = input;
  const secrets = [config.apiKey];
  const timeoutMs = clientOptions?.timeoutMs ?? BYOK_TIMEOUT_MS;
  const maxBytes = clientOptions?.maxBytes ?? BYOK_MAX_BYTES;

  if (abortSignal?.aborted) {
    throw createAbortError(abortSignal);
  }

  let response;
  try {
    response = await safeFetch(config.endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey.trim()}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify({
        model: config.model,
        stream: true,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: buildTriageMessages(signal, tenant),
      }),
      timeoutMs,
      maxBytes,
      redirect: 'error',
      disallowQueryOrHash: true,
      signal: abortSignal,
      dnsLookup: clientOptions?.dnsLookup,
      transport: clientOptions?.transport,
    });
  } catch (error) {
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    throw scrubByokError(error, secrets);
  }

  if (response.status < 200 || response.status >= 300) {
    let safeCode: string | null = null;
    try {
      const rawErrBody = await response.text();
      const parsed = JSON.parse(rawErrBody) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const errObj = (parsed as { error?: unknown }).error;
        if (errObj && typeof errObj === 'object' && !Array.isArray(errObj)) {
          const rawCandidate =
            typeof (errObj as { code?: unknown }).code === 'string'
              ? (errObj as { code: string }).code
              : typeof (errObj as { type?: unknown }).type === 'string'
                ? (errObj as { type: string }).type
                : null;
          if (
            rawCandidate !== null &&
            SAFE_UPSTREAM_CODE_REGEX.test(rawCandidate) &&
            sanitizeText(rawCandidate, secrets) === rawCandidate &&
            !hasSecretPrefixOverlap(rawCandidate, secrets)
          ) {
            safeCode = rawCandidate;
          }
        }
      }
    } catch {
      await response.cancel().catch(() => {});
    }
    throw new UpstreamError(
      `BYOK upstream provider returned HTTP ${response.status}${safeCode ? ` (${safeCode})` : ''}.`,
      {
        status: response.status,
        ...(safeCode ? { upstreamCode: safeCode } : {}),
      },
    );
  }

  const rawContentType = response.headers['content-type'] ?? '';
  const mediaType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';

  if (mediaType !== 'text/event-stream' && mediaType !== 'application/json') {
    await response.cancel().catch(() => {});
    throw new UpstreamError(
      sanitizeText(
        `BYOK upstream returned unsupported Content-Type '${mediaType || 'missing'}'. Expected text/event-stream or application/json.`,
        secrets,
      ),
      { contentType: sanitizeText(mediaType || 'missing', secrets) },
    );
  }

  let accumulatedContent = '';

  try {
    if (mediaType === 'application/json') {
      const rawBody = await response.text();
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        throw new UpstreamError(
          'BYOK upstream returned malformed JSON response body.',
        );
      }

      const content = extractDeltaFromOpenAiChunk(parsedBody);
      if (content.length > 0) {
        accumulatedContent = content;
        yield {
          channel: 'reasoning',
          text: sanitizeText(content, secrets),
        };
      } else {
        // Support gateways that return the structured object directly.
        accumulatedContent = rawBody;
        yield {
          channel: 'reasoning',
          text: 'Received structured triage response from BYOK provider.\n',
        };
      }
    } else {
      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      const holdbackChars = Math.max(96, getMaxSecretVariantLength(secrets) + 16);
      let buffer = '';
      let pendingReasoning = '';
      let sawDone = false;

      try {
        while (!sawDone) {
          if (abortSignal?.aborted) {
            await reader.cancel(createAbortError(abortSignal)).catch(() => {});
            throw createAbortError(abortSignal);
          }

          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (line.length === 0 || line.startsWith(':')) {
              continue;
            }
            if (!line.startsWith('data:')) {
              continue;
            }
            const payloadStr = line.slice(5).trim();
            if (payloadStr === '[DONE]') {
              sawDone = true;
              break;
            }

            let parsedFrame: unknown;
            try {
              parsedFrame = JSON.parse(payloadStr);
            } catch {
              throw new UpstreamError(
                'BYOK upstream emitted malformed JSON inside SSE data frame.',
              );
            }

            const deltaText = extractDeltaFromOpenAiChunk(parsedFrame);
            if (deltaText.length > 0) {
              accumulatedContent += deltaText;
              pendingReasoning += deltaText;
              const nextChunk = takeSafeReasoningChunk(
                pendingReasoning,
                secrets,
                holdbackChars,
                false,
              );
              pendingReasoning = nextChunk.remaining;
              if (nextChunk.emit.length > 0) {
                yield {
                  channel: 'reasoning',
                  text: nextChunk.emit,
                };
              }
            }
          }
        }

        // Process any trailing buffered data line without newline.
        if (!sawDone && buffer.trim().startsWith('data:')) {
          const payloadStr = buffer.trim().slice(5).trim();
          if (payloadStr !== '[DONE]' && payloadStr.length > 0) {
            let parsedFrame: unknown;
            try {
              parsedFrame = JSON.parse(payloadStr);
            } catch {
              throw new UpstreamError(
                'BYOK upstream emitted malformed trailing SSE data frame.',
              );
            }
            const deltaText = extractDeltaFromOpenAiChunk(parsedFrame);
            if (deltaText.length > 0) {
              accumulatedContent += deltaText;
              pendingReasoning += deltaText;
              const nextChunk = takeSafeReasoningChunk(
                pendingReasoning,
                secrets,
                holdbackChars,
                false,
              );
              pendingReasoning = nextChunk.remaining;
              if (nextChunk.emit.length > 0) {
                yield {
                  channel: 'reasoning',
                  text: nextChunk.emit,
                };
              }
            }
          }
        }

        // Flush remaining holdback buffer cleanly before final JSON parsing.
        const flushed = takeSafeReasoningChunk(
          pendingReasoning,
          secrets,
          holdbackChars,
          true,
        );
        pendingReasoning = flushed.remaining;
        if (flushed.emit.length > 0) {
          yield {
            channel: 'reasoning',
            text: flushed.emit,
          };
        }
      } finally {
        reader.releaseLock();
      }

      if (sawDone) {
        await response.cancel().catch(() => {});
      }
    }

    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }

    const extracted = sanitizeValue(extractJsonObject(accumulatedContent), {
      secrets,
      maxDepth: 6,
    });
    const validated = parseAndValidateTriageResult(extracted);

    // Emit final scrubbed draft chunk so consumers always receive a draft delta.
    yield {
      channel: 'draft',
      text: sanitizeText(validated.humanReviewDraftReply, secrets),
    };

    return validated;
  } catch (error) {
    await response.cancel().catch(() => {});
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    throw scrubByokError(error, secrets);
  }
}
