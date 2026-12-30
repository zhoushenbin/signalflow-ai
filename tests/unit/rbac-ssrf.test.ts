import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeClock } from '@/core/shared/clock';
import { ROLES, type Role } from '@/core/shared/domain-types';
import {
  ForbiddenError,
  UnprocessableEntityError,
  UpstreamError,
  ValidationError,
} from '@/core/shared/errors';
import {
  createPinnedLookup,
  executeNodeHttpsTransport,
  safeFetch,
  validateExternalUrl,
  type DnsLookupFn,
  type SafeTransport,
} from '@/core/shared/ssrf';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import { DEFAULT_TENANT_ID } from '@/core/storage/seed-data';
import {
  RBAC_MATRIX,
  assertPermission,
  getPermissionsForRole,
  hasPermission,
} from '@/core/tenant/rbac';
import { TenantService } from '@/core/tenant/service';
import { PERMISSION_ACTIONS, type PermissionAction } from '@/core/tenant/types';

function createStreamFromChunks(chunks: Array<string | Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === 'string' ? encoder.encode(chunk) : chunk,
        );
      }
      controller.close();
    },
  });
}

describe('TC-UNIT-18: Exhaustive Owner / Analyst / Viewer RBAC Matrix & Workspace Settings Guardrails', () => {
  const VIEWER_ALLOWED = new Set<PermissionAction>([
    'session:read',
    'session:switch',
    'session:reset:memory',
    'overview:read',
    'monitors:read',
    'jobs:read',
    'competitors:read',
    'signals:read',
    'leads:read',
    'leads:export',
    'workspace:credits:read',
    'workspace:ledger:read',
  ]);

  const OWNER_ONLY = new Set<PermissionAction>([
    'session:reset:postgres',
    'workspace:settings:update',
    'workspace:http_feed:toggle',
  ]);

  it('evaluates every (Role, Action) pair accurately across Owner, Analyst, and Viewer', () => {
    expect(RBAC_MATRIX).toHaveLength(PERMISSION_ACTIONS.length);

    for (const action of PERMISSION_ACTIONS) {
      for (const role of ROLES) {
        let expected: boolean;
        if (role === 'Owner') {
          expected = true;
        } else if (role === 'Analyst') {
          expected = !OWNER_ONLY.has(action);
        } else {
          expected = VIEWER_ALLOWED.has(action);
        }

        expect(hasPermission(role, action)).toBe(expected);

        if (expected) {
          expect(() => assertPermission(role, action)).not.toThrow();
        } else {
          try {
            assertPermission(role, action);
            expect.unreachable(`Expected ForbiddenError for ${role} on ${action}`);
          } catch (error) {
            expect(error).toBeInstanceOf(ForbiddenError);
            const forbidden = error as ForbiddenError;
            expect(forbidden.statusCode).toBe(403);
            expect(forbidden.code).toBe('FORBIDDEN');
            expect(forbidden.details?.currentRole).toBe(role);
            expect(forbidden.details?.requiredRole).toBeDefined();
          }
        }
      }
    }

    expect(getPermissionsForRole('Owner')).toHaveLength(PERMISSION_ACTIONS.length);
    expect(getPermissionsForRole('Analyst')).toHaveLength(
      PERMISSION_ACTIONS.length - OWNER_ONLY.size,
    );
    expect(getPermissionsForRole('Viewer')).toHaveLength(VIEWER_ALLOWED.size);
  });

  it('enforces Owner-only settings mutations and two-way partial cap validation in TenantService', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const adapter = new MemoryStorageAdapter({ clock });
    const tenantService = new TenantService(adapter, clock);

    // Analyst & Viewer denied 403 on updateSettings (including allowHttpFeed)
    for (const deniedRole of ['Analyst', 'Viewer'] as Role[]) {
      await expect(
        tenantService.updateSettings(DEFAULT_TENANT_ID, deniedRole, {
          perRunCreditCap: 30,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });

      await expect(
        tenantService.updateSettings(DEFAULT_TENANT_ID, deniedRole, {
          allowHttpFeed: true,
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    }

    // Two-way partial cap validation against existing (perRun=25, monthly=500)
    await expect(
      tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
        perRunCreditCap: 501,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
        monthlyCreditCap: 10,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Invalid numeric bounds (0, negative, float, out-of-range threshold)
    await expect(
      tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
        perRunCreditCap: 0,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
        rateLimitPerMinute: 2.5,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
        lowBalanceThresholdPct: 95,
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Valid Owner update persists & writes crm_audit_logs
    const updated = await tenantService.updateSettings(DEFAULT_TENANT_ID, 'Owner', {
      perRunCreditCap: 30,
      monthlyCreditCap: 600,
      allowHttpFeed: true,
    });
    expect(updated.perRunCreditCap).toBe(30);
    expect(updated.monthlyCreditCap).toBe(600);
    expect(updated.allowHttpFeed).toBe(true);

    const audits = await adapter.listAuditLogs(DEFAULT_TENANT_ID, {
      entityType: 'tenant_settings',
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.action).toBe('settings_updated');
    expect(audits[0]?.actorRole).toBe('Owner');
  });
});

describe('TC-UNIT-07: SSRF URL Validator, DNS CIDR Matrix, Redirects, Byte Caps & Real Loopback TLS Pinning', () => {
  const publicDns: DnsLookupFn = async () => [
    { address: '93.184.216.34', family: 4 },
  ];

  it('rejects all forbidden schemes, ports, embedded credentials, single-label/trailing-dot hosts, IP literals, and BYOK query/hash', async () => {
    const blockedUrls = [
      'http://example.com/feed.xml',
      'file:///etc/passwd',
      'ftp://example.com/feed.xml',
      'javascript:alert(1)',
      'https://example.com:5432/feed',
      'https://example.com:8080/',
      'https://user:pass@example.com/feed',
      'https://localhost/',
      'https://localhost./',
      'https://postgres/',
      'https://postgres./',
      'https://web/',
      'https://worker/',
      'https://127.0.0.1/',
      'https://2130706433/',
      'https://0177.0.0.1/',
      'https://0x7f000001/',
      'https://10.0.0.1/',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/',
      'https://[::ffff:127.0.0.1]/',
      'https://[::ffff:169.254.169.254]/',
    ];

    for (const candidate of blockedUrls) {
      await expect(
        validateExternalUrl(candidate, { dnsLookup: publicDns }),
        `Expected ${candidate} to be blocked`,
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof UnprocessableEntityError &&
          err.code === 'SSRF_BLOCKED' &&
          err.statusCode === 422,
      );
    }

    // disallowQueryOrHash (mandatory for BYOK baseUrl)
    await expect(
      validateExternalUrl('https://api.example.com/v1?redirect=evil', {
        disallowQueryOrHash: true,
        dnsLookup: publicDns,
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });

    await expect(
      validateExternalUrl('https://api.example.com/v1#frag', {
        disallowQueryOrHash: true,
        dnsLookup: publicDns,
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });

    // Valid public multi-label HTTPS URL succeeds (including port 443)
    const valid = await validateExternalUrl(
      'https://feed.external.example:443/rss.xml',
      { dnsLookup: publicDns },
    );
    expect(valid.hostname).toBe('feed.external.example');
    expect(valid.pinnedAddress).toBe('93.184.216.34');
    expect(valid.pinnedFamily).toBe(4);
  });

  it('enforces full IPv4 & IPv6 CIDR blocklists (including NAT64) and multi-record DNS rejection via injected dns.lookup', async () => {
    const blockedIpv4s = [
      '0.0.0.0',
      '10.1.2.3',
      '100.100.100.200',
      '127.0.0.2',
      '169.254.169.254',
      '172.16.0.1',
      '192.0.0.1',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
      '240.0.0.1',
    ];

    for (const ip of blockedIpv4s) {
      await expect(
        validateExternalUrl('https://feed.external.example/rss.xml', {
          dnsLookup: async () => [{ address: ip, family: 4 }],
        }),
        `Expected DNS IPv4 ${ip} to be blocked`,
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });
    }

    const blockedIpv6s = [
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:0:10.0.0.1',
      '64:ff9b::a9fe:a9fe',
      '64:ff9b:1::a00:1',
      '100::1',
      '2001::1',
      '2001:db8::1',
      '2002:7f00:0001::',
      'fc00::1',
      'fd00:ec2::254',
      'fe80::1',
      'fec0::1',
      'ff02::1',
    ];

    for (const ip of blockedIpv6s) {
      await expect(
        validateExternalUrl('https://feed.external.example/rss.xml', {
          dnsLookup: async () => [{ address: ip, family: 6 }],
        }),
        `Expected DNS IPv6 ${ip} to be blocked`,
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });
    }

    // Multi-record DNS response where ANY record is blocked -> 422 SSRF_BLOCKED
    await expect(
      validateExternalUrl('https://feed.external.example/rss.xml', {
        dnsLookup: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '64:ff9b::a9fe:a9fe', family: 6 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });

    // DNS errors (ENOTFOUND, EAI_AGAIN) map deterministically to 422 SSRF_BLOCKED
    for (const errCode of ['ENOTFOUND', 'EAI_AGAIN']) {
      await expect(
        validateExternalUrl('https://missing.external.example/rss.xml', {
          dnsLookup: async () => {
            const err = new Error(`getaddrinfo ${errCode}`) as NodeJS.ErrnoException;
            err.code = errCode;
            throw err;
          },
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof UnprocessableEntityError &&
          err.code === 'SSRF_BLOCKED' &&
          err.statusCode === 422 &&
          err.message.includes('Unable to resolve external hostname'),
      );
    }
  });

  it('validates every redirect hop, enforces 3-hop max, redirect=error (BYOK), Accept-Encoding: identity, and streaming byte cap', async () => {
    // 1. Redirect to private IP, HTTP downgrade, and non-443 port -> 422 SSRF_BLOCKED
    for (const badTarget of [
      'https://169.254.169.254/latest/meta-data/',
      'http://feed.external.example/downgraded',
      'https://feed.external.example:8443/alt-port',
    ]) {
      const transport: SafeTransport = async () => ({
        status: 302,
        headers: { location: badTarget },
        body: createStreamFromChunks([]),
      });

      await expect(
        safeFetch('https://feed.external.example/start', {
          dnsLookup: publicDns,
          transport,
          redirect: 'manual',
        }),
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });
    }

    // 2. 4-hop public redirect chain (> 3 hops) -> 422 SSRF_BLOCKED
    let hopCalls = 0;
    const fourHopTransport: SafeTransport = async (req) => {
      hopCalls += 1;
      expect(req.headers['Accept-Encoding']).toBe('identity');
      return {
        status: 301,
        headers: { location: `https://hop${hopCalls}.external.example/next` },
        body: createStreamFromChunks([]),
      };
    };
    await expect(
      safeFetch('https://start.external.example/feed', {
        dnsLookup: publicDns,
        transport: fourHopTransport,
        redirect: 'manual',
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });
    expect(hopCalls).toBe(4); // initial + 3 hops, 4th redirect rejected

    // 3. redirect: 'error' (BYOK) rejects any redirect immediately
    let byokCalls = 0;
    const byokRedirectTransport: SafeTransport = async () => {
      byokCalls += 1;
      return {
        status: 302,
        headers: { location: 'https://other.external.example/v1/chat' },
        body: createStreamFromChunks([]),
      };
    };
    await expect(
      safeFetch('https://api.external.example/v1/chat/completions', {
        dnsLookup: publicDns,
        transport: byokRedirectTransport,
        redirect: 'error',
        disallowQueryOrHash: true,
      }),
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED', statusCode: 422 });
    expect(byokCalls).toBe(1);

    // 4. Streaming response exceeding cumulative maxBytes aborts and throws
    const oversizeTransport: SafeTransport = async () => ({
      status: 200,
      headers: { 'content-type': 'text/plain' },
      body: createStreamFromChunks([
        new Uint8Array(600),
        new Uint8Array(600),
      ]),
    });
    const res = await safeFetch('https://feed.external.example/large', {
      dnsLookup: publicDns,
      transport: oversizeTransport,
      maxBytes: 1_000,
    });
    await expect(res.text()).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof UpstreamError && err.code === 'UPSTREAM_ERROR',
    );
  });

  describe('Real node:https Loopback TLS Transport & createPinnedLookup (Ephemeral Runtime Cert)', () => {
    let tmpDir: string;
    let certPem: string;
    let server: https.Server;
    let serverPort: number;
    let observedServerName: string | undefined;
    let observedAcceptEncoding: string | undefined;
    let tlsConnectionCount = 0;

    beforeAll(async () => {
      // Generate ephemeral self-signed certificate at runtime in os.tmpdir();
      // never commit static private keys in the repository.
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signalflow-tls-'));
      const keyPath = path.join(tmpDir, 'ephemeral.key');
      const certPath = path.join(tmpDir, 'ephemeral.crt');

      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          certPath,
          '-days',
          '1',
          '-subj',
          '/CN=loopback.external.example',
          '-addext',
          'subjectAltName=DNS:loopback.external.example',
        ],
        { stdio: 'ignore' },
      );

      const keyPem = fs.readFileSync(keyPath, 'utf8');
      certPem = fs.readFileSync(certPath, 'utf8');

      server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
        const tlsSocket = req.socket as { servername?: string };
        observedServerName = tlsSocket.servername;
        observedAcceptEncoding = req.headers['accept-encoding'];

        if (req.url === '/ok') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }

        if (req.url === '/slow') {
          setTimeout(() => {
            if (!res.destroyed) {
              res.writeHead(200, { 'Content-Type': 'text/plain' });
              res.end('too late');
            }
          }, 500);
          return;
        }

        if (req.url === '/oversize') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          const chunk = Buffer.alloc(1024, 0x41);
          for (let i = 0; i < 10; i += 1) {
            if (res.destroyed) break;
            res.write(chunk);
          }
          res.end();
          return;
        }

        if (req.url === '/abrupt-close') {
          res.writeHead(200, {
            'Content-Type': 'text/plain',
            'Content-Length': '10000',
          });
          res.write('partial-body-chunk');
          setTimeout(() => {
            req.socket.destroy();
          }, 20);
          return;
        }

        res.writeHead(404);
        res.end();
      });

      server.on('secureConnection', () => {
        tlsConnectionCount += 1;
      });

      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      serverPort = (server.address() as AddressInfo).port;
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('supports both { all: false } / omitted options AND { all: true } in createPinnedLookup', async () => {
      const lookup = createPinnedLookup('93.184.216.34', 4);

      const singleOmitted = await new Promise<{ address: string; family?: number }>(
        (resolve, reject) => {
          lookup('example.com', (err, address, family) => {
            if (err) reject(err);
            else resolve({ address: address as string, family });
          });
        },
      );
      expect(singleOmitted).toEqual({ address: '93.184.216.34', family: 4 });

      const singleExplicitFalse = await new Promise<{
        address: string;
        family?: number;
      }>((resolve, reject) => {
        lookup('example.com', { all: false }, (err, address, family) => {
          if (err) reject(err);
          else resolve({ address: address as string, family });
        });
      });
      expect(singleExplicitFalse).toEqual({
        address: '93.184.216.34',
        family: 4,
      });

      const allTrue = await new Promise<Array<{ address: string; family: number }>>(
        (resolve, reject) => {
          lookup('example.com', { all: true }, (err, addresses) => {
            if (err) reject(err);
            else
              resolve(addresses as Array<{ address: string; family: number }>);
          });
        },
      );
      expect(allTrue).toEqual([{ address: '93.184.216.34', family: 4 }]);

      // FIX-14: Dual-stack pre-validated resolvedAddresses returns all validated
      // addresses under { all: true } with IPv4 preferred ahead of IPv6.
      const dualLookup = createPinnedLookup('2606:2800:220:1:248:1893:25c8:1946', 6, [
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
        { address: '93.184.216.34', family: 4 },
        { address: '93.184.216.34', family: 4 }, // duplicate deduplicated
      ]);
      const dualAll = await new Promise<Array<{ address: string; family: number }>>(
        (resolve, reject) => {
          dualLookup('example.com', { all: true }, (err, addresses) => {
            if (err) reject(err);
            else
              resolve(addresses as Array<{ address: string; family: number }>);
          });
        },
      );
      expect(dualAll).toEqual([
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      ]);
    });

    it('verifies SNI servername, Accept-Encoding: identity, timeout abort, and byte-cap socket destruction over real node:https', async () => {
      // 1. Successful TLS handshake with pinned IP 127.0.0.1 + SNI loopback.external.example
      const okRes = await executeNodeHttpsTransport({
        url: new URL(`https://loopback.external.example:${serverPort}/ok`),
        method: 'GET',
        headers: { 'Accept-Encoding': 'gzip, deflate' }, // must be overridden to identity
        pinnedAddress: '127.0.0.1',
        pinnedFamily: 4,
        servername: 'loopback.external.example',
        timeoutMs: 3_000,
        maxBytes: 65_536,
        ca: certPem,
      });
      expect(okRes.status).toBe(200);
      expect(observedServerName).toBe('loopback.external.example');
      expect(observedAcceptEncoding).toBe('identity');

      const chunks: Uint8Array[] = [];
      const reader = okRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      const text = new TextDecoder().decode(Buffer.concat(chunks));
      expect(JSON.parse(text)).toEqual({ ok: true });

      // 2. Timeout abort
      await expect(
        executeNodeHttpsTransport({
          url: new URL(`https://loopback.external.example:${serverPort}/slow`),
          method: 'GET',
          headers: {},
          pinnedAddress: '127.0.0.1',
          pinnedFamily: 4,
          servername: 'loopback.external.example',
          timeoutMs: 80,
          maxBytes: 65_536,
          ca: certPem,
        }),
      ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });

      // 3. Streaming byte-cap socket destruction
      const oversizeRes = await executeNodeHttpsTransport({
        url: new URL(`https://loopback.external.example:${serverPort}/oversize`),
        method: 'GET',
        headers: {},
        pinnedAddress: '127.0.0.1',
        pinnedFamily: 4,
        servername: 'loopback.external.example',
        timeoutMs: 3_000,
        maxBytes: 2_048,
        ca: certPem,
      });

      const oversizeReader = oversizeRes.body.getReader();
      await expect(async () => {
        while (true) {
          const { done } = await oversizeReader.read();
          if (done) break;
        }
      }).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });

      // 4. Regression (agent: false): consecutive requests never reuse https.globalAgent keep-alive sockets
      const beforeConns = tlsConnectionCount;
      for (let i = 0; i < 2; i += 1) {
        const res = await executeNodeHttpsTransport({
          url: new URL(`https://loopback.external.example:${serverPort}/ok`),
          method: 'GET',
          headers: {},
          pinnedAddress: '127.0.0.1',
          pinnedFamily: 4,
          servername: 'loopback.external.example',
          timeoutMs: 3_000,
          maxBytes: 65_536,
          ca: certPem,
        });
        expect(res.status).toBe(200);
        const r = res.body.getReader();
        while (true) {
          const { done } = await r.read();
          if (done) break;
        }
      }
      expect(tlsConnectionCount - beforeConns).toBe(2);
      const pooledKeys = Object.keys(https.globalAgent.freeSockets).filter((k) =>
        k.includes('loopback.external.example'),
      );
      expect(pooledKeys).toHaveLength(0);

      // 5. FIX-14: Synchronous throw inside https.request (invalid header char)
      // rejects cleanly with 502 UPSTREAM_ERROR and detaches abort listener.
      const syncAc = new AbortController();
      await expect(
        executeNodeHttpsTransport({
          url: new URL(`https://loopback.external.example:${serverPort}/ok`),
          method: 'GET',
          headers: { Authorization: 'Bearer bad\r\nInjected: 1' },
          pinnedAddress: '127.0.0.1',
          pinnedFamily: 4,
          servername: 'loopback.external.example',
          timeoutMs: 3_000,
          maxBytes: 65_536,
          signal: syncAc.signal,
          ca: certPem,
        }),
      ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });

      // 6. FIX-15: Premature mid-body TLS socket destruction fails fast (< 500ms
      // vs 3_000ms timeout) with 502 UPSTREAM_ERROR.
      const abruptStart = Date.now();
      const abruptRes = await executeNodeHttpsTransport({
        url: new URL(
          `https://loopback.external.example:${serverPort}/abrupt-close`,
        ),
        method: 'GET',
        headers: {},
        pinnedAddress: '127.0.0.1',
        pinnedFamily: 4,
        servername: 'loopback.external.example',
        timeoutMs: 3_000,
        maxBytes: 65_536,
        ca: certPem,
      });

      const abruptReader = abruptRes.body.getReader();
      await expect(async () => {
        while (true) {
          const { done } = await abruptReader.read();
          if (done) break;
        }
      }).rejects.toMatchObject({ code: 'UPSTREAM_ERROR', statusCode: 502 });
      expect(Date.now() - abruptStart).toBeLessThan(500);
    });
  });
});
