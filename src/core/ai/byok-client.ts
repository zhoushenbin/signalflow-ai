import {
  UnprocessableEntityError,
  UpstreamError,
  ValidationError,
} from '../shared/errors';
import { sanitizeText, sanitizeValue } from '../shared/sanitizer';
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
    let snippet = '';
    try {
      const rawErrBody = await response.text();
      snippet = sanitizeText(rawErrBody, secrets).slice(0, 300);
    } catch {
      await response.cancel().catch(() => {});
    }
    const suffix = snippet.length > 0 ? ` ${snippet}` : '';
    throw new UpstreamError(
      sanitizeText(
        `BYOK upstream provider returned HTTP ${response.status}.${suffix}`,
        secrets,
      ),
      { status: response.status },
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
      let buffer = '';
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
              yield {
                channel: 'reasoning',
                text: sanitizeText(deltaText, secrets),
              };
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
              yield {
                channel: 'reasoning',
                text: sanitizeText(deltaText, secrets),
              };
            }
          }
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
