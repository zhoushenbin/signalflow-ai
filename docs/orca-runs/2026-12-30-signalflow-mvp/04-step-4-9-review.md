# Step 4.9B — Independent Review of Playwright 3-Layer Test Suite & App Icon

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.9B (Playwright 3-Layer Test Suite Diff Review)
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Step 4.9), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UI-01..12`, `TC-API-01..12`, `TC-EVAL-01..06`, Section 5)
- **Files Audited**:
  - `playwright.config.ts`
  - `src/app/icon.svg`
  - `tests/pages/app-shell.page.ts`, `tests/pages/overview.page.ts`, `tests/pages/monitors.page.ts`, `tests/pages/competitors.page.ts`, `tests/pages/triage.page.ts`, `tests/pages/pipeline.page.ts`, `tests/pages/workspace.page.ts`
  - `tests/e2e/full-saas-flows.spec.ts`
  - `tests/api/contract-security.spec.ts`
  - `tests/evals/ai-triage-evals.spec.ts`

---

## Audit Summary by Checklist Area

1. **Determinism & Anti-Flakiness**: **PASS**
   - `playwright.config.ts` pins `PORT=3101`, `HOSTNAME=127.0.0.1`, `STORAGE_DRIVER=memory`, `url: 'http://127.0.0.1:3101/api/health'`, `reuseExistingServer: false`, `PLAYWRIGHT_CHROME_CHANNEL` env fallback, `forbidOnly: !!process.env.CI`, `workers: 1`, and isolates all three projects (`ui-e2e`, `api-contract`, `ai-evals`).
   - Zero `waitForTimeout` sleeps, zero `page.route()` business-API stubs, and zero `.skip` / `.only` / `.todo` markers across `tests/`.
   - `TC-UI-05` uses a deterministic negative-event `page.waitForRequest(..., { timeout: 2400 })` check to verify `/api/jobs` polling stops cleanly once idle.

2. **Real Browser, Security & AI Eval Checks**: **MOSTLY PASS (Gaps Listed Below)**
   - `TC-UI-01` checks zero `console.error`, `pageerror`, React hydration mismatch warnings, and Recharts `width(-1)`/`height(-1)` warnings across all 6 pages in both Light and Dark modes.
   - `TC-UI-02` verifies Desktop (`1440x900`) and Mobile (`390x844`) zero horizontal overflow across all 6 pages plus 6 mobile bottom-nav touch targets (`height >= 44px`).
   - `TC-UI-11` verifies `type="password"`, `autocomplete="off"`, `spellcheck="false"`, zero `sk-test-ui-9999` across `localStorage`, `sessionStorage`, `document.cookie`, `location.href`, and `indexedDB.databases()`, and full state reset on tab reload.
   - `TC-API-07` non-CI local macOS TUN `198.18.0.0/15` DNS probe branch (`tests/api/contract-security.spec.ts:5-11,1003-1046`) is airtight: it checks strictly for RFC 2544 (`198.18.0.0/15`), hard-fails unconditionally via `throw new Error(...)` when `process.env.CI === 'true'`, and leaves `src/core/shared/ssrf.ts` completely untouched (`git diff -- src/core/shared/ssrf.ts` is empty).
   - `TC-API-08` tests both synthetic `sk-test-api-7777` and non-`sk-` custom gateway key `custom-gw-tok+42(a)[b]` across response body, headers, and `/api/workspace/ledger` (raw and `encodeURIComponent`), verifying balance remains unchanged.
   - `TC-EVAL-01..05` sweep all 5 core sources (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`) asserting strict SSE frame ordering (`meta -> delta+ -> result -> done`), `TriageResultSchema.parse()`, intent-to-priority and bounds invariants, zero banned placeholders via `findBannedPlaceholder` (all 7 locked tokens verified in `src/core/ai/schema.ts`), and exact `-2` credit reserve/commit ledger pairs.

3. **Hygiene**: **PASS**
   - `src/app/icon.svg` contains only static `<svg>`, `<rect>`, and `<path>` elements with zero external URLs, scripts, or event handlers.
   - `playwright.config.ts` and all files under `tests/` contain zero personal home-directory paths, zero real secrets, and clean English synthetic B2B fixtures only.

4. **Contract Fidelity**: **REVISE (2 MAJOR, 4 MINOR findings)**

---

## Findings

### 1. `[MAJOR]` `tests/e2e/full-saas-flows.spec.ts:577-631` — `TC-UI-12` Never Mutates CloudPulse Jobs/Leads/Credits Before `Reset Demo` (Vacuous Reset Assertions) & Skips Dark-Mode Error Collector
- **Root Cause**:
  - `03-test-contract.md` (`TC-UI-12`) requires: *"Given modified tenant (`MetricForge`), modified settings, extra jobs/leads, and Dark mode toggled via `theme-toggle`. When reloading the page, verifying `html.dark` persists (cross-checking all 6 Dark-mode routes cleanly per `TC-UI-01`), and clicking `reset-demo-btn` (or `workspace-reset-demo-btn`). Then `html.dark` persists across reload; `Reset Demo` restores `CloudPulse DevTools`, `Owner` role, `250` credits, and baseline monitor/signal/lead/job counts cleanly."*
  - In `tests/e2e/full-saas-flows.spec.ts:593-612`, the test only toggles Dark mode, switches to `MetricForge Analytics`, and updates `MetricForge`'s `monthlyCapInput` to `450` (even leaving an unaddressed comment at line 599: `// Also run a monitor inside CloudPulse? Keep MetricForge mutated + Dark mode`). It never creates extra jobs or leads, never mutates `CloudPulse`'s credits/monitors/signals/leads/role, and never checks after reset that `MetricForge`'s `monthlyCreditCap` returned from `450` to `300`. As a result, lines 618-621 (`creditsRemaining === 250`, `activeSignals`, `qualifiedLeads`, `queueHealth.total`) pass vacuously even if `Reset Demo` only switched the active tenant back to `CloudPulse` without actually wiping state.
  - Additionally, the post-reload 6-route Dark-mode sweep (`lines 605-610`) does not attach `createRuntimeErrorCollector(page)` to verify zero runtime/hydration/Recharts errors after reload per `TC-UI-01`.
- **Concrete Fix**:
  - Capture baseline counts for `CloudPulse` monitors (`GET /api/monitors`), leads (`GET /api/leads`), and overview (`GET /api/overview`) before mutating.
  - Mutate `CloudPulse` state before reset (create a monitor and trigger a run so credits drop below `250` and monitor/job/signal counts increase, plus create a manual lead via `POST /api/leads`), then switch to `MetricForge Analytics`, switch role to `Analyst` or keep `Owner` to update `monthlyCapInput` to `450`, and toggle Dark mode.
  - Attach `createRuntimeErrorCollector(page)` around the post-reload 6-route Dark-mode sweep and call `collector.assertClean(...)`.
  - After `resetDemoViaShell()`, assert `CloudPulse` restored `creditsRemaining === 250`, exact baseline monitor/signal/lead/job counts, `activeTenantId === 'tenant_cloudpulse'`, `activeRole === 'Owner'`, and verify `MetricForge` settings were restored to `monthlyCreditCap === 300`.

### 2. `[MAJOR]` `tests/api/contract-security.spec.ts:1048-1089` — `TC-API-07` Omits Non-TUN `PATCH /api/monitors/[id]` `422 HTTP_FEED_DISABLED` Assertion
- **Root Cause**:
  - `03-test-contract.md` (`TC-API-07`) explicitly requires: *"valid public URL returns `422 HTTP_FEED_DISABLED` when disabled (including `PATCH` and `run` pre-flight with `0` credit deduction)."*
  - In the non-TUN branch (`tests/api/contract-security.spec.ts:1048-1089`), `POST /api/monitors` (`line 1049`) and `POST /api/monitors/${feedMonId}/run?mode=enqueue_only` (`line 1081`) are checked for `422 HTTP_FEED_DISABLED`, but `PATCH /api/monitors/${feedMonId}` with a valid public URL while `allowHttpFeed = false` is omitted (`PATCH` is only invoked with SSRF-blocked URLs at lines 965-971).
- **Concrete Fix**:
  - Immediately after disabling `allowHttpFeed: false` (`line 1075`) on the newly created `feedMonId`, send `PATCH /api/monitors/${feedMonId}` with `{ targetUrl: 'https://example.com/feed-v2.xml' }` and assert `status === 422` and `error.code === 'HTTP_FEED_DISABLED'`.

### 3. `[MINOR]` `tests/api/contract-security.spec.ts:1375-1389` — `TC-API-11` Weakened `processedCount <= 2` Allows Zero-Drain Pass & Omits `VALIDATION_ERROR` Code
- **Root Cause**:
  - In `TC-API-11`, 3 `CloudPulse` jobs are enqueued via `?mode=enqueue_only` (`lines 1344-1352`), then `POST /api/jobs/process` is called with `{ maxJobs: 2 }`. Line 1388 asserts only `expect(procBody.processedCount).toBeLessThanOrEqual(2);`, which would still pass if `processedCount` were `0` (queue draining completely broken).
  - Line 1378 (`badMax`) checks `status === 400` without verifying `error.code === 'VALIDATION_ERROR'`.
- **Concrete Fix**:
  - Assert `((await badMax.json()) as { error: { code: string } }).error.code === 'VALIDATION_ERROR'`.
  - Assert `expect(procBody.processedCount).toBe(2)` (or `>= 1` and `<= 2`, and specifically `2` given 3 freshly enqueued jobs) and confirm via `GET /api/jobs?status=queued` that 1 `CloudPulse` job remains `queued` while `mfJobId` in `MetricForge` remains `queued`.

### 4. `[MINOR]` `tests/api/contract-security.spec.ts:555,597,623,656,1119` — Missing Locked Error-Code Assertions in `TC-API-05` (`IDEMPOTENCY_KEY_CONFLICT`) & `TC-API-08` (`SSRF_BLOCKED`)
- **Root Cause**:
  - In `TC-API-05`, all four payload-mismatch assertions (`monConflict` at `line 555`, `runAConflict` at `line 597`, `leadConflict` at `line 623`, and `retryConflict` at `line 656`) check `.toBe(409)` without asserting `error.code === 'IDEMPOTENCY_KEY_CONFLICT'`. For `retryConflict` (`line 656`) specifically, `409` is also emitted for `JOB_NOT_RETRYABLE` and `IDEMPOTENCY_IN_PROGRESS`, so omitting the code assertion risks masking a wrong `409` reason.
  - In `TC-API-08` (`line 1119`), `expect(res.status()).toBe(422)` checks status only without asserting `error.code === 'SSRF_BLOCKED'` as required by `03-test-contract.md` (`TC-API-08`).
- **Concrete Fix**:
  - Parse JSON error bodies and assert `error.code === 'IDEMPOTENCY_KEY_CONFLICT'` on all four conflict checks in `TC-API-05`.
  - Parse `bodyText` in `TC-API-08` and assert `error.code === 'SSRF_BLOCKED'` alongside the zero-secret-leak checks.

### 5. `[MINOR]` `tests/api/contract-security.spec.ts:290-303` — `TC-API-03` Does Not Verify Actionable `MetricForge` Jobs Remained Untouched After Cross-Tenant Attempts
- **Root Cause**:
  - `03-test-contract.md` (`TC-API-03`) states: *"every cross-tenant ID lookup unconditionally returns `404 NOT_FOUND` (zero `403`/`409` status oracle) with actionable `MetricForge` jobs untouched."*
  - After sending cross-tenant `cancel`/`retry` calls against `mfQueuedJobId` and `mfDeadJob.id` (`lines 290-303`), the test never switches back to `tenant_metricforge` to confirm `mfQueuedJobId` is still `queued` and `mfDeadJob.id` still has `status === 'dead_letter'` and `retriedByJobId === null`.
- **Concrete Fix**:
  - Switch `sidA` back to `tenant_metricforge` (before or after the remaining `CloudPulse` assertions) and query `GET /api/jobs` to verify `mfQueuedJobId` is still `queued` and `mfDeadJob.id` still has `status === 'dead_letter'` and `retriedByJobId === null`.

### 6. `[MINOR]` `tests/pages/app-shell.page.ts:113-128` & `tests/e2e/full-saas-flows.spec.ts:27-51,114-129` — Vacuous External-Link Helper & Missing Positive Data Assertions in `TC-UI-01` / `TC-UI-03`
- **Root Cause**:
  - `assertSafeExternalLinks` (`tests/pages/app-shell.page.ts:113-128`) selects only `a[target="_blank"]` and does not assert `count > 0`. If external signal links disappeared or rendered without `target="_blank"` (e.g., an unguarded `<a href="javascript:...">`), the loop would execute `0` times and pass silently.
  - `TC-UI-01` (`tests/e2e/full-saas-flows.spec.ts:27-51`) requires *"each route renders its exact root `data-testid` (...), populated non-empty live data"*, but only asserts populated data on `/`, checking only root `data-testid` visibility on `/monitors`, `/competitors`, `/triage`, `/pipeline`, and `/workspace`.
  - `TC-UI-03` (`tests/e2e/full-saas-flows.spec.ts:114-129`) only asserts negative `not.toContainText('TraceGrid')` on `/monitors`, `/triage`, and `/pipeline` after switching to `MetricForge Analytics`, without asserting positive MetricForge records rendered on those three pages.
- **Concrete Fix**:
  - In `assertSafeExternalLinks`, assert `count > 0` for `a[target="_blank"]` inside `overview-high-intent-list` and `triage-detail-pane`, and verify that every non-relative `<a href>` (not starting with `/`) inside the container carries `target="_blank"`, `noopener`, `noreferrer`, and an `http://` or `https://` protocol.
  - In `TC-UI-01`, assert at least one populated live-data element per route (e.g., `[data-testid^="monitor-card-"]` on `/monitors`, `competitor-summary-grid` cards on `/competitors`, `[data-testid^="signal-item-"]` on `/triage`, `[data-testid^="lead-card-"]` on `/pipeline`, and `credit-balance-value` on `/workspace`).
  - In `TC-UI-03`, assert positive MetricForge records exist on `/monitors` (e.g., `ChartVortex` or `>= 1` monitor card), `/triage` (`>= 1` signal item), and `/pipeline` (`>= 1` lead card) in addition to `not.toContainText('TraceGrid')`.

---

VERDICT: REVISE

---

## Round 2 Recheck

- **Stage**: Step 4.9B Recheck (Playwright Test Suite Closure Verification)
- **Inspected Files**:
  - `tests/pages/app-shell.page.ts`
  - `tests/e2e/full-saas-flows.spec.ts`
  - `tests/api/contract-security.spec.ts`
- **Verification Executed**:
  - `npm run typecheck` — PASS (`0` errors)
  - `npm run lint` — PASS (`0` errors)
  - `PLAYWRIGHT_CHROME_CHANNEL=chrome npm run test:e2e` — PASS (`26/26` passed across `ui-e2e`, `api-contract`, and `ai-evals` in `28.0s`)
  - Hygiene & non-regression check: `git diff -- src/` is empty (including `src/core/shared/ssrf.ts`), zero `waitForTimeout` calls, zero `page.route()` stubs, zero `.only`/`.skip`/`.todo` markers across `tests/e2e/`, `tests/api/`, `tests/evals/`, and `tests/pages/`, and zero personal filesystem paths.

### Finding-by-Finding Closure Verification

1. **`[MAJOR]` Finding 1 (`TC-UI-12` vacuous reset & missing dark-mode reload collector)** — **CLOSED**
   - `tests/e2e/full-saas-flows.spec.ts:579-737` now captures `CloudPulse` baseline overview, monitor count, and lead count; genuinely mutates `CloudPulse` by creating and running a new Reddit monitor (`-3` credits, `+1` monitor, `+1` completed job) and creating a manual `TempResetCorp` lead (`+1` lead); explicitly asserts divergence before reset (`creditsRemaining < 250`, `queueHealth.total > baseline`, `+1` monitor, `+1` lead); switches to Dark mode, `MetricForge Analytics` (`monthlyCapInput = 450`), and `Analyst` role; wraps the post-reload 6-route Dark-mode sweep in `createRuntimeErrorCollector(page)` with `collector.assertClean(...)`; and after `resetDemoViaShell()` verifies exact restoration of `CloudPulse` (`creditsRemaining === 250`, baseline signal/lead/monitor/job counts, `TempResetCorp` absent, `activeTenantId === 'tenant_cloudpulse'`, `activeRole === 'Owner'`) plus `MetricForge` (`monthlyCreditCap === 300`).

2. **`[MAJOR]` Finding 2 (`TC-API-07` missing non-TUN `PATCH /api/monitors/[id]` `422 HTTP_FEED_DISABLED`)** — **CLOSED**
   - `tests/api/contract-security.spec.ts:1099-1106` now sends `PATCH /api/monitors/${feedMonId}` with `{ targetUrl: 'https://example.com/feed-v2.xml' }` immediately after disabling `allowHttpFeed: false` and asserts `status === 422` and `error.code === 'HTTP_FEED_DISABLED'`, followed by the `run` pre-flight `422 HTTP_FEED_DISABLED` and `0` credit deduction check. The non-CI TUN fake-IP guard remains strictly scoped to RFC 2544 (`198.18.0.0/15`) and hard-fails unconditionally when `process.env.CI === 'true'`.

3. **`[MINOR]` Finding 3 (`TC-API-11` weakened `processedCount <= 2` & missing `VALIDATION_ERROR` code)** — **CLOSED**
   - `tests/api/contract-security.spec.ts:1419-1458` now asserts `error.code === 'VALIDATION_ERROR'` on `badMax` (`400`), strictly asserts `procBody.processedCount === 2`, verifies via `GET /api/jobs?status=queued` that exactly `1` of the `3` `CloudPulse` jobs remains `queued`, and confirms `MetricForge`'s `mfJobId` remains `queued`.

4. **`[MINOR]` Finding 4 (`TC-API-05` & `TC-API-08` missing locked error-code assertions)** — **CLOSED**
   - `tests/api/contract-security.spec.ts:581-588,625-632,653-661,681-692` now assert `error.code === 'IDEMPOTENCY_KEY_CONFLICT'` on all four `409` payload-mismatch checks (`monConflict`, `runAConflict`, `leadConflict`, `retryConflict`).
   - `tests/api/contract-security.spec.ts:1149-1153` parses `bodyText` in `TC-API-08` and asserts `parsedBody.error.code === 'SSRF_BLOCKED'` alongside the raw and URL-encoded zero-leak checks.

5. **`[MINOR]` Finding 5 (`TC-API-03` missing verification that actionable `MetricForge` jobs remained untouched)** — **CLOSED**
   - `tests/api/contract-security.spec.ts:377-402` switches `sidA` back to `tenant_metricforge`, queries `GET /api/jobs`, and asserts `mfQueuedJobId` remains `status === 'queued'` and `mfDeadJob.id` remains `status === 'dead_letter'` with `retriedByJobId === null` before restoring `tenant_cloudpulse`.

6. **`[MINOR]` Finding 6 (vacuous `assertSafeExternalLinks` & missing positive data assertions in `TC-UI-01` / `TC-UI-03`)** — **CLOSED**
   - `tests/pages/app-shell.page.ts:113-144` inspects all `a[href]` inside the container, skips relative (`/` or `#`) links, enforces `http(s)://`, `target="_blank"`, `noopener`, and `noreferrer` on every external link, and asserts `externalCount > 0`.
   - `tests/e2e/full-saas-flows.spec.ts:27-76` (`TC-UI-01`) asserts populated live-data elements on all 6 routes in both Light and Dark modes (`monitor-card-*`, `competitor-card-*`, `signal-item-*`, `lead-card-*`, `credit-balance-value`).
   - `tests/e2e/full-saas-flows.spec.ts:135-161` (`TC-UI-03`) asserts positive MetricForge records (`count > 0` and `ChartVortex` on `/competitors` & `/triage`) alongside `not.toContainText('TraceGrid')` across `/monitors`, `/competitors`, `/triage`, and `/pipeline`.

VERDICT: CLEAN
