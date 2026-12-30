# Step 5B — Holistic Performance, UX & Anti-Regression Deep Review (`perf-ux-regression`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Review Scope**: `main..HEAD` (`src/core/**`, `src/worker/**`, `src/lib/**`, `src/components/**`, `src/app/**`, `drizzle/**`, `scripts/capture-portfolio-media.ts`, `tests/**`)
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`
- **Angle**: Performance, Resource Leaks, Error Resilience, UI/UX/Accessibility & Anti-Regression Coverage

---

## Summary

The repository delivers a well-structured, framework-agnostic core (`src/core/`, `src/worker/`), clean dual-storage parity (`MemoryStorageAdapter` and `PostgresStorageAdapter`), strong concurrency and SSRF/BYOK safety boundaries, and comprehensive `TC-*` contract coverage across Vitest and 3-layer Playwright suites.

However, source verification identified **10 real, concrete defects** (**0 P0**, **5 P1**, **5 P2**) spanning an API-to-UI type mismatch on job cancellation, an unrecoverable bootstrap error state across all 6 pages, unbounded `idempotency_keys` growth, missing PostgreSQL indexes and unbounded table scans on hot read paths, child-process and async teardown leaks in the portfolio media capture script, concurrent error-state clobbering on `/workspace`, a broken deep link on `/`, premature-close handling in `executeNodeHttpsTransport`, WCAG AA contrast gaps on small semantic text, and two weak E2E assertions that let real defects pass.

---

## Findings

### `PU-01` — Job Cancellation Banner Renders `"refunded true credits"` Due to Boolean/Number DTO Mismatch
- **Severity**: `P1`
- **Location**: `src/components/monitors/monitors-view.tsx:444-451`, `src/app/api/jobs/[id]/cancel/route.ts:57-61`, `src/core/queue/engine.ts:751-775`
- **Trigger Path & Impact**:
  When an Owner or Analyst clicks **Cancel** (`job-cancel-btn-<id>`) on a queued job in `/monitors`, `MonitorsView.handleCancelJob()` calls `POST /api/jobs/[id]/cancel` and types the response as `{ job: JobDto; creditRefunded: number }`, interpolating `res.creditRefunded` directly into the success banner:
  `` `Canceled ${shortenId(job.id)} · refunded ${res.creditRefunded} credits.` ``
  In reality, `QueueEngine.cancelJob()` sets `creditRefunded: boolean` (`refundResult.settled`), and `src/app/api/jobs/[id]/cancel/route.ts:59` returns that boolean unchanged. As a result, every queued job cancellation displays `"Canceled job_... · refunded true credits."` (or `"refunded false credits."`) in the live UI.
- **Concrete Root-Cause Fix**:
  1. In `src/core/queue/engine.ts` (`CancelJobResult` and `cancelJob()`), return `refundedCredits: number` (equal to the settled reservation amount when `refundResult.settled` is `true`, otherwise `0`) alongside `creditRefunded: boolean` for API backwards compatibility.
  2. Forward `refundedCredits` from `src/app/api/jobs/[id]/cancel/route.ts:57-61`.
  3. Update `src/components/monitors/monitors-view.tsx:444-451` to type `{ job: JobDto; creditRefunded: boolean; refundedCredits?: number }` and display the numeric credit amount (`const refunded = res.refundedCredits ?? (res.creditRefunded ? res.job.creditCost : 0);`).

---

### `PU-02` — Unrendered Session Bootstrap Errors Leave All 6 Pages Stuck on Perpetual Skeletons
- **Severity**: `P1`
- **Location**: `src/lib/client/session-context.tsx:60-71`, `src/components/shell/app-shell.tsx:120-128`, `src/components/overview/overview-view.tsx:142`, `src/components/monitors/monitors-view.tsx:258`, `src/components/competitors/competitors-view.tsx:114`, `src/components/triage/triage-view.tsx:528`, `src/components/pipeline/pipeline-view.tsx:280`, `src/components/workspace/workspace-view.tsx:274`
- **Trigger Path & Impact**:
  If the initial `GET /api/session` request fails (for example, temporary PostgreSQL unavailability returning `503` or a transient network error), `SessionProvider` sets `error = 'Unable to load workspace session.'`, sets `loading = false`, and leaves `session = null` (`isReady = false`). However, neither `AppShell` nor any of the 6 page views reads `error` from `useSession()`. Because every view guards its data-fetching `useEffect` with `if (!isReady) return;` while keeping local `loading = true`, all 6 pages render infinite animated skeletons forever with zero error message and no Retry control.
- **Concrete Root-Cause Fix**:
  1. Destructure `error` and `refreshSession` from `useSession()` in `src/components/shell/app-shell.tsx:120-128`.
  2. When `!loading && !session && error`, render a clear `role="alert"` recovery banner (or fallback main-content state) displaying the error message and a **Retry Connection** button that invokes `refreshSession()`.
  3. Alternatively or additionally, pass `sessionError` handling into the views so skeleton loaders do not pulse indefinitely after bootstrap failure.

---

### `PU-03` — Expired `idempotency_keys` Rows Are Never Globally Pruned (Unbounded DB & Memory Growth)
- **Severity**: `P1`
- **Location**: `src/core/storage/postgres/schema.ts:319-341`, `drizzle/0000_initial.sql:265`, `src/core/storage/postgres/adapter.ts:716-726`, `src/core/storage/memory/adapter.ts:664-672`, `src/worker/runner.ts:175-187`, `src/lib/client/api-client.ts:407-413`
- **Trigger Path & Impact**:
  UI mutations (`handleCreateMonitor`, `handleRunMonitor`, `handleRetryJob`) generate a brand-new random `Idempotency-Key` on every click via `createClientIdempotencyKey()`, and external API callers similarly use one-time UUID keys. Both `PostgresStorageAdapter.tryClaimIdempotencyKey()` and `MemoryStorageAdapter.tryClaimIdempotencyKey()` only delete an expired row if the exact same `(tenantId, scope, key)` tuple is requested again. Even though `schema.ts:341` and `drizzle/0000_initial.sql:265` define `idempotency_keys_expires_at_idx`, zero code anywhere in the codebase ever deletes globally expired rows (`WHERE expires_at <= $now`). In self-hosted PostgreSQL deployments, `idempotency_keys` (including full `response_body jsonb` payloads) grows unboundedly; in long-lived Memory Demo sessions, dead rows accumulate in `MemoryWorld.idempotencyKeys` and increase `structuredClone(this.world)` cost on every transaction.
- **Concrete Root-Cause Fix**:
  1. Add `pruneExpiredIdempotencyKeys(params: { now: Date; limit?: number }): Promise<number>` to `StorageAdapter` (deleting bounded batches via `expires_at <= now` using `idempotency_keys_expires_at_idx` in PostgreSQL, and filtering `expiresAt.getTime() <= nowMs` in Memory).
  2. Invoke `pruneExpiredIdempotencyKeys` on the periodic maintenance interval inside `WorkerRunner.runOnce()` (`src/worker/runner.ts:175-187`), and opportunistically prune expired rows inside `MemoryStorageAdapter.tryClaimIdempotencyKey()`.

---

### `PU-04` — Missing Cross-Tenant Sweep / Filter Indexes & Unbounded Full-History Table Loads
- **Severity**: `P1`
- **Location**: `src/core/storage/postgres/schema.ts:153-157, 304-314`, `drizzle/0000_initial.sql:258, 266-268`, `src/core/storage/postgres/adapter.ts:1691-1707`, `src/core/monitors/service.ts:291-294, 688-693`, `src/core/analytics/service.ts:176-185, 310-316`
- **Trigger Path & Impact**:
  1. **Cross-tenant reservation sweep misses index**: `PostgresStorageAdapter.sweepExpiredReservations()` (called periodically by `WorkerRunner` with `tenantId: undefined`) queries `WHERE status = 'reserved' AND expires_at IS NOT NULL AND expires_at <= $now ORDER BY expires_at ASC, id ASC LIMIT 100`. The only non-unique index on `credit_reservations` (`credit_reservations_tenant_status_expires_idx`) has leading column `tenant_id`, which is absent from the query, forcing PostgreSQL to scan historical `committed`/`refunded` rows as volume grows.
  2. **Unbounded job and lead fetches on hot read paths**:
     - `MonitorService.listMonitors()` (`src/core/monitors/service.ts:291-294`) calls `this.storage.listJobs(tenantId)` with **no limit** on every `/monitors` load and every polling completion just to pick the single most recent job per monitor.
     - `MonitorService.listSignals()` (`src/core/monitors/service.ts:688-693`) properly scopes `listAiTriages(tenantId, { signalIds })` to the current page's `signalIds`, but loads **all** CRM leads for the tenant via `this.storage.listLeads(tenantId)` unboundedly just to map `promotedLeadId`.
     - `AnalyticsService.getOverview()` (`src/core/analytics/service.ts:176-185`) loads every row of `signals`, `ai_triages`, `crm_leads`, and `job_queue` for the tenant into Node.js memory on every `/` load rather than aggregating counts/sums in SQL.
  3. **Missing `job_queue` monitor filter index**: `GET /api/jobs?monitorId=...` and `MonitorService.getMonitorById()` filter `job_queue` by `(tenant_id, monitor_id)` ordered by `created_at DESC`, but `job_queue` only indexes `(tenant_id, created_at DESC)`, forcing scan-and-filter across all tenant jobs.
- **Concrete Root-Cause Fix**:
  1. Add a partial index `credit_reservations_expired_sweep_idx` on `credit_reservations (expires_at ASC, id ASC) WHERE status = 'reserved' AND expires_at IS NOT NULL` (matching `job_queue_running_lease_idx`) and a composite index `job_queue_tenant_monitor_created_idx` on `job_queue (tenant_id, monitor_id, created_at DESC)` in `schema.ts` with a generated Drizzle migration.
  2. Add targeted storage methods `listLatestJobPerMonitor(tenantId)` (using `DISTINCT ON (monitor_id)` in PostgreSQL) and `listLeadsBySignalIds(tenantId, signalIds)` (matching `listAiTriages(tenantId, { signalIds })`) to eliminate unbounded fetches in `MonitorService`.
  3. Push Overview KPI counts, queue-health `GROUP BY status`, source mix `GROUP BY source`, and 14-day bounded signal buckets into SQL aggregation queries in `PostgresStorageAdapter` with parity in `MemoryStorageAdapter`.

---

### `PU-05` — Child-Process Leak & Unhandled Async Rejections in `scripts/capture-portfolio-media.ts`
- **Severity**: `P1`
- **Location**: `scripts/capture-portfolio-media.ts:53-88`, `scripts/capture-portfolio-media.ts:435-478`
- **Trigger Path & Impact**:
  1. **Orphaned Next.js server process**: `startServer()` runs `spawn('npm', ['run', 'start'], ...)` without `detached: true`, spawning `npm` -> `sh` -> `next start`. `stopServer()` calls `child.kill('SIGTERM')` (and `SIGKILL` after 5s) only on the `npm` wrapper PID, leaving the grandchild `next start` server orphaned and bound to port `3101` if the wrapper terminates without forwarding signals.
  2. **Unhandled `ENOENT` promise rejections on screencast failure**: In `captureDemoVideoViaScreencast()`, `cdp.on('Page.screencastFrame', ...)` pushes unawaited `fs.writeFile(filename, buf)` promises into `pendingWrites`. If `runDemoWalkthrough(page)` throws before `stopScreencast`, the `finally` block clears `pendingWrites = []` and immediately calls `fs.rm(framesDir, { recursive: true, force: true })` while `fs.writeFile` calls are still in flight (and while screencast frames may still arrive), causing unhandled `ENOENT` rejections.
- **Concrete Root-Cause Fix**:
  1. Spawn the Next.js server with `detached: true` on POSIX (or invoke `process.execPath` on `node_modules/.bin/next` directly) and terminate the entire process group in `stopServer()` via `process.kill(-child.pid, 'SIGTERM')` / `'SIGKILL'` (ignoring `ESRCH`).
  2. In `captureDemoVideoViaScreencast()`, keep `cdp` scoped outside `try`, and inside `finally` stop screencast (`cdp.send('Page.stopScreencast').catch(() => {})`), remove the frame listener, and `await Promise.allSettled(pendingWrites)` **before** deleting `framesDir`.

---

### `PU-06` — Concurrent `loadCredits` and `loadLedger` Race Clobbers Error Banner on `/workspace`
- **Severity**: `P2`
- **Location**: `src/components/workspace/workspace-view.tsx:182-269`, `src/components/workspace/workspace-view.tsx:273-295`
- **Trigger Path & Impact**:
  `WorkspaceView` runs `loadCredits()` and `loadLedger()` concurrently on mount and Refresh, and both write to the same `error` state. `loadCredits()` calls `setError(null)` on success (line 205), whereas `loadLedger()` never clears `error` on success (line 250). If `/api/workspace/ledger` fails while `/api/workspace/credits` succeeds shortly afterward, `loadCredits()` clears `error` to `null`—silently swallowing the ledger error and rendering the misleading empty state `"No ledger entries match this filter."` Conversely, if a ledger filter request fails and a subsequent filter switch succeeds, the stale error alert remains stuck on screen until `loadCredits()` runs again.
- **Concrete Root-Cause Fix**:
  Split `error` into independent `creditsError` and `ledgerError` states, clear each on its own successful fetch, and render `ledgerError` directly inside the Append-Only Credit Ledger card when ledger loading fails.

---

### `PU-07` — Overview High-Intent Signal Rows Drop `signalId` When Deep-Linking to `/triage`
- **Severity**: `P2`
- **Location**: `src/components/overview/overview-view.tsx:669-675` (compare `src/app/triage/page.tsx:20-32`, `src/components/pipeline/pipeline-view.tsx:1007`)
- **Trigger Path & Impact**:
  Every row in the **Top High-Intent Signals** table on Overview renders `<Link href="/triage">Triage</Link>` without passing `sig.signalId`. Even though `/triage` already reads `?signalId=...` and selects that exact signal (`src/app/triage/page.tsx:26`, `src/components/triage/triage-view.tsx:287-293`), clicking **Triage** on any row other than the first signal lands the user on the wrong signal in the inbox.
- **Concrete Root-Cause Fix**:
  Update `src/components/overview/overview-view.tsx:670` to `<Link href={`/triage?signalId=${encodeURIComponent(sig.signalId)}`}>`.

---

### `PU-08` — `executeNodeHttpsTransport` Stalls Until Timeout on Premature Upstream Disconnect & Leaves Timeout Ref'd
- **Severity**: `P2`
- **Location**: `src/core/shared/ssrf.ts:620-628, 673-757`
- **Trigger Path & Impact**:
  Inside `executeNodeHttpsTransport()`, `res` attaches `'data'`, `'end'`, and `'error'` listeners, but omits a `'close'` listener checking `!res.complete`. If an upstream HTTPS server drops a TCP/TLS connection mid-body without emitting `'end'` or `'error'`, the `ReadableStream` stalls for the full `timeoutMs` (`8_000ms` for `http_feed`, `20_000ms` for BYOK) instead of failing fast and refunding reserved credits promptly. Additionally, `timeoutHandle` (line 620) is not `.unref()`'d, and `cancel()` (lines 752-757) does not remove `onAbortDuringBody` from `controller.signal`.
- **Concrete Root-Cause Fix**:
  Call `timeoutHandle.unref?.()`; hoist `onAbortDuringBody` so both `'end'` and `cancel()` remove it from `controller.signal`; attach `res.on('close', () => { if (!streamClosed && !res.complete) failStream(new UpstreamError('External HTTPS stream closed prematurely.')); })` and clean it up on `'end'`.

---

### `PU-09` — Semantic Status Banners & Badges Fail WCAG AA 4.5:1 Contrast for Small (`10px–12px`) Text
- **Severity**: `P2`
- **Location**: `src/app/globals.css:13-22, 41-43`, `src/components/ui/badge.tsx:17-22`, `src/components/shell/app-shell.tsx:257, 478`, `src/components/workspace/workspace-view.tsx:657`, `src/components/triage/triage-view.tsx:1286`
- **Trigger Path & Impact**:
  Several small-text (`10px–12px`) semantic text/background pairings fall below WCAG 2.1 AA's `4.5:1` contrast threshold:
  - Light warning `#D97706` on `#FFFBEB`: **3.07:1** (`role-readonly-banner`, `settings-owner-only-notice`, HITL human-review warning callout, warning badges).
  - Light success `#059669` on `#ECFDF5`: **3.58:1** (`Completed` / `Approved` badges and status messages).
  - Light info `#0284C7` on `#F0F9FF`: **3.84:1** (BYOK tab-memory notice and `Queued`/`Analyst` badges).
  - Dark accent `#6366F1` on `rgba(99, 102, 241, 0.14)` over `#11151E`: **3.56:1** (active desktop sidebar navigation link, accent badges, subtle buttons).
- **Concrete Root-Cause Fix**:
  Keep the base `--status-*` and `--accent-primary` variables for solid fills, icons, and progress bars, and introduce high-contrast text-ink tokens for text rendered on soft tinted surfaces (for example, Light: `--status-warning-ink: #92400E` [7.1:1], `--status-success-ink: #047857` [5.2:1], `--status-info-ink: #0369A1` [5.6:1]; Dark: `--accent-ink: #A5B4FC` [8.3:1]).

---

### `PU-10` — Weak Assertions in `TC-UI-06` and `TC-UI-10` Missed Cancel-Banner Bug & Leave Ledger Filter Unverified
- **Severity**: `P2`
- **Location**: `tests/e2e/full-saas-flows.spec.ts:302-315`, `tests/e2e/full-saas-flows.spec.ts:520-526`
- **Trigger Path & Impact**:
  1. In `TC-UI-06` (`tests/e2e/full-saas-flows.spec.ts:302-315`), after clicking `job-cancel-btn-<queuedId>`, the test asserts only `jobRow(queuedJobId)` contains `'Canceled'` and checks API balance equality—never asserting the rendered UI cancellation banner text. This gap directly allowed `PU-01` (`"refunded true credits"`) to pass the full Playwright suite undetected.
  2. In `TC-UI-10` (`tests/e2e/full-saas-flows.spec.ts:520-526`), `await workspace.filterLedger('refund')` is followed only by `await expect(workspace.ledgerTable).toBeVisible()`—a tautology because the `<table>` remains mounted even when empty or unfiltered—and `filterLedger('reserve')` only checks `toContainText('Reserve')` without verifying non-matching entry types (`Grant`, `Commit`) are excluded from `tbody`. Because `src/core/storage/seed-data.ts:182` already seeds a `refund` entry for CloudPulse, a broken `entryType` filter query would still pass `TC-UI-10`.
- **Concrete Root-Cause Fix**:
  1. In `TC-UI-06`, assert that the cancellation status banner (`[role="status"]`) matches `/refunded \d+ credit/i` and does not contain `true`/`false`.
  2. In `TC-UI-10`, assert `workspace.ledgerTable.locator('tbody tr')` has `count >= 1`, displays `Reserve` (and zero `Grant`/`Commit`) when filtered to `reserve`, and displays `Refund` (and zero `Grant`/`Reserve`) when filtered to `refund`.

---

VERDICT: REVISE
