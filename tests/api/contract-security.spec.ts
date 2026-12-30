import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { expect, test } from '@playwright/test';

function isRfc2544BenchmarkIp(address: string): boolean {
  const parts = address.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    return false;
  }
  return parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

const BASE_URL = 'http://127.0.0.1:3101';

function newSessionId(prefix = 'api'): string {
  return `${prefix}-${crypto.randomBytes(8).toString('hex')}`;
}

function sessionHeaders(
  sessionId: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    'x-demo-session-id': sessionId,
    ...extra,
  };
}

test.describe('Layer 2 — API Contract, Multi-Tenancy, RBAC & Security Suite', () => {
  test('TC-API-01: /api/health returns 200 with port 3101, no-store & clean session cookie hygiene', async ({
    request,
  }) => {
    const healthRes = await request.get(`${BASE_URL}/api/health`);
    expect(healthRes.status()).toBe(200);
    expect(healthRes.headers()['cache-control']).toBe('private, no-store');
    expect(healthRes.headers()['set-cookie']).toBeUndefined();
    const healthBody = (await healthRes.json()) as {
      status: string;
      driver: string;
      port: number;
    };
    expect(healthBody.status).toBe('ok');
    expect(healthBody.port).toBe(3101);
    expect(healthBody.driver).toBe('memory');

    // Custom x-demo-session-id must NEVER be echoed into Set-Cookie
    const customSessionId = newSessionId('noecho');
    const sessWithHeader = await request.get(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(customSessionId),
    });
    expect(sessWithHeader.status()).toBe(200);
    expect(sessWithHeader.headers()['cache-control']).toBe('private, no-store');
    const setCookieWithHeader = sessWithHeader.headers()['set-cookie'] ?? '';
    expect(setCookieWithHeader).not.toContain(customSessionId);

    // Without x-demo-session-id, server mints HttpOnly; SameSite=Lax; Path=/ sf_demo_session cookie
    const sessFresh = await request.get(`${BASE_URL}/api/session`);
    expect(sessFresh.status()).toBe(200);
    const mintedCookie = sessFresh.headers()['set-cookie'] ?? '';
    expect(mintedCookie).toContain('sf_demo_session=');
    expect(mintedCookie.toLowerCase()).toContain('httponly');
    expect(mintedCookie.toLowerCase()).toContain('samesite=lax');
    expect(mintedCookie.toLowerCase()).toContain('path=/');

    // PATCH /api/session works cleanly
    const patchRes = await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(customSessionId),
      data: { activeRole: 'Analyst' },
    });
    expect(patchRes.status()).toBe(200);
    expect(patchRes.headers()['cache-control']).toBe('private, no-store');
    const patchBody = (await patchRes.json()) as { activeRole: string };
    expect(patchBody.activeRole).toBe('Analyst');
  });

  test('TC-API-02: Strict Zod 400, body cap, int4 bounds, two-way partial settings & field allowlisting', async ({
    request,
  }) => {
    const sid = newSessionId('zod');

    // (a) Malformed JSON -> 400; > 64 KiB body -> 413
    const malformedRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid, { 'Content-Type': 'application/json' }),
      data: '{broken-json',
    });
    expect(malformedRes.status()).toBe(400);
    expect(((await malformedRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    const hugeBodyRes = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid, { 'Content-Type': 'application/json' }),
      data: JSON.stringify({
        companyOrHandle: 'HugeCorp',
        title: 'Overflow payload',
        notes: 'x'.repeat(70 * 1024),
      }),
    });
    expect([400, 413]).toContain(hugeBodyRes.status());

    // (b) Malformed x-demo-session-id -> 400
    const badSessRes = await request.get(`${BASE_URL}/api/session`, {
      headers: { 'x-demo-session-id': 'bad/id' },
    });
    expect(badSessRes.status()).toBe(400);
    expect(((await badSessRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // (c) Malformed Idempotency-Key -> 400
    for (const badKey of ['a', 'has space key']) {
      const badIdempRes = await request.post(`${BASE_URL}/api/leads`, {
        headers: sessionHeaders(sid, { 'Idempotency-Key': badKey }),
        data: { companyOrHandle: 'Acme', title: 'Test' },
      });
      expect(badIdempRes.status()).toBe(400);
      expect(((await badIdempRes.json()) as { error: { code: string } }).error.code).toBe(
        'VALIDATION_ERROR',
      );
    }

    // (d) Two-way partial settings caps + 0 / negative / float inputs -> 400
    for (const payload of [
      { perRunCreditCap: 501 }, // > default monthlyCreditCap 500
      { monthlyCreditCap: 10 }, // < default perRunCreditCap 25
      { perRunCreditCap: 0 },
      { monthlyCreditCap: -1 },
      { rateLimitPerMinute: 2.5 },
    ]) {
      const res = await request.patch(`${BASE_URL}/api/workspace/settings`, {
        headers: sessionHeaders(sid),
        data: payload,
      });
      expect(res.status(), `settings payload ${JSON.stringify(payload)}`).toBe(400);
      const body = (await res.json()) as { error: { code: string; requestId: string } };
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.requestId).toBeTruthy();
    }

    // (e) int4 overflow estimatedValueUsd -> 400
    const int4Res = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid),
      data: {
        companyOrHandle: 'Overflow Inc',
        title: 'Huge deal',
        estimatedValueUsd: 999_999_999_999,
      },
    });
    expect(int4Res.status()).toBe(400);
    expect(((await int4Res.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // (f) http_feed missing targetUrl -> 400
    const missingUrlRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid),
      data: {
        name: 'Missing URL feed',
        source: 'http_feed',
        keywords: ['test'],
      },
    });
    expect(missingUrlRes.status()).toBe(400);
    expect(((await missingUrlRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // (g) POST /api/leads field allowlist strips tenantId / signalId / triageId
    const stripRes = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid),
      data: {
        companyOrHandle: 'Allowlist Corp',
        title: 'Manual lead test',
        tenantId: 'tenant_metricforge',
        signalId: 'sig_spoofed',
        triageId: 'tri_spoofed',
      },
    });
    expect(stripRes.status()).toBe(201);
    const stripBody = (await stripRes.json()) as {
      lead: { tenantId: string; signalId: string | null; triageId: string | null };
    };
    expect(stripBody.lead.tenantId).toBe('tenant_cloudpulse');
    expect(stripBody.lead.signalId).toBeNull();
    expect(stripBody.lead.triageId).toBeNull();

    // (h) x-byok-model containing API key -> 400
    const signalsRes = await request.get(`${BASE_URL}/api/signals`, {
      headers: sessionHeaders(sid),
    });
    const firstSignal = ((await signalsRes.json()) as { signals: Array<{ id: string }> })
      .signals[0]!;
    const badModelRes = await request.post(
      `${BASE_URL}/api/signals/${firstSignal.id}/triage/stream`,
      {
        headers: sessionHeaders(sid, {
          'x-byok-model': 'sk-test-api-7777',
          'x-byok-api-key': 'sk-test-api-7777',
        }),
      },
    );
    expect(badModelRes.status()).toBe(400);
    const badModelText = await badModelRes.text();
    expect(badModelText).toContain('VALIDATION_ERROR');
    expect(badModelText).not.toContain('sk-test-api-7777');

    // (i) Invalid CRM stage transition (New -> Booked) -> 400
    const leadsRes = await request.get(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid),
    });
    const newLead = ((await leadsRes.json()) as { leads: Array<{ id: string; stage: string }> })
      .leads.find((l) => l.stage === 'New')!;
    const badStageRes = await request.patch(`${BASE_URL}/api/leads/${newLead.id}`, {
      headers: sessionHeaders(sid),
      data: { stage: 'Booked' },
    });
    expect(badStageRes.status()).toBe(400);
    expect(((await badStageRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );
  });

  test('TC-API-03: Multi-tenant 404 (no 409 oracle), filter/export isolation & session isolation', async ({
    request,
  }) => {
    const sidA = newSessionId('isoA');
    const sidB = newSessionId('isoB');

    // Switch session A to MetricForge to capture real MetricForge IDs (including actionable queued & dead_letter)
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sidA),
      data: { activeTenantId: 'tenant_metricforge' },
    });

    const [mfMonRes, mfSigRes, mfLeadRes, mfJobsRes] = await Promise.all([
      request.get(`${BASE_URL}/api/monitors`, { headers: sessionHeaders(sidA) }),
      request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(sidA) }),
      request.get(`${BASE_URL}/api/leads`, { headers: sessionHeaders(sidA) }),
      request.get(`${BASE_URL}/api/jobs`, { headers: sessionHeaders(sidA) }),
    ]);

    const mfMonitor = ((await mfMonRes.json()) as { monitors: Array<{ id: string; source: string }> })
      .monitors.find((m) => m.source !== 'http_feed')!;
    const mfSignal = ((await mfSigRes.json()) as { signals: Array<{ id: string }> }).signals[0]!;
    const mfLead = ((await mfLeadRes.json()) as { leads: Array<{ id: string; companyOrHandle: string }> })
      .leads[0]!;
    const mfJobs = ((await mfJobsRes.json()) as { jobs: Array<{ id: string; status: string }> }).jobs;
    const mfDeadJob = mfJobs.find((j) => j.status === 'dead_letter')!;
    const mfCompletedJob = mfJobs.find((j) => j.status === 'completed')!;

    // Enqueue an actionable queued job in MetricForge
    const mfQueuedRes = await request.post(
      `${BASE_URL}/api/monitors/${mfMonitor.id}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sidA), data: {} },
    );
    expect(mfQueuedRes.status()).toBe(201);
    const mfQueuedJobId = ((await mfQueuedRes.json()) as { job: { id: string } }).job.id;

    // Switch session A back to CloudPulse
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sidA),
      data: { activeTenantId: 'tenant_cloudpulse' },
    });

    const cpCreditsBefore = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, {
        headers: sessionHeaders(sidA),
      })
    ).json()) as { availableBalance: number }).availableBalance;

    // Cross-tenant monitor PATCH & run -> 404
    expect(
      (
        await request.patch(`${BASE_URL}/api/monitors/${mfMonitor.id}`, {
          headers: sessionHeaders(sidA),
          data: { name: 'Hijack' },
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.post(`${BASE_URL}/api/monitors/${mfMonitor.id}/run`, {
          headers: sessionHeaders(sidA),
          data: {},
        })
      ).status(),
    ).toBe(404);

    // Cross-tenant job cancel & retry on BOTH actionable and non-actionable jobs -> 404 (never 409)
    for (const targetJobId of [mfQueuedJobId, mfDeadJob.id, mfCompletedJob.id]) {
      const cancelRes = await request.post(
        `${BASE_URL}/api/jobs/${targetJobId}/cancel`,
        { headers: sessionHeaders(sidA) },
      );
      expect(cancelRes.status(), `cross-tenant cancel ${targetJobId}`).toBe(404);

      const retryRes = await request.post(
        `${BASE_URL}/api/jobs/${targetJobId}/retry`,
        { headers: sessionHeaders(sidA), data: {} },
      );
      expect(retryRes.status(), `cross-tenant retry ${targetJobId}`).toBe(404);
    }

    // Cross-tenant signal triage/approve-reply/promote -> 404 with zero reservation/credit change
    expect(
      (
        await request.post(`${BASE_URL}/api/signals/${mfSignal.id}/triage/stream`, {
          headers: sessionHeaders(sidA),
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.post(`${BASE_URL}/api/signals/${mfSignal.id}/approve-reply`, {
          headers: sessionHeaders(sidA),
          data: {
            draftReply: 'Cross tenant draft attempt.',
            humanConfirmed: true,
            deliveryChannel: 'manual_copy',
          },
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.post(`${BASE_URL}/api/signals/${mfSignal.id}/promote`, {
          headers: sessionHeaders(sidA),
        })
      ).status(),
    ).toBe(404);

    const cpCreditsAfter = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, {
        headers: sessionHeaders(sidA),
      })
    ).json()) as { availableBalance: number; reservedBalance: number });
    expect(cpCreditsAfter.availableBalance).toBe(cpCreditsBefore);
    expect(cpCreditsAfter.reservedBalance).toBe(0);

    // Cross-tenant lead GET/PATCH -> 404
    expect(
      (
        await request.get(`${BASE_URL}/api/leads/${mfLead.id}`, {
          headers: sessionHeaders(sidA),
        })
      ).status(),
    ).toBe(404);
    expect(
      (
        await request.patch(`${BASE_URL}/api/leads/${mfLead.id}`, {
          headers: sessionHeaders(sidA),
          data: { notes: 'cross-tenant edit' },
        })
      ).status(),
    ).toBe(404);

    // GET /api/jobs?monitorId=<metricforge_monitor_id> -> []
    const filterJobsRes = await request.get(
      `${BASE_URL}/api/jobs?monitorId=${mfMonitor.id}`,
      { headers: sessionHeaders(sidA) },
    );
    expect(filterJobsRes.status()).toBe(200);
    expect(((await filterJobsRes.json()) as { jobs: unknown[] }).jobs).toEqual([]);

    // Export contains zero MetricForge leads
    const exportCsv = await (
      await request.get(`${BASE_URL}/api/leads/export?format=csv`, {
        headers: sessionHeaders(sidA),
      })
    ).text();
    expect(exportCsv).not.toContain(mfLead.companyOrHandle);

    // Invalid PATCH /api/session -> 400
    expect(
      (
        await request.patch(`${BASE_URL}/api/session`, {
          headers: sessionHeaders(sidA),
          data: { activeTenantId: 'tenant_nonexistent' },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.patch(`${BASE_URL}/api/session`, {
          headers: sessionHeaders(sidA),
          data: { activeRole: 'SuperAdmin' },
        })
      ).status(),
    ).toBe(400);

    // Switch back to MetricForge and verify its actionable jobs remained completely untouched
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sidA),
      data: { activeTenantId: 'tenant_metricforge' },
    });
    const mfJobsAfter = (
      (await (
        await request.get(`${BASE_URL}/api/jobs`, {
          headers: sessionHeaders(sidA),
        })
      ).json()) as {
        jobs: Array<{ id: string; status: string; retriedByJobId: string | null }>;
      }
    ).jobs;
    const queuedAfter = mfJobsAfter.find((j) => j.id === mfQueuedJobId);
    const deadAfter = mfJobsAfter.find((j) => j.id === mfDeadJob.id);
    expect(queuedAfter?.status).toBe('queued');
    expect(deadAfter?.status).toBe('dead_letter');
    expect(deadAfter?.retriedByJobId).toBeNull();
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sidA),
      data: { activeTenantId: 'tenant_cloudpulse' },
    });

    // Session isolation: mutation in session A invisible in session B
    const uniqueLeadName = `IsolatedOnly-${sidA}`;
    const createA = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sidA),
      data: { companyOrHandle: uniqueLeadName, title: 'Session A private lead' },
    });
    expect(createA.status()).toBe(201);

    const leadsB = await (
      await request.get(`${BASE_URL}/api/leads`, { headers: sessionHeaders(sidB) })
    ).text();
    expect(leadsB).not.toContain(uniqueLeadName);
  });

  test('TC-API-04: Server-side RBAC 403 across all mutating routes, Origin spoof vectors & zero-cost pre-flight', async ({
    request,
  }) => {
    const sid = newSessionId('rbac');

    // Capture real IDs as Owner first
    const [monRes, sigRes, leadRes, jobRes] = await Promise.all([
      request.get(`${BASE_URL}/api/monitors`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/leads`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/jobs?status=dead_letter`, { headers: sessionHeaders(sid) }),
    ]);
    const monitorId = ((await monRes.json()) as { monitors: Array<{ id: string }> }).monitors[0]!.id;
    const signalId = ((await sigRes.json()) as { signals: Array<{ id: string }> }).signals[0]!.id;
    const leadId = ((await leadRes.json()) as { leads: Array<{ id: string }> }).leads[0]!.id;
    const jobId = ((await jobRes.json()) as { jobs: Array<{ id: string }> }).jobs[0]!.id;

    // Set tight rateLimitPerMinute=2 to prove 403 short-circuits BEFORE rate-limit/credits
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(sid),
      data: { rateLimitPerMinute: 2 },
    });

    // Switch to Viewer
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeRole: 'Viewer' },
    });

    const viewerForbiddenCalls = [
      request.post(`${BASE_URL}/api/monitors`, {
        headers: sessionHeaders(sid),
        data: { name: 'V', source: 'reddit', keywords: ['k'] },
      }),
      request.patch(`${BASE_URL}/api/monitors/${monitorId}`, {
        headers: sessionHeaders(sid),
        data: { name: 'V2' },
      }),
      request.post(`${BASE_URL}/api/monitors/${monitorId}/run`, {
        headers: sessionHeaders(sid),
        data: {},
      }),
      request.post(`${BASE_URL}/api/jobs/process`, {
        headers: sessionHeaders(sid),
        data: { maxJobs: 1 },
      }),
      request.post(`${BASE_URL}/api/jobs/${jobId}/retry`, {
        headers: sessionHeaders(sid),
        data: {},
      }),
      request.post(`${BASE_URL}/api/jobs/${jobId}/cancel`, {
        headers: sessionHeaders(sid),
      }),
      request.post(`${BASE_URL}/api/signals/${signalId}/triage/stream`, {
        headers: sessionHeaders(sid),
      }),
      request.post(`${BASE_URL}/api/signals/${signalId}/approve-reply`, {
        headers: sessionHeaders(sid),
        data: { draftReply: 'Viewer try', humanConfirmed: true, deliveryChannel: 'manual_copy' },
      }),
      request.post(`${BASE_URL}/api/signals/${signalId}/promote`, {
        headers: sessionHeaders(sid),
      }),
      request.post(`${BASE_URL}/api/leads`, {
        headers: sessionHeaders(sid),
        data: { companyOrHandle: 'V', title: 'T' },
      }),
      request.patch(`${BASE_URL}/api/leads/${leadId}`, {
        headers: sessionHeaders(sid),
        data: { notes: 'Viewer note' },
      }),
      request.patch(`${BASE_URL}/api/workspace/settings`, {
        headers: sessionHeaders(sid),
        data: { monthlyCreditCap: 600 },
      }),
    ];

    const viewerResults = await Promise.all(viewerForbiddenCalls);
    for (const res of viewerResults) {
      expect(res.status()).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('FORBIDDEN');
    }

    // Viewer CAN switch session & reset memory demo
    expect(
      (
        await request.patch(`${BASE_URL}/api/session`, {
          headers: sessionHeaders(sid),
          data: { activeRole: 'Analyst' },
        })
      ).status(),
    ).toBe(200);

    // Analyst denied PATCH /api/workspace/settings -> 403
    const analystSettingsRes = await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(sid),
      data: { monthlyCreditCap: 600 },
    });
    expect(analystSettingsRes.status()).toBe(403);
    expect(((await analystSettingsRes.json()) as { error: { code: string } }).error.code).toBe(
      'FORBIDDEN',
    );

    // Origin spoof vectors -> 403
    for (const badOrigin of [
      'https://evil.example',
      'null',
      'http://127.0.0.1:3101.evil.example',
      'https://127.0.0.1:3101',
    ]) {
      const originRes = await request.post(`${BASE_URL}/api/leads`, {
        headers: sessionHeaders(sid, { Origin: badOrigin }),
        data: { companyOrHandle: 'SpoofCo', title: 'Origin spoof' },
      });
      expect(originRes.status(), `Origin ${badOrigin}`).toBe(403);
      expect(((await originRes.json()) as { error: { code: string } }).error.code).toBe(
        'FORBIDDEN',
      );
    }

    // Rate-limit & credit balance must remain untouched after all those 403s
    const credits = (await (
      await request.get(`${BASE_URL}/api/workspace/credits`, {
        headers: sessionHeaders(sid),
      })
    ).json()) as { availableBalance: number };
    expect(credits.availableBalance).toBe(250);

    // Both rate-limit slots should still be available
    const ok1 = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid),
      data: { companyOrHandle: 'Post403A', title: 'Should succeed' },
    });
    const ok2 = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid),
      data: { companyOrHandle: 'Post403B', title: 'Should succeed' },
    });
    expect(ok1.status()).toBe(201);
    expect(ok2.status()).toBe(201);

    // Viewer reset memory demo returns 200
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeRole: 'Viewer' },
    });
    expect(
      (
        await request.post(`${BASE_URL}/api/session/reset`, {
          headers: sessionHeaders(sid),
        })
      ).status(),
    ).toBe(200);
  });

  test('TC-API-05: Idempotency replay (200), hash conflict (409), all 4 routes & cross-tenant/scope isolation', async ({
    request,
  }) => {
    const sid = newSessionId('idemp');
    const sharedKey = 'idemp-shared-key-0001';

    // 1. POST /api/monitors
    const monPayload = { name: 'Idemp Mon', source: 'reddit', keywords: ['otel'] };
    const mon1 = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': 'idemp-mon-0001' }),
      data: monPayload,
    });
    expect(mon1.status()).toBe(201);
    const mon1Body = (await mon1.json()) as { monitor: { id: string } };

    const monReplay = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': 'idemp-mon-0001' }),
      data: monPayload,
    });
    expect(monReplay.status()).toBe(200);
    expect(monReplay.headers()['x-idempotency-replayed']).toBe('true');
    expect(((await monReplay.json()) as { monitor: { id: string } }).monitor.id).toBe(
      mon1Body.monitor.id,
    );

    const monConflict = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': 'idemp-mon-0001' }),
      data: { ...monPayload, name: 'Different Name' },
    });
    expect(monConflict.status()).toBe(409);
    expect(((await monConflict.json()) as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    // 2. POST /api/monitors/[id]/run?mode=enqueue_only (plus cross-scope key reuse across 2 monitors)
    const monitorsRes = await request.get(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid),
    });
    const nonHttpMonitors = ((await monitorsRes.json()) as {
      monitors: Array<{ id: string; source: string }>;
    }).monitors.filter((m) => m.source !== 'http_feed');
    const monA = nonHttpMonitors[0]!;
    const monB = nonHttpMonitors[1]!;

    const creditsBeforeRun = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) })
    ).json()) as { availableBalance: number }).availableBalance;

    const runA1 = await request.post(
      `${BASE_URL}/api/monitors/${monA.id}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }), data: {} },
    );
    expect(runA1.status()).toBe(201);
    const runA1Body = (await runA1.json()) as { job: { id: string; creditCost: number } };

    const runAReplay = await request.post(
      `${BASE_URL}/api/monitors/${monA.id}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }), data: {} },
    );
    expect(runAReplay.status()).toBe(200);
    expect(runAReplay.headers()['x-idempotency-replayed']).toBe('true');
    expect(((await runAReplay.json()) as { job: { id: string } }).job.id).toBe(runA1Body.job.id);

    const creditsAfterReplay = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) })
    ).json()) as { availableBalance: number }).availableBalance;
    expect(creditsAfterReplay).toBe(creditsBeforeRun - runA1Body.job.creditCost);

    const runAConflict = await request.post(
      `${BASE_URL}/api/monitors/${monA.id}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }), data: { priority: 5 } },
    );
    expect(runAConflict.status()).toBe(409);
    expect(((await runAConflict.json()) as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    // Same key on distinct monitorId -> 201 (cross-scope isolation)
    const runB = await request.post(
      `${BASE_URL}/api/monitors/${monB.id}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }), data: {} },
    );
    expect(runB.status()).toBe(201);

    // Same key on POST /api/leads -> 201 + replay 200 + conflict 409
    const lead1 = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }),
      data: { companyOrHandle: 'IdempLead', title: 'First' },
    });
    expect(lead1.status()).toBe(201);
    const leadReplay = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }),
      data: { companyOrHandle: 'IdempLead', title: 'First' },
    });
    expect(leadReplay.status()).toBe(200);
    expect(leadReplay.headers()['x-idempotency-replayed']).toBe('true');
    const leadConflict = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }),
      data: { companyOrHandle: 'IdempLead', title: 'Modified' },
    });
    expect(leadConflict.status()).toBe(409);
    expect(((await leadConflict.json()) as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    // 3. POST /api/jobs/[id]/retry idempotency + double retry 409
    const jobsRes = await request.get(`${BASE_URL}/api/jobs`, { headers: sessionHeaders(sid) });
    const allJobs = ((await jobsRes.json()) as { jobs: Array<{ id: string; status: string }> }).jobs;
    const deadJob = allJobs.find((j) => j.status === 'dead_letter')!;
    const completedJob = allJobs.find((j) => j.status === 'completed')!;

    const retry1 = await request.post(
      `${BASE_URL}/api/jobs/${deadJob.id}/retry?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }), data: {} },
    );
    expect(retry1.status()).toBe(201);
    const retryReplay = await request.post(
      `${BASE_URL}/api/jobs/${deadJob.id}/retry?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }), data: {} },
    );
    expect(retryReplay.status()).toBe(200);
    expect(retryReplay.headers()['x-idempotency-replayed']).toBe('true');
    const retryConflict = await request.post(
      `${BASE_URL}/api/jobs/${deadJob.id}/retry?mode=enqueue_only`,
      {
        headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }),
        data: { reason: 'different payload' },
      },
    );
    expect(retryConflict.status()).toBe(409);
    expect(((await retryConflict.json()) as { error: { code: string } }).error.code).toBe(
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    // Second retry with DIFFERENT key -> 409 JOB_NOT_RETRYABLE
    const retryAgain = await request.post(
      `${BASE_URL}/api/jobs/${deadJob.id}/retry?mode=enqueue_only`,
      { headers: sessionHeaders(sid, { 'Idempotency-Key': 'idemp-retry-second-key' }), data: {} },
    );
    expect(retryAgain.status()).toBe(409);
    expect(((await retryAgain.json()) as { error: { code: string } }).error.code).toBe(
      'JOB_NOT_RETRYABLE',
    );

    // Cancel non-queued job -> 409 JOB_NOT_CANCELABLE
    const cancelCompleted = await request.post(
      `${BASE_URL}/api/jobs/${completedJob.id}/cancel`,
      { headers: sessionHeaders(sid) },
    );
    expect(cancelCompleted.status()).toBe(409);
    expect(((await cancelCompleted.json()) as { error: { code: string } }).error.code).toBe(
      'JOB_NOT_CANCELABLE',
    );

    // 4. Cross-tenant key reuse (same sharedKey in MetricForge) -> 201 independent
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeTenantId: 'tenant_metricforge' },
    });
    const mfLeadRes = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(sid, { 'Idempotency-Key': sharedKey }),
      data: { companyOrHandle: 'IdempLead', title: 'First' },
    });
    expect(mfLeadRes.status()).toBe(201);
  });

  test('TC-API-06: Credit caps (422), balance exhaustion (402) & rate limit (429) across 3 isolated sessions', async ({
    request,
  }) => {
    // --- (1) Cap Session ---
    const capSid = newSessionId('cap');
    const baseCredits = (await (
      await request.get(`${BASE_URL}/api/workspace/credits`, {
        headers: sessionHeaders(capSid),
      })
    ).json()) as { effectiveMonthlySpent: number };
    const baseSpent = baseCredits.effectiveMonthlySpent;

    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(capSid),
      data: {
        rateLimitPerMinute: 100,
        perRunCreditCap: 2,
        monthlyCreditCap: baseSpent + 4,
      },
    });

    const redditMonRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(capSid),
      data: { name: 'Cap Reddit', source: 'reddit', keywords: ['cap'] },
    });
    const redditMonId = ((await redditMonRes.json()) as { monitor: { id: string } }).monitor.id;

    const ghMonRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(capSid),
      data: { name: 'Cap GH', source: 'github_issues', keywords: ['cap'] },
    });
    const ghMonId = ((await ghMonRes.json()) as { monitor: { id: string } }).monitor.id;

    const capSignals = ((await (
      await request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(capSid) })
    ).json()) as { signals: Array<{ id: string }> }).signals;
    const capDeadJob = ((await (
      await request.get(`${BASE_URL}/api/jobs?status=dead_letter`, { headers: sessionHeaders(capSid) })
    ).json()) as { jobs: Array<{ id: string; creditCost: number }> }).jobs[0]!;

    // reddit (cost=3) > perRunCreditCap (2) -> 422 PER_RUN_CAP_EXCEEDED
    const perRunFail = await request.post(
      `${BASE_URL}/api/monitors/${redditMonId}/run?mode=enqueue_only`,
      { headers: sessionHeaders(capSid), data: {} },
    );
    expect(perRunFail.status()).toBe(422);
    expect(((await perRunFail.json()) as { error: { code: string } }).error.code).toBe(
      'PER_RUN_CAP_EXCEEDED',
    );

    // Retry dead job & triage stream (cost=2) > perRunCreditCap (1) -> 422 PER_RUN_CAP_EXCEEDED
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(capSid),
      data: { perRunCreditCap: 1, monthlyCreditCap: baseSpent + 4 },
    });
    const retryPerRunFail = await request.post(
      `${BASE_URL}/api/jobs/${capDeadJob.id}/retry?mode=enqueue_only`,
      { headers: sessionHeaders(capSid), data: {} },
    );
    expect(retryPerRunFail.status()).toBe(422);
    expect(((await retryPerRunFail.json()) as { error: { code: string } }).error.code).toBe(
      'PER_RUN_CAP_EXCEEDED',
    );

    const triagePerRunFail = await request.post(
      `${BASE_URL}/api/signals/${capSignals[0]!.id}/triage/stream`,
      { headers: sessionHeaders(capSid) },
    );
    expect(triagePerRunFail.status()).toBe(422);
    expect(((await triagePerRunFail.json()) as { error: { code: string } }).error.code).toBe(
      'PER_RUN_CAP_EXCEEDED',
    );

    // Raise perRunCreditCap to 4, keeping monthlyCreditCap at baseSpent + 4
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(capSid),
      data: { perRunCreditCap: 4, monthlyCreditCap: baseSpent + 4 },
    });
    const redditOk = await request.post(
      `${BASE_URL}/api/monitors/${redditMonId}/run?mode=enqueue_only`,
      { headers: sessionHeaders(capSid), data: {} },
    );
    expect(redditOk.status()).toBe(201);

    // github_issues (cost=2): baseSpent + 3 + 2 > baseSpent + 4 -> 422 MONTHLY_CAP_EXCEEDED
    const monthlyFail = await request.post(
      `${BASE_URL}/api/monitors/${ghMonId}/run?mode=enqueue_only`,
      { headers: sessionHeaders(capSid), data: {} },
    );
    expect(monthlyFail.status()).toBe(422);
    expect(((await monthlyFail.json()) as { error: { code: string } }).error.code).toBe(
      'MONTHLY_CAP_EXCEEDED',
    );

    // Lower monthlyCreditCap below current monthly_spent -> blocks triage & retry too
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(capSid),
      data: { perRunCreditCap: 4, monthlyCreditCap: Math.max(4, baseSpent + 1) },
    });
    const triageMonthlyFail = await request.post(
      `${BASE_URL}/api/signals/${capSignals[0]!.id}/triage/stream`,
      { headers: sessionHeaders(capSid) },
    );
    expect(triageMonthlyFail.status()).toBe(422);
    expect(((await triageMonthlyFail.json()) as { error: { code: string } }).error.code).toBe(
      'MONTHLY_CAP_EXCEEDED',
    );

    const retryMonthlyFail = await request.post(
      `${BASE_URL}/api/jobs/${capDeadJob.id}/retry?mode=enqueue_only`,
      { headers: sessionHeaders(capSid), data: {} },
    );
    expect(retryMonthlyFail.status()).toBe(422);
    expect(((await retryMonthlyFail.json()) as { error: { code: string } }).error.code).toBe(
      'MONTHLY_CAP_EXCEEDED',
    );

    // --- (2) Balance Exhaustion Session (MetricForge: 120 credits) ---
    const balSid = newSessionId('bal');
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(balSid),
      data: { activeTenantId: 'tenant_metricforge' },
    });
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(balSid),
      data: { rateLimitPerMinute: 100, perRunCreditCap: 25, monthlyCreditCap: 500 },
    });
    const wcMonRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(balSid),
      data: { name: 'Drain WC', source: 'web_community', keywords: ['drain'] },
    });
    expect(wcMonRes.status()).toBe(201);
    const wcMonId = ((await wcMonRes.json()) as { monitor: { id: string } }).monitor.id;

    // 30 runs * 4 credits = 120 credits reserved -> balance 0
    for (let i = 0; i < 30; i += 1) {
      const r = await request.post(
        `${BASE_URL}/api/monitors/${wcMonId}/run?mode=enqueue_only`,
        { headers: sessionHeaders(balSid), data: {} },
      );
      expect(r.status(), `drain run ${i + 1}/30`).toBe(201);
    }

    // 31st run -> 402 INSUFFICIENT_CREDITS
    const run31 = await request.post(
      `${BASE_URL}/api/monitors/${wcMonId}/run?mode=enqueue_only`,
      { headers: sessionHeaders(balSid), data: {} },
    );
    expect(run31.status()).toBe(402);
    expect(((await run31.json()) as { error: { code: string } }).error.code).toBe(
      'INSUFFICIENT_CREDITS',
    );

    // Retry & triage stream also return 402 INSUFFICIENT_CREDITS with 0 balance change
    const mfDeadJob = ((await (
      await request.get(`${BASE_URL}/api/jobs?status=dead_letter`, { headers: sessionHeaders(balSid) })
    ).json()) as { jobs: Array<{ id: string }> }).jobs[0]!;
    const retry402 = await request.post(
      `${BASE_URL}/api/jobs/${mfDeadJob.id}/retry?mode=enqueue_only`,
      { headers: sessionHeaders(balSid), data: {} },
    );
    expect(retry402.status()).toBe(402);
    expect(((await retry402.json()) as { error: { code: string } }).error.code).toBe(
      'INSUFFICIENT_CREDITS',
    );

    const mfSignal = ((await (
      await request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(balSid) })
    ).json()) as { signals: Array<{ id: string }> }).signals[0]!;
    const triage402 = await request.post(
      `${BASE_URL}/api/signals/${mfSignal.id}/triage/stream`,
      { headers: sessionHeaders(balSid) },
    );
    expect(triage402.status()).toBe(402);
    expect(((await triage402.json()) as { error: { code: string } }).error.code).toBe(
      'INSUFFICIENT_CREDITS',
    );

    const creditsZero = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(balSid) })
    ).json()) as { availableBalance: number }).availableBalance;
    expect(creditsZero).toBe(0);

    // --- (3) Rate-Limit Session ---
    const rlSid = newSessionId('rl');
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(rlSid),
      data: { rateLimitPerMinute: 2 },
    });

    const hit1 = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(rlSid),
      data: { companyOrHandle: 'RL1', title: 'Hit 1' },
    });
    const hit2 = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(rlSid),
      data: { companyOrHandle: 'RL2', title: 'Hit 2' },
    });
    const hit3 = await request.post(`${BASE_URL}/api/leads`, {
      headers: sessionHeaders(rlSid),
      data: { companyOrHandle: 'RL3', title: 'Hit 3' },
    });

    expect(hit1.status()).toBe(201);
    expect(hit2.status()).toBe(201);
    expect(hit3.status()).toBe(429);
    expect(((await hit3.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    const retryAfter = Number.parseInt(hit3.headers()['retry-after'] ?? '0', 10);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(hit3.headers()['x-ratelimit-limit']).toBe('2');
    expect(hit3.headers()['x-ratelimit-remaining']).toBe('0');
  });

  test('TC-API-07: SSRF vectors (422 SSRF_BLOCKED) checked before HTTP_FEED_DISABLED across POST/PATCH/run/BYOK', async ({
    request,
  }) => {
    const sid = newSessionId('ssrf');
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(sid),
      data: { rateLimitPerMinute: 100 },
    });

    const signal = ((await (
      await request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(sid) })
    ).json()) as { signals: Array<{ id: string }> }).signals[0]!;
    const existingMonitor = ((await (
      await request.get(`${BASE_URL}/api/monitors`, { headers: sessionHeaders(sid) })
    ).json()) as { monitors: Array<{ id: string }> }).monitors[0]!;

    const blockedUrls = [
      'http://127.0.0.1',
      'https://169.254.169.254',
      'https://[::ffff:127.0.0.1]',
      'https://postgres/',
      'https://postgres./',
      'https://example.com:5432',
      'file:///etc/passwd',
    ];

    for (const url of blockedUrls) {
      const createRes = await request.post(`${BASE_URL}/api/monitors`, {
        headers: sessionHeaders(sid),
        data: { name: 'SSRF Test', source: 'http_feed', keywords: ['x'], targetUrl: url },
      });
      expect(createRes.status(), `POST monitor SSRF ${url}`).toBe(422);
      expect(((await createRes.json()) as { error: { code: string } }).error.code).toBe(
        'SSRF_BLOCKED',
      );

      const patchRes = await request.patch(`${BASE_URL}/api/monitors/${existingMonitor.id}`, {
        headers: sessionHeaders(sid),
        data: { targetUrl: url },
      });
      expect(patchRes.status(), `PATCH monitor SSRF ${url}`).toBe(422);
      expect(((await patchRes.json()) as { error: { code: string } }).error.code).toBe(
        'SSRF_BLOCKED',
      );

      const byokRes = await request.post(
        `${BASE_URL}/api/signals/${signal.id}/triage/stream`,
        {
          headers: sessionHeaders(sid, {
            'x-byok-api-key': 'sk-test-api-7777',
            'x-byok-base-url': url,
          }),
        },
      );
      expect(byokRes.status(), `BYOK SSRF ${url}`).toBe(422);
      expect(((await byokRes.json()) as { error: { code: string } }).error.code).toBe(
        'SSRF_BLOCKED',
      );
    }

    // Query smuggling blocked in BYOK base URL
    const querySmuggleRes = await request.post(
      `${BASE_URL}/api/signals/${signal.id}/triage/stream`,
      {
        headers: sessionHeaders(sid, {
          'x-byok-api-key': 'sk-test-api-7777',
          'x-byok-base-url': 'https://api.example.com/v1?x=1',
        }),
      },
    );
    expect(querySmuggleRes.status()).toBe(422);
    expect(((await querySmuggleRes.json()) as { error: { code: string } }).error.code).toBe(
      'SSRF_BLOCKED',
    );

    // Probe host DNS for example.com to detect local non-CI macOS TUN fake-IP DNS (198.18.0.0/15).
    let isLocalTunFakeIp = false;
    try {
      const resolved = await dns.lookup('example.com', { all: true });
      isLocalTunFakeIp = resolved.some((entry) => isRfc2544BenchmarkIp(entry.address));
    } catch {
      isLocalTunFakeIp = false;
    }

    if (isLocalTunFakeIp) {
      if (process.env.CI === 'true') {
        throw new Error(
          'Unexpected RFC 2544 fake-IP (198.18.0.0/15) DNS resolution for example.com in CI.',
        );
      }
      // On local non-CI TUN fake-IP hosts, verify SSRF still blocks example.com even when allowHttpFeed is toggled.
      const fakeIpDisabledRes = await request.post(`${BASE_URL}/api/monitors`, {
        headers: sessionHeaders(sid),
        data: {
          name: 'TUN Fake-IP Blocked (off)',
          source: 'http_feed',
          keywords: ['x'],
          targetUrl: 'https://example.com/feed.xml',
        },
      });
      expect(fakeIpDisabledRes.status()).toBe(422);
      expect(
        ((await fakeIpDisabledRes.json()) as { error: { code: string } }).error.code,
      ).toBe('SSRF_BLOCKED');

      await request.patch(`${BASE_URL}/api/workspace/settings`, {
        headers: sessionHeaders(sid),
        data: { allowHttpFeed: true },
      });
      const fakeIpEnabledRes = await request.post(`${BASE_URL}/api/monitors`, {
        headers: sessionHeaders(sid),
        data: {
          name: 'TUN Fake-IP Blocked (on)',
          source: 'http_feed',
          keywords: ['x'],
          targetUrl: 'https://example.com/feed.xml',
        },
      });
      expect(fakeIpEnabledRes.status()).toBe(422);
      expect(
        ((await fakeIpEnabledRes.json()) as { error: { code: string } }).error.code,
      ).toBe('SSRF_BLOCKED');
      return;
    }

    // Valid HTTPS URL rejected with HTTP_FEED_DISABLED while allowHttpFeed = false
    const disabledRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid),
      data: {
        name: 'Valid Feed Disabled',
        source: 'http_feed',
        keywords: ['x'],
        targetUrl: 'https://example.com/feed.xml',
      },
    });
    expect(disabledRes.status()).toBe(422);
    expect(((await disabledRes.json()) as { error: { code: string } }).error.code).toBe(
      'HTTP_FEED_DISABLED',
    );

    // Enable allowHttpFeed, create http_feed monitor, disable allowHttpFeed, then run -> 422 HTTP_FEED_DISABLED with 0 credits deducted
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(sid),
      data: { allowHttpFeed: true },
    });
    const enabledRes = await request.post(`${BASE_URL}/api/monitors`, {
      headers: sessionHeaders(sid),
      data: {
        name: 'Valid Feed Enabled',
        source: 'http_feed',
        keywords: ['release'],
        targetUrl: 'https://example.com/feed.xml',
      },
    });
    expect(enabledRes.status()).toBe(201);
    const feedMonId = ((await enabledRes.json()) as { monitor: { id: string } }).monitor.id;

    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(sid),
      data: { allowHttpFeed: false },
    });

    // PATCH with valid public URL while allowHttpFeed = false -> 422 HTTP_FEED_DISABLED
    const patchDisabledRes = await request.patch(`${BASE_URL}/api/monitors/${feedMonId}`, {
      headers: sessionHeaders(sid),
      data: { targetUrl: 'https://example.com/feed-v2.xml' },
    });
    expect(patchDisabledRes.status()).toBe(422);
    expect(((await patchDisabledRes.json()) as { error: { code: string } }).error.code).toBe(
      'HTTP_FEED_DISABLED',
    );

    const creditsBefore = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) })
    ).json()) as { availableBalance: number }).availableBalance;

    const runDisabledRes = await request.post(
      `${BASE_URL}/api/monitors/${feedMonId}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sid), data: {} },
    );
    expect(runDisabledRes.status()).toBe(422);
    expect(((await runDisabledRes.json()) as { error: { code: string } }).error.code).toBe(
      'HTTP_FEED_DISABLED',
    );

    const creditsAfter = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) })
    ).json()) as { availableBalance: number }).availableBalance;
    expect(creditsAfter).toBe(creditsBefore);
  });

  test('TC-API-08: BYOK secret non-leakage for both sk- and non-sk- custom keys across responses, headers & ledger', async ({
    request,
  }) => {
    const sid = newSessionId('byokleak');
    const signal = ((await (
      await request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(sid) })
    ).json()) as { signals: Array<{ id: string }> }).signals[0]!;

    const creditsBefore = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) })
    ).json()) as { availableBalance: number }).availableBalance;

    const keys = [
      'sk-test-api-7777',
      'custom-gw-tok+42(a)[b]',
    ];

    for (const key of keys) {
      const res = await request.post(
        `${BASE_URL}/api/signals/${signal.id}/triage/stream`,
        {
          headers: sessionHeaders(sid, {
            'x-byok-api-key': key,
            'x-byok-base-url': 'https://169.254.169.254',
          }),
        },
      );
      expect(res.status()).toBe(422);
      const bodyText = await res.text();
      const parsedBody = JSON.parse(bodyText) as { error: { code: string } };
      expect(parsedBody.error.code).toBe('SSRF_BLOCKED');
      const headerDump = JSON.stringify(res.headers());
      const encoded = encodeURIComponent(key);

      expect(bodyText).not.toContain(key);
      expect(bodyText).not.toContain(encoded);
      expect(headerDump).not.toContain(key);
      expect(headerDump).not.toContain(encoded);
    }

    const ledgerText = await (
      await request.get(`${BASE_URL}/api/workspace/ledger`, { headers: sessionHeaders(sid) })
    ).text();
    for (const key of keys) {
      expect(ledgerText).not.toContain(key);
      expect(ledgerText).not.toContain(encodeURIComponent(key));
    }

    const creditsAfter = ((await (
      await request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) })
    ).json()) as { availableBalance: number }).availableBalance;
    expect(creditsAfter).toBe(creditsBefore);
  });

  test('TC-API-09: Exact HITL sequence — untriaged approve (400), invalid approve (400), promote twice (201->200), valid approve sync', async ({
    request,
  }) => {
    const sid = newSessionId('hitl');
    const signalsRes = await request.get(`${BASE_URL}/api/signals`, {
      headers: sessionHeaders(sid),
    });
    const signals = ((await signalsRes.json()) as {
      signals: Array<{ id: string; triage: unknown | null; promotedLeadId: string | null }>;
    }).signals;

    const untriagedList = signals.filter((s) => !s.triage);
    expect(untriagedList.length).toBeGreaterThanOrEqual(2);
    const untriaged = untriagedList[0]!;
    const triagedUnpromoted = untriagedList[1]!;

    // (1) Untriaged approve-reply -> 400
    const untriagedApprove = await request.post(
      `${BASE_URL}/api/signals/${untriaged.id}/approve-reply`,
      {
        headers: sessionHeaders(sid),
        data: {
          draftReply: 'Valid text on an untriaged signal.',
          humanConfirmed: true,
          deliveryChannel: 'manual_copy',
        },
      },
    );
    expect(untriagedApprove.status()).toBe(400);
    expect(((await untriagedApprove.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Triage the second signal so it becomes a triaged-but-unpromoted signal
    const triageStreamRes = await request.post(
      `${BASE_URL}/api/signals/${triagedUnpromoted.id}/triage/stream`,
      { headers: sessionHeaders(sid) },
    );
    expect(triageStreamRes.status()).toBe(200);
    const triageBody = await triageStreamRes.text();
    expect(triageBody).toContain('event: done');

    // (2) Triaged unpromoted invalid approvals -> 400
    for (const badPayload of [
      { draftReply: 'No confirmation here.', humanConfirmed: false, deliveryChannel: 'manual_copy' },
      { draftReply: 'Missing confirmation flag.', deliveryChannel: 'manual_copy' },
      { draftReply: 'TODO reply draft', humanConfirmed: true, deliveryChannel: 'manual_copy' },
    ]) {
      const badRes = await request.post(
        `${BASE_URL}/api/signals/${triagedUnpromoted.id}/approve-reply`,
        { headers: sessionHeaders(sid), data: badPayload },
      );
      expect(badRes.status()).toBe(400);
      expect(((await badRes.json()) as { error: { code: string } }).error.code).toBe(
        'VALIDATION_ERROR',
      );
    }

    // (3) Promote twice -> 201 then 200 alreadyPromoted: true
    const promote1 = await request.post(
      `${BASE_URL}/api/signals/${triagedUnpromoted.id}/promote`,
      { headers: sessionHeaders(sid) },
    );
    expect(promote1.status()).toBe(201);
    const promote1Body = (await promote1.json()) as { leadId: string; alreadyPromoted: boolean };
    expect(promote1Body.alreadyPromoted).toBe(false);

    const promote2 = await request.post(
      `${BASE_URL}/api/signals/${triagedUnpromoted.id}/promote`,
      { headers: sessionHeaders(sid) },
    );
    expect(promote2.status()).toBe(200);
    const promote2Body = (await promote2.json()) as { leadId: string; alreadyPromoted: boolean };
    expect(promote2Body.alreadyPromoted).toBe(true);
    expect(promote2Body.leadId).toBe(promote1Body.leadId);

    // (4) Valid approve-reply -> 200 & syncs linked lead snapshot
    const approvedDraft = 'Thanks for sharing the latency details — happy to send our benchmark notes.';
    const validApprove = await request.post(
      `${BASE_URL}/api/signals/${triagedUnpromoted.id}/approve-reply`,
      {
        headers: sessionHeaders(sid),
        data: {
          draftReply: approvedDraft,
          humanConfirmed: true,
          deliveryChannel: 'manual_copy',
        },
      },
    );
    expect(validApprove.status()).toBe(200);

    const leadDetail = (await (
      await request.get(`${BASE_URL}/api/leads/${promote1Body.leadId}`, {
        headers: sessionHeaders(sid),
      })
    ).json()) as {
      lead: {
        approvedReplySnapshot: string | null;
        replyApprovedAt: string | null;
        replyCopiedAt: string | null;
      };
    };
    expect(leadDetail.lead.approvedReplySnapshot).toBe(approvedDraft);
    expect(leadDetail.lead.replyApprovedAt).toBeTruthy();
    expect(leadDetail.lead.replyCopiedAt).toBeTruthy();
  });

  test('TC-API-10: CSV & JSON export headers, formula escaping & invalid format 400', async ({
    request,
  }) => {
    const sid = newSessionId('export');
    const vectors = [
      "=CMD|' /C calc'!A0",
      '+SUM(1,1)',
      '-2+3',
      '@SUM(A1)',
      '\tcmd',
      '\rcmd',
      '\n=1+1',
      '  @SUM(A1)',
      ' =1',
      '|calc',
    ];

    for (let i = 0; i < vectors.length; i += 1) {
      const createRes = await request.post(`${BASE_URL}/api/leads`, {
        headers: sessionHeaders(sid),
        data: {
          companyOrHandle: `Vec${i}`,
          title: vectors[i]!,
          notes: vectors[i]!,
        },
      });
      expect(createRes.status(), `create vector ${i}`).toBe(201);
    }

    // Invalid format=xml -> 400
    const xmlRes = await request.get(`${BASE_URL}/api/leads/export?format=xml`, {
      headers: sessionHeaders(sid),
    });
    expect(xmlRes.status()).toBe(400);
    expect(((await xmlRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // JSON export headers
    const jsonRes = await request.get(`${BASE_URL}/api/leads/export?format=json`, {
      headers: sessionHeaders(sid),
    });
    expect(jsonRes.status()).toBe(200);
    expect(jsonRes.headers()['content-disposition']).toContain('attachment');
    expect(jsonRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(jsonRes.headers()['cache-control']).toBe('private, no-store');

    // CSV export headers + formula neutralization
    const csvRes = await request.get(`${BASE_URL}/api/leads/export?format=csv`, {
      headers: sessionHeaders(sid),
    });
    expect(csvRes.status()).toBe(200);
    expect(csvRes.headers()['content-disposition']).toContain('attachment');
    expect(csvRes.headers()['x-content-type-options']).toBe('nosniff');
    expect(csvRes.headers()['cache-control']).toBe('private, no-store');

    const csvText = await csvRes.text();
    expect(csvText).toContain('"\'=CMD|\' /C calc\'!A0"');
    expect(csvText).toContain('"\'+SUM(1,1)"');
    expect(csvText).toContain('"\'-2+3"');
    expect(csvText).toContain('"\'@SUM(A1)"');
    expect(csvText).toContain('"\'\tcmd"');
    expect(csvText).toContain('"\'\ncmd"');
    expect(csvText).toContain('"\'\n=1+1"');
    expect(csvText).toContain('"\'  @SUM(A1)"');
    expect(csvText).toContain('"\' =1"');
    expect(csvText).toContain('"\'|calc"');
    expect(csvText).toContain('\r\n');
  });

  test('TC-API-11: Same-session cross-tenant POST /api/jobs/process drains active tenant only', async ({
    request,
  }) => {
    const sid = newSessionId('proc');

    // Enqueue 3 jobs in CloudPulse
    const cpMonitors = ((await (
      await request.get(`${BASE_URL}/api/monitors`, { headers: sessionHeaders(sid) })
    ).json()) as { monitors: Array<{ id: string; source: string }> }).monitors.filter(
      (m) => m.source !== 'http_feed',
    );
    const cpJobIds: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await request.post(
        `${BASE_URL}/api/monitors/${cpMonitors[0]!.id}/run?mode=enqueue_only`,
        { headers: sessionHeaders(sid), data: {} },
      );
      expect(r.status()).toBe(201);
      cpJobIds.push(((await r.json()) as { job: { id: string } }).job.id);
    }

    // Switch SAME session to MetricForge and enqueue 1 job
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeTenantId: 'tenant_metricforge' },
    });
    const mfMonitors = ((await (
      await request.get(`${BASE_URL}/api/monitors`, { headers: sessionHeaders(sid) })
    ).json()) as { monitors: Array<{ id: string; source: string }> }).monitors.filter(
      (m) => m.source !== 'http_feed',
    );
    const mfRunRes = await request.post(
      `${BASE_URL}/api/monitors/${mfMonitors[0]!.id}/run?mode=enqueue_only`,
      { headers: sessionHeaders(sid), data: {} },
    );
    expect(mfRunRes.status()).toBe(201);
    const mfJobId = ((await mfRunRes.json()) as { job: { id: string } }).job.id;

    // Switch SAME session back to CloudPulse
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeTenantId: 'tenant_cloudpulse' },
    });

    // Invalid maxJobs -> 400 VALIDATION_ERROR
    const badMax = await request.post(`${BASE_URL}/api/jobs/process`, {
      headers: sessionHeaders(sid),
      data: { maxJobs: 50 },
    });
    expect(badMax.status()).toBe(400);
    expect(((await badMax.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // Process max 2 CloudPulse jobs (must strictly drain 2, leaving 1 queued)
    const procRes = await request.post(`${BASE_URL}/api/jobs/process`, {
      headers: sessionHeaders(sid),
      data: { maxJobs: 2 },
    });
    expect(procRes.status()).toBe(200);
    const procBody = (await procRes.json()) as { processedCount: number };
    expect(procBody.processedCount).toBe(2);

    const cpRemainingQueued = (
      (await (
        await request.get(`${BASE_URL}/api/jobs?status=queued`, {
          headers: sessionHeaders(sid),
        })
      ).json()) as { jobs: Array<{ id: string }> }
    ).jobs.filter((j) => cpJobIds.includes(j.id));
    expect(cpRemainingQueued.length).toBe(1);

    // Switch back to MetricForge -> its queued job MUST still be queued
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeTenantId: 'tenant_metricforge' },
    });
    const mfJobsAfter = ((await (
      await request.get(`${BASE_URL}/api/jobs?status=queued`, {
        headers: sessionHeaders(sid),
      })
    ).json()) as { jobs: Array<{ id: string; status: string }> }).jobs;
    expect(mfJobsAfter.some((j) => j.id === mfJobId && j.status === 'queued')).toBe(true);
    expect(cpJobIds.length).toBe(3);
  });

  test('TC-API-12: ILIKE wildcard escaping, ledger reconciliation & session reset baseline restoration', async ({
    request,
  }) => {
    const sid = newSessionId('reset');

    // Wildcard queries must match literally, not return all records
    const [allSigRes, pctSigRes, allLeadRes, underLeadRes] = await Promise.all([
      request.get(`${BASE_URL}/api/signals`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/signals?q=%25`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/leads`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/leads?q=_`, { headers: sessionHeaders(sid) }),
    ]);
    const allSigCount = ((await allSigRes.json()) as { signals: unknown[] }).signals.length;
    const pctSigCount = ((await pctSigRes.json()) as { signals: unknown[] }).signals.length;
    const allLeadCount = ((await allLeadRes.json()) as { leads: unknown[] }).leads.length;
    const underLeadCount = ((await underLeadRes.json()) as { leads: unknown[] }).leads.length;
    expect(pctSigCount).toBeLessThan(allSigCount);
    expect(underLeadCount).toBeLessThan(allLeadCount);

    // Mutate state & verify reconciliation
    await request.patch(`${BASE_URL}/api/workspace/settings`, {
      headers: sessionHeaders(sid),
      data: { monthlyCreditCap: 700 },
    });
    await request.patch(`${BASE_URL}/api/session`, {
      headers: sessionHeaders(sid),
      data: { activeTenantId: 'tenant_metricforge', activeRole: 'Analyst' },
    });

    const [creditsRes, ledgerRes] = await Promise.all([
      request.get(`${BASE_URL}/api/workspace/credits`, { headers: sessionHeaders(sid) }),
      request.get(`${BASE_URL}/api/workspace/ledger`, { headers: sessionHeaders(sid) }),
    ]);
    const credits = (await creditsRes.json()) as {
      availableBalance: number;
      reservedBalance: number;
    };
    const ledger = (await ledgerRes.json()) as {
      summary: { sumDeltaAvailable: number; sumDeltaReserved: number };
      reconciliation: { availableMatches: boolean; reservedMatches: boolean };
    };
    expect(ledger.summary.sumDeltaAvailable).toBe(credits.availableBalance);
    expect(ledger.summary.sumDeltaReserved).toBe(credits.reservedBalance);
    expect(ledger.reconciliation.availableMatches).toBe(true);
    expect(ledger.reconciliation.reservedMatches).toBe(true);

    // Reset session restores baseline CloudPulse / Owner / 250 credits
    const resetRes = await request.post(`${BASE_URL}/api/session/reset`, {
      headers: sessionHeaders(sid),
    });
    expect(resetRes.status()).toBe(200);
    const resetBody = (await resetRes.json()) as {
      reset: boolean;
      activeTenantId: string;
      activeRole: string;
      creditAccount: { availableBalance: number; reservedBalance: number };
    };
    expect(resetBody.reset).toBe(true);
    expect(resetBody.activeTenantId).toBe('tenant_cloudpulse');
    expect(resetBody.activeRole).toBe('Owner');
    expect(resetBody.creditAccount.availableBalance).toBe(250);
    expect(resetBody.creditAccount.reservedBalance).toBe(0);
  });
});
