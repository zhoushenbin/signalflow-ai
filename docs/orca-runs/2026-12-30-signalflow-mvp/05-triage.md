# Step 5B-Triage — Independent Source-Verified Arbitration & Deduplication

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 5B-Triage (Deep Code Review Arbitration | Model: Neon xhigh)
- **Inputs Audited**:
  - `docs/orca-runs/2026-12-30-signalflow-mvp/05-review-logic-concurrency.md` (`LC-01`..`LC-08`)
  - `docs/orca-runs/2026-12-30-signalflow-mvp/05-review-security-arch.md` (`SA-01`..`SA-05`)
  - `docs/orca-runs/2026-12-30-signalflow-mvp/05-review-perf-ux-regression.md` (`PU-01`..`PU-10`)
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`, and direct inspection of `src/**`, `tests/**`, `drizzle/**`, `scripts/**`, `Dockerfile`, `docker-compose.yml`, `eslint.config.mjs`, and `package.json`.

---

## 1. Arbitration Summary Counts

| Category | Count | Finding IDs |
| --- | :---: | --- |
| **`CONFIRMED [P0]`** | **0** | — |
| **`CONFIRMED [P1]`** | **11** | `LC-01`, `LC-02`, `LC-03`, `LC-04`, `LC-05`, `LC-06`, `SA-01`, `SA-02`, `SA-03`, `PU-02`, `PU-03` |
| **`CONFIRMED [P2]`** | **11** | `LC-07`, `LC-08`, `SA-04`, `SA-05`, `PU-04` *(recalibrated & scoped)*, `PU-05` *(recalibrated)*, `PU-06`, `PU-07`, `PU-08`, `PU-09`, `PU-10` |
| **`DUPLICATE`** | **1** | `PU-01` (absorbed by `FIX-09` from `LC-05`) |
| **`FALSE_POSITIVE`** | **0** | — |
| **`NEEDS_HUMAN_CHECK`** | **0** | — |
| **Total Reviewed Findings** | **23** | `LC-01..08` (8) + `SA-01..05` (5) + `PU-01..10` (10) |

**Step 5C Routing Split (Zero File Overlap Between Tracks)**:
- **Track A — `High-Risk Core -> Neon high`**: **13 fixes** (`8 P1` + `5 P2`: `FIX-01`..`FIX-08`, `FIX-12`..`FIX-16`) — owns `src/core/**`, `src/worker/**`, `src/lib/api/**`, `drizzle/**`, and core/integration unit tests.
- **Track B — `Standard -> Helium high`**: **9 fixes** (`3 P1` + `6 P2`: `FIX-09`..`FIX-11`, `FIX-17`..`FIX-22`) — owns `src/app/api/jobs/[id]/cancel/route.ts`, `src/app/globals.css`, `src/lib/client/session-context.tsx`, `src/components/**`, `scripts/**`, `Dockerfile`, `docker-compose.yml`, client boundary tests, and `tests/e2e/full-saas-flows.spec.ts`.

---

## 2. Complete Finding Classification Ledger (`LC-01..08`, `SA-01..05`, `PU-01..10`)

Every raw review finding is assigned to **exactly one** category below. Source-verified calibration adjustments (severity recalibrations, test-compatibility guardrails, and anti-overengineering scope trims) are noted inline.

| Raw ID | Reviewer Severity | Arbitration Verdict | Canonical ID | Owner Tier | Calibration / Verification Notes |
| :---: | :---: | --- | :---: | --- | --- |
| `LC-01` | `P1` | `CONFIRMED [P1]` | `FIX-01` | `High-Risk Core -> Neon high` | Verified unlocked `tx.getLeadById` + `tx.updateLead` RMW race in `src/core/crm/service.ts:626-668`. |
| `LC-02` | `P1` | `CONFIRMED [P1]` | `FIX-02` | `High-Risk Core -> Neon high` | Verified non-transactional split reads in `src/core/credits/service.ts:466-494` racing with `/api/workspace/credits`. |
| `LC-03` | `P1` | `CONFIRMED [P1]` | `FIX-03` | `High-Risk Core -> Neon high` | Verified discarded `DrainQueuedJobsResult` in `src/lib/api/memory-worker.ts:89-162` stranding bursts (`>10`) and backoff retries. |
| `LC-04` | `P1` | `CONFIRMED [P1]` | `FIX-04` | `High-Risk Core -> Neon high` | Verified `clearLeadReplyApprovalBySignalId` leaves `crm_leads.triage_id = null` after promote-then-triage (`src/core/ai/service.ts:298-302`). |
| `LC-05` | `P1` | `CONFIRMED [P1]` | `FIX-09` | `Standard -> Helium high` | Verified boolean `creditRefunded` typed as `number` in `src/components/monitors/monitors-view.tsx:468-476`, rendering `"refunded true credits"`. |
| `LC-06` | `P1` | `CONFIRMED [P1]` | `FIX-10` | `Standard -> Helium high` | Verified missing request sequence and `AbortController` guards in `src/lib/client/session-context.tsx:50-145`. |
| `LC-07` | `P2` | `CONFIRMED [P2]` | `FIX-12` | `High-Risk Core -> Neon high` | Verified expired reservation sweep present in `getCreditSummary` (`service.ts:436`) but omitted in `getOverview`, `getWorkspaceDetail`, and `getLedger`. |
| `LC-08` | `P2` | `CONFIRMED [P2]` | `FIX-13` | `High-Risk Core -> Neon high` | Verified `activeHits[0]` miscomputes `Retry-After` after lowering `rateLimitPerMinute` in both adapters (`postgres/adapter.ts:831`, `memory/adapter.ts:740`). |
| `SA-01` | `P1` | `CONFIRMED [P1]` | `FIX-05` | `High-Risk Core -> Neon high` | Verified per-chunk `sanitizeText(deltaText, secrets)` in `src/core/ai/byok-client.ts:413-446` leaks secrets split across SSE BPE token frames. |
| `SA-02` | `P1` | `CONFIRMED [P1]` | `FIX-06` | `High-Risk Core -> Neon high` | Verified raw upstream HTTP error bodies in `byok-client.ts:328-343` + missing JSON-escaped, masked-echo, and URI userinfo scrubbing in `sanitizer.ts:8-56`. |
| `SA-03` | `P1` | `CONFIRMED [P1]` | `FIX-07` | `High-Risk Core -> Neon high` | Verified all 4 weaknesses in `session.ts` & `http.ts`. **Crucial calibration**: prefix **cookie** store keys (`cookie:<32-hex>`) rather than header keys so `tests/unit/api-route-handlers.test.ts:2336,2530` stays intact. |
| `SA-04` | `P2` | `CONFIRMED [P2]` | `FIX-14` | `High-Risk Core -> Neon high` | Verified IPv6-first single-record pinning (`ssrf.ts:281-290,468-520,923-934`), missing BYOK `apiKey` control-char validation (`byok-client.ts:70-128`), and sync throw timer leak (`ssrf.ts:617-648`). |
| `SA-05` | `P2` | `CONFIRMED [P2]` | `FIX-17` | `Standard -> Helium high` | Verified audit script gaps (`delivery-audit.sh:53-55,86-99,131-133,258-274`) & Docker PID 1 wrapper (`Dockerfile:35`, `docker-compose.yml:29-73`). **Calibration**: keep Check 3 scoped to code/test/config files (excluding policy prose in `AGENTS.md:12`). |
| `PU-01` | `P1` | `DUPLICATE` | `FIX-09` | — | Exact duplicate of `LC-05` (exact source lines are `src/components/monitors/monitors-view.tsx:468-476`). Absorbed by `FIX-09`. |
| `PU-02` | `P1` | `CONFIRMED [P1]` | `FIX-11` | `Standard -> Helium high` | Verified `useSession().error` is unread in `AppShell` and all 6 page views, leaving perpetual skeletons on `/api/session` bootstrap failure. |
| `PU-03` | `P1` | `CONFIRMED [P1]` | `FIX-08` | `High-Risk Core -> Neon high` | Verified `idempotency_keys_expires_at_idx` already exists (`0000_initial.sql:265`), yet zero global pruning exists in `WorkerRunner` or `MemoryStorageAdapter`. Zero migration needed. |
| `PU-04` | `P1` | `CONFIRMED [P2]` | `FIX-16` | `High-Risk Core -> Neon high` | **Recalibrated `P1 -> P2` & scoped surgically**: confirmed unbounded `MonitorService.listMonitors()`/`listSignals()` reads and 2 missing operational indexes (`credit_reservations` cross-tenant sweep + `job_queue (tenant_id, monitor_id, created_at DESC)` requiring incremental `0001_*.sql` migration). Explicitly **deferred** `AnalyticsService.getOverview()` SQL aggregation rewrite (speculative refactor risking `TC-UNIT-19` parity). |
| `PU-05` | `P1` | `CONFIRMED [P2]` | `FIX-18` | `Standard -> Helium high` | **Recalibrated `P1 -> P2`**: verified orphan `next start` grandchild and screencast `finally` ENOENT race in offline tooling `scripts/capture-portfolio-media.ts:53-88,435-478`. |
| `PU-06` | `P2` | `CONFIRMED [P2]` | `FIX-19` | `Standard -> Helium high` | Verified shared `error` state clobbering between `loadCredits` and `loadLedger` in `src/components/workspace/workspace-view.tsx:182-295`. |
| `PU-07` | `P2` | `CONFIRMED [P2]` | `FIX-20` | `Standard -> Helium high` | Verified `overview-view.tsx:670` links to `/triage` without `?signalId=...`, while `src/app/triage/page.tsx:20-32` and `pipeline-view.tsx:1017` already wire `?signalId=`. |
| `PU-08` | `P2` | `CONFIRMED [P2]` | `FIX-15` | `High-Risk Core -> Neon high` | Verified missing `res.on('close')` `!res.complete` check, ref'd `timeoutHandle`, and unremoved `onAbortDuringBody` on `cancel()` in `src/core/shared/ssrf.ts:620-757`. Distinct root cause from `SA-04`; coordinate in same file. |
| `PU-09` | `P2` | `CONFIRMED [P2]` | `FIX-21` | `Standard -> Helium high` | Mathematically verified WCAG 2.1 AA failures (`3.07:1` light warning, `3.58:1` light success, `3.84:1` light info, `4.41:1` light danger, `3.56:1` dark accent, `4.34:1` dark danger) in `src/app/globals.css`. |
| `PU-10` | `P2` | `CONFIRMED [P2]` | `FIX-22` | `Standard -> Helium high` | Verified `TC-UI-06` (`full-saas-flows.spec.ts:302-324`) ignores cancel banner text and `TC-UI-10` (`518-524`) only checks `ledgerTable.toBeVisible()` on `refund` filter. |

---

## 3. Authoritative Confirmed Fix Specifications (`FIX-01` .. `FIX-22`)

### Priority P1 Fixes (`FIX-01` .. `FIX-11`)

#### `FIX-01` [`P1`] — Acquire `FOR UPDATE` Row Lock in `CrmService.updateLead` (`LC-01`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/crm/service.ts:626-668`, `src/core/storage/types.ts`, `src/core/storage/postgres/adapter.ts:1476-1483, 1549-1587`, `src/core/storage/memory/adapter.ts:1430-1435`
- **Verified Root Cause**: `CrmService.updateLead` calls unlocked `tx.getLeadById(tenantId, leadId)` before validating `assertValidLeadStageTransition(existing.stage, input.stage)` and calling `tx.updateLead` (which matches only `(tenant_id, id)`). Under PostgreSQL `READ COMMITTED`, concurrent `PATCH /api/leads/[id]` calls (`Contacted -> Booked` racing `Contacted -> Qualified`) both read `Contacted`, pass validation, overwrite `Booked` directly to `Qualified` (illegal per `src/core/crm/state-machine.ts:10`), and write corrupted `crm_audit_logs`, diverging from `MemoryStorageAdapter`'s `AsyncMutex` serialization.
- **Surgical Fix Specification**:
  1. Add `lockLeadRow(tenantId: string, leadId: string): Promise<CrmLeadRecord | null>` to `TransactionalUnitOfWork` in `src/core/storage/types.ts`.
  2. Implement `lockLeadRow` in `PostgresUnitOfWork` using `.for('update').limit(1)` on `crmLeads` scoped by `(tenantId, leadId)`, and in `MemoryUnitOfWork` by delegating to `this.getLeadById(tenantId, leadId)`.
  3. Replace `tx.getLeadById(tenantId, leadId)` with `tx.lockLeadRow(tenantId, leadId)` at `src/core/crm/service.ts:627`. (`crm_leads` is a leaf table in the global lock hierarchy, so zero deadlock risk is introduced.)
- **Required Regression Test**:
  - `tests/integration/pg-concurrency.test.ts`: Race two real `pg.Pool` transactions calling `CrmService.updateLead` (`Contacted -> Booked` vs `Contacted -> Qualified`); assert strictly one succeeds, the other rejects with `400 VALIDATION_ERROR`, and `crm_audit_logs` contains only valid transitions.
  - `tests/unit/crm-export.test.ts`: Verify concurrent `updateLead` behavior across Memory and PGlite parity fixtures.

#### `FIX-02` [`P1`] — Make `CreditService.getLedger` Transactional and Snapshot-Consistent (`LC-02`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/credits/service.ts:466-494` (triggered concurrently by `src/components/workspace/workspace-view.tsx:277-295`)
- **Verified Root Cause**: `CreditService.getLedger` reads `credit_accounts` outside a transaction, then separately queries `listCreditLedger` and `getCreditLedgerSummary`. On `/workspace` mount and Refresh, `GET /api/workspace/credits` (which mutates via `sweepExpiredReservations`) runs concurrently with `GET /api/workspace/ledger`, causing torn reads between `account` and `summary` and falsely triggering the red `Drift Detected` badge (`workspace-view.tsx:913-916`).
- **Surgical Fix Specification**:
  1. Wrap `CreditService.getLedger` (`src/core/credits/service.ts:466-494`) inside `this.storage.runInTransaction(async (tx) => ...)`.
  2. Inside the transaction, run `await tx.sweepExpiredReservations({ now: this.clock.now(), tenantId })` (coordinated with `FIX-12`), acquire `const account = await tx.lockCreditAccount(tenantId)` (following global lock order `credit_accounts -> credit_reservations` and serializing cleanly against credit writers under PostgreSQL `READ COMMITTED`), and then sequentially read `entries = await tx.listCreditLedger(tenantId, filter)` and `summary = await tx.getCreditLedgerSummary(tenantId)`.
- **Required Regression Test**:
  - `tests/unit/credits-guardrails.test.ts` (Memory + PGlite): Run concurrent credit mutations (`reserve`/`commit`/`refund`/`sweepExpiredReservations`) alongside repeated `getLedger` calls (`Promise.all`), asserting `reconciliation.availableMatches === true` and `reconciliation.reservedMatches === true` on every response.

#### `FIX-03` [`P1`] — Continue Burst Drains & Schedule Backoff Wakeups in `scheduleMemorySessionDrain` (`LC-03`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/lib/api/memory-worker.ts:89-162`, `src/core/queue/processor.ts:431-502`
- **Verified Root Cause**: `scheduleMemorySessionDrain` coalesces calls while `current.drainTimer !== null`, caps each pass at `maxJobs = 10`, and discards the `DrainQueuedJobsResult` returned by `drainQueuedJobs(...)`. Consequently: (a) a burst of `> 10` monitor runs enqueued inside the `250ms` window strands jobs `#11+` in `status = 'queued'` with credits permanently reserved; (b) retryable job failures that requeue with `runAt = now + backoffDelayMs` never schedule a future wakeup timer and stay stranded forever in `memory` mode.
- **Surgical Fix Specification**:
  1. Capture `const drainResult = await drainQueuedJobs(...)` in `src/lib/api/memory-worker.ts:120`.
  2. Track scheduled wakeup timestamps per `(sessionId, epoch)` in `memory-worker.ts` (cleaning up on epoch mismatch / timer fire) so an incoming immediate `scheduleMemorySessionDrain` call preempts and replaces a longer pending backoff timer rather than coalescing behind it.
  3. Inside `finally` (strictly guarded by `liveAfter && liveAfter.epoch === capturedEpoch && !capturedSignal.aborted`):
     - If `shouldRerun || drainResult.processedCount >= maxJobs`, reschedule immediately (`delayMs: 0` or `options.delayMs`);
     - Else if `drainResult.requeuedCount > 0`, compute the earliest `job.runAt.getTime()` across `drainResult.results.filter((r) => r.outcome === 'requeued')` and schedule a coalesced wakeup timer at `Math.max(0, earliestRunAtMs - getActiveClock().now().getTime())`.
- **Required Regression Test**:
  - `tests/unit/api-route-handlers.test.ts`: Test (a) burst of `12` jobs with `maxJobs: 10` drains all `12` to `completed` with `reservedBalance === 0`, (b) a transient retryable connector failure on attempt 1 automatically retries after backoff delay and completes, (c) a fresh job enqueue preempts a multi-second backoff timer, and (d) `Reset Demo` epoch isolation still blocks late rescheduling.

#### `FIX-04` [`P1`] — Sync `crm_leads.triage_id` on Post-Promote AI Triage & Add Fallback Join (`LC-04`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/ai/service.ts:298-302`, `src/core/storage/types.ts`, `src/core/storage/postgres/adapter.ts:1509-1519, 1589-1605`, `src/core/storage/memory/adapter.ts:1450-1464, 1527-1543`
- **Verified Root Cause**: Promoting an untriaged signal creates a `crm_leads` row with `triage_id = null` (`src/core/crm/service.ts:286-310`). When AI triage runs later, `AiTriageService.commitAndPersist` invokes `tx.clearLeadReplyApprovalBySignalId(...)`, which clears approval columns without populating `triage_id = triage.id`. Subsequent `GET /api/leads?priority=...` queries join strictly on `ai_triages.id = crm_leads.triage_id` and omit the lead, contradicting `GET /api/leads/[id]` (which looks up triage by `signalId`) and leaving `triageId: null` in JSON exports.
- **Surgical Fix Specification**:
  1. Extend `clearLeadReplyApprovalBySignalId(tenantId, signalId, updatedAt, triageId?)` (or pass `triageId: triage.id`) in `TransactionalUnitOfWork` and both storage adapters so `AiTriageService.commitAndPersist` (`src/core/ai/service.ts:298-302`) atomically writes `triageId: triage.id` alongside clearing stale approval fields on any linked `crm_leads` row.
  2. As defense-in-depth, update `listLeads` with `filter.priority` in both `PostgresUnitOfWork` (`adapter.ts:1509-1519`) and `MemoryUnitOfWork` (`adapter.ts:1450-1464`) to match `ai_triages` by `triageId` falling back to `(crm_leads.triage_id IS NULL AND ai_triages.signal_id = crm_leads.signal_id)` within the same `tenantId`.
- **Required Regression Test**:
  - `tests/unit/crm-export.test.ts` (Memory + PGlite): Promote an untriaged signal (`sig_cp_06`), execute AI triage on it, and assert `getLeadDetail` and `listLeads({ priority: triage.priority })` both include the lead with `lead.triageId === triage.id` and matching JSON export `triageId`.

#### `FIX-05` [`P1`] — Add Lookback Holdback Buffer for Multi-Token BYOK SSE `delta` Scrubbing (`SA-01`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/ai/byok-client.ts:386-456`
- **Verified Root Cause**: `streamByokTriage` sanitizes each OpenAI SSE `choices[0].delta.content` frame independently (`line 418`) before yielding. When an upstream model or gateway emits a BYOK key split across short 2–5 character BPE token chunks (e.g., `["sk-te", "st-77", "77"]` or `["custom-gw-", "tok+42(a)[b]"]`), isolated per-chunk `sanitizeText` fails to match and streams the full unredacted key across consecutive SSE `delta` events.
- **Surgical Fix Specification**:
  1. In `streamByokTriage` (`src/core/ai/byok-client.ts:386-456`), maintain a `pendingReasoning` holdback buffer with `holdbackChars = Math.max(96, maxExpandedSecretVariantLength + 16)` computed from `secrets` (including raw, trimmed, URI-encoded, and JSON-escaped variants).
  2. For each non-empty `deltaText` (both main loop and trailing line), append to `pendingReasoning`, run `sanitizeText(pendingReasoning, secrets)`, and yield only the safe prefix up to `sanitized.length - holdbackChars` (backing off if the cut would bisect `[REDACTED]` or a UTF-16 surrogate pair), keeping the tail in `pendingReasoning`.
  3. On `[DONE]` or stream EOF (before final JSON parsing), flush the final `sanitizeText(pendingReasoning, secrets)` chunk if non-empty so short streams still emit `reasoning` delta frames cleanly.
- **Required Regression Test**:
  - `tests/unit/ai-triage-byok.test.ts`: Stream both `sk-test-...` and non-`sk-` custom gateway keys fragmented into 3-character SSE token deltas; assert zero occurrences of raw, trimmed, URI-encoded, or JSON-escaped secret substrings across concatenated SSE `delta` frames, `result` frames, and persisted DB rows.

#### `FIX-06` [`P1`] — Stop Echoing Raw Upstream Error Bodies & Harden `sanitizer.ts` Redaction (`SA-02`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/ai/byok-client.ts:328-343`, `src/core/shared/sanitizer.ts:3-56`, `src/core/ai/service.ts:539-557`
- **Verified Root Cause**: On upstream `4xx`/`5xx`, `byok-client.ts:331-339` embeds up to 300 characters of raw upstream HTTP body into `UpstreamError.message`, which `AiTriageService` logs to `stderr` and emits in SSE `error` frames. Partially masked provider echoes (such as `sk-ab****7890` or `custom-g****a)[b]`) bypass full-literal and `sk-[A-Za-z0-9_-]{8,}` redaction. Additionally, `sanitizer.ts` does not expand JSON-string-escaped secret forms (`\"`, `\\`) or scrub URI userinfo passwords (`postgres://user:pass@host/db`) in operational error logs.
- **Surgical Fix Specification**:
  1. In `src/core/ai/byok-client.ts:328-343`: stop embedding raw upstream error body snippets into `UpstreamError.message`. Read (or cancel on error) the bounded body, optionally parse JSON and extract ONLY `error.code` or `error.type` if strictly matching `/^[A-Za-z0-9_.-]{1,64}$/` and containing no secret prefix/value, and throw deterministic ``BYOK upstream provider returned HTTP ${response.status}${safeCode ? ` (${safeCode})` : ''}.``
  2. In `src/core/shared/sanitizer.ts`:
     - Add `JSON.stringify(candidate).slice(1, -1)` (and `\/` form if `/` is present) to `expandSecretVariants`;
     - Add masked-credential scrubbing (`/\b(?:sk-|gsk_|AIza)[A-Za-z0-9_-]{1,}(?:\*{2,}|•{2,}|\.{3})[A-Za-z0-9_-]*/g`) plus masked prefix/suffix scrubbing for supplied secrets of trimmed length `>= 8` (redacting `<4+ char secret prefix><*+/•+/...><optional trailing chars>`);
     - Add URI userinfo credential redaction (`/\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi` -> `'$1[REDACTED]$3'`).
- **Required Regression Test**:
  - `tests/unit/shared-primitives.test.ts`: Verify JSON-escaped custom keys, masked-prefix/suffix echoes (`sk-ab****7890`, `custom-g****a)[b]`), and `postgresql://user:secretpass@db.internal:5432/sf` URI redaction.
  - `tests/unit/ai-triage-byok.test.ts`: Simulate an OpenAI-style `401` JSON error containing `"Incorrect API key provided: sk-ab****7890"` and `"code": "invalid_api_key"`; verify SSE `error` and captured `stderr` logs emit only the deterministic message with zero key prefix/suffix echo.

#### `FIX-07` [`P1`] — Eliminate Demo Session Fixation, Cookie Shadowing & Absent-Origin CSRF Gap (`SA-03`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/lib/api/session.ts:141-169, 357-409`, `src/lib/api/http.ts:180-191`
- **Verified Root Cause**: (1) `resolveApiSession` adopts any attacker-supplied `sf_demo_session` cookie matching `DEMO_SESSION_ID_REGEX` via `store.getOrCreateSession(...)` instead of verifying a server-minted 32-hex live session; (2) browser cookies and `x-demo-session-id` share an identical unprefixed key namespace in `MemorySessionStore`; (3) `parseCookieHeader` uses last-wins overwriting (`cookies.set(key, decoded)`), allowing parent-domain tossed cookies to shadow host-only cookies per RFC 6265 §5.4; (4) `assertSameOrigin` allows absent `Origin` without inspecting `Sec-Fetch-Site`.
- **Surgical Fix Specification**:
  1. In `src/lib/api/session.ts:166` (`parseCookieHeader`): keep the first occurrence of each cookie name (`if (!cookies.has(key)) { cookies.set(key, decoded); }`).
  2. In `src/lib/api/session.ts:357-409`:
     - Keep `x-demo-session-id` keys unprefixed in `MemorySessionStore` (preserving full compatibility with `tests/unit/api-route-handlers.test.ts:2336, 2530`, which inspect header-based sessions via `getMemorySessionStore().getSession(sid)`).
     - Namespace browser cookie sessions under `cookie:${cookieId}` in `MemorySessionStore` (strictly disjoint because `:` is forbidden by `DEMO_SESSION_ID_REGEX`), while keeping the `Set-Cookie` cookie value as raw 32-hex (`sf_demo_session=<32-hex>; HttpOnly; SameSite=Lax; Path=/`).
     - Validate `sf_demo_session` against `MINTED_SESSION_COOKIE_REGEX = /^[0-9a-f]{32}$/` and look up existing sessions strictly via `store.getSession('cookie:' + cookieSessionId)`. If missing, malformed, expired, or unknown, mint a fresh `crypto.randomBytes(16).toString('hex')` session under `cookie:${mintedId}` and emit `Set-Cookie` to rotate the client cookie.
     - Verify `ctx.sessionId` holds the exact `MemorySessionStore` key (`entry.sessionId`) so `updateApiSessionContext`, `resetApiSession`, and `scheduleMemorySessionDrain` operate seamlessly on both namespaces.
  3. In `src/lib/api/http.ts:183-187` (`assertSameOrigin`): when `rawOrigin === null`, inspect `request.headers.get('sec-fetch-site')`; if present and its lowercased trimmed value is neither `'same-origin'` nor `'none'`, throw `ForbiddenError` (`403`, `reason: 'CROSS_SITE_FETCH_METADATA'`). (Headless clients, Vitest, and Playwright Layer 2 omit `Sec-Fetch-Site` and remain unaffected.)
- **Required Regression Test**:
  - `tests/unit/api-route-handlers.test.ts`: Assert (a) duplicate `Cookie:` headers use first-wins precedence, (b) an arbitrary or unknown `sf_demo_session` cookie is rotated via `Set-Cookie` to a new 32-hex ID rather than adopted, (c) passing a live browser cookie's 32-hex value in `x-demo-session-id` accesses an isolated session rather than the victim's cookie session, and (d) mutating requests with absent `Origin` + `Sec-Fetch-Site: cross-site` or `same-site` reject with `403 FORBIDDEN` (while `same-origin`, `none`, or absent `Sec-Fetch-Site` pass).

#### `FIX-08` [`P1`] — Globally Prune Expired `idempotency_keys` Rows (`PU-03`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/storage/types.ts`, `src/core/storage/postgres/adapter.ts:716-726`, `src/core/storage/memory/adapter.ts:664-672`, `src/worker/runner.ts:175-187`
- **Verified Root Cause**: Every UI mutation generates a one-time random `Idempotency-Key` (`src/lib/client/api-client.ts:407-413`), and `tryClaimIdempotencyKey` only deletes an expired row if the identical `(tenantId, scope, key)` is re-sent. Although `drizzle/0000_initial.sql:265` already created `idempotency_keys_expires_at_idx`, expired rows (with full `response_body` JSONB) are never globally pruned, causing unbounded PostgreSQL table growth and increasing `structuredClone(this.world)` transaction overhead in Memory mode.
- **Surgical Fix Specification**:
  1. Add `pruneExpiredIdempotencyKeys(params: { now: Date; limit?: number }): Promise<number>` to `StorageAdapter` in `src/core/storage/types.ts`.
  2. In `PostgresStorageAdapter`: delete up to `limit` (default `500`) rows where `expires_at <= $now` ordered by `expires_at ASC` via a bounded CTE/subquery utilizing the existing `idempotency_keys_expires_at_idx` (**zero migration required**), returning the deleted row count.
  3. In `MemoryStorageAdapter`: delete expired rows (`expiresAt.getTime() <= now.getTime()`, honoring optional `limit`) and opportunistically prune expired rows inside `MemoryUnitOfWork.tryClaimIdempotencyKey`.
  4. Call `await this.storage.pruneExpiredIdempotencyKeys({ now: this.clock.now() })` on the existing periodic maintenance interval in `WorkerRunner.runOnce()` (`src/worker/runner.ts:175-187`).
- **Required Regression Test**:
  - `tests/unit/credits-guardrails.test.ts` (Memory + PGlite): Advance `FakeClock` past TTL, invoke `pruneExpiredIdempotencyKeys`, verify expired one-time keys are removed while active unexpired keys still replay cleanly.
  - `tests/unit/worker-runner.test.ts`: Verify `WorkerRunner.runOnce()` prunes expired idempotency keys on its maintenance tick.

#### `FIX-09` [`P1`] — Fix Job Cancellation Numeric Credit Refund Display (`LC-05`; absorbs `PU-01`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `src/components/monitors/monitors-view.tsx:468-476`, `src/app/api/jobs/[id]/cancel/route.ts:55-60` (reference contract: `src/core/queue/engine.ts:710-739`, `src/core/queue/types.ts:96-99`)
- **Verified Root Cause**: `POST /api/jobs/[id]/cancel` returns `{ job, creditRefunded: boolean }`, but `MonitorsView.handleCancelJob` (`src/components/monitors/monitors-view.tsx:468`) mistypes `creditRefunded` as `number` and interpolates it directly at line `475`, rendering `"Canceled job_xxxxxxxx · refunded true credits."` (or `false`).
- **Surgical Fix Specification**:
  1. In `src/app/api/jobs/[id]/cancel/route.ts:55-60`: preserve `creditRefunded: result.creditRefunded` (`boolean`, for API backwards compatibility) and add `refundedCredits: result.creditRefunded ? result.job.creditCost : 0` (`number`).
  2. In `src/components/monitors/monitors-view.tsx:468-476`: update the response DTO type to `{ job: JobDto; creditRefunded: boolean; refundedCredits?: number }` and render:
     - When `res.creditRefunded` is true: ``const refunded = res.refundedCredits ?? res.job.creditCost;`` -> ``Canceled ${shortenId(job.id)} · refunded ${refunded} ${refunded === 1 ? 'credit' : 'credits'}.``
     - Otherwise: ``Canceled ${shortenId(job.id)}.``
- **Required Regression Test**:
  - Verified directly by `FIX-22` (`TC-UI-06` in `tests/e2e/full-saas-flows.spec.ts`) asserting the cancel banner matches `/refunded \d+ credit/i` and contains zero `true`/`false`.

#### `FIX-10` [`P1`] — Add Monotonic Sequence & Abort Guards in `SessionProvider` (`LC-06`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `src/lib/client/session-context.tsx:50-145`
- **Verified Root Cause**: `SessionProvider` issues unguarded `GET /api/session`, `PATCH /api/session`, and `POST /api/session/reset` calls without a monotonic request sequence counter or `AbortController`. If a background `refreshSession()` triggered by `/monitors`, `/triage`, or `/pipeline` resolves after a user's `switchTenant`, `switchRole`, or `resetDemo`, it overwrites `session` with stale workspace/role state without bumping `sessionVersion`, creating split-brain UI permissions and header/page mismatch.
- **Surgical Fix Specification**:
  1. Add `requestSeqRef = useRef(0)` and `refreshControllerRef = useRef<AbortController | null>(null)` to `SessionProvider` (`src/lib/client/session-context.tsx`).
  2. Abort `refreshControllerRef.current` whenever `refreshSession`, `switchTenant`, `switchRole`, or `resetDemo` begins, and on component unmount.
  3. Capture `const seq = ++requestSeqRef.current` in every session fetch/mutation, pass `signal: controller.signal` into `apiFetch('/api/session', { signal })`, ignore aborted refresh errors cleanly, and guard all `setSession` / `setError` / `setLoading` / `setMutating` updates with `mountedRef.current && seq === requestSeqRef.current`.
- **Required Regression Test**:
  - `tests/unit/byok-client-boundary.test.ts` (or companion unit test): Verify out-of-order resolution (delayed `GET /api/session` settling after `PATCH /api/session`) leaves the newer tenant/role intact and never reverts session state.

#### `FIX-11` [`P1`] — Render Recoverable Session Bootstrap Error UI in `AppShell` (`PU-02`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `src/components/shell/app-shell.tsx:120-130, 508-514`, `src/lib/client/session-context.tsx:50-74`
- **Verified Root Cause**: When initial `GET /api/session` fails, `SessionProvider` sets `error`, sets `loading = false`, and leaves `session = null` (`isReady = false`). Neither `AppShell` nor any of the 6 page views reads `error` from `useSession()`, and every view keeps local `loading = true` behind `if (!isReady) return;`, leaving all 6 pages trapped on infinite skeleton loaders with no error message or Retry action.
- **Surgical Fix Specification**:
  1. In `src/lib/client/session-context.tsx`: when `refreshSession()` is invoked while `session === null`, set `loading = true` and `error = null` before issuing the fetch so Retry transitions cleanly.
  2. In `src/components/shell/app-shell.tsx:120-130`: destructure `error` and `refreshSession` from `useSession()`.
  3. Inside `<main>` (`src/components/shell/app-shell.tsx:508-514`): when `!loading && !session && error`, render a clear `role="alert"` recovery card (`data-testid="session-bootstrap-error"`) displaying `error` and a **Retry Connection** button calling `void refreshSession()` instead of mounting skeleton-locked `{children}`.
- **Required Regression Test**:
  - Verify via unit test / build + full Playwright `TC-UI-01..12` (remembering `03-test-contract.md` Section 5 forbids `page.route()` stubbing inside locked Layer 1 `TC-UI-*` specs; verify bootstrap error rendering via Vitest or isolated component test).

---

### Priority P2 Fixes (`FIX-12` .. `FIX-22`)

#### `FIX-12` [`P2`] — Sweep Expired Credit Reservations Consistently Across Balance-Reading Endpoints (`LC-07`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/analytics/service.ts:173-185`, `src/core/tenant/service.ts:73-91`, `src/core/credits/service.ts:466-494`
- **Verified Root Cause**: `CreditService.getCreditSummary` calls `sweepExpiredReservations({ tenantId })` (`src/core/credits/service.ts:436`), whereas `AnalyticsService.getOverview`, `TenantService.getWorkspaceDetail` (`/api/session`), and `CreditService.getLedger` do not. In `memory` mode (no background `WorkerRunner`), expired AI triage reservations remain deducted on `/` and in the `AppShell` header badge until the user visits `/workspace`.
- **Surgical Fix Specification**:
  1. Invoke `await this.storage.sweepExpiredReservations({ now: this.clock.now(), tenantId })` before reading `credit_accounts` in `AnalyticsService.getOverview` (`src/core/analytics/service.ts:173`) and `TenantService.getWorkspaceDetail` (`src/core/tenant/service.ts:73`), and inside `CreditService.getLedger`'s transaction (`FIX-02`).
  2. In `PostgresStorageAdapter.sweepExpiredReservations`, when `params.tenantId !== undefined`, add a fast-path non-locking existence check (`SELECT 1 FROM credit_reservations WHERE tenant_id = $1 AND status = 'reserved' AND expires_at IS NOT NULL AND expires_at <= $now LIMIT 1`) before opening a `FOR UPDATE` write transaction so hot read-only `/api/session` and `/api/overview` calls incur zero write lock contention when no reservations are expired.
- **Required Regression Test**:
  - `tests/unit/monitors-analytics.test.ts` (Memory + PGlite): Create a `60_000ms` AI triage reservation, advance `FakeClock` by `61_000ms`, and verify `getWorkspaceDetail`, `getOverview`, and `getLedger` all sweep and report the restored `availableBalance` and `reservedBalance === 0`.

#### `FIX-13` [`P2`] — Fix Sliding-Window `Retry-After` Calculation After Lowering `rateLimitPerMinute` (`LC-08`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/storage/postgres/adapter.ts:830-838`, `src/core/storage/memory/adapter.ts:739-747`
- **Verified Root Cause**: Both adapters compute `waitMs` from `activeHits[0]`. When `rateLimitPerMinute` is lowered below `activeHits.length` (e.g., 5 active hits and limit lowered to 2), the oldest single hit aging out still leaves 4 active hits (`>= 2`), causing clients retrying at `Retry-After` to immediately hit `429 RATE_LIMITED` again. Capacity actually reopens only when `activeHits[activeHits.length - params.limit]` expires.
- **Surgical Fix Specification**:
  1. In `src/core/storage/postgres/adapter.ts:831` and `src/core/storage/memory/adapter.ts:740`, replace `const oldest = activeHits[0]!;` with `const blockingHit = activeHits[activeHits.length - params.limit]!;` and compute `waitMs = blockingHit.createdAt.getTime() + params.windowMs - params.now.getTime()`. (Preserves index `0` whenever `activeHits.length === params.limit` and keeps `retryAfterSeconds` within `[1, maxWindowSec]`.)
- **Required Regression Test**:
  - `tests/unit/credits-guardrails.test.ts` (Memory + PGlite): Record 5 hits at `t = 0s, 10s, 20s, 30s, 40s`, lower `rateLimitPerMinute` to `2` at `t = 45s`, assert `429` emits `retryAfterSeconds === 45` (not `15`), advance `FakeClock` by `45_001ms`, and verify the next request succeeds.

#### `FIX-14` [`P2`] — Multi-Address Pinned DNS Fallback, BYOK Control-Char Validation & Sync Throw Cleanup (`SA-04`)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/shared/ssrf.ts:281-290, 468-520, 617-648, 923-934`, `src/core/ai/byok-client.ts:70-128`
- **Verified Root Cause**: (1) `defaultDnsLookup` returns `AAAA` before `A` for many dual-stack hosts, yet `safeFetch` passes only `records[0]` to `createPinnedLookup`, causing valid BYOK/`http_feed` requests to fail with `ENETUNREACH` in IPv4-only Docker Compose bridge networks even though all IPv4 records passed `isBlockedIp`; (2) `validateByokConfig` does not reject control chars (`\r`, `\n`, `\0`) or overly long `apiKey` values pre-flight; (3) if `https.request(...)` throws synchronously (e.g., `ERR_INVALID_CHAR`), `executeNodeHttpsTransport` leaks `timeoutHandle` and `req.signal`'s `abort` listener without calling `cleanup()`.
- **Surgical Fix Specification**:
  1. Add optional `resolvedAddresses?: readonly DnsLookupRecord[]` to `SafeTransportRequest` and `createPinnedLookup(pinnedAddress, pinnedFamily, resolvedAddresses?)` (100% compatible with existing 2-arg callers and `TC-UNIT-07`). Deduplicate the already-validated records (ordering IPv4 before IPv6 or preserving primary + all validated alternates) and return the full pre-validated list when `options.all === true`, enabling Node 22 Happy Eyeballs (`autoSelectFamily`) strictly across pre-validated IPs with zero extra DNS queries. Pass `resolvedAddresses: validated.resolvedAddresses` from `safeFetch` (`ssrf.ts:923-934`).
  2. In `validateByokConfig` (`src/core/ai/byok-client.ts:70-92`), reject `rawApiKey` containing control characters (`/[\u0000-\u001F\u007F]/`) or exceeding `512` characters with `ValidationError` (`400`) before reserving credits.
  3. In `executeNodeHttpsTransport` (`src/core/shared/ssrf.ts:635-795`), wrap `https.request(...)`, `httpReq.write(...)`, and `httpReq.end()` in `try { ... } catch (err) { settled = true; cleanup(); reject(new UpstreamError('External HTTPS request failed.', { reason: err instanceof Error ? err.message : 'Request initialization failed.' })); }`.
- **Required Regression Test**:
  - `tests/unit/rbac-ssrf.test.ts`: Verify `createPinnedLookup` returns all pre-validated dual-stack addresses under `{ all: true }` (while keeping 2-arg `{ all: false }` / `{ all: true }` tests green) and verify `executeNodeHttpsTransport` cleanly rejects with `502 UPSTREAM_ERROR` and detaches listeners on invalid header char sync throw.
  - `tests/unit/ai-triage-byok.test.ts`: Verify control-character or `>512`-char BYOK `apiKey` rejects pre-flight with `400 VALIDATION_ERROR` and `0` credit deduction.

#### `FIX-15` [`P2`] — Fast-Fail Premature Stream Close, `.unref()` Timeout & Cleanup on Cancel in `executeNodeHttpsTransport` (`PU-08`)
- **Owner Tier**: `High-Risk Core -> Neon high` *(coordinate with `FIX-14` in `src/core/shared/ssrf.ts`)*
- **Source Locations**: `src/core/shared/ssrf.ts:620-628, 673-757`
- **Verified Root Cause**: `executeNodeHttpsTransport` omits a `res.on('close', ...)` check for `!res.complete`, causing mid-body TCP/TLS disconnects to stall the `ReadableStream` until `timeoutMs` (`8s`/`20s`) expires. Additionally, `timeoutHandle` is not `.unref?.()`'d, and `onAbortDuringBody` is scoped inside `start()` so `ReadableStream.cancel()` cannot remove it from `controller.signal`.
- **Surgical Fix Specification**:
  1. Call `timeoutHandle.unref?.()` right after `setTimeout` (`src/core/shared/ssrf.ts:620`).
  2. Hoist `onAbortDuringBody` (and a shared `detachBodyListeners()` helper) outside `start()` so `'end'`, `'error'`, `'close'`, and `cancel()` all detach `onAbortDuringBody` from `controller.signal`.
  3. Attach `res.on('close', () => { if (!streamClosed && !res.complete) { failStream(new UpstreamError('External HTTPS stream closed prematurely.')); } })` and clean it up on normal `'end'`.
- **Required Regression Test**:
  - `tests/unit/rbac-ssrf.test.ts`: Add a real loopback TLS endpoint that writes partial `Content-Length` bytes and destroys `req.socket`, asserting `executeNodeHttpsTransport` fails fast (`< 500ms` vs `3_000ms` timeout) with `502 UPSTREAM_ERROR`.

#### `FIX-16` [`P2`] — Scope `MonitorService` Reads & Add 2 Missing Operational Indexes (`PU-04`, Scoped)
- **Owner Tier**: `High-Risk Core -> Neon high`
- **Source Locations**: `src/core/monitors/service.ts:291-294, 688-693`, `src/core/storage/types.ts`, `src/core/storage/postgres/schema.ts:153-157, 304-314`, `src/core/storage/postgres/adapter.ts`, `src/core/storage/memory/adapter.ts`, `drizzle/`
- **Verified Root Cause**: (1) `MonitorService.listMonitors()` loads unbounded `this.storage.listJobs(tenantId)` on every `/monitors` load and polling completion solely to find the latest job per monitor; (2) `MonitorService.listSignals()` scopes `listAiTriages` to `{ signalIds }` but loads all tenant `crm_leads` unboundedly; (3) `credit_reservations` lacks a cross-tenant partial index for `WorkerRunner`'s 30-second `sweepExpiredReservations({})` query (`WHERE status = 'reserved' AND expires_at IS NOT NULL AND expires_at <= $now ORDER BY expires_at ASC, id ASC LIMIT 100`), and `job_queue` lacks a `(tenant_id, monitor_id, created_at DESC, id DESC)` index for `GET /api/jobs?monitorId=...` and per-monitor latest-job lookup.
- **Explicit Scope Boundary (Anti-Overengineering Calibration)**:
  - **IN SCOPE**: Fix `MonitorService.listMonitors()`, `MonitorService.listSignals()`, and add the two operational indexes via an incremental Drizzle migration.
  - **DEFERRED (DO NOT DO in Step 5C)**: Do **not** rewrite `AnalyticsService.getOverview()` (`src/core/analytics/service.ts:176-185`) into 5 bespoke SQL aggregation methods across dual adapters; keeping canonical KPI formulas unified in `AnalyticsService` preserves guaranteed Memory/Postgres parity (`TC-UNIT-19`) at MVP tenant volumes.
- **Surgical Fix Specification**:
  1. Add optional `signalIds?: string[]` to `ListLeadsFilter` (`src/core/storage/types.ts`), filter via `inArray(crmLeads.signalId, filter.signalIds)` in `PostgresUnitOfWork.listLeads` (utilizing existing `crm_leads_tenant_signal_uidx`) and `Set` lookup in `MemoryUnitOfWork.listLeads`, and pass `{ signalIds }` in `MonitorService.listSignals()` (`src/core/monitors/service.ts:691`).
  2. Add `listLatestJobPerMonitor(tenantId: string): Promise<JobRecord[]>` to `StorageAdapter` (using PostgreSQL `DISTINCT ON (monitor_id) ... WHERE tenant_id = $1 AND monitor_id IS NOT NULL ORDER BY monitor_id, created_at DESC, id DESC` and single-pass Map parity in `MemoryStorageAdapter`), and replace unbounded `listJobs(tenantId)` in `MonitorService.listMonitors()` (`src/core/monitors/service.ts:293`).
  3. Add 2 indexes to `src/core/storage/postgres/schema.ts`:
     - `credit_reservations_expired_sweep_idx` on `creditReservations (expiresAt.asc(), id.asc())` with `.where(sql`${table.status} = 'reserved' AND ${table.expiresAt} IS NOT NULL`)`;
     - `job_queue_tenant_monitor_created_idx` on `jobQueue (tenantId, monitorId, createdAt.desc(), id.desc())`.
  4. **Drizzle Migration Requirement**: Run `npm run db:generate` to append a clean incremental migration (`drizzle/0001_*.sql` + updated `drizzle/meta/_journal.json` and snapshot — do not hand-edit `0000_initial.sql` out of sync), then re-run `tests/unit/storage-parity.test.ts` so `migratePglite` verifies the full migration chain from `0000` -> `0001` cleanly.
- **Required Regression Test**:
  - `tests/unit/storage-parity.test.ts`: Assert `pg_indexes` on PGlite contains `credit_reservations_expired_sweep_idx` and `job_queue_tenant_monitor_created_idx`, and verify `listLatestJobPerMonitor` and `listLeads(tenantId, { signalIds })` parity across Memory and PGlite.
  - `tests/unit/monitors-analytics.test.ts`: Confirm `listMonitors()` returns exact latest job per monitor and `listSignals()` returns exact `promotedLeadId` bindings across Memory and PGlite.

#### `FIX-17` [`P2`] — Close `scripts/delivery-audit.sh` Blind Spots & Docker Worker PID 1 Signal Indirection (`SA-05`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `scripts/delivery-audit.sh:53-55, 86-99, 131-133, 258-274`, `Dockerfile:35`, `docker-compose.yml:29-73`
- **Verified Root Cause**: (1) Check 1 uses `grep -vE` on entire matched lines in `tests/`, allowing a co-located real secret on the same line as `sk-test-...` or `test-placeholder` to bypass detection; (2) Check 3 is case-sensitive and omits `localhost` / `[::1]` proxy addresses and `tests/` / root config files; (3) Check 5 static regex misses dynamic `import('next/...')` / `import('react')` / `import('@/lib/...')` in `src/core/` and `src/worker/`; (4) Check 9 inspects only 3 paths instead of all `src/*` (verified zero `localStorage`/`sessionStorage`/`document.cookie`/`indexedDB` references exist anywhere in `src/`); (5) `Dockerfile:35` launches `CMD ["npm", "run", "worker"]` without `init: true`, interposing `npm` -> `sh` -> `tsx` between container `SIGTERM` and `src/worker/main.ts`.
- **Surgical Fix Specification**:
  1. In `scripts/delivery-audit.sh` (keeping strict macOS `bash 3.2` / BSD `sed` / BSD `grep -E` compatibility):
     - **Check 1**: For `^tests/` files, strip only synthetic tokens (`sed -E 's/sk-(test|fake)-[A-Za-z0-9_-]+//g; s/[A-Za-z0-9_-]*test-placeholder[A-Za-z0-9_-]*//g'`) before re-matching `grep -E "${SECRET_RE}"`.
     - **Check 3**: Use case-insensitive `grep -inE` for `(127\.0\.0\.1|localhost|\[::1\]):(7890|7891|1080|8080|8118)|(http|https|all)_proxy=` across `src/*|tests/*|scripts/*|.github/*|.env.example|docker-compose.yml|Dockerfile|orca.yaml|package.json|*.config.*|tsconfig.json` (intentionally excluding policy prose in `AGENTS.md` and `docs/`, since `AGENTS.md:12` documents the forbidden pattern).
     - **Check 5**: Add dynamic `import\([[:space:]]*['"]...` matching for `next`, `react`, `react-dom`, `@/(app|components|lib)`, and relative `../` escapes in `src/core/*` and `src/worker/*`.
     - **Check 9**: Widen `STORAGE_RE` scan to all `src/*` files.
  2. In `Dockerfile:35`, change worker `CMD` to `["node", "--import", "tsx", "src/worker/main.ts"]` (verified `tsx@4.23.18` exports `.` loader for Node 22 `--import tsx`), and add `init: true` to the `web` and `worker` services in `docker-compose.yml`.
- **Required Regression Verification**:
  - Run `bash scripts/delivery-audit.sh` (exit `0`, all 10 checks pass) and verify `node --import tsx -e "import './src/worker/config.ts'"` exits `0`.

#### `FIX-18` [`P2`] — Fix Child-Process Group Cleanup & Screencast Teardown Ordering in `scripts/capture-portfolio-media.ts` (`PU-05`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `scripts/capture-portfolio-media.ts:53-88, 435-480`
- **Verified Root Cause**: `startServer()` spawns `npm run start` without `detached: true`, so `stopServer()` signals only the `npm` wrapper PID, risking an orphaned `next start` process holding port `3101`. Separately, in `captureDemoVideoViaScreencast()`, if `runDemoWalkthrough(page)` throws, `finally` discards `pendingWrites` and deletes `framesDir` before stopping screencast or awaiting in-flight `fs.writeFile` calls, causing unhandled `ENOENT` rejections.
- **Surgical Fix Specification**:
  1. In `startServer()` (`scripts/capture-portfolio-media.ts:53-70`): pass `detached: process.platform !== 'win32'`, and in `stopServer()` (`lines 72-88`) terminate the full process group on POSIX via `process.kill(-child.pid, 'SIGTERM')` / `'SIGKILL'` (ignoring `ESRCH`), falling back to `child.kill(...)` on Windows.
  2. In `captureDemoVideoViaScreencast()` (`lines 435-480`): declare `cdp` and the `onScreencastFrame` listener outside `try`, and inside `finally` detach the listener, call `await cdp?.send('Page.stopScreencast').catch(() => {})`, `await Promise.allSettled(pendingWrites)`, `await context.close()`, and only then `await fs.rm(framesDir, { recursive: true, force: true })`.
- **Required Regression Verification**:
  - `npm run typecheck && npm run lint`; verify clean port `3101` release after script exit.

#### `FIX-19` [`P2`] — Split `creditsError` and `ledgerError` States in `WorkspaceView` (`PU-06`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `src/components/workspace/workspace-view.tsx:182-295, 500-515, 900-965`
- **Verified Root Cause**: `loadCredits()` and `loadLedger()` run concurrently and share a single `error` state; `loadCredits()` clears `error` on success (`line 205`) while `loadLedger()` never clears `error` on success (`line 250`). A succeeding credits fetch silently wipes a ledger error (rendering `"No ledger entries match this filter."`), and a succeeding ledger filter fetch leaves a prior ledger error banner stuck on screen.
- **Surgical Fix Specification**:
  1. Split `error` into independent `creditsError` and `ledgerError` states in `src/components/workspace/workspace-view.tsx`.
  2. Clear `creditsError` on `loadCredits` success and `ledgerError` on `loadLedger` success (and on `sessionVersion` transitions).
  3. Render `creditsError` in the top alert banner and render `ledgerError` cleanly inside the Append-Only Credit Ledger card (with a Retry action or clear alert message rather than the empty-filter message).
- **Required Regression Verification**:
  - `npm run typecheck && npm run lint && npm run build` + `TC-UI-10` passing in Playwright.

#### `FIX-20` [`P2`] — Preserve `signalId` Query Param on Overview High-Intent Signal Deep Links (`PU-07`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `src/components/overview/overview-view.tsx:668-675` (reference: `src/app/triage/page.tsx:20-32`, `src/components/pipeline/pipeline-view.tsx:1017`)
- **Verified Root Cause**: Every row in Overview's Top High-Intent Signals table renders `<Link href="/triage">Triage</Link>`, omitting `sig.signalId` even though `/triage` already parses `?signalId=...` and selects that exact signal.
- **Surgical Fix Specification**:
  1. Update `src/components/overview/overview-view.tsx:670` to `<Link href={`/triage?signalId=${encodeURIComponent(sig.signalId)}`}>`.
- **Required Regression Test**:
  - Assert in `tests/e2e/full-saas-flows.spec.ts` (`TC-UI-01`) that Overview's high-intent table Triage links include `/triage?signalId=` query parameters.

#### `FIX-21` [`P2`] — Add WCAG 2.1 AA Semantic Text-Ink Tokens for Soft-Tinted Banners, Badges & Active Dark Nav (`PU-09`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `src/app/globals.css:5-88`, `src/components/ui/badge.tsx:16-24`, `src/components/ui/button.tsx:14-26`, `src/components/shell/app-shell.tsx:254-266, 474-482`, `src/components/workspace/workspace-view.tsx:652-662, 784-789`, `src/components/triage/triage-view.tsx:1284-1290`
- **Verified Root Cause**: Independently computed WCAG 2.1 luminance ratios confirm small (`10px–12px`) text fails `4.5:1` AA on soft tinted surfaces: Light warning `#D97706` on `#FFFBEB` (`3.07:1`), Light success `#059669` on `#ECFDF5` (`3.58:1`), Light info `#0284C7` on `#F0F9FF` (`3.84:1`), Light danger `#DC2626` on `#FEF2F2` (`4.41:1`), Dark accent `#6366F1` on `rgba(99,102,241,0.14)` over `#11151E` (`3.56:1`), and Dark danger `#F43F5E` on `rgba(244,63,94,0.14)` over `#11151E` (`4.34:1`).
- **Surgical Fix Specification**:
  1. In `src/app/globals.css`, preserve solid `--accent-primary` and `--status-*` tokens for solid backgrounds/icons/charts, and add AA-verified text-ink custom properties mapped into `@theme inline` (`text-accent-ink`, `text-success-ink`, `text-warning-ink`, `text-danger-ink`, `text-info-ink`):
     - Light (`:root`): `--accent-ink: #4338CA` (`7.07:1`), `--status-success-ink: #047857` (`5.21:1`), `--status-warning-ink: #92400E` (`6.84:1`), `--status-danger-ink: #B91C1C` (`5.91:1`), `--status-info-ink: #0369A1` (`5.57:1`).
     - Dark (`.dark`): `--accent-ink: #A5B4FC` (`7.97:1`), `--status-success-ink: #34D399` (`7.69:1`), `--status-warning-ink: #FBBF24` (`8.68:1`), `--status-danger-ink: #FB7185` (`5.93:1`), `--status-info-ink: #38BDF8` (`6.64:1`).
  2. Switch soft-surface text classes (`bg-*-soft text-*`) to `text-*-ink` in `badge.tsx`, `button.tsx` (`danger` and `subtle`), `app-shell.tsx` (active sidebar nav link and `role-readonly-banner`), `workspace-view.tsx` (`settings-owner-only-notice` and BYOK info callout), `triage-view.tsx` (HITL human-review warning), and any remaining `bg-*-soft text-*` callouts.
- **Required Regression Verification**:
  - `npm run build && npm run test:e2e` (Light & Dark `TC-UI-01` / `TC-UI-12`) + visual spot-check on updated QA screenshots.

#### `FIX-22` [`P2`] — Strengthen Weak E2E Assertions in `TC-UI-06` and `TC-UI-10` (`PU-10`)
- **Owner Tier**: `Standard -> Helium high`
- **Source Locations**: `tests/e2e/full-saas-flows.spec.ts:302-324, 518-524`
- **Verified Root Cause**: `TC-UI-06` never asserts the rendered cancel status banner text (which allowed `FIX-09` / `"refunded true credits"` to pass Playwright undetected). `TC-UI-10` checks only `expect(workspace.ledgerTable).toBeVisible()` after `filterLedger('refund')` and checks `toContainText('Reserve')` without verifying non-matching entry types are excluded from `tbody`.
- **Surgical Fix Specification**:
  1. In `TC-UI-06` (`tests/e2e/full-saas-flows.spec.ts:302-324`): after clicking `job-cancel-btn-<queuedId>` and awaiting the `200` response, assert the rendered status banner inside `monitors.root` (`[role="status"]`) matches `/refunded \d+ credit/i` and does NOT match `/\b(true|false)\b/i`.
  2. In `TC-UI-10` (`tests/e2e/full-saas-flows.spec.ts:518-524`): wait for the filtered `/api/workspace/ledger` response on both `reserve` and `refund` tab switches, assert `workspace.ledgerTable.locator('tbody tr')` has count `>= 1`, verify every row under `reserve` displays `Reserve` (and zero `Grant`/`Commit`/`Refund` type badges), and verify every row under `refund` displays `Refund` (and zero `Grant`/`Reserve`/`Commit` type badges).
  *(Note: Additive strengthening preserves 100% of locked `03-test-contract.md` assertions.)*
- **Required Regression Verification**:
  - `npm run test:e2e` passes all 3 layers cleanly against port `3101`.

---

## 4. Authoritative Step 5C Fix Checklist

### Track A — `High-Risk Core -> Neon high` (13 Fixes)
- [ ] **`FIX-01` (`P1`, `LC-01`)**: Add `lockLeadRow` (`FOR UPDATE`) to `TransactionalUnitOfWork` & adapters; use in `CrmService.updateLead` (`src/core/crm/service.ts:627`) + PG/unit concurrency regression tests.
- [ ] **`FIX-02` (`P1`, `LC-02`)**: Execute `CreditService.getLedger` inside `runInTransaction` with `lockCreditAccount` (`src/core/credits/service.ts:466-494`) + concurrent reconciliation test.
- [ ] **`FIX-03` (`P1`, `LC-03`)**: Capture `DrainQueuedJobsResult` in `src/lib/api/memory-worker.ts`; continue burst drains (`processedCount >= maxJobs`), schedule backoff wakeups (`requeuedCount > 0`), and preempt longer timers on new enqueue + regression tests.
- [ ] **`FIX-04` (`P1`, `LC-04`)**: Set `crm_leads.triage_id = triage.id` on triage commit (`src/core/ai/service.ts:298-302`) and add signalId fallback join in `listLeads(priority)` across both adapters + parity test.
- [ ] **`FIX-05` (`P1`, `SA-01`)**: Add lookback holdback redaction buffer in `streamByokTriage` (`src/core/ai/byok-client.ts:386-456`) + 3-char multi-token SSE redaction tests.
- [ ] **`FIX-06` (`P1`, `SA-02`)**: Stop embedding raw upstream HTTP error bodies in `UpstreamError.message` (`src/core/ai/byok-client.ts:328-343`); add JSON-escaped, masked-echo, and URI userinfo redaction in `src/core/shared/sanitizer.ts` + regression tests.
- [ ] **`FIX-07` (`P1`, `SA-03`)**: First-wins `parseCookieHeader`, `cookie:<32-hex>` store namespace with `store.getSession` rotation (keeping header keys unprefixed for existing test compatibility), and `Sec-Fetch-Site` fallback in `assertSameOrigin` (`src/lib/api/session.ts`, `src/lib/api/http.ts`) + unit tests.
- [ ] **`FIX-08` (`P1`, `PU-03`)**: Add `pruneExpiredIdempotencyKeys` to `StorageAdapter` + both adapters (reusing existing `idempotency_keys_expires_at_idx`, zero migration) and invoke in `WorkerRunner.runOnce()` + opportunistic Memory pruning + tests.
- [ ] **`FIX-12` (`P2`, `LC-07`)**: Sweep expired reservations in `AnalyticsService.getOverview`, `TenantService.getWorkspaceDetail`, and `CreditService.getLedger` (with fast-path PG precheck when none expired) + parity test.
- [ ] **`FIX-13` (`P2`, `LC-08`)**: Replace `activeHits[0]` with `activeHits[activeHits.length - params.limit]` in both adapters' `recordRateLimitHitAndCount` + lowered-limit `Retry-After` parity test.
- [ ] **`FIX-14` (`P2`, `SA-04`)**: Support pre-validated `resolvedAddresses` in `createPinnedLookup` / `safeFetch`, reject control-char / `>512`-char BYOK `apiKey` pre-flight in `validateByokConfig`, and wrap `https.request`/`write`/`end` with `cleanup()` on sync throw + unit tests.
- [ ] **`FIX-15` (`P2`, `PU-08`)**: Add `res.on('close')` `!res.complete` fast-fail, `.unref?.()` on `timeoutHandle`, and `onAbortDuringBody` cleanup in `cancel()` inside `executeNodeHttpsTransport` (`src/core/shared/ssrf.ts`) + real loopback TLS abrupt-close test.
- [ ] **`FIX-16` (`P2`, `PU-04` scoped)**: Add `listLatestJobPerMonitor` and `listLeads(..., { signalIds })` in both adapters for `MonitorService`; add `credit_reservations_expired_sweep_idx` & `job_queue_tenant_monitor_created_idx` in `schema.ts`, generate incremental `drizzle/0001_*.sql` migration via `npm run db:generate`, and verify in `storage-parity.test.ts` (Overview SQL aggregation rewrite explicitly deferred).

### Track B — `Standard -> Helium high` (9 Fixes)
- [ ] **`FIX-09` (`P1`, `LC-05` + `PU-01`)**: Return `refundedCredits: number` alongside `creditRefunded: boolean` in `src/app/api/jobs/[id]/cancel/route.ts` and fix `MonitorsView.handleCancelJob` (`src/components/monitors/monitors-view.tsx:468-476`) so cancel banner renders numeric credits cleanly.
- [ ] **`FIX-10` (`P1`, `LC-06`)**: Add `requestSeqRef` + `AbortController` guards to `SessionProvider` (`src/lib/client/session-context.tsx`) + out-of-order resolution regression test.
- [ ] **`FIX-11` (`P1`, `PU-02`)**: Render recoverable `role="alert"` bootstrap error card with **Retry Connection** button in `AppShell` (`src/components/shell/app-shell.tsx`) and reset `loading` on retry in `SessionProvider`.
- [ ] **`FIX-17` (`P2`, `SA-05`)**: Harden `scripts/delivery-audit.sh` (Checks 1, 3, 5, 9; exclude policy prose in `AGENTS.md`/`docs/` on Check 3); update `Dockerfile:35` worker `CMD` to `["node", "--import", "tsx", "src/worker/main.ts"]` and add `init: true` to `web` and `worker` in `docker-compose.yml`.
- [ ] **`FIX-18` (`P2`, `PU-05`)**: Spawn detached server process group with group-kill in `scripts/capture-portfolio-media.ts:53-88` and stop screencast + `Promise.allSettled(pendingWrites)` before `fs.rm(framesDir)` in `finally` (`lines 435-480`).
- [ ] **`FIX-19` (`P2`, `PU-06`)**: Split `creditsError` and `ledgerError` states in `src/components/workspace/workspace-view.tsx` and render `ledgerError` cleanly inside the ledger card.
- [ ] **`FIX-20` (`P2`, `PU-07`)**: Deep-link `/triage?signalId=${encodeURIComponent(sig.signalId)}` in `src/components/overview/overview-view.tsx:670`.
- [ ] **`FIX-21` (`P2`, `PU-09`)**: Add AA-verified `--*-ink` tokens in `src/app/globals.css` and apply `text-*-ink` across soft-tinted badges, buttons, banners, and active dark sidebar navigation.
- [ ] **`FIX-22` (`P2`, `PU-10`)**: Strengthen `TC-UI-06` (numeric cancel banner regex, zero `true`/`false`) and `TC-UI-10` (filtered `tbody tr` row-type assertions and non-matching exclusion) in `tests/e2e/full-saas-flows.spec.ts`.

### Mandatory Post-Fix Verification Gate (Step 5C Exit Criteria)
All 7 locked gates from `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` must pass cleanly after Track A + Track B complete:
1. `npm run typecheck`
2. `npm run lint`
3. `npm run test:unit` (including PGlite migration chain `0000` -> `0001` in `storage-parity.test.ts` and all new regression tests)
4. `npm run test:integration` (when `DATABASE_URL` is configured / mandatory in CI)
5. `npm run build`
6. `npm run test:e2e` (3-layer Playwright suite on port `3101`)
7. `bash scripts/delivery-audit.sh`
