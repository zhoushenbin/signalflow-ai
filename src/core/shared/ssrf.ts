import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { UnprocessableEntityError, UpstreamError } from './errors';

export interface DnsLookupRecord {
  address: string;
  family: 4 | 6;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupRecord[]>;

export interface ValidateExternalUrlOptions {
  disallowQueryOrHash?: boolean;
  dnsLookup?: DnsLookupFn;
}

export interface ValidatedExternalUrl {
  url: URL;
  hostname: string;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
  resolvedAddresses: DnsLookupRecord[];
}

export interface SafeTransportRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string | Uint8Array;
  pinnedAddress: string;
  pinnedFamily: 4 | 6;
  resolvedAddresses?: readonly DnsLookupRecord[];
  servername: string;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
  ca?: string | Buffer | Array<string | Buffer>;
}

export interface SafeTransportResponse {
  status: number;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array>;
}

export type SafeTransport = (
  req: SafeTransportRequest,
) => Promise<SafeTransportResponse>;

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs?: number;
  maxBytes?: number;
  redirect?: 'manual' | 'error';
  maxRedirects?: number;
  disallowQueryOrHash?: boolean;
  signal?: AbortSignal;
  dnsLookup?: DnsLookupFn;
  transport?: SafeTransport;
}

export interface SafeFetchResponse {
  status: number;
  headers: Record<string, string>;
  url: string;
  body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
  arrayBuffer(): Promise<Uint8Array>;
  cancel(): Promise<void>;
}

export type PinnedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number,
) => void;

export type PinnedLookupFn = (
  hostname: string,
  options: number | dns.LookupOptions | PinnedLookupCallback,
  callback?: PinnedLookupCallback,
) => void;

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 1_048_576; // 1 MiB
const DEFAULT_MAX_REDIRECTS = 3;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

// ============================================================================
// IPv4 & IPv6 CIDR Blocklists (RFC 1918, loopback, CGNAT, link-local, NAT64,
// Teredo, 6to4, multicast, documentation, reserved)
// ============================================================================

interface Ipv4Cidr {
  base: number;
  mask: number;
}

interface Ipv6Cidr {
  base: bigint;
  mask: bigint;
}

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function makeIpv4Cidr(cidr: string): Ipv4Cidr {
  const [ipStr, prefixStr] = cidr.split('/');
  const base = parseIpv4ToUint32(ipStr ?? '');
  const prefix = Number(prefixStr);
  if (base === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`Invalid IPv4 CIDR: ${cidr}`);
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return { base: (base & mask) >>> 0, mask };
}

const BLOCKED_IPV4_CIDRS: readonly Ipv4Cidr[] = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
].map(makeIpv4Cidr);

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  const zoneIndex = rawIp.indexOf('%');
  const ip = (zoneIndex >= 0 ? rawIp.slice(0, zoneIndex) : rawIp).toLowerCase();

  if (ip.length === 0 || ip.includes(':::')) {
    return null;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegmentList = (segmentStr: string): number[] | null => {
    if (segmentStr === '') {
      return [];
    }
    const tokens = segmentStr.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes('.')) {
        // Embedded IPv4 tail is only valid in the final position.
        if (i !== tokens.length - 1) {
          return null;
        }
        const ipv4 = parseIpv4ToUint32(token);
        if (ipv4 === null) {
          return null;
        }
        groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) {
          return null;
        }
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  let allGroups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSegmentList(doubleColonParts[0]!);
    const right = parseSegmentList(doubleColonParts[1]!);
    if (!left || !right) {
      return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    allGroups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseSegmentList(doubleColonParts[0]!);
    if (!full || full.length !== 8) {
      return null;
    }
    allGroups = full;
  }

  let result = 0n;
  for (const group of allGroups) {
    result = (result << 16n) | BigInt(group);
  }
  return result;
}

const ALL_128_BITS = (1n << 128n) - 1n;

function makeIpv6Cidr(cidr: string): Ipv6Cidr {
  const [ipStr, prefixStr] = cidr.split('/');
  const base = parseIpv6ToBigInt(ipStr ?? '');
  const prefix = Number(prefixStr);
  if (base === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
    throw new Error(`Invalid IPv6 CIDR: ${cidr}`);
  }
  const mask =
    prefix === 0
      ? 0n
      : ((ALL_128_BITS << BigInt(128 - prefix)) & ALL_128_BITS);
  return { base: base & mask, mask };
}

const BLOCKED_IPV6_CIDRS: readonly Ipv6Cidr[] = [
  '::/128',
  '::1/128',
  '::/96',
  '::ffff:0:0/96',
  '::ffff:0:0:0/96',
  '64:ff9b::/96',
  '64:ff9b:1::/48',
  '100::/64',
  '2001::/32',
  '2001:db8::/32',
  '2002::/16',
  'fc00::/7',
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
].map(makeIpv6Cidr);

export function isBlockedIpv4(ip: string): boolean {
  const num = parseIpv4ToUint32(ip);
  if (num === null) {
    return true;
  }
  for (const cidr of BLOCKED_IPV4_CIDRS) {
    if (((num & cidr.mask) >>> 0) === cidr.base) {
      return true;
    }
  }
  return false;
}

export function isBlockedIpv6(ip: string): boolean {
  const num = parseIpv6ToBigInt(ip);
  if (num === null) {
    return true;
  }
  for (const cidr of BLOCKED_IPV6_CIDRS) {
    if ((num & cidr.mask) === cidr.base) {
      return true;
    }
  }
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const trimmed = ip.trim();
  const zoneIdx = trimmed.indexOf('%');
  const bare = zoneIdx >= 0 ? trimmed.slice(0, zoneIdx) : trimmed;
  const family = net.isIP(bare);
  if (family === 4) {
    return isBlockedIpv4(bare);
  }
  if (family === 6) {
    return isBlockedIpv6(trimmed);
  }
  return true;
}

// ============================================================================
// URL Validation & DNS Resolution
// ============================================================================

const DNS_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RAW_NUMERIC_OR_HEX_LABEL = /^(?:\d+|0x[0-9a-f]+)$/i;

export async function defaultDnsLookup(hostname: string): Promise<DnsLookupRecord[]> {
  try {
    const records = await dns.promises.lookup(hostname, {
      all: true,
      verbatim: true,
    });
    return records
      .filter((r) => r.family === 4 || r.family === 6)
      .map((r) => ({
        address: r.address,
        family: r.family as 4 | 6,
      }));
  } catch {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Unable to resolve external hostname.',
    );
  }
}

function extractRawAuthorityHost(rawUrl: string): string | null {
  const match = /^https:\/\/([^/?#]+)/i.exec(rawUrl.trim());
  if (!match) {
    return null;
  }
  const authority = match[1]!;
  const atIndex = authority.lastIndexOf('@');
  const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (hostPort.startsWith('[')) {
    return hostPort;
  }
  const colonIndex = hostPort.indexOf(':');
  return colonIndex >= 0 ? hostPort.slice(0, colonIndex) : hostPort;
}

export async function validateExternalUrl(
  rawUrl: string,
  options: ValidateExternalUrlOptions = {},
): Promise<ValidatedExternalUrl> {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'External URL must be a non-empty HTTPS URL.',
    );
  }

  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'External URL is malformed.',
    );
  }

  if (url.protocol !== 'https:') {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Only HTTPS external URLs are allowed.',
    );
  }

  if (url.username !== '' || url.password !== '') {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Embedded credentials in external URLs are forbidden.',
    );
  }

  if (url.port !== '' && url.port !== '443') {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Only default HTTPS port 443 is permitted.',
    );
  }

  if (
    options.disallowQueryOrHash &&
    (url.search !== '' ||
      url.hash !== '' ||
      rawUrl.includes('?') ||
      rawUrl.includes('#'))
  ) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'External URL must not contain query parameters or fragments.',
    );
  }

  const rawHost = url.hostname.toLowerCase();
  if (
    rawHost.length === 0 ||
    rawHost.startsWith('[') ||
    rawHost.endsWith(']') ||
    rawHost.includes(':')
  ) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Raw IPv6 literals are not permitted.',
    );
  }

  // Strip a single trailing FQDN root dot before validating labels so
  // single-label internal names like `https://postgres./` or `https://localhost./`
  // are cleanly rejected.
  const normalizedHost = rawHost.endsWith('.')
    ? rawHost.slice(0, -1)
    : rawHost;

  if (normalizedHost.length === 0 || normalizedHost.length > 253) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Invalid external hostname.',
    );
  }

  if (net.isIP(normalizedHost) !== 0) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Raw IP address literals are not permitted.',
    );
  }

  // Guard against decimal / octal / hex IPv4 literals even if normalized.
  const rawAuthorityHost = extractRawAuthorityHost(rawUrl);
  if (rawAuthorityHost) {
    const rawBare = rawAuthorityHost.toLowerCase().replace(/\.$/, '');
    if (
      rawBare.startsWith('[') ||
      net.isIP(rawBare) !== 0 ||
      rawBare.split('.').every((part) => RAW_NUMERIC_OR_HEX_LABEL.test(part))
    ) {
      throw new UnprocessableEntityError(
        'SSRF_BLOCKED',
        'Raw or encoded IP literals are not permitted.',
      );
    }
  }

  const labels = normalizedHost.split('.');
  if (labels.length < 2) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Single-label internal hostnames are not permitted.',
    );
  }

  for (const label of labels) {
    if (!DNS_LABEL_REGEX.test(label)) {
      throw new UnprocessableEntityError(
        'SSRF_BLOCKED',
        'Invalid hostname label in external URL.',
      );
    }
  }

  const lastLabel = labels[labels.length - 1]!;
  if (
    RAW_NUMERIC_OR_HEX_LABEL.test(lastLabel) ||
    normalizedHost === 'localhost' ||
    normalizedHost.endsWith('.localhost')
  ) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Hostname is blocked by SSRF policy.',
    );
  }

  const dnsLookup = options.dnsLookup ?? defaultDnsLookup;
  let records: DnsLookupRecord[];
  try {
    records = await dnsLookup(normalizedHost);
  } catch (error) {
    if (error instanceof UnprocessableEntityError) {
      throw error;
    }
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Unable to resolve external hostname.',
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new UnprocessableEntityError(
      'SSRF_BLOCKED',
      'Unable to resolve external hostname.',
    );
  }

  for (const record of records) {
    if (
      !record ||
      typeof record.address !== 'string' ||
      (record.family !== 4 && record.family !== 6) ||
      isBlockedIp(record.address)
    ) {
      throw new UnprocessableEntityError(
        'SSRF_BLOCKED',
        'External hostname resolved to a blocked IP range.',
      );
    }
  }

  const primary = records[0]!;
  return {
    url,
    hostname: normalizedHost,
    pinnedAddress: primary.address,
    pinnedFamily: primary.family,
    resolvedAddresses: records,
  };
}

// ============================================================================
// Pinned DNS Lookup & Real node:https Transport
// ============================================================================

/**
 * Returns a Node `net.LookupFunction` pinned to already-validated IP
 * addresses, eliminating DNS-rebinding TOCTOU while supporting both
 * `{ all: true }` (including Node 22 Happy Eyeballs across pre-validated
 * dual-stack records) and `{ all: false }` / omitted options signatures.
 */
export function createPinnedLookup(
  pinnedAddress: string,
  pinnedFamily: 4 | 6,
  resolvedAddresses?: readonly DnsLookupRecord[],
): PinnedLookupFn {
  const seen = new Set<string>();
  const combined: DnsLookupRecord[] = [];
  const pushUnique = (rec: DnsLookupRecord): void => {
    const key = `${rec.family}:${rec.address}`;
    if (!seen.has(key)) {
      seen.add(key);
      combined.push({ address: rec.address, family: rec.family });
    }
  };

  const source =
    resolvedAddresses && resolvedAddresses.length > 0
      ? resolvedAddresses
      : [{ address: pinnedAddress, family: pinnedFamily }];

  // Prefer IPv4 before IPv6 while preserving all pre-validated alternates.
  for (const rec of source) {
    if (rec.family === 4) {
      pushUnique(rec);
    }
  }
  if (pinnedFamily === 4) {
    pushUnique({ address: pinnedAddress, family: pinnedFamily });
  }
  for (const rec of source) {
    if (rec.family === 6) {
      pushUnique(rec);
    }
  }
  if (pinnedFamily === 6) {
    pushUnique({ address: pinnedAddress, family: pinnedFamily });
  }

  const primary = combined[0] ?? {
    address: pinnedAddress,
    family: pinnedFamily,
  };

  return (
    _hostname: string,
    options: number | dns.LookupOptions | PinnedLookupCallback,
    callback?: PinnedLookupCallback,
  ): void => {
    let cb: PinnedLookupCallback;
    let wantAll = false;
    let requestedFamily: number | undefined;

    if (typeof options === 'function') {
      cb = options;
    } else {
      if (typeof callback !== 'function') {
        throw new TypeError('lookup callback must be a function');
      }
      cb = callback;
      if (typeof options === 'number') {
        requestedFamily = options;
      } else if (typeof options === 'object' && options !== null) {
        if (options.all === true) {
          wantAll = true;
        }
        if (typeof options.family === 'number') {
          requestedFamily = options.family;
        }
      }
    }

    const matching =
      requestedFamily === 4 || requestedFamily === 6
        ? combined.filter((r) => r.family === requestedFamily)
        : combined;
    const effective = matching.length > 0 ? matching : [primary];

    queueMicrotask(() => {
      if (wantAll) {
        cb(
          null,
          effective.map((r) => ({ address: r.address, family: r.family })),
        );
      } else {
        cb(null, effective[0]!.address, effective[0]!.family);
      }
    });
  };
}

function normalizeResponseHeaders(
  rawHeaders: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) {
      continue;
    }
    normalized[key.toLowerCase()] = Array.isArray(value)
      ? value.join(', ')
      : value;
  }
  return normalized;
}

function sanitizeOutboundHeaders(
  inputHeaders: Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (inputHeaders) {
    for (const [key, value] of Object.entries(inputHeaders)) {
      if (key.toLowerCase() === 'accept-encoding') {
        continue;
      }
      out[key] = value;
    }
  }
  // Neutralize gzip/brotli decompression bombs deterministically.
  out['Accept-Encoding'] = 'identity';
  return out;
}

/**
 * Built-in `node:https` transport with pinned DNS lookup, TLS SNI
 * (`servername`), `Accept-Encoding: identity`, timeout abort, and immediate
 * socket destruction on cumulative byte-cap overflow.
 */
export function executeNodeHttpsTransport(
  req: SafeTransportRequest,
): Promise<SafeTransportResponse> {
  return new Promise<SafeTransportResponse>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    let timedOut = false;

    const onExternalAbort = (): void => {
      controller.abort(req.signal?.reason ?? new Error('Request aborted.'));
    };

    if (req.signal) {
      if (req.signal.aborted) {
        reject(
          req.signal.reason instanceof Error
            ? req.signal.reason
            : new Error('Request aborted.'),
        );
        return;
      }
      req.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort(
        new UpstreamError('External request timed out.', {
          reason: 'TIMEOUT',
          timeoutMs: req.timeoutMs,
        }),
      );
    }, req.timeoutMs);
    timeoutHandle.unref?.();

    const cleanup = (): void => {
      clearTimeout(timeoutHandle);
      if (req.signal) {
        req.signal.removeEventListener('abort', onExternalAbort);
      }
    };

    const outboundHeaders = sanitizeOutboundHeaders(req.headers);
    const port = req.url.port ? Number(req.url.port) : 443;

    let httpReq: ReturnType<typeof https.request> | null = null;
    try {
      httpReq = https.request(
        {
          protocol: 'https:',
          hostname: req.url.hostname,
          port,
          path: `${req.url.pathname}${req.url.search}`,
          method: req.method,
          headers: outboundHeaders,
          servername: req.servername,
          agent: false,
          lookup: createPinnedLookup(
            req.pinnedAddress,
            req.pinnedFamily,
            req.resolvedAddresses,
          ) as unknown as net.LookupFunction,
          rejectUnauthorized: true,
          ...(req.ca !== undefined ? { ca: req.ca } : {}),
          signal: controller.signal,
        },
        (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          settled = true;

          const status = res.statusCode ?? 0;
          const headers = normalizeResponseHeaders(res.headers);
          let bytesReceived = 0;
          let streamClosed = false;
          let onAbortDuringBody: (() => void) | null = null;
          let onResClose: (() => void) | null = null;

          const detachBodyListeners = (): void => {
            if (onAbortDuringBody) {
              controller.signal.removeEventListener('abort', onAbortDuringBody);
              onAbortDuringBody = null;
            }
            if (onResClose) {
              res.off('close', onResClose);
              onResClose = null;
            }
          };

          const body = new ReadableStream<Uint8Array>({
            start(streamController) {
              const failStream = (err: Error): void => {
                if (streamClosed) {
                  return;
                }
                streamClosed = true;
                detachBodyListeners();
                cleanup();
                res.destroy();
                httpReq?.destroy();
                streamController.error(err);
              };

              onAbortDuringBody = (): void => {
                const reason = timedOut
                  ? new UpstreamError('External request timed out.', {
                      reason: 'TIMEOUT',
                      timeoutMs: req.timeoutMs,
                    })
                  : controller.signal.reason instanceof Error
                    ? controller.signal.reason
                    : new Error('Request aborted.');
                failStream(reason);
              };

              onResClose = (): void => {
                if (!streamClosed && !res.complete) {
                  failStream(
                    new UpstreamError(
                      'External HTTPS stream closed prematurely.',
                      { reason: 'PREMATURE_CLOSE' },
                    ),
                  );
                }
              };

              controller.signal.addEventListener('abort', onAbortDuringBody, {
                once: true,
              });
              res.on('close', onResClose);

              res.on('data', (chunk: Buffer | Uint8Array) => {
                if (streamClosed) {
                  return;
                }
                const view =
                  chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
                bytesReceived += view.byteLength;
                if (bytesReceived > req.maxBytes) {
                  failStream(
                    new UpstreamError(
                      'External response exceeded maximum allowed byte limit.',
                      {
                        reason: 'MAX_BYTES_EXCEEDED',
                        maxBytes: req.maxBytes,
                      },
                    ),
                  );
                  return;
                }
                streamController.enqueue(new Uint8Array(view));
              });

              res.on('end', () => {
                if (streamClosed) {
                  return;
                }
                streamClosed = true;
                detachBodyListeners();
                cleanup();
                streamController.close();
              });

              res.on('error', (err) => {
                if (timedOut) {
                  failStream(
                    new UpstreamError('External request timed out.', {
                      reason: 'TIMEOUT',
                      timeoutMs: req.timeoutMs,
                    }),
                  );
                  return;
                }
                if (req.signal?.aborted) {
                  failStream(
                    req.signal.reason instanceof Error
                      ? req.signal.reason
                      : new Error('Request aborted.'),
                  );
                  return;
                }
                failStream(
                  err instanceof UpstreamError
                    ? err
                    : new UpstreamError('External HTTPS stream failed.', {
                        reason: err.message,
                      }),
                );
              });
            },
            cancel() {
              streamClosed = true;
              detachBodyListeners();
              cleanup();
              res.destroy();
              httpReq?.destroy();
            },
          });

          resolve({ status, headers, body });
        },
      );

      httpReq.on('error', (err) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (timedOut) {
          reject(
            new UpstreamError('External request timed out.', {
              reason: 'TIMEOUT',
              timeoutMs: req.timeoutMs,
            }),
          );
          return;
        }
        if (req.signal?.aborted) {
          reject(
            req.signal.reason instanceof Error
              ? req.signal.reason
              : new Error('Request aborted.'),
          );
          return;
        }
        reject(
          new UpstreamError('External HTTPS request failed.', {
            reason: err.message,
          }),
        );
      });

      if (req.body !== undefined) {
        httpReq.write(req.body);
      }
      httpReq.end();
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        httpReq?.destroy();
        reject(
          new UpstreamError('External HTTPS request failed.', {
            reason:
              err instanceof Error
                ? err.message
                : 'Request initialization failed.',
          }),
        );
      }
    }
  });
}

// ============================================================================
// Byte-Capped Stream Wrapper & Public safeFetch
// ============================================================================

function wrapWithByteCap(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let bytesReceived = 0;

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      bytesReceived += value.byteLength;
      if (bytesReceived > maxBytes) {
        const err = new UpstreamError(
          'External response exceeded maximum allowed byte limit.',
          {
            reason: 'MAX_BYTES_EXCEEDED',
            maxBytes,
          },
        );
        await reader.cancel(err).catch(() => {});
        controller.error(err);
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
    },
  });
}

function buildSafeFetchResponse(
  status: number,
  headers: Record<string, string>,
  finalUrl: string,
  cappedStream: ReadableStream<Uint8Array>,
): SafeFetchResponse {
  const readAllBytes = async (): Promise<Uint8Array> => {
    const reader = cappedStream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  };

  return {
    status,
    headers,
    url: finalUrl,
    body: cappedStream,
    arrayBuffer: readAllBytes,
    async text(): Promise<string> {
      const bytes = await readAllBytes();
      return new TextDecoder('utf-8').decode(bytes);
    },
    async cancel(): Promise<void> {
      await cappedStream.cancel().catch(() => {});
    },
  };
}

function stripAuthHeadersForCrossOrigin(
  headers: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      lower === 'authorization' ||
      lower === 'cookie' ||
      lower.startsWith('x-byok-')
    ) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResponse> {
  const method = (options.method ?? 'GET').toUpperCase();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const redirectMode = options.redirect ?? 'manual';
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const transport = options.transport ?? executeNodeHttpsTransport;

  let currentUrl = rawUrl;
  let currentMethod = method;
  let currentBody = options.body;
  let currentHeaders = sanitizeOutboundHeaders(options.headers);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Request aborted.');
    }

    const validated = await validateExternalUrl(currentUrl, {
      disallowQueryOrHash: options.disallowQueryOrHash,
      dnsLookup: options.dnsLookup,
    });

    const rawResponse = await transport({
      url: validated.url,
      method: currentMethod,
      headers: currentHeaders,
      body: currentBody,
      pinnedAddress: validated.pinnedAddress,
      pinnedFamily: validated.pinnedFamily,
      resolvedAddresses: validated.resolvedAddresses,
      servername: validated.hostname,
      timeoutMs,
      maxBytes,
      signal: options.signal,
    });

    const normalizedHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawResponse.headers)) {
      normalizedHeaders[key.toLowerCase()] = value;
    }

    if (REDIRECT_STATUS_CODES.has(rawResponse.status)) {
      await rawResponse.body.cancel().catch(() => {});

      if (redirectMode === 'error') {
        throw new UnprocessableEntityError(
          'SSRF_BLOCKED',
          'Redirects are forbidden for this request.',
        );
      }

      if (hop >= maxRedirects) {
        throw new UnprocessableEntityError(
          'SSRF_BLOCKED',
          'Maximum redirect hop limit exceeded.',
        );
      }

      const location = normalizedHeaders['location'];
      if (!location || location.trim().length === 0) {
        throw new UnprocessableEntityError(
          'SSRF_BLOCKED',
          'Redirect response missing Location header.',
        );
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(location, validated.url);
      } catch {
        throw new UnprocessableEntityError(
          'SSRF_BLOCKED',
          'Redirect Location URL is malformed.',
        );
      }

      if (nextUrl.origin !== validated.url.origin) {
        currentHeaders = sanitizeOutboundHeaders(
          stripAuthHeadersForCrossOrigin(currentHeaders),
        );
      }

      if (
        rawResponse.status === 303 ||
        ((rawResponse.status === 301 || rawResponse.status === 302) &&
          currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
      }

      currentUrl = nextUrl.toString();
      continue;
    }

    const cappedStream = wrapWithByteCap(rawResponse.body, maxBytes);
    return buildSafeFetchResponse(
      rawResponse.status,
      normalizedHeaders,
      validated.url.toString(),
      cappedStream,
    );
  }

  throw new UnprocessableEntityError(
    'SSRF_BLOCKED',
    'Maximum redirect hop limit exceeded.',
  );
}
