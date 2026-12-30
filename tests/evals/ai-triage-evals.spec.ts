import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  TriageResultSchema,
  findBannedPlaceholder,
  type TriageResult,
} from '../../src/core/ai/schema';

const BASE_URL = 'http://127.0.0.1:3101';
const CORE_SOURCES = [
  'reddit',
  'github_issues',
  'hacker_news',
  'product_hunt',
  'web_community',
] as const;

interface ParsedSseFrame {
  event: string;
  data: Record<string, unknown>;
}

function newSessionId(prefix = 'eval'): string {
  return `${prefix}-${crypto.randomBytes(8).toString('hex')}`;
}

function parseSseFrames(raw: string): ParsedSseFrame[] {
  const blocks = raw.split(/\r?\n\r?\n/);
  const frames: ParsedSseFrame[] = [];
  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trim());
      }
    }
    if (dataLines.length > 0) {
      frames.push({
        event: eventName,
        data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
      });
    }
  }
  return frames;
}

test.describe('Layer 3 — AI Output Evals & Streaming Settlement Suite', () => {
  test('TC-EVAL-01..05: Golden sweep across all 5 core sources validates SSE order, Zod schema, invariants, placeholders & credit ledger', async ({
    request,
  }) => {
    const sid = newSessionId('golden');
    const headers = { 'x-demo-session-id': sid };

    // Raise rate limit so the 5 consecutive streams never hit sliding-window 429
    const settingsRes = await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers,
      data: { rateLimitPerMinute: 60 },
    });
    expect(settingsRes.status()).toBe(200);

    const signalsRes = await request.get(`${BASE_URL}/api/signals?triageStatus=untriaged`, {
      headers,
    });
    expect(signalsRes.status()).toBe(200);
    const untriaged = ((await signalsRes.json()) as {
      signals: Array<{ id: string; source: string }>;
    }).signals;

    for (const source of CORE_SOURCES) {
      const target = untriaged.find((s) => s.source === source);
      expect(target, `missing untriaged golden signal for source '${source}'`).toBeTruthy();

      const beforeCredits = (await (
        await request.get(`${BASE_URL}/api/workspace/credits`, { headers })
      ).json()) as { availableBalance: number; reservedBalance: number };

      const ledgerBefore = (await (
        await request.get(`${BASE_URL}/api/workspace/ledger?actionType=ai_triage`, { headers })
      ).json()) as {
        entries: Array<{ id: string; entryType: string; deltaAvailable: number; deltaReserved: number }>;
      };
      const beforeIds = new Set(ledgerBefore.entries.map((e) => e.id));

      // TC-EVAL-01: Real SSE stream across each source
      const streamRes = await request.post(
        `${BASE_URL}/api/signals/${target!.id}/triage/stream`,
        { headers },
      );
      expect(streamRes.status(), `stream status for ${source}`).toBe(200);
      expect(streamRes.headers()['content-type'] ?? '').toContain('text/event-stream');

      const rawSse = await streamRes.text();
      const frames = parseSseFrames(rawSse);
      expect(frames.length, `expected SSE frames for ${source}`).toBeGreaterThanOrEqual(4);
      expect(frames.some((f) => f.event === 'error'), `zero error frames for ${source}`).toBe(false);

      // Strict order: meta (1st) -> delta+ -> result -> done (last)
      expect(frames[0]!.event, `${source}: first frame must be meta`).toBe('meta');
      expect(frames[frames.length - 1]!.event, `${source}: last frame must be done`).toBe('done');
      const resultIdx = frames.findIndex((f) => f.event === 'result');
      expect(resultIdx, `${source}: result frame present`).toBeGreaterThan(1);
      expect(resultIdx, `${source}: result before done`).toBe(frames.length - 2);
      const middleFrames = frames.slice(1, resultIdx);
      expect(middleFrames.length, `${source}: at least one delta frame`).toBeGreaterThanOrEqual(1);
      expect(
        middleFrames.every((f) => f.event === 'delta'),
        `${source}: all frames between meta and result must be delta`,
      ).toBe(true);

      // TC-EVAL-02: Strict TriageResultSchema.parse() conformance
      const resultFrame = frames[resultIdx]!;
      const rawCandidate = (resultFrame.data.result ?? resultFrame.data.triage) as unknown;
      const parsed: TriageResult = TriageResultSchema.parse(rawCandidate);

      // TC-EVAL-03: Intent-to-priority consistency & bounds invariants
      expect(parsed.painPoints.length).toBeGreaterThanOrEqual(2);
      expect(parsed.painPoints.length).toBeLessThanOrEqual(5);
      expect(parsed.confidence).toBeGreaterThanOrEqual(0);
      expect(parsed.confidence).toBeLessThanOrEqual(1);
      if (parsed.intentScore >= 85) {
        expect(['high', 'urgent']).toContain(parsed.priority);
      } else if (parsed.intentScore >= 65) {
        expect(['medium', 'high', 'urgent']).toContain(parsed.priority);
      } else if (parsed.intentScore < 40) {
        expect(['low', 'medium']).toContain(parsed.priority);
      }

      // TC-EVAL-04: Zero banned placeholder leaks
      for (const text of [
        parsed.recommendedAngle,
        parsed.humanReviewDraftReply,
        ...parsed.painPoints,
      ]) {
        expect(
          findBannedPlaceholder(text),
          `${source}: unexpected placeholder in "${text}"`,
        ).toBeNull();
      }

      // TC-EVAL-05: Exact -2 credit accounting (reserve + commit pair) & reservedBalance back to 0
      const afterCredits = (await (
        await request.get(`${BASE_URL}/api/workspace/credits`, { headers })
      ).json()) as { availableBalance: number; reservedBalance: number };
      expect(afterCredits.availableBalance).toBe(beforeCredits.availableBalance - 2);
      expect(afterCredits.reservedBalance).toBe(0);

      const ledgerAfter = (await (
        await request.get(`${BASE_URL}/api/workspace/ledger?actionType=ai_triage`, { headers })
      ).json()) as {
        entries: Array<{ id: string; entryType: string; deltaAvailable: number; deltaReserved: number }>;
      };
      const newEntries = ledgerAfter.entries.filter((e) => !beforeIds.has(e.id));
      expect(newEntries.length, `${source}: reserve + commit ledger pair`).toBe(2);
      const reserveEntry = newEntries.find((e) => e.entryType === 'reserve');
      const commitEntry = newEntries.find((e) => e.entryType === 'commit');
      expect(reserveEntry).toMatchObject({ deltaAvailable: -2, deltaReserved: 2 });
      expect(commitEntry).toMatchObject({ deltaAvailable: 0, deltaReserved: -2 });
    }
  });

  test('TC-EVAL-06: Pre-flight BYOK SSRF & invalid-model rejection deduct 0 credits and leak zero secrets', async ({
    request,
  }) => {
    const sid = newSessionId('byokeval');
    const headers = { 'x-demo-session-id': sid };
    const synthKey = 'sk-test-eval-5555';
    const customKey = 'custom-gw-tok+42(a)[b]';

    const creditsBefore = (await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers })
    ).json()) as { availableBalance: number; reservedBalance: number };

    const signal = ((await (
      await request.get(`${BASE_URL}/api/signals`, { headers })
    ).json()) as { signals: Array<{ id: string }> }).signals[0]!;

    // SSRF-blocked BYOK baseUrl with synthetic sk- and non-sk- keys
    for (const key of [synthKey, customKey]) {
      const res = await request.post(
        `${BASE_URL}/api/signals/${signal.id}/triage/stream`,
        {
          headers: {
            ...headers,
            'x-byok-api-key': key,
            'x-byok-base-url': 'https://169.254.169.254',
          },
        },
      );
      expect(res.status()).toBe(422);
      const text = await res.text();
      expect(text).toContain('SSRF_BLOCKED');
      expect(text).not.toContain(key);
      expect(text).not.toContain(encodeURIComponent(key));
      const hdrs = JSON.stringify(res.headers());
      expect(hdrs).not.toContain(key);
      expect(hdrs).not.toContain(encodeURIComponent(key));
    }

    // Invalid model containing secret -> 400 VALIDATION_ERROR without echo
    const badModelRes = await request.post(
      `${BASE_URL}/api/signals/${signal.id}/triage/stream`,
      {
        headers: {
          ...headers,
          'x-byok-api-key': synthKey,
          'x-byok-model': synthKey,
        },
      },
    );
    expect(badModelRes.status()).toBe(400);
    const badModelText = await badModelRes.text();
    expect(badModelText).toContain('VALIDATION_ERROR');
    expect(badModelText).not.toContain(synthKey);

    const creditsAfter = (await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers })
    ).json()) as { availableBalance: number; reservedBalance: number };
    expect(creditsAfter.availableBalance).toBe(creditsBefore.availableBalance);
    expect(creditsAfter.reservedBalance).toBe(0);
  });
});
