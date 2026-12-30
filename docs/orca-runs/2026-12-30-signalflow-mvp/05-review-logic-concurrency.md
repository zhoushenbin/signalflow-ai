# Step 5B — Holistic Integration-Level Deep Code Review (`logic-concurrency`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Review Angle**: `logic-concurrency` (Tier: Deep | Stage: Step 5B)
- **Scope Inspected**: Full codebase (`main..HEAD`) — `drizzle/0000_initial.sql`, `src/core/**`, `src/worker/**`, `src/lib/**`, `src/app/**`, and `src/components/**` against `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`, `02-dev-plan.md`, and `03-test-contract.md`.

---

## Executive Summary

Overall engineering quality across the domain core, lock hierarchy (`job_queue -> credit_accounts -> credit_reservations`), fencing tokens, cross-month credit rollover, and SSRF/BYOK boundaries is strong. However, holistic cross-module review surfaced **6 `P1` defects** and **2 `P2` defects** across PostgreSQL concurrency parity, transactional ledger reconciliation, memory-mode background draining, AI-to-CRM state synchronization, and Frontend-to-API contracts.

| ID | Severity | Area | Summary |
| --- | :---: | --- | --- |
| `LC-01` | `P1` | Dual-Storage / CRM Concurrency | `CrmService.updateLead` reads `crm_leads` without `FOR UPDATE`, allowing illegal stage transitions and corrupted audit logs under PostgreSQL `READ COMMITTED` |
| `LC-02` | `P1` | Dual-Storage / Credit Ledger | `CreditService.getLedger` performs non-transactional split reads across `credit_accounts` and `credit_ledger`, causing torn reads and false `Drift Detected` alerts |
| `LC-03` | `P1` | Memory Worker Bridge | `scheduleMemorySessionDrain` discards `DrainQueuedJobsResult`, permanently stranding burst-queued jobs (`> 10`) and backoff-requeued jobs (`runAt > now`) in `memory` mode |
| `LC-04` | `P1` | AI Triage -> CRM Seam | Promoting an untriaged signal and later triaging it leaves `crm_leads.triage_id = null` permanently, hiding the lead from `GET /api/leads?priority=...` and diverging from `GET /api/leads/[id]` |
| `LC-05` | `P1` | Frontend-to-API Contract | `MonitorsView` types `POST /api/jobs/[id]/cancel`'s boolean `creditRefunded` as `number`, rendering `"refunded true credits"` in the UI banner |
| `LC-06` | `P1` | Frontend Session Concurrency | `SessionProvider` has no sequence/abort guard between `refreshSession` and `switchTenant`/`switchRole`/`resetDemo`, permitting split-brain workspace/role UI state |
| `LC-07` | `P2` | Credit Expiry Visibility | `/api/overview`, `/api/session`, and `/api/workspace/ledger` do not sweep expired reservations (unlike `/api/workspace/credits`), leaving stale balances in `memory` mode |
| `LC-08` | `P2` | Rate-Limit Edge Case | Sliding-window `Retry-After` computes wait time from `activeHits[0]` instead of `activeHits[activeHits.length - limit]`, underestimating delay after `rateLimitPerMinute` is lowered |

---

## Findings

### `LC-01` — Unlocked Read-Modify-Write in `CrmService.updateLead` Allows Illegal Stage Transitions and Corrupted Audit Logs Under PostgreSQL Concurrency

- **Severity**: `P1`
- **Location**:
  - `src/core/crm/service.ts:626-668`
  - `src/core/storage/postgres/adapter.ts:1476-1483` (`getLeadById`)
  - `src/core/storage/postgres/adapter.ts:1549-1587` (`updateLead`)
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. In `STORAGE_DRIVER=postgres` (`READ COMMITTED`), a CRM lead `L1` is in `stage = 'Contacted'`.
  2. Two concurrent `PATCH /api/leads/L1` requests arrive:
     - `T1`: `{ "stage": "Booked" }` (valid from `Contacted`).
     - `T2`: `{ "stage": "Qualified" }` (valid from `Contacted`, **illegal** from `Booked` per `src/core/crm/state-machine.ts:10`, where `ALLOWED_LEAD_STAGE_TRANSITIONS.Booked = ['Contacted', 'Archived']`).
  3. Inside `CrmService.updateLead`, `T1` executes `tx.getLeadById(tenantId, leadId)` (`src/core/crm/service.ts:627`), which runs a plain `SELECT` without `FOR UPDATE`, reading `existing.stage = 'Contacted'`.
  4. Concurrently, `T2` executes `tx.getLeadById(tenantId, leadId)` and also reads `existing.stage = 'Contacted'`.
  5. Both `T1` and `T2` pass `assertValidLeadStageTransition(existing.stage, input.stage)` (`src/core/crm/service.ts:634`).
  6. `T1` runs `tx.updateLead` (`UPDATE crm_leads SET stage = 'Booked' WHERE tenant_id = $1 AND id = $2`), writes `crm_audit_logs` (`Contacted -> Booked`), and commits.
  7. `T2` unblocks on `UPDATE crm_leads SET stage = 'Qualified' WHERE tenant_id = $1 AND id = $2`. Because `updateLead` has no expected-stage predicate and `getLeadById` acquired no row lock, PostgreSQL re-evaluates `WHERE tenant_id = $1 AND id = $2` (still true), overwrites `stage` directly from `Booked` to `Qualified` (violating the CRM state machine), and appends a corrupted audit log row (`fromState: 'Contacted', toState: 'Qualified'`).
  8. A parallel variant occurs if `T2` updates only `{ "notes": "..." }` while `T1` transitions `Contacted -> Booked`: `T2` reads `existing.stage = 'Contacted'`, receives `updated.stage = 'Booked'`, and writes an audit log claiming `action: 'lead_updated', fromState: 'Contacted', toState: 'Booked'`.
  9. This also breaks Memory/Postgres parity: `MemoryStorageAdapter` serializes `runInTransaction` via `AsyncMutex` and rejects `T2` with `400 VALIDATION_ERROR`.
- **Concrete Root-Cause Fix**:
  Add `lockLeadRow(tenantId: string, leadId: string): Promise<CrmLeadRecord | null>` to `TransactionalUnitOfWork` (`src/core/storage/types.ts`), implemented with `.for('update')` in `PostgresUnitOfWork` and delegating to `getLeadById` in `MemoryUnitOfWork`. Replace `tx.getLeadById(tenantId, leadId)` with `tx.lockLeadRow(tenantId, leadId)` at `src/core/crm/service.ts:627`. Because `crm_leads` is already a leaf table in the global lock order (`credit_accounts -> credit_reservations -> ai_triages -> crm_leads`), locking `crm_leads` in `updateLead` introduces zero deadlock risk.

---

### `LC-02` — Non-Transactional Split Read in `CreditService.getLedger` Produces Torn Reconciliation and False `Drift Detected` Alerts

- **Severity**: `P1`
- **Location**:
  - `src/core/credits/service.ts:466-490`
  - `src/components/workspace/workspace-view.tsx:277-293`
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. `CreditService.getLedger` reads `credit_accounts` outside any transaction (`src/core/credits/service.ts:470`), then separately awaits `Promise.all([listCreditLedger, getCreditLedgerSummary])` (`src/core/credits/service.ts:476-479`).
  2. On `/workspace` mount (`src/components/workspace/workspace-view.tsx:277-288`) and on Refresh (`src/components/workspace/workspace-view.tsx:292`), the UI concurrently dispatches `GET /api/workspace/credits` and `GET /api/workspace/ledger`.
  3. `GET /api/workspace/credits` executes `CreditService.getCreditSummary`, which invokes `sweepExpiredReservations` (a mutating transaction on `credit_accounts` and `credit_ledger`). The same race triggers whenever any concurrent monitor run, worker job commit/refund, or AI triage settles credits.
  4. Interleaving in both `MemoryStorageAdapter` and `PostgresStorageAdapter`:
     - `getLedger` executes `getCreditAccount` and reads pre-mutation balances (e.g., `availableBalance = 248`, `reservedBalance = 2`).
     - Before line `476` runs, the concurrent `sweepExpiredReservations` / `reserve` / `commit` / `refund` commits (`availableBalance = 250`, `reservedBalance = 0`, ledger sums `250 / 0`).
     - `getCreditLedgerSummary` reads the post-mutation sums (`sumDeltaAvailable = 250`, `sumDeltaReserved = 0`).
  5. `getLedger` computes `availableMatches: 250 === 248` (`false`) and `reservedMatches: 0 === 2` (`false`), causing `WorkspaceView` (`src/components/workspace/workspace-view.tsx:419-422, 913-916`) to flash a red `Drift Detected` alarm on a completely consistent ledger.
- **Concrete Root-Cause Fix**:
  Execute `getLedger` inside `this.storage.runInTransaction(async (tx) => ...)` and acquire `const account = await tx.lockCreditAccount(tenantId)` (or a `FOR SHARE` lock on `credit_accounts`) before executing `tx.listCreditLedger(tenantId, filter)` and `tx.getCreditLedgerSummary(tenantId)`. Note that in PostgreSQL `READ COMMITTED`, wrapping plain `SELECT`s in `runInTransaction` without locking `credit_accounts` (or using `REPEATABLE READ`) is insufficient because each statement gets a new snapshot; locking `credit_accounts` serializes cleanly against all credit writers (which all acquire `credit_accounts FOR UPDATE` first) while keeping `MemoryStorageAdapter` atomic under `AsyncMutex`.

---

### `LC-03` — `scheduleMemorySessionDrain` Discards `DrainQueuedJobsResult`, Permanently Stranding Burst-Queued (`> 10`) and Backoff-Requeued Jobs in `memory` Mode

- **Severity**: `P1`
- **Location**:
  - `src/lib/api/memory-worker.ts:89-162`
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. `scheduleMemorySessionDrain` caps each drain pass at `maxJobs = options.maxJobs ?? 10` (`src/lib/api/memory-worker.ts:100`), coalesces concurrent enqueue calls onto one pending `drainTimer` (`src/lib/api/memory-worker.ts:96-98`), and discards the return value of `await drainQueuedJobs(...)` (`src/lib/api/memory-worker.ts:120-127`). In `finally`, it reschedules **only** if `rerunRequested` was set while the drain was already inside `inFlightMap` (`src/lib/api/memory-worker.ts:138-154`).
  2. **Trigger A (Burst > `maxJobs`)**: Within the `250ms` `DEMO_JOB_DELAY_MS` window (well inside CloudPulse's `20/min` rate limit), a caller enqueues 12 monitor runs via `POST /api/monitors/[id]/run`. Run #1 schedules `drainTimer`; Runs #2–#12 hit line `96` (`current.drainTimer !== null`) and return without touching `inFlightMap`. At `250ms`, `drainQueuedJobs` processes 10 jobs and returns `{ processedCount: 10 }`. Because `shouldRerun` is `false`, Jobs #11 and #12 remain permanently stranded in `status = 'queued'` with their credits locked in `reserved_balance` forever, and `MonitorsView` polls `GET /api/jobs` every 1.5s indefinitely.
  3. **Trigger B (Retryable Backoff in `memory` Mode)**: A monitor run (for example, an `http_feed` monitor hitting HTTP `503`/`429` or transient timeout) fails attempt 1 of 3. `QueueEngine.failJob` transitions it back to `status = 'queued'` with `runAt = now + backoffDelayMs` (~4–6s). `drainQueuedJobs` calls `claimNextJob`, gets `null` because `runAt > now`, and returns `{ requeuedCount: 1 }`. `scheduleMemorySessionDrain` never schedules a wakeup timer for `runAt`, so the job never retries and its reserved credits stay locked indefinitely.
- **Concrete Root-Cause Fix**:
  Capture `const drainResult = await drainQueuedJobs(...)` in `src/lib/api/memory-worker.ts:120`. Inside `finally` (guarded by `liveAfter && liveAfter.epoch === capturedEpoch && !capturedSignal.aborted`):
  1. If `shouldRerun || drainResult.processedCount >= maxJobs`, reschedule immediately (`delayMs: 0` or configured delay).
  2. Otherwise, if `drainResult.requeuedCount > 0`, compute the earliest future `runAt` among requeued jobs (`Math.max(0, earliestRunAtMs - clock.now().getTime())`) and schedule a coalesced wakeup timer at that delay.
  3. Track the scheduled fire timestamp alongside `drainTimer` so a new immediate `scheduleMemorySessionDrain` call preempts a longer pending backoff timer rather than silently coalescing behind a multi-second backoff delay.

---

### `LC-04` — Promoting an Untriaged Signal Then Running AI Triage Leaves `crm_leads.triage_id = null` Permanently, Breaking Priority Filtering and Export Parity

- **Severity**: `P1`
- **Location**:
  - `src/core/crm/service.ts:286-310` (`promoteSignal`)
  - `src/core/ai/service.ts:275-302` (`commitAndPersist`)
  - `src/core/storage/postgres/adapter.ts:1509-1519` (`listLeads`) and `1589-1605` (`clearLeadReplyApprovalBySignalId`)
  - `src/core/storage/memory/adapter.ts:1450-1464` (`listLeads`) and `1527-1543` (`clearLeadReplyApprovalBySignalId`)
  - `src/core/crm/service.ts:549-551` (`getLeadDetail`)
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. Call `POST /api/signals/sig_cp_06/promote` on an untriaged signal (supported by `CrmService.promoteSignal`, which creates a `New` lead with `signalId: 'sig_cp_06'`, `triageId: null`, and `nextAction: 'Run AI lead triage to qualify buying intent'`).
  2. Run AI triage on the same signal via `POST /api/signals/sig_cp_06/triage/stream`. Suppose it commits an `ai_triages` row `tri_xxx` with `priority: 'urgent'` and `intentScore: 92`.
  3. Inside `AiTriageService.commitAndPersist` (`src/core/ai/service.ts:298-302`), the transaction calls `tx.clearLeadReplyApprovalBySignalId(input.tenantId, input.signalId, commitNow)`, which clears approval columns on the linked `crm_leads` row **without** setting `triage_id = triage.id`.
  4. Re-calling `POST /api/signals/sig_cp_06/promote` hits `ON CONFLICT (tenant_id, signal_id) DO NOTHING` and returns the existing lead with `triageId: null`; there is no path anywhere in the app to populate `triageId`.
  5. Query `GET /api/leads?priority=urgent` (or select `Urgent` in `/pipeline`'s priority filter): both `PostgresUnitOfWork.listLeads` (`adapter.ts:1516`, joining `aiTriages.id = crmLeads.triageId`) and `MemoryUnitOfWork.listLeads` (`adapter.ts:1462`, looking up `lead.triageId`) **exclude the lead completely**.
  6. Meanwhile, `GET /api/leads/[id]` (`src/core/crm/service.ts:549-551`) resolves triage by `lead.signalId` and returns `triage: { id: 'tri_xxx', priority: 'urgent', ... }`, directly contradicting `GET /api/leads?priority=urgent` and `GET /api/leads/export?format=json` (`triageId: null`).
- **Concrete Root-Cause Fix**:
  1. Update `clearLeadReplyApprovalBySignalId` (or replace with `syncLeadTriageAndClearApprovalBySignalId(tenantId, signalId, triageId, updatedAt)`) in both storage adapters so `AiTriageService.commitAndPersist` atomically sets `triageId: triage.id` alongside clearing stale approval fields on any linked `crm_leads` row.
  2. As defense-in-depth, update `listLeads(priority)` in both `PostgresUnitOfWork` and `MemoryUnitOfWork` to join/resolve `ai_triages` via `triageId` falling back to `signalId` (within the same `tenantId`).

---

### `LC-05` — Frontend-to-API Contract Mismatch on `POST /api/jobs/[id]/cancel` Renders `"refunded true credits"` in `/monitors`

- **Severity**: `P1`
- **Location**:
  - `src/components/monitors/monitors-view.tsx:468-476`
  - `src/app/api/jobs/[id]/cancel/route.ts:55-60`
  - `src/core/queue/types.ts:96-99`
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. Enqueue a monitor run in `enqueue_only` mode (or click Cancel on any `queued` job in `/monitors` via `job-cancel-btn-<id>`).
  2. `POST /api/jobs/[id]/cancel` calls `QueueEngine.cancelJob`, which returns `{ job: JobRecord, creditRefunded: boolean }`, and responds with `{ job, creditRefunded: true }`.
  3. `MonitorsView.handleCancelJob` (`src/components/monitors/monitors-view.tsx:468`) mistypes the response payload as `apiFetch<{ job: JobDto; creditRefunded: number }>(...)` and builds the status banner at line `475`:
     `` `Canceled ${shortenId(job.id)} · refunded ${res.creditRefunded} credits.` ``
  4. The UI renders **`Canceled job_xxxxxxxx · refunded true credits.`** (or `refunded false credits.`) instead of the actual refunded credit count.
- **Concrete Root-Cause Fix**:
  Correct the client DTO type in `src/components/monitors/monitors-view.tsx:468` to `{ job: JobDto; creditRefunded: boolean; refundedCredits?: number }` (preserving `creditRefunded: boolean` on the API contract for backwards compatibility, and optionally returning `refundedCredits: result.creditRefunded ? result.job.creditCost : 0` from the route). Update the success banner to display `res.creditRefunded ? \`Canceled ${shortenId(job.id)} · refunded ${res.refundedCredits ?? res.job.creditCost} credits.\` : \`Canceled ${shortenId(job.id)}.\``.

---

### `LC-06` — Missing Request Sequencing and Abort Guards in `SessionProvider` Enable Split-Brain Workspace/Role UI State

- **Severity**: `P1`
- **Location**:
  - `src/lib/client/session-context.tsx:50-145`
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. While all six page views implement `AbortController` + monotonic sequence counters, `SessionProvider` issues unguarded `apiFetch('/api/session')` and `PATCH /api/session` / `POST /api/session/reset` calls without a request sequence counter or abort controller.
  2. A background completion in `/monitors`, `/triage`, or `/pipeline` invokes `void refreshSession()` (`GET /api/session` while active workspace is `CloudPulse DevTools` and role is `Owner`).
  3. Before that `GET /api/session` resolves, the user switches workspace to `MetricForge Analytics` (`switchTenant`), switches role to `Viewer` (`switchRole`), or triggers `Reset Demo` (`resetDemo`).
  4. The `PATCH /api/session` (or `POST /api/session/reset`) resolves first, setting `session` to `MetricForge` / `Viewer` and incrementing `sessionVersion`, which causes the mounted page view to load `MetricForge` records.
  5. The older in-flight `GET /api/session` from step 2 resolves afterward and executes `setSession(data)` (`src/lib/client/session-context.tsx:55`) without bumping `sessionVersion`.
  6. `AppShell` (sidebar switcher, credit badge, `role-readonly-banner`) and `isOwner`/`isViewer` UI permissions revert to stale `CloudPulse` / `Owner` state while the active page displays `MetricForge` data.
- **Concrete Root-Cause Fix**:
  Add a monotonic `requestSeqRef` and `refreshAbortControllerRef` to `SessionProvider`. Abort any in-flight `refreshSession` request whenever `switchTenant`, `switchRole`, `resetDemo`, or a newer `refreshSession` begins, capture `const seq = ++requestSeqRef.current`, and guard all `setSession` / `setError` / `setLoading` updates with `seq === requestSeqRef.current`.

---

### `LC-07` — Expired Reservation Sweep Omitted on `/api/overview`, `/api/session`, and `/api/workspace/ledger` Causes Stale Balances in `memory` Mode

- **Severity**: `P2`
- **Location**:
  - `src/core/analytics/service.ts:173-185` (`getOverview`)
  - `src/core/tenant/service.ts:73-91` (`getWorkspaceDetail`)
  - `src/core/credits/service.ts:466-475` (`getLedger`)
  - Contrast with `src/core/credits/service.ts:436-440` (`getCreditSummary`)
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. An AI triage reservation (`2` credits, `60_000ms` TTL) expires without explicit abort delivery (for example, abrupt browser/network disconnect before close propagation or clock advance in tests).
  2. In `memory` mode (where no periodic `WorkerRunner` reservation sweeper exists) or between 30-second worker sweep ticks in `postgres` mode, the user navigates to `/` Overview or reloads the shell (`GET /api/session` + `GET /api/overview`).
  3. Because neither `getWorkspaceDetail`, `getOverview`, nor `getLedger` invokes `sweepExpiredReservations({ tenantId })`, `kpi-credits-remaining`, `AppShell`'s credit badge, and `GET /api/workspace/ledger` continue reporting the expired `2` credits as `reserved` (deducted from `availableBalance`), whereas visiting `/workspace` (`GET /api/workspace/credits`) sweeps and displays the true restored balance.
- **Concrete Root-Cause Fix**:
  Call `await this.storage.sweepExpiredReservations({ now: this.clock.now(), tenantId })` prior to reading `credit_accounts` in `AnalyticsService.getOverview`, `TenantService.getWorkspaceDetail`, and inside the transaction added for `CreditService.getLedger` (`LC-02`).

---

### `LC-08` — Sliding-Window `Retry-After` Underestimates Wait Duration After `rateLimitPerMinute` Is Lowered Below Active Hit Count

- **Severity**: `P2`
- **Location**:
  - `src/core/storage/postgres/adapter.ts:830-838`
  - `src/core/storage/memory/adapter.ts:739-747`
- **Trigger Path & Step-by-Step Reproduction Trace**:
  1. A workspace starts with `rateLimitPerMinute = 10` and records 5 hits at `t = 0s, 10s, 20s, 30s, 40s`.
  2. At `t = 45s`, the `Owner` lowers `rateLimitPerMinute` to `2` via `PATCH /api/workspace/settings`.
  3. A 6th mutating request arrives at `t = 45s`. `activeHits.length` is `5 >= 2`.
  4. Both adapters compute `waitMs` from `activeHits[0]` (`t = 0s`), returning `Retry-After: 15` (`t = 60s`).
  5. When the client faithfully retries at `t = 60s`, only `t = 0s` has aged out; 4 active hits (`10s, 20s, 30s, 40s`) remain (`4 >= 2`), so the request is immediately rejected with `429 RATE_LIMITED` again. Capacity does not open until 4 oldest hits expire (after `activeHits[5 - 2] = activeHits[3]` at `t = 30s` ages out at `t = 90s`, i.e., `Retry-After: 45`).
- **Concrete Root-Cause Fix**:
  In both `PostgresUnitOfWork.recordRateLimitHitAndCount` and `MemoryUnitOfWork.recordRateLimitHitAndCount`, replace `const oldest = activeHits[0]!` with `const blockingHit = activeHits[activeHits.length - params.limit]!` (which still selects index `0` whenever `activeHits.length === params.limit`).

---

## Verified Clean Seams (No Defects Found)

- **Global Credit & Queue Lock Hierarchy**: `QueueEngine` (`completeJob`, `failJob`, `reclaimExpiredLeases`, `cancelJob`, `retryJob`) and `CreditService` (`reserveInTx`, `commitReservationInTx`, `refundReservationInTx`, `sweepExpiredReservations`) consistently follow `job_queue -> credit_accounts -> credit_reservations` (and `ai_triages -> crm_leads` across `AiTriageService.commitAndPersist` and `CrmService.approveReply`), eliminating cross-table deadlocks.
- **Queue Fencing, Backoff & Stale-Worker Resurrection**: `updateJobWithFence` checks `(tenantId, jobId, status = 'running', workerId, attempts = expectedAttempts)` BEFORE inserting signals, updating monitors, or committing/refunding credits; `WorkerRunner` stops heartbeat renewal at `JOB_MAX_RUNTIME_MS` and aborts immediately on `STALE_LEASE_CONFLICT`.
- **Cross-Month UTC Credit Rollover**: First-op rollover on `reserve`, `commit`, `refund`, and `sweepExpiredReservations` transitions `monthlyPeriod` lazily, zeroes prior-month `monthlySpent`, and guards cross-month refunds via `reservation.monthlyPeriod === currentPeriod`.
- **AI Streaming Pre-Flight & Abort Refund Atomicity**: `AiTriageService` reserves atomically before opening SSE, joins `commitPromise` inside `refundOnce` so post-commit disconnects never double-refund, aborts free persistence if `commitReservationInTx` returns `settled: false`, and ties `request.signal`, `sessionAbortSignal`, and `ReadableStream.cancel()` to `settleOrRefundOnce()`.
- **`Reset Demo` Epoch Isolation**: `MemorySessionStore.resetSession` swaps in a fresh `MemoryStorageAdapter` and `AbortController` and increments `epoch`, preventing mid-flight drains or streams from mutating the reset world.
- **PGlite vs PostgreSQL 16 SQL Parity**: Partial unique indexes (`credit_reservations_active_triage_signal_uidx`, `crm_leads_tenant_signal_uidx`), `ON CONFLICT DO NOTHING` intra-batch signal deduplication, `ESCAPE '\'` `ILIKE` filtering, and `timestamptz` comparisons behave identically on both engines.

---

VERDICT: REVISE
