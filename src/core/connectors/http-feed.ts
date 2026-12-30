import crypto from 'node:crypto';
import {
  UpstreamError,
  ValidationError,
} from '../shared/errors';
import {
  safeFetch,
  validateExternalUrl,
  type DnsLookupFn,
  type SafeTransport,
} from '../shared/ssrf';
import type {
  ConnectorContext,
  ConnectorFetchResult,
  NormalizedSignalItem,
  SignalConnector,
} from './types';

export const HTTP_FEED_MAX_ITEMS = 50;
export const HTTP_FEED_TIMEOUT_MS = 8_000;
export const HTTP_FEED_MAX_BYTES = 1_048_576; // 1 MiB
export const HTTP_FEED_MAX_REDIRECTS = 3;

export interface HttpFeedConnectorOptions {
  dnsLookup?: DnsLookupFn;
  transport?: SafeTransport;
  timeoutMs?: number;
  maxBytes?: number;
  maxItems?: number;
}

export class ConnectorHttpError extends Error {
  readonly statusCode: number;
  readonly retryable: boolean;

  constructor(statusCode: number, message: string, retryable: boolean) {
    super(message);
    this.name = 'ConnectorHttpError';
    this.statusCode = statusCode;
    this.retryable = retryable;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ============================================================================
// Linear-Time HTML Stripping & Single-Pass Entity Decoding (Zero ReDoS)
// ============================================================================

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntitiesSinglePass(input: string): string {
  if (!input.includes('&')) {
    return input;
  }

  let out = '';
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i]!;
    if (ch !== '&') {
      out += ch;
      i += 1;
      continue;
    }

    let semi = -1;
    const searchEnd = Math.min(len, i + 13);
    for (let j = i + 1; j < searchEnd; j += 1) {
      if (input.charCodeAt(j) === 59) {
        semi = j;
        break;
      }
    }
    if (semi === -1) {
      out += ch;
      i += 1;
      continue;
    }

    const token = input.slice(i + 1, semi);
    if (token.startsWith('#x') || token.startsWith('#X')) {
      const code = parseInt(token.slice(2), 16);
      if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) {
        out += String.fromCodePoint(code);
        i = semi + 1;
        continue;
      }
    } else if (token.startsWith('#')) {
      const code = parseInt(token.slice(1), 10);
      if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) {
        out += String.fromCodePoint(code);
        i = semi + 1;
        continue;
      }
    } else {
      const mapped = NAMED_ENTITIES[token.toLowerCase()];
      if (mapped !== undefined) {
        out += mapped;
        i = semi + 1;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Strips script/style element contents in O(n) time without backtracking regexes.
 */
function stripBlockElementLinear(input: string, tagName: string): string {
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  const lower = input.toLowerCase();
  let out = '';
  let cursor = 0;

  while (cursor < input.length) {
    const openIdx = lower.indexOf(openToken, cursor);
    if (openIdx === -1) {
      out += input.slice(cursor);
      break;
    }

    const afterChar = lower[openIdx + openToken.length];
    if (
      afterChar !== undefined &&
      afterChar !== '>' &&
      afterChar !== '/' &&
      afterChar !== ' ' &&
      afterChar !== '\t' &&
      afterChar !== '\n' &&
      afterChar !== '\r'
    ) {
      out += input.slice(cursor, openIdx + openToken.length);
      cursor = openIdx + openToken.length;
      continue;
    }

    out += input.slice(cursor, openIdx);

    const openEnd = lower.indexOf('>', openIdx + openToken.length);
    if (openEnd === -1) {
      // Unclosed opening tag: discard remainder cleanly in O(1).
      break;
    }

    if (lower[openEnd - 1] === '/') {
      cursor = openEnd + 1;
      continue;
    }

    const closeIdx = lower.indexOf(closeToken, openEnd + 1);
    if (closeIdx === -1) {
      // Unclosed block element: discard remainder cleanly.
      break;
    }

    const closeEnd = lower.indexOf('>', closeIdx + closeToken.length);
    if (closeEnd === -1) {
      break;
    }

    out += ' ';
    cursor = closeEnd + 1;
  }

  return out;
}

/**
 * Strips HTML/XML tags using a strict O(n) state-machine scanner.
 * Immune to ReDoS on pathological unclosed tags such as `'<' + 'a'.repeat(50_000)`.
 */
export function stripHtmlLinear(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    return '';
  }

  let cleaned = stripBlockElementLinear(input, 'script');
  cleaned = stripBlockElementLinear(cleaned, 'style');

  const len = cleaned.length;
  const parts: string[] = [];
  let inTag = false;
  let quoteChar = '';
  let textStart = 0;

  for (let i = 0; i < len; i += 1) {
    const ch = cleaned[i]!;
    if (inTag) {
      if (quoteChar !== '') {
        if (ch === quoteChar) {
          quoteChar = '';
        }
      } else if (ch === '"' || ch === "'") {
        quoteChar = ch;
      } else if (ch === '>') {
        inTag = false;
        parts.push(' ');
        textStart = i + 1;
      }
    } else if (ch === '<') {
      if (i > textStart) {
        parts.push(cleaned.slice(textStart, i));
      }
      inTag = true;
      quoteChar = '';
    }
  }

  if (!inTag && textStart < len) {
    parts.push(cleaned.slice(textStart));
  }

  const decoded = decodeEntitiesSinglePass(parts.join(''));
  return collapseWhitespaceLinear(decoded);
}

function collapseWhitespaceLinear(input: string): string {
  let out = '';
  let prevWasSpace = true;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const isSpace =
      code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
    if (isSpace) {
      if (!prevWasSpace) {
        out += ' ';
        prevWasSpace = true;
      }
    } else {
      out += input[i]!;
      prevWasSpace = false;
    }
  }
  return out.endsWith(' ') ? out.slice(0, -1) : out;
}

// ============================================================================
// Strict Item URL Sanitizer (https: / http: only)
// ============================================================================

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i]!;
    }
  }
  return out;
}

export function sanitizeItemUrl(
  rawUrl: string | null | undefined,
  fallbackUrl: string,
): string {
  if (typeof rawUrl !== 'string') {
    return fallbackUrl;
  }
  const trimmed = stripControlChars(rawUrl).trim();
  if (trimmed.length === 0) {
    return fallbackUrl;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, fallbackUrl);
  } catch {
    return fallbackUrl;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return fallbackUrl;
  }

  return parsed.toString();
}

// ============================================================================
// XXE-Safe Linear XML Scanner (Strips <!DOCTYPE> & <!ENTITY>, Never Expands)
// ============================================================================

/**
 * Removes all `<!DOCTYPE ...>` (including nested `[...]` internal subsets),
 * `<!ENTITY ...>`, and `<!-- ... -->` declarations in O(n) time so XML feeds
 * can never trigger XXE or billion-laughs entity expansion.
 */
export function stripUnsafeXmlDeclarations(xml: string): string {
  const len = xml.length;
  const parts: string[] = [];
  let cursor = 0;

  while (cursor < len) {
    const bangIdx = xml.indexOf('<!', cursor);
    if (bangIdx === -1) {
      parts.push(xml.slice(cursor));
      break;
    }

    parts.push(xml.slice(cursor, bangIdx));

    // Preserve CDATA sections verbatim.
    if (xml.startsWith('<![CDATA[', bangIdx)) {
      const cdataEnd = xml.indexOf(']]>', bangIdx + 9);
      if (cdataEnd === -1) {
        parts.push(xml.slice(bangIdx));
        break;
      }
      parts.push(xml.slice(bangIdx, cdataEnd + 3));
      cursor = cdataEnd + 3;
      continue;
    }

    // Strip XML comments.
    if (xml.startsWith('<!--', bangIdx)) {
      const commentEnd = xml.indexOf('-->', bangIdx + 4);
      if (commentEnd === -1) {
        break;
      }
      cursor = commentEnd + 3;
      continue;
    }

    // Strip <!DOCTYPE ...>, <!ENTITY ...>, <!ELEMENT ...>, <!ATTLIST ...>.
    let i = bangIdx + 2;
    let bracketDepth = 0;
    let quoteChar = '';
    while (i < len) {
      const ch = xml[i]!;
      if (quoteChar !== '') {
        if (ch === quoteChar) {
          quoteChar = '';
        }
      } else if (ch === '"' || ch === "'") {
        quoteChar = ch;
      } else if (ch === '[') {
        bracketDepth += 1;
      } else if (ch === ']') {
        if (bracketDepth > 0) {
          bracketDepth -= 1;
        }
      } else if (ch === '>' && bracketDepth === 0) {
        i += 1;
        break;
      }
      i += 1;
    }
    cursor = i;
  }

  return parts.join('');
}

function unwrapCdata(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
    return trimmed.slice(9, -3);
  }
  return raw;
}

function extractTagBlocks(
  xml: string,
  tagName: string,
  maxBlocks = Infinity,
): Array<{ attrs: string; inner: string }> {
  const lower = xml.toLowerCase();
  const target = tagName.toLowerCase();
  const openToken = `<${target}`;
  const closeToken = `</${target}`;
  const blocks: Array<{ attrs: string; inner: string }> = [];
  let cursor = 0;
  let noMoreClosingTags = false;

  while (cursor < xml.length && blocks.length < maxBlocks) {
    const start = lower.indexOf(openToken, cursor);
    if (start === -1) {
      break;
    }

    const nextChar = lower[start + openToken.length];
    if (
      nextChar !== undefined &&
      nextChar !== '>' &&
      nextChar !== '/' &&
      nextChar !== ' ' &&
      nextChar !== '\t' &&
      nextChar !== '\n' &&
      nextChar !== '\r'
    ) {
      cursor = start + openToken.length;
      continue;
    }

    const openEnd = findTagCloseIndex(xml, start + openToken.length);
    if (openEnd === -1) {
      break;
    }

    const rawAttrs = xml.slice(start + openToken.length, openEnd);
    const isSelfClosing = rawAttrs.trimEnd().endsWith('/');
    if (isSelfClosing) {
      blocks.push({ attrs: rawAttrs.slice(0, -1), inner: '' });
      cursor = openEnd + 1;
      continue;
    }

    if (noMoreClosingTags) {
      break;
    }

    let searchPos = openEnd + 1;
    let closeStart = -1;
    let nextCdataIdx = xml.indexOf('<![CDATA[', searchPos);

    while (searchPos < xml.length) {
      const candidateClose = lower.indexOf(closeToken, searchPos);
      if (candidateClose === -1) {
        noMoreClosingTags = true;
        break;
      }

      if (nextCdataIdx !== -1 && nextCdataIdx < searchPos) {
        nextCdataIdx = xml.indexOf('<![CDATA[', searchPos);
      }

      if (nextCdataIdx !== -1 && nextCdataIdx < candidateClose) {
        const cdataEnd = xml.indexOf(']]>', nextCdataIdx + 9);
        if (cdataEnd === -1) {
          noMoreClosingTags = true;
          break;
        }
        searchPos = cdataEnd + 3;
        nextCdataIdx = xml.indexOf('<![CDATA[', searchPos);
        continue;
      }

      const afterClose = lower[candidateClose + closeToken.length];
      if (
        afterClose === '>' ||
        afterClose === ' ' ||
        afterClose === '\t' ||
        afterClose === '\n' ||
        afterClose === '\r'
      ) {
        closeStart = candidateClose;
        break;
      }
      searchPos = candidateClose + closeToken.length;
    }

    if (closeStart === -1) {
      // No valid closing tag exists anywhere in [openEnd + 1, xml.length).
      noMoreClosingTags = true;
      break;
    }

    const closeEnd = xml.indexOf('>', closeStart + closeToken.length);
    if (closeEnd === -1) {
      break;
    }

    blocks.push({
      attrs: rawAttrs,
      inner: xml.slice(openEnd + 1, closeStart),
    });
    cursor = closeEnd + 1;
  }

  return blocks;
}

function findTagCloseIndex(xml: string, from: number): number {
  let quote = '';
  for (let i = from; i < xml.length; i += 1) {
    const ch = xml[i]!;
    if (quote !== '') {
      if (ch === quote) {
        quote = '';
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function extractXmlAttribute(attrs: string, name: string): string | null {
  const lower = attrs.toLowerCase();
  const target = `${name.toLowerCase()}=`;
  const idx = lower.indexOf(target);
  if (idx === -1) {
    return null;
  }
  const valueStart = idx + target.length;
  const quote = attrs[valueStart];
  if (quote === '"' || quote === "'") {
    const endQuote = attrs.indexOf(quote, valueStart + 1);
    if (endQuote === -1) {
      return null;
    }
    return decodeEntitiesSinglePass(attrs.slice(valueStart + 1, endQuote).trim());
  }
  let end = valueStart;
  while (end < attrs.length && attrs[end] !== ' ' && attrs[end] !== '\t') {
    end += 1;
  }
  return decodeEntitiesSinglePass(attrs.slice(valueStart, end).trim());
}

function extractFirstTagText(xml: string, tagNames: readonly string[]): string | null {
  for (const name of tagNames) {
    const blocks = extractTagBlocks(xml, name, 1);
    const first = blocks[0];
    if (first && first.inner.trim().length > 0) {
      return unwrapCdata(first.inner);
    }
  }
  return null;
}

function parsePublishedDate(raw: string | null | undefined, fallback: Date): Date {
  if (!raw || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = new Date(raw.trim());
  if (!Number.isFinite(parsed.getTime())) {
    return fallback;
  }
  return parsed;
}

function buildCanonicalExternalId(
  explicitId: string | null | undefined,
  url: string,
  title: string,
): string {
  const cleaned = explicitId ? stripHtmlLinear(explicitId).trim() : '';
  if (cleaned.length > 0) {
    return `feed:${cleaned.slice(0, 180)}`;
  }
  const digest = crypto
    .createHash('sha256')
    .update(`${url}|${title}`)
    .digest('hex')
    .slice(0, 24);
  return `feed:sha256:${digest}`;
}

function matchMonitorTerms(
  text: string,
  terms: readonly string[],
): string[] {
  const lower = text.toLowerCase();
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const term of terms) {
    const trimmed = term.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key) && lower.includes(key)) {
      seen.add(key);
      matched.push(trimmed);
    }
  }
  return matched;
}

function resolveCommunityName(feedUrl: string, rawTitle: string | null): string {
  if (rawTitle) {
    const cleaned = stripHtmlLinear(rawTitle).slice(0, 80);
    if (cleaned.length > 0) {
      return cleaned;
    }
  }
  try {
    return new URL(feedUrl).hostname;
  } catch {
    return 'HTTPS Feed';
  }
}

export function parseRssOrAtomFeed(
  rawXml: string,
  feedUrl: string,
  now: Date,
  options: {
    maxItems?: number;
    keywords?: readonly string[];
    competitors?: readonly string[];
  } = {},
): NormalizedSignalItem[] {
  const maxItems = Math.max(1, Math.min(HTTP_FEED_MAX_ITEMS, options.maxItems ?? HTTP_FEED_MAX_ITEMS));
  const safeXml = stripUnsafeXmlDeclarations(rawXml);

  const rssItems = extractTagBlocks(safeXml, 'item', maxItems);
  const isAtom = rssItems.length === 0;
  const entries = isAtom
    ? extractTagBlocks(safeXml, 'entry', maxItems)
    : rssItems;

  const channelTitleRaw = isAtom
    ? extractFirstTagText(safeXml, ['title'])
    : (() => {
        const channelBlock = extractTagBlocks(safeXml, 'channel', 1)[0];
        return channelBlock
          ? extractFirstTagText(channelBlock.inner, ['title'])
          : null;
      })();
  const community = resolveCommunityName(feedUrl, channelTitleRaw);

  const items: NormalizedSignalItem[] = [];
  for (const entry of entries) {
    if (items.length >= maxItems) {
      break;
    }

    const titleRaw = extractFirstTagText(entry.inner, ['title']);
    const title = stripHtmlLinear(titleRaw ?? 'Untitled feed item').slice(0, 240);

    const bodyRaw = extractFirstTagText(entry.inner, [
      'content:encoded',
      'content',
      'description',
      'summary',
    ]);
    const body = stripHtmlLinear(bodyRaw ?? title).slice(0, 2_000);

    let rawLink: string | null = null;
    const linkBlocks = extractTagBlocks(entry.inner, 'link', 5);
    for (const lb of linkBlocks) {
      const href = extractXmlAttribute(lb.attrs, 'href');
      if (href) {
        rawLink = href;
        break;
      }
      const trimmedInner = lb.inner.trim();
      const isCdata =
        trimmedInner.startsWith('<![CDATA[') && trimmedInner.endsWith(']]>');
      const inner = unwrapCdata(lb.inner).trim();
      if (inner.length > 0) {
        rawLink = isCdata ? inner : decodeEntitiesSinglePass(inner);
        break;
      }
    }
    const url = sanitizeItemUrl(rawLink, feedUrl);

    const authorBlock = extractTagBlocks(entry.inner, 'author', 1)[0];
    const authorRaw = authorBlock
      ? extractFirstTagText(authorBlock.inner, ['name']) ??
        stripHtmlLinear(unwrapCdata(authorBlock.inner))
      : extractFirstTagText(entry.inner, ['dc:creator', 'creator']);
    const author =
      stripHtmlLinear(authorRaw ?? '').slice(0, 100) || community;

    const guidRaw = extractFirstTagText(entry.inner, ['guid', 'id']);
    const externalId = buildCanonicalExternalId(guidRaw, url, title);

    const dateRaw = extractFirstTagText(entry.inner, [
      'pubDate',
      'published',
      'updated',
      'dc:date',
    ]);
    const publishedAt = parsePublishedDate(dateRaw, now);

    const haystack = `${title} ${body}`;
    items.push({
      externalId,
      url,
      author,
      community,
      title,
      body,
      matchedKeywords: matchMonitorTerms(haystack, options.keywords ?? []),
      competitorMentions: matchMonitorTerms(haystack, options.competitors ?? []),
      engagementScore: 50,
      publishedAt,
    });
  }

  return items;
}

export function parseJsonFeed(
  rawJson: string,
  feedUrl: string,
  now: Date,
  options: {
    maxItems?: number;
    keywords?: readonly string[];
    competitors?: readonly string[];
  } = {},
): NormalizedSignalItem[] {
  const maxItems = Math.max(1, Math.min(HTTP_FEED_MAX_ITEMS, options.maxItems ?? HTTP_FEED_MAX_ITEMS));
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new ValidationError('HTTP feed returned malformed JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ValidationError('JSON feed payload must be an object.');
  }

  const record = parsed as Record<string, unknown>;
  const rawItems = record.items;
  if (!Array.isArray(rawItems)) {
    throw new ValidationError('JSON feed payload is missing an items array.');
  }

  const community = resolveCommunityName(
    feedUrl,
    typeof record.title === 'string' ? record.title : null,
  );

  const items: NormalizedSignalItem[] = [];
  for (const rawItem of rawItems) {
    if (items.length >= maxItems) {
      break;
    }
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      continue;
    }
    const obj = rawItem as Record<string, unknown>;
    const rawTitle =
      typeof obj.title === 'string' ? obj.title : 'Untitled feed item';
    const title = stripHtmlLinear(rawTitle).slice(0, 240) || 'Untitled feed item';

    const rawBody =
      typeof obj.content_text === 'string'
        ? obj.content_text
        : typeof obj.content_html === 'string'
          ? obj.content_html
          : typeof obj.summary === 'string'
            ? obj.summary
            : title;
    const body = stripHtmlLinear(rawBody).slice(0, 2_000) || title;

    const rawUrl =
      typeof obj.url === 'string'
        ? obj.url
        : typeof obj.external_url === 'string'
          ? obj.external_url
          : null;
    const url = sanitizeItemUrl(rawUrl, feedUrl);

    let author = community;
    if (Array.isArray(obj.authors) && obj.authors.length > 0) {
      const firstAuthor = obj.authors[0];
      if (firstAuthor && typeof firstAuthor === 'object') {
        const name = (firstAuthor as Record<string, unknown>).name;
        if (typeof name === 'string' && name.trim().length > 0) {
          author = stripHtmlLinear(name).slice(0, 100) || community;
        }
      }
    } else if (obj.author && typeof obj.author === 'object') {
      const name = (obj.author as Record<string, unknown>).name;
      if (typeof name === 'string' && name.trim().length > 0) {
        author = stripHtmlLinear(name).slice(0, 100) || community;
      }
    } else if (typeof obj.author === 'string' && obj.author.trim().length > 0) {
      author = stripHtmlLinear(obj.author).slice(0, 100) || community;
    }

    const explicitId =
      typeof obj.id === 'string' || typeof obj.id === 'number'
        ? String(obj.id)
        : null;
    const externalId = buildCanonicalExternalId(explicitId, url, title);

    const rawDate =
      typeof obj.date_published === 'string'
        ? obj.date_published
        : typeof obj.date_modified === 'string'
          ? obj.date_modified
          : null;
    const publishedAt = parsePublishedDate(rawDate, now);

    const haystack = `${title} ${body}`;
    items.push({
      externalId,
      url,
      author,
      community,
      title,
      body,
      matchedKeywords: matchMonitorTerms(haystack, options.keywords ?? []),
      competitorMentions: matchMonitorTerms(haystack, options.competitors ?? []),
      engagementScore: 50,
      publishedAt,
    });
  }

  return items;
}

export function createHttpFeedConnector(
  options: HttpFeedConnectorOptions = {},
): SignalConnector {
  const timeoutMs = options.timeoutMs ?? HTTP_FEED_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? HTTP_FEED_MAX_BYTES;
  const maxItems = Math.max(
    1,
    Math.min(HTTP_FEED_MAX_ITEMS, options.maxItems ?? HTTP_FEED_MAX_ITEMS),
  );

  return {
    source: 'http_feed',
    async fetchSignals(ctx: ConnectorContext): Promise<ConnectorFetchResult> {
      const targetUrl = ctx.monitor.targetUrl?.trim() ?? '';
      if (targetUrl.length === 0) {
        throw new ValidationError('HTTP feed monitor is missing targetUrl.');
      }

      // Explicit pre-fetch SSRF validation before calling pinned safeFetch.
      const validated = await validateExternalUrl(targetUrl, {
        dnsLookup: options.dnsLookup,
      });

      const response = await safeFetch(validated.url.toString(), {
        method: 'GET',
        headers: {
          Accept:
            'application/feed+json, application/json, application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
          'User-Agent': 'SignalFlowAI-FeedFetcher/1.0',
        },
        redirect: 'manual',
        maxRedirects: HTTP_FEED_MAX_REDIRECTS,
        timeoutMs,
        maxBytes,
        signal: ctx.signal,
        dnsLookup: options.dnsLookup,
        transport: options.transport,
      });

      if (response.status < 200 || response.status >= 300) {
        await response.cancel().catch(() => {});
        const retryable = response.status === 429 || response.status >= 500;
        if (retryable) {
          throw new UpstreamError(
            `HTTP feed responded with transient status ${response.status}.`,
            { statusCode: response.status, retryable: true },
          );
        }
        throw new ConnectorHttpError(
          response.status,
          `HTTP feed responded with permanent status ${response.status}.`,
          false,
        );
      }

      const rawBody = await response.text();
      const contentType = (response.headers['content-type'] ?? '').toLowerCase();
      const trimmedBody = rawBody.trimStart();
      const isJson =
        contentType.includes('json') || trimmedBody.startsWith('{');

      const items = isJson
        ? parseJsonFeed(rawBody, response.url, ctx.now, {
            maxItems,
            keywords: ctx.monitor.keywords,
            competitors: ctx.monitor.competitors,
          })
        : parseRssOrAtomFeed(rawBody, response.url, ctx.now, {
            maxItems,
            keywords: ctx.monitor.keywords,
            competitors: ctx.monitor.competitors,
          });

      return {
        items,
        metadata: {
          mode: 'http_feed',
          format: isJson ? 'json' : 'xml',
          itemCount: items.length,
          statusCode: response.status,
        },
      };
    },
  };
}
