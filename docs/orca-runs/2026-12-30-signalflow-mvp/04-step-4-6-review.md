# Step 4.6B — Independent Code Review: Thin REST/SSE API Layer & Session Security

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.6B — Independent Read-Only Diff Review (High-Risk REST/SSE API & Session Security)
- **Scope**: 27 files (`src/core/index.ts`, `src/lib/api/{session,http,memory-worker}.ts`, all 22 `src/app/api/**/route.ts` files, and `tests/unit/api-route-handlers.test.ts`)
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Section 2.5 & Step 4.6), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UNIT-17`, `TC-API-01`..`12`, `TC-EVAL-06`)
- **Verification Snapshot**: `npm run typecheck` (pass), `npm run lint` (pass), `npx vitest run tests/unit/api-route-handlers.test.ts` (16/16 passing), static hygiene scan across all 27 files (zero `next/headers`, zero `vi.mock`/`jest.mock`, zero personal paths, zero secrets, zero non-English text).

---

## Checklist Summary

| Audit Area | Status | Notes |
| --- | :---: | --- |
| Session & Same-Origin Security (`src/lib/api/session.ts`, `src/lib/api/http.ts`) | **Partial** | Zero `next/headers`, strict `x-demo-session-id` regex & non-fixation, `crypto.randomBytes(16)` cookie minting with HTTPS-only `Secure`, validated `sf_pg_ctx` with zero `MemoryWorld` in Postgres mode, strict `Origin` spoof blocking (`null`/prefix/scheme) before rate-limit/credits, 64 KiB streaming body cap, `Cache-Control: private, no-store`. **Gap**: two routes still allocate `MemoryWorld` on malformed requests before stateless validation (`FINDING-2`). |
| All 25 Endpoints & 7-Step Pre-Flight Order | **Partial** | All 22 route files export `runtime = 'nodejs'` and `dynamic = 'force-dynamic'`, await `context.params`, enforce server-side RBAC `403` (including Owner-only settings & Postgres reset while keeping Viewer unblocked on `PATCH /api/session` and memory reset), return cross-tenant `404` without `409` oracles, scrub `/api/health` PG `503` errors, and emit safe CSV/JSON export headers. **Gap**: unhandled promise rejection paths during SSE abort/error refund teardown (`FINDING-1`) and pre-session validation gaps (`FINDING-2`). |
| Memory Worker, Core Barrel & Tests | **Partial** | `src/core/index.ts` is 100% framework-agnostic; `src/lib/api/memory-worker.ts` coalesces `.unref()` timers with strict epoch + `AbortSignal` isolation; `tests/unit/api-route-handlers.test.ts` uses zero `vi.mock`/`jest.mock`. **Gap**: `TC-API-11` handler test omits an expired-lease cross-tenant `MetricForge` job check (`FINDING-3`). |

---

## Findings

### [MAJOR] `src/app/api/signals/[id]/triage/stream/route.ts:74, 117-127` — Unhandled Promise Rejection Risk in SSE Abort & Error Refund Teardown

- **Root Cause**:
  1. At `src/app/api/signals/[id]/triage/stream/route.ts:74`, `triggerAbort` invokes `void prepared.settleOrRefundOnce(reason);` with no `.catch()` handler. If the backing storage (for example, PostgreSQL during a connection drop or pool exhaustion) rejects `refundReservation`, Node 22 raises an unhandled promise rejection, which terminates the server process by default.
  2. At `src/app/api/signals/[id]/triage/stream/route.ts:117-127`, `.catch(async (err) => { await prepared.settleOrRefundOnce(...); logger.error(...); })` awaits `prepared.settleOrRefundOnce(...)` without an inner `try/catch`. Because `AiTriageService`'s `prepared.run()` already catches all domain/stream errors internally and only rejects if `refundOnce()` itself rejected, awaiting the memoized rejected `refundPromise` on line `118` immediately re-throws before `logger.error` executes on line `121`, leaving the `void prepared.run(...).catch(...).finally(...)` chain with an unhandled rejection.
- **Concrete Fix**:
  1. In `triggerAbort` (`src/app/api/signals/[id]/triage/stream/route.ts:74`), attach a scrubbed error handler:
     ```ts
     void prepared.settleOrRefundOnce(reason).catch((err) => {
       logger.error(
         'Failed to refund triage reservation on stream abort',
         { tenantId: ctx.tenantId, signalId: id, err },
         secrets,
       );
     });
     ```
  2. In `start()`'s `.catch(...)` (`src/app/api/signals/[id]/triage/stream/route.ts:117-127`), wrap `await prepared.settleOrRefundOnce(...)` in an inner `try { ... } catch (refundErr) { logger.error('Failed to refund triage reservation after stream error', { tenantId: ctx.tenantId, signalId: id, err: refundErr }, secrets); }` so the promise chain never rejects unhandled and the original `err` is still logged with `secrets` scrubbed.

### [MAJOR] `src/app/api/leads/export/route.ts:10-17` & `src/app/api/signals/[id]/triage/stream/route.ts:29-62` — Malformed Requests Allocate `MemoryWorld` Sessions Before Stateless Validation

- **Root Cause**:
  Step 4.6 requires zero `MemoryWorld` session allocation on `/api/health` or malformed requests, and places stateless validation strictly before session resolution in `STORAGE_DRIVER=memory` mode:
  1. In `src/app/api/leads/export/route.ts:10-17`, `format` (`csv` | `json`) is read on line `10` (`url.searchParams.get('format') ?? 'csv'`) but not validated until `CrmService.exportLeads(...)` on line `16`, **after** `await resolveApiSession(request)` on line `12`. A cookieless request such as `GET /api/leads/export?format=xml` allocates a full seeded `MemoryWorld` entry in `MemorySessionStore` before failing with `400 VALIDATION_ERROR` (unlike `GET /api/monitors`, `GET /api/jobs`, `GET /api/signals`, `GET /api/leads`, and `GET /api/workspace/ledger`, which all validate query parameters prior to `resolveApiSession`).
  2. In `src/app/api/signals/[id]/triage/stream/route.ts:29-62`, stateless `x-byok-model` validation (`validateByokModel`) executes only inside `triageService.prepareTriageStream(...)` on line `53`, **after** `await resolveApiSession(request)` on line `34`. A cookieless request carrying a malformed or secret-bearing `x-byok-model` header allocates a `MemoryWorld` entry before returning `400 VALIDATION_ERROR`.
- **Concrete Fix**:
  1. In `src/app/api/leads/export/route.ts`, validate `format` before calling `resolveApiSession(request)`:
     ```ts
     const EXPORT_FORMATS = ['csv', 'json'] as const;
     const format =
       parseQueryEnum(url.searchParams.get('format'), EXPORT_FORMATS, 'format') ??
       'csv';
     ```
  2. In `src/app/api/signals/[id]/triage/stream/route.ts`, import `validateByokModel` from `@/core` and validate `model` during Step 1 (immediately after `assertEmptyOrBoundedBody(request)` and before `assertSameOrigin(request)` / `resolveApiSession(request)`):
     ```ts
     if (model !== undefined && model.length > 0) {
       validateByokModel(model, apiKey);
     }
     ```
  3. Add regression assertions in `tests/unit/api-route-handlers.test.ts` verifying `getMemorySessionStore().getSessionCount() === 0` after cookieless `GET /api/leads/export?format=xml` and cookieless `POST /api/signals/sig_cp_06/triage/stream` with an invalid `x-byok-model`.

### [MINOR] `tests/unit/api-route-handlers.test.ts:2299-2369` — `TC-API-11` Handler Test Missing Cross-Tenant Expired-Lease Assertion

- **Root Cause**:
  `TC-API-11` in `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` explicitly states that handler unit tests must verify `POST /api/jobs/process` leaves **both** `MetricForge` queued jobs **and** expired-lease (`running` with `lease_expires_at < now`) `MetricForge` jobs untouched when processing `CloudPulse` in the same session. While `src/app/api/jobs/process/route.ts:51` does pass `tenantId: ctx.tenantId` into `drainQueuedJobs` (which forwards it to `reclaimExpiredLeases`), `tests/unit/api-route-handlers.test.ts:2299-2369` currently asserts only that the `MetricForge` `queued` job remains untouched and does not cover an expired-lease `MetricForge` job.
- **Concrete Fix**:
  In `tests/unit/api-route-handlers.test.ts` inside the `TC-API-11` test, enqueue a second `MetricForge` job in the same session, claim it via `entry.adapter.claimNextQueuedJobRow` with an already-expired `leaseExpiresAt` (e.g., `new Date(Date.now() - 60_000)`), run `POST /api/jobs/process` as `CloudPulse`, and assert `procJson.reclaimedCount === 0` and that the expired `MetricForge` job remains in `status: 'running'` (not reclaimed across tenants).

---

VERDICT: REVISE


---

## Round 2 Recheck

- **Stage**: Step 4.6B Recheck — Independent Zero-Context Verification of Round 1 Findings
- **Inspected Files**:
  - `src/app/api/signals/[id]/triage/stream/route.ts`
  - `src/app/api/leads/export/route.ts`
  - `tests/unit/api-route-handlers.test.ts`
- **Verification Snapshot**: `npm run typecheck` (pass), `npm run lint` (pass), `npx vitest run tests/unit/api-route-handlers.test.ts` (18/18 passing), `npm run test:unit` (11/11 files, 105/105 passing), `npm run build` (pass), static hygiene scan across all 3 files (zero `next/headers` imports, zero `vi.mock`/`jest.mock`, zero personal paths, zero secrets, zero non-English text).

### Finding-by-Finding Closure Verification

1. **[MAJOR] CLOSED — Unhandled Promise Rejection Risk in SSE Abort & Error Refund Teardown (`src/app/api/signals/[id]/triage/stream/route.ts:101-112, 154-174, 186-204`)**
   - `triggerAbort` now attaches `.catch((err) => logger.error('Failed to refund triage reservation on stream abort', { tenantId: ctx.tenantId, signalId: id, err }, secrets))` to `prepared.settleOrRefundOnce(reason)`.
   - `ReadableStream` `start()` `.catch(...)` wraps `await prepared.settleOrRefundOnce(...)` in an inner `try/catch` that logs refund failures with `secrets` scrubbed before logging the original stream error, preventing memoized rejection re-throws.
   - `ReadableStream` `cancel()` likewise guards `await prepared.settleOrRefundOnce(...)` in `try/catch` with `secrets`-scrubbed logging.
   - Regression coverage verified in `tests/unit/api-route-handlers.test.ts:2589-2681` using a fault-injecting `Proxy` over real `MemoryStorageAdapter` (zero `vi.mock`), asserting zero `unhandledRejection` events, refund failure log presence, and complete scrubbing of non-`sk-` `CUSTOM_NON_SK_KEY` on combined `request.signal` abort + `body.cancel()`.

2. **[MAJOR] CLOSED — Pre-Session Stateless Validation Preventing Malformed `MemoryWorld` Allocation (`src/app/api/leads/export/route.ts:8-18` & `src/app/api/signals/[id]/triage/stream/route.ts:21-65`)**
   - `src/app/api/leads/export/route.ts` now validates `format` (`['csv', 'json']`, defaulting to `'csv'`) via `parseQueryEnum` strictly before `resolveApiSession(request)`.
   - `src/app/api/signals/[id]/triage/stream/route.ts` now executes `assertStatelessByokHeaderFormats(model, baseUrl, apiKey)` immediately after `assertEmptyOrBoundedBody(request)` and before `assertSameOrigin(request)` / `resolveApiSession(request)`, validating `x-byok-model` via `validateByokModel` (`400 VALIDATION_ERROR`, secret-scrubbed) and syntactically malformed/oversize `x-byok-base-url` (`422 SSRF_BLOCKED`, secret-scrubbed) while preserving the canonical 7-step pre-flight order (Same-Origin `403` -> RBAC `403` -> Tenant `404` -> Rate Limit `429` -> SSRF `422`) for valid-syntax private-IP URLs.
   - Regression coverage verified in `tests/unit/api-route-handlers.test.ts:2546-2587`, asserting `getMemorySessionStore().getSessionCount() === 0` after cookieless `GET /api/leads/export?format=xml`, secret-bearing `x-byok-model`, and syntactically malformed `x-byok-base-url`.

3. **[MINOR] CLOSED — `TC-API-11` Cross-Tenant Expired-Lease Assertion (`tests/unit/api-route-handlers.test.ts:2319-2399`)**
   - The `TC-API-11` test now enqueues two `MetricForge` jobs in the same session, claims one via `sessionEntry.adapter.claimNextQueuedJobRow` with an already-expired `leaseExpiresAt` (`Date.now() - 60_000`), runs `POST /api/jobs/process` (`maxJobs: 2`) as `CloudPulse`, and explicitly asserts `procJson.processedCount === 2`, `procJson.reclaimedCount === 0`, the remaining queued `MetricForge` job stays `'queued'`, and the expired-lease `MetricForge` job stays `'running'`.

### Regression & Hygiene Check
- Zero new issues or regressions found across the modified routes, pre-flight ordering, secret scrubbing, and test suite.

VERDICT: CLEAN
