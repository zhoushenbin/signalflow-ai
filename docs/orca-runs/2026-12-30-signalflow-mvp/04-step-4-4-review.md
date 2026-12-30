# Step 4.4B — Independent Read-Only Code Review (Step 4.4)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.4B — Single-Step Diff Review (`src/core/monitors/*`, `src/core/analytics/*`, `src/core/connectors/*`, `src/core/queue/processor.ts`, `src/worker/*`, and Step 4.4 unit tests)
- **Truth Sources Audited Against**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Section 2 & Step 4.4), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UNIT-12`, `TC-UNIT-16`, `TC-UNIT-19`)
- **Verification Executed**: `npm run typecheck`, `npm run lint`, `npm run test:unit` (8 test files / 70 tests passed), live standalone worker startup check (`STORAGE_DRIVER=memory npx tsx src/worker/main.ts`), parser complexity benchmarks, and static import/hygiene checks.

---

## Audit Summary by Checklist Area

1. **`MonitorService` & `AnalyticsService`**:
   - `http_feed` validation order (`400` missing `targetUrl` -> `422 SSRF_BLOCKED` FIRST -> `422 HTTP_FEED_DISABLED` before credit reservation) is properly enforced across `createMonitor`, `updateMonitor`, and `getMonitorForManualRun`.
   - `listSignals` enrichment (`triage`, `promotedLeadId`) and `ILIKE` wildcard escaping (`%`, `_`, `\`) across both `Memory` and `Postgres` (`PGlite`) are verified.
   - `AnalyticsService.getOverview` KPI formulas (`activeSignals`, `qualifiedLeads` in `Qualified|Contacted|Booked`, `pipelineValueUsd` excluding `Archived`, `creditsRemaining`, lazy `effectiveMonthlySpent`, 14-day series, source mix, queue health, top-5 high-intent) and `getCompetitorRadar` aggregations match the frozen contract.
   - **Defect found**: `MonitorService.createMonitor` lacks atomic transaction and optional single-tx `Idempotency-Key` support needed by `POST /api/monitors`, and `updateMonitor` writes monitor + audit log non-transactionally (`MAJOR`).
2. **Connectors & `http-feed.ts`**:
   - All 5 deterministic English B2B demo connectors (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`) and canonical dedup `externalId`s are clean and well-tested for both workspaces.
   - `http-feed.ts` uses pinned `safeFetch` exclusively, blocks XXE (`<!DOCTYPE>` / `<!ENTITY>`), strips `<script>`/`<style>` and HTML tags linearly on unclosed tags (`'<' + 'a'.repeat(50_000)`), enforces strict `https:`/`http:` item URL sanitization, and caps at 50 items.
   - **Defects found**: Quadratic $O(N^2)$ parsing DoS in `extractTagBlocks` and `decodeEntitiesSinglePass` on adversarial 1 MiB feeds (`MAJOR`); RSS `<link>` inner text skips XML entity decoding (`MINOR`).
3. **`QueueProcessor` & `src/worker/`**:
   - Retryable vs permanent fault classification (`SSRF_BLOCKED`/`HTTP_FEED_DISABLED`/`400-404` -> permanent `failed` + refund; transient -> backoff until `max_attempts` -> `dead_letter` + refund), per-job `AbortSignal` propagation, optional `tenantId` scoping in `drainQueuedJobs`, heartbeat lease renewal, `JOB_MAX_RUNTIME_MS` timeout abort, `STALE_LEASE_CONFLICT` abort, and periodic `sweepExpiredReservations` are implemented cleanly.
   - **Defects found**: `pollTimer.unref()` causes the standalone `npm run worker` daemon to exit immediately with code `0` without ever executing a poll tick (`BLOCKER`); `WorkerRunner.stop()` races with in-flight `loopTick()`/`claimNextJob()` before `activeJob` is set (`MAJOR`); unused `job.payload.simulateFailure` production debug hook in `QueueProcessor` (`MINOR`).
4. **Boundaries & Tests**:
   - Zero `next`, `react`, `react-dom`, `@/app`, `@/components`, `@/lib`, or `pglite` imports in `src/core/` or `src/worker/`.
   - Zero personal absolute paths, secrets, or non-English copy in Step 4.4 files.
   - Unit tests are genuine (real `MemoryStorageAdapter` and `PostgresStorageAdapter` on `PGlite` with real migrations, no mock theater), though test coverage should be expanded to cover the findings below.

---

## Findings

### 1. `[BLOCKER]` `src/worker/runner.ts:120-122` (impacting `src/worker/main.ts:62`) — Standalone worker daemon exits immediately on startup without polling
- **Root Cause**: `WorkerRunner.scheduleNextPoll()` unconditionally calls `this.pollTimer.unref()`. In `src/worker/main.ts`, `runner.start()` schedules the initial poll timer and returns while no other ref'd Node.js handle exists (`process.once('SIGINT'/'SIGTERM')` does not keep the event loop alive, and `getPostgresStorageAdapter()` lazily creates a `pg.Pool` with zero active sockets before the first query). Verified empirically: running `STORAGE_DRIVER=memory npx tsx src/worker/main.ts` logs `"Starting SignalFlow standalone worker."` and `"Worker runner started."`, then immediately exits with status `0` in ~1 ms without ever executing `loopTick()` or `runOnce()`. In Docker Compose (`CMD ["npm", "run", "worker"]`), the worker container will exit immediately instead of processing background jobs.
- **Concrete Fix**: Remove `this.pollTimer.unref()` from `scheduleNextPoll()` so `pollTimer` stays ref'd while `this.running && !this.stopping` (`WorkerRunner.stop()` already calls `clearTimeout(this.pollTimer)`, ensuring clean process exit on `SIGINT`/`SIGTERM`). Add a test in `tests/unit/worker-runner.test.ts` verifying the poll timer remains ref'd while running (e.g., `hasRef()` is `true` or spawning/running the lifecycle loop without premature exit) and that `stop()` clears all timers cleanly.

### 2. `[MAJOR]` `src/core/monitors/service.ts:255-320` & `src/core/monitors/service.ts:322-436` — `MonitorService.createMonitor` lacks single-transaction `Idempotency-Key` support (and `createMonitor`/`updateMonitor` are non-transactional)
- **Root Cause**: The frozen contract (`docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`, Section 2.5 #7 and Step 4.6) requires `POST /api/monitors` to provide atomic single-transaction optional `Idempotency-Key` semantics while delegating 100% of business logic to `src/core/monitors/service.ts`. Unlike `QueueEngine.enqueueMonitorRunJob` and `QueueEngine.retryJob`, `MonitorService.createMonitor` neither accepts optional `idempotencyKey`/`idempotencyScope`/`requestPayload` nor accepts a `TransactionalUnitOfWork`, and it executes `this.storage.createMonitor(...)` followed by `this.storage.appendAuditLog(...)` outside `runInTransaction`. Wrapping `monitorService.createMonitor` inside `executeIdempotent` from a Route Handler in Step 4.6 would either bypass the active PostgreSQL transaction (using `this.storage` instead of `tx`) or deadlock `MemoryStorageAdapter`'s `AsyncMutex` if made transactional. Likewise, `updateMonitor` performs `storage.updateMonitor` and `storage.appendAuditLog` in separate non-transactional calls.
- **Concrete Fix**:
  - Support optional `idempotencyKey?: string`, `idempotencyScope?: string`, and `requestPayload?: unknown` in `MonitorService.createMonitor` (or an idempotent wrapper method on `MonitorService`), validating `idempotencyKey` and completing all stateless validation + `validateHttpFeedAndTargetUrl` SSRF/settings checks strictly before entering the DB transaction, then executing `tx.createMonitor` + `tx.appendAuditLog` inside `executeIdempotent` (or `this.storage.runInTransaction` when no key is provided) and returning `{ monitor, status, replayed }` (or preserving `createMonitor` + adding `createMonitorIdempotent`).
  - Wrap `updateMonitor`'s update + `appendAuditLog` inside `this.storage.runInTransaction` (re-fetching/updating via `tx`).
  - Add dual-storage tests in `tests/unit/monitors-analytics.test.ts` covering monitor creation idempotency replay (`201` -> `200` `replayed: true`) and payload-hash conflict (`409 IDEMPOTENCY_KEY_CONFLICT`).

### 3. `[MAJOR]` `src/core/connectors/http-feed.ts:354-441` & `src/core/connectors/http-feed.ts:74-78` — Quadratic $O(N^2)$ algorithmic-complexity DoS in untrusted XML/HTML feed parsing
- **Root Cause**:
  - In `extractTagBlocks` (`src/core/connectors/http-feed.ts:396-429`), when a `<${target}>` tag has no matching `</${target}>` anywhere in the remainder of the document (`closeStart === -1`), the loop executes `cursor = openEnd + 1; continue;` and re-scans the entire remaining document with both `xml.indexOf('<![CDATA[', searchPos)` and `lower.indexOf(closeToken, searchPos)` for every subsequent `<${target}>`. Verified empirically: `parseRssOrAtomFeed('<item>'.repeat(50_000), ...)` (300 KB, under one-third of the 1 MiB `HTTP_FEED_MAX_BYTES` limit) blocked the event loop for **6,401 ms**, scaling quadratically to ~75 seconds on a 1 MiB payload and starving worker heartbeats/shutdown timers.
  - In `decodeEntitiesSinglePass` (`src/core/connectors/http-feed.ts:74-78`), `input.indexOf(';', i + 1)` scans to the end of the string on every `&` when no `;` appears (quadratic $O(N^2)$ on `'&'.repeat(N)`).
- **Concrete Fix**:
  - In `extractTagBlocks`, check `lower.indexOf(closeToken, searchPos)` before scanning for CDATA, and when `closeStart === -1`, mark that no further closing `</${target}` tags exist in the remainder of `xml` (so non-self-closing tags break immediately instead of rescanning the tail). Also accept an optional `maxBlocks` parameter (e.g., `HTTP_FEED_MAX_ITEMS`) to stop scanning once the item cap is reached.
  - In `decodeEntitiesSinglePass`, scan at most 12 characters ahead for `;` (`for (let j = i + 1, end = Math.min(len, i + 13); j < end; j += 1)`), or if `input.indexOf(';', i + 1) === -1`, append `input.slice(i)` and `break`.
  - Add `< 100ms` regression assertions in `tests/unit/connectors-processor.test.ts` for `parseRssOrAtomFeed('<item>'.repeat(50_000), ...)` and `stripHtmlLinear('&'.repeat(100_000))`.

### 4. `[MAJOR]` `src/worker/runner.ts:125-145`, `180-206`, `350-398` — `WorkerRunner.stop()` races with in-flight `loopTick()` / `claimNextJob()` before `activeJob` is set
- **Root Cause**: `WorkerRunner.stop()` only checks `this.activeJob`, which is not assigned until `executeClaimedJobWithGuards(claimed)` runs (line 333). If `stop()` is invoked while `loopTick()` is awaiting `reclaimExpiredLeases`, `sweepExpiredReservations`, or `claimNextJob`, `this.activeJob` is still `null`, so `stop()` returns `{ drainedGracefully: true, abortedInFlight: false }` immediately. In `src/worker/main.ts:42-44`, shutdown then immediately calls `await resetPostgresStorageSingleton()`, closing the PostgreSQL pool while `loopTick()` is still running DB queries or immediately after `claimNextJob()` transitioned a job to `running`, stranding that job until its lease expires.
- **Concrete Fix**: Track `private currentTickPromise: Promise<void> | null = null;` in `loopTick()` (cleared in `finally`). In `stop()`, after setting `this.stopping = true` and clearing `pollTimer`, await `this.currentTickPromise` (or `this.activeJob?.promise` when `runOnce()` is called directly) raced against `shutdownGraceMs`; if grace expires while `this.activeJob` is set, stop its heartbeat, abort `this.activeJob.abortController`, and await settlement before returning. Add a test in `tests/unit/worker-runner.test.ts` calling `stop()` while `claimNextJob` is in flight to verify `stop()` waits for the claimed tick/job to settle cleanly.

### 5. `[MINOR]` `src/core/connectors/http-feed.ts:628-633` — RSS `<link>` text skips XML entity decoding
- **Root Cause**: In `parseRssOrAtomFeed`, Atom `<link href="...">` attributes are decoded via `extractXmlAttribute` (`decodeEntitiesSinglePass`), whereas RSS `<link>...</link>` inner text only runs `unwrapCdata(lb.inner).trim()`. Valid XML-encoded query separators such as `<link>https://example.com/post?a=1&amp;b=2</link>` retain literal `&amp;` in the persisted `signal.url`, and numeric character references in RSS `<link>` are not decoded before `sanitizeItemUrl`.
- **Concrete Fix**: Decode XML entities via `decodeEntitiesSinglePass` on non-CDATA `<link>` inner text before calling `sanitizeItemUrl(rawLink, feedUrl)`, and add a unit test in `tests/unit/connectors-processor.test.ts` verifying `&amp;` decoding in RSS `<link>` URLs.

### 6. `[MINOR]` `src/core/queue/processor.ts:255-270` — Unused `job.payload.simulateFailure` debug hook in production `QueueProcessor`
- **Root Cause**: `QueueProcessor.processClaimedJob` inspects `job.payload.simulateFailure` (`'permanent' | 'transient'`) to force synthetic job failures without invoking connectors. No production or test code references `simulateFailure`, and `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` Section 1 Rule 5 forbids production debug hooks.
- **Concrete Fix**: Remove lines 255–270 from `src/core/queue/processor.ts`; transient/permanent fault testing is already cleanly covered via injected `ConnectorRegistry` connectors.

---

VERDICT: REVISE


---

## Round 2 Recheck

- **Verification Executed**: `npm run typecheck`, `npm run lint`, `npm run test:unit` (8 test files / 74 tests passed across Memory + Postgres/`PGlite`), live standalone worker daemon liveness & graceful `SIGTERM` test (`STORAGE_DRIVER=memory WORKER_POLL_INTERVAL_MS=100 npx tsx src/worker/main.ts`), adversarial 300 KB / 1 MiB XML/HTML parser complexity benchmarks, and static hygiene/import checks (`simulateFailure`: 0 matches, personal paths: 0 matches, forbidden imports in `src/core/` & `src/worker/`: 0 matches).

### Finding-by-Finding Closure Status

1. **Finding 1 `[BLOCKER]` (`src/worker/runner.ts` — standalone worker exits immediately)** — **CLOSED**
   - Removed `this.pollTimer.unref()` in `WorkerRunner.scheduleNextPoll` (`src/worker/runner.ts:112-125`).
   - Verified empirically: standalone `src/worker/main.ts` stays alive past `1200ms`, logs `"Worker runner stopped."` on `SIGTERM`, and exits cleanly with status `0`.
   - Regression test added in `tests/unit/worker-runner.test.ts:346-378`.
2. **Finding 2 `[MAJOR]` (`src/core/monitors/service.ts` — single-tx `Idempotency-Key` & transactional `createMonitor`/`updateMonitor`)** — **CLOSED**
   - Added `MonitorService.createMonitorIdempotent` (delegated to by `createMonitor`) performing stateless validation, `validateIdempotencyKey`, and `validateHttpFeedAndTargetUrl` strictly before opening the transaction, then atomically creating monitor + audit log inside `executeIdempotent` (or `storage.runInTransaction`) with `rehydrateEnrichedMonitor` restoring `Date` fields on Postgres JSONB replay.
   - Wrapped `MonitorService.updateMonitor` (re-fetch, `allowHttpFeed` check, update, job lookup, audit log) inside `storage.runInTransaction`.
   - Dual-storage (`memory` + `postgres`/`PGlite`) regression tests added in `tests/unit/monitors-analytics.test.ts:539-616`.
3. **Finding 3 `[MAJOR]` (`src/core/connectors/http-feed.ts` — quadratic $O(N^2)$ XML/HTML parsing DoS)** — **OPEN (PARTIALLY FIXED)**
   - `decodeEntitiesSinglePass` (`src/core/connectors/http-feed.ts:74-81`) is cleanly fixed (`1 MiB` of `'&'` completes in `65.81ms`), and bare `'<item>'.repeat(50_000)` now completes in `1.35ms`.
   - **Remaining Root-Cause Defect (`src/core/connectors/http-feed.ts:417-458`)**: In `extractTagBlocks`, when the inner loop `while (searchPos < xml.length)` exits naturally because `searchPos` reaches `xml.length` exactly — either via a CDATA block ending at EOF (`cdataEnd + 3 === xml.length`) or a truncated closing tag prefix at EOF (`candidateClose + closeToken.length === xml.length`) — `closeStart` remains `-1` while `noMoreClosingTags` stays `false`. Lines `452-458` then execute `cursor = openEnd + 1; continue;` and re-scan the entire tail for every preceding `<item>` tag ($O(N^2)$).
   - **Empirical Reproduction**:
     - `parseRssOrAtomFeed('<item>'.repeat(50_000) + '<![CDATA[</item>]]>', url, now)` (300 KB, `< 1/3` of `HTTP_FEED_MAX_BYTES`): **6,653.63 ms** (~75 s at 1 MiB).
     - `parseRssOrAtomFeed('<item>'.repeat(50_000) + '</item', url, now)` (300 KB): **6,604.36 ms** (~75 s at 1 MiB).
   - **Concrete Fix**: In `extractTagBlocks` (`src/core/connectors/http-feed.ts:452-458`), whenever `closeStart === -1` after the inner loop completes, no valid closing `</${target}` tag exists anywhere in `[openEnd + 1, xml.length)`, so unconditionally set `noMoreClosingTags = true; break;` (removing the `cursor = openEnd + 1; continue;` fallback). Add `< 100ms` regression assertions in `tests/unit/connectors-processor.test.ts` for both `'<item>'.repeat(50_000) + '<![CDATA[</item>]]>'` and `'<item>'.repeat(50_000) + '</item'`.
4. **Finding 4 `[MAJOR]` (`src/worker/runner.ts` — `stop()` race with in-flight `loopTick()` / `claimNextJob()`)** — **CLOSED**
   - `WorkerRunner` now tracks `currentTickPromise` and `shutdownAborted`, skips `sweepExpiredReservations`/`claimNextJob` once `stopping` is set, awaits `currentTickPromise ?? activeJob.promise` raced against `shutdownGraceMs`, and aborts newly claimed jobs if shutdown grace expired mid-claim.
   - Regression test added in `tests/unit/worker-runner.test.ts:380-447`.
5. **Finding 5 `[MINOR]` (`src/core/connectors/http-feed.ts` — RSS `<link>` XML entity decoding)** — **CLOSED**
   - Non-CDATA RSS `<link>` inner text now runs `decodeEntitiesSinglePass` before `sanitizeItemUrl` (`src/core/connectors/http-feed.ts:650-657`) while CDATA links stay literal.
   - Regression test added in `tests/unit/connectors-processor.test.ts:278-307`.
6. **Finding 6 `[MINOR]` (`src/core/queue/processor.ts` — unused `simulateFailure` debug hook)** — **CLOSED**
   - Removed cleanly from `src/core/queue/processor.ts` with zero remaining references in `src/` or `tests/`.

---

VERDICT: REVISE


---

## Round 3 Recheck

- **Verification Executed**: `npm run typecheck`, `npm run lint`, `npm run test:unit` (8 test files / 74 tests passed across Memory + Postgres/`PGlite`), direct inspection of `extractTagBlocks` in `src/core/connectors/http-feed.ts` and the regression assertions in `tests/unit/connectors-processor.test.ts`, plus adversarial 300 KB / 900 KB / 1 MiB XML/HTML parser complexity benchmarks.

### Residual Closure Status

1. **Finding 3 `[MAJOR]` (`src/core/connectors/http-feed.ts` — quadratic $O(N^2)$ XML/HTML parsing DoS)** — **CLOSED**
   - In `extractTagBlocks` (`src/core/connectors/http-feed.ts:452-456`), whenever the inner closing-tag scan terminates with `closeStart === -1` (including CDATA ending at EOF and truncated `</${target}` prefix at EOF), the loop now unconditionally sets `noMoreClosingTags = true; break;` instead of advancing `cursor = openEnd + 1` and re-scanning the tail. All non-breaking outer-loop paths strictly advance `cursor` past every scanned byte, and all callers bound `maxBlocks` (`<= 50`).
   - Verified empirically across adversarial inputs:
     - `parseRssOrAtomFeed('<item>'.repeat(50_000) + '<![CDATA[</item>]]>', url, now)` (300 KB): **1.28 ms** (`0` items; previously 6,653.63 ms).
     - `parseRssOrAtomFeed('<item>'.repeat(50_000) + '</item', url, now)` (300 KB): **1.19 ms** (`0` items; previously 6,604.36 ms).
     - `parseRssOrAtomFeed('<item>'.repeat(150_000) + '<![CDATA[</item>]]>', url, now)` (~900 KB): **3.56 ms** (`0` items).
     - `parseRssOrAtomFeed('<item>'.repeat(150_000) + '</item', url, now)` (~900 KB): **3.37 ms** (`0` items).
     - `parseRssOrAtomFeed('<item>'.repeat(50_000) + '</itemx>'.repeat(50_000), url, now)` (700 KB): **3.30 ms** (`0` items).
     - `parseRssOrAtomFeed('<item></item>'.repeat(50) + 'a'.repeat(1_000_000), url, now)` (~1 MiB): **3.15 ms** (`50` items).
     - `stripHtmlLinear('&'.repeat(1_048_576))` (1 MiB): **60.34 ms**.
   - Both `< 100ms` regression tests for CDATA-at-EOF (`'<item>'.repeat(50_000) + '<![CDATA[</item>]]>'`) and truncated-closing-tag-at-EOF (`'<item>'.repeat(50_000) + '</item'`) are present and passing in `tests/unit/connectors-processor.test.ts:257-273`.
   - All 6 findings from Round 1 / Round 2 are now closed with zero remaining blockers, majors, or minors.

---

VERDICT: CLEAN

