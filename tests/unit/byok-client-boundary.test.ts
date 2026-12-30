import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SessionBootstrapError } from '@/components/shell/app-shell';
import { consumeSseStream, parseSseChunk } from '@/lib/client/api-client';
import {
  formatBuyingStageLabel,
  formatJobStatusLabel,
  formatPriorityLabel,
  formatSourceLabel,
  isSafeHttpUrl,
  safeExternalHref,
} from '@/lib/client/formatters';
import {
  createSessionRequestGuard,
  isAbortError,
} from '@/lib/client/session-context';

describe('TC-UNIT-15: BYOK client memory boundary, SSE parser & formatters', () => {
  it('ensures byok-context.tsx contains zero Web Storage or cookie persistence calls', () => {
    const filePath = join(process.cwd(), 'src/lib/client/byok-context.tsx');
    const source = readFileSync(filePath, 'utf8');

    const forbiddenApis = [
      'localStorage',
      'sessionStorage',
      'document.cookie',
      'indexedDB',
      'window.name',
    ];

    for (const token of forbiddenApis) {
      expect(source, `Found forbidden persistence token: ${token}`).not.toContain(
        token,
      );
    }

    // Confirm credentials are kept strictly in React state.
    expect(source).toContain('useState');
  });

  it('parses fragmented multi-chunk SSE streams cleanly (meta/delta/result/error/done)', async () => {
    const rawStream = [
      'event: meta\ndata: {"mode":"zero_key","cost":2}\n\n',
      'event: delta\ndata: {"text":"Analyzing "}\n\n',
      'event: delta\ndata: {"text":"intent signals..."}\n\n',
      'event: result\ndata: {"intentScore":91,"priority":"urgent"}\n\n',
      'event: error\ndata: {"code":"UPSTREAM_ERROR","refunded":true}\n\n',
      'event: done\ndata: {"ok":true}\n\n',
    ].join('');

    // Deliberately split across arbitrary mid-token boundaries.
    const fragments = [
      rawStream.slice(0, 14),
      rawStream.slice(14, 52),
      rawStream.slice(52, 87),
      rawStream.slice(87, 150),
      rawStream.slice(150, 220),
      rawStream.slice(220),
    ];

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of fragments) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    });

    const response = new Response(stream, {
      headers: { 'Content-Type': 'text/event-stream' },
    });

    const events: Array<{ event: string; payload: unknown }> = [];
    await consumeSseStream(response, {
      onFrame: () => {},
      onJsonEvent: (event, payload) => {
        events.push({ event, payload });
      },
    });

    expect(events.map((e) => e.event)).toEqual([
      'meta',
      'delta',
      'delta',
      'result',
      'error',
      'done',
    ]);
    expect(events[0]?.payload).toEqual({ mode: 'zero_key', cost: 2 });
    expect(events[3]?.payload).toEqual({ intentScore: 91, priority: 'urgent' });
    expect(events[4]?.payload).toEqual({ code: 'UPSTREAM_ERROR', refunded: true });
    expect(events[5]?.payload).toEqual({ ok: true });
  });

  it('preserves incomplete trailing frame in parseSseChunk with CRLF normalization', () => {
    const first = parseSseChunk('', 'event: delta\r\ndata: {"text":"hi');
    expect(first.frames).toEqual([]);
    expect(first.remainder).toBe('event: delta\ndata: {"text":"hi');

    const second = parseSseChunk(first.remainder, '"}\r\n\r\n: keepalive\r\n\r\n');
    expect(second.frames).toEqual([{ event: 'delta', data: '{"text":"hi"}' }]);
    expect(second.remainder).toBe('');
  });

  it('formats lowercase wire enums cleanly for display', () => {
    expect(formatBuyingStageLabel('awareness')).toBe('Awareness');
    expect(formatBuyingStageLabel('consideration')).toBe('Consideration');
    expect(formatBuyingStageLabel('evaluation')).toBe('Evaluation');
    expect(formatBuyingStageLabel('decision')).toBe('Decision');

    expect(formatPriorityLabel('low')).toBe('Low');
    expect(formatPriorityLabel('medium')).toBe('Medium');
    expect(formatPriorityLabel('high')).toBe('High');
    expect(formatPriorityLabel('urgent')).toBe('Urgent');

    expect(formatSourceLabel('github_issues')).toBe('GitHub Issues');
    expect(formatSourceLabel('hacker_news')).toBe('Hacker News');
    expect(formatSourceLabel('product_hunt')).toBe('Product Hunt');
    expect(formatSourceLabel('web_community')).toBe('Web Community');
    expect(formatSourceLabel('http_feed')).toBe('HTTP Feed');
    expect(formatSourceLabel('reddit')).toBe('Reddit');

    expect(formatJobStatusLabel('dead_letter')).toBe('Dead Letter');
    expect(formatJobStatusLabel('queued')).toBe('Queued');
    expect(formatJobStatusLabel('running')).toBe('Running');
    expect(formatJobStatusLabel('completed')).toBe('Completed');
    expect(formatJobStatusLabel('failed')).toBe('Failed');
    expect(formatJobStatusLabel('canceled')).toBe('Canceled');
  });

  it('enforces strict https/http external URL allowlist', () => {
    expect(isSafeHttpUrl('https://github.com/org/repo/issues/42')).toBe(true);
    expect(isSafeHttpUrl('http://news.ycombinator.com/item?id=123')).toBe(true);
    expect(safeExternalHref('  https://example.com/thread  ')).toBe(
      'https://example.com/thread',
    );

    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('JaVaScRiPt:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeHttpUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeHttpUrl('/relative/path')).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
    expect(safeExternalHref('javascript:void(0)')).toBeNull();
  });
});

describe('FIX-10 & FIX-11: Session request guard & bootstrap error UI', () => {
  it('prevents delayed refresh from overwriting newer mutation state and aborts stale refreshes', () => {
    const guard = createSessionRequestGuard();
    const state = { tenant: 'tenant_cloudpulse', role: 'Owner' };

    // Delayed GET /api/session starts first.
    const refresh1 = guard.beginRefresh();
    expect(refresh1.signal.aborted).toBe(false);

    // User switches tenant/role via PATCH /api/session before refresh1 resolves.
    const patch1 = guard.beginMutation();
    expect(refresh1.signal.aborted).toBe(true);
    expect(guard.isCurrent(refresh1.seq)).toBe(false);
    expect(guard.isCurrent(patch1.seq)).toBe(true);

    // PATCH settles first and applies newer state.
    if (guard.isCurrent(patch1.seq)) {
      state.tenant = 'tenant_metricforge';
      state.role = 'Analyst';
    }

    // Delayed GET resolves afterward and must be ignored.
    if (!refresh1.signal.aborted && guard.isCurrent(refresh1.seq)) {
      state.tenant = 'tenant_cloudpulse';
      state.role = 'Owner';
    }

    expect(state).toEqual({ tenant: 'tenant_metricforge', role: 'Analyst' });

    // Starting a new refresh aborts any prior pending refresh.
    const refresh2 = guard.beginRefresh();
    const refresh3 = guard.beginRefresh();
    expect(refresh2.signal.aborted).toBe(true);
    expect(guard.isCurrent(refresh2.seq)).toBe(false);
    expect(refresh3.signal.aborted).toBe(false);
    expect(guard.isCurrent(refresh3.seq)).toBe(true);

    // Unmount aborts active refresh and marks all sequences stale.
    guard.unmount();
    expect(refresh3.signal.aborted).toBe(true);
    expect(guard.isMounted()).toBe(false);
    expect(guard.isCurrent(refresh3.seq)).toBe(false);
    expect(isAbortError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('Network failed'))).toBe(false);
  });

  it('renders a recoverable role=alert bootstrap error UI with Retry Connection action', () => {
    const html = renderToStaticMarkup(
      React.createElement(SessionBootstrapError, {
        message: 'Database connectivity temporarily unavailable.',
        onRetry: () => {},
      }),
    );

    expect(html).toContain('data-testid="session-bootstrap-error"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Database connectivity temporarily unavailable.');
    expect(html).toContain('data-testid="session-retry-btn"');
    expect(html).toContain('Retry Connection');
  });
});
