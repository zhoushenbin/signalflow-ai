# Step 4.3B — Independent High-Risk Code Review (Guardrails, SSRF & Queue Engine)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.3B — Independent Zero-Context Diff Review
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Section 2.6, Step 4.3), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UNIT-02`..`10`, `TC-UNIT-18`, `TC-INT-01`, `TC-INT-02`)
- **Reviewed Files (16)**:
  - `src/core/shared/ssrf.ts`
  - `src/core/tenant/types.ts`, `src/core/tenant/rbac.ts`, `src/core/tenant/service.ts`
  - `src/core/credits/pricing.ts`, `src/core/credits/types.ts`, `src/core/credits/idempotency.ts`, `src/core/credits/rate-limit.ts`, `src/core/credits/service.ts`
  - `src/core/queue/types.ts`, `src/core/queue/backoff.ts`, `src/core/queue/engine.ts`
  - `tests/unit/credits-guardrails.test.ts`, `tests/unit/queue-engine.test.ts`, `tests/unit/rbac-ssrf.test.ts`, `tests/integration/pg-concurrency.test.ts`
- **Verification Executed (Read-Only)**:
  - `npm run typecheck && npm run lint && npm run test:unit` — passed (`5` test files, `54` tests passed, including PGlite dual-storage parity suites).
  - `npm run test:integration` — cleanly auto-skipped locally when `DATABASE_URL` is unset.
  - `CI=true DATABASE_URL= npm run test:integration` — hard-failed with exit code `1` as required by the test contract.
  - Static hygiene check across all 16 files — zero private-key blocks, zero absolute machine paths, zero local proxy addresses.

---

## Checklist Audit Summary

| Audit Area | Status | Notes |
| --- | :---: | --- |
| 1. SSRF & Pinned Transport (`src/core/shared/ssrf.ts`) | **REVISE** | IPv4/IPv6 CIDR bitmask math (including NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`, IPv4-mapped `::ffff:0:0/96`, SIIT `::ffff:0:0:0/96`, 6to4, Teredo, ULA, link-local, CGNAT, RFC1918), trailing-dot single-label rejection, raw/encoded IP rejection, multi-record DNS checking, `createPinnedLookup` `{ all: true \| false }`, `Accept-Encoding: identity`, redirect loop/downgrade blocking, and streaming byte-cap socket destruction are all accurately implemented. **However**, `executeNodeHttpsTransport` omits `agent: false`, allowing Node's default keep-alive `https.globalAgent` to reuse pooled sockets and bypass `createPinnedLookup` (Finding #1). |
| 2. Credits, Guardrails & RBAC (`src/core/credits/*`, `src/core/tenant/*`) | **PASS** | Lazy UTC `YYYY-MM` rollover runs inside `reserve`, `commit`, `refund`, and `sweepExpiredReservations`; cross-month refund guard (`settled.monthlyPeriod === currentPeriod ? Math.max(0, monthlySpent - settled.amount) : monthlySpent`) is exact; CAS `status = 'reserved'` blocks double-commit/double-refund/commit-after-refund races; `sweepExpiredReservations` and `409 TRIAGE_IN_PROGRESS` work cleanly; single-tx `executeIdempotent` rolls back without poisoning on errors and hashes canonicalized JSON with SHA-256; `RateLimiter` commits hits in an independent transaction under `tenant_settings FOR UPDATE`; two-way partial cap validation (`nextPerRunCap <= nextMonthlyCap`) and full 26-action `Owner`/`Analyst`/`Viewer` RBAC matrix match the contract. |
| 3. Queue Engine (`src/core/queue/*`) | **REVISE** | `FOR UPDATE SKIP LOCKED` claiming, optional `tenantId` scoping, fencing predicate `(tenant_id, id, status = 'running', worker_id, attempts)` blocking stale/post-reclaim workers, bounded per-job `reclaimExpiredLeases` with consistent lock hierarchy (`job_queue -> credit_accounts -> credit_reservations`), `queued`-only `cancelJob` refund with cross-tenant `404`, paid single-use `retryJob` locking `retried_by_job_id IS NULL`, and retryable vs `dead_letter` vs permanent failure refunds are all sound. **However**, idempotent replay on `enqueueMonitorRunJob` and `retryJob` returns raw `jsonb` ISO strings instead of `Date` instances on PostgreSQL, breaking the `JobRecord` / `CreditReservationRecord` TypeScript contract and Memory/Postgres parity (Finding #2). |
| 4. Tests (`TC-UNIT-02`..`10`, `18`, `TC-INT-01`..`02`) | **PASS** | Genuine `Promise.allSettled` concurrency races, dual-storage parameterization (`MemoryStorageAdapter` + `PostgresStorageAdapter` via PGlite), real `node:https` loopback TLS test using ephemeral `os.tmpdir()` cert cleaned up in `afterAll`, and verified CI hard-fail guards with zero auto-skip loopholes. |

---

## Findings

### Finding #1 — `[MAJOR]` `src/core/shared/ssrf.ts:569-586`: Missing `agent: false` in `executeNodeHttpsTransport` allows `https.globalAgent` keep-alive socket reuse to bypass `createPinnedLookup`

- **Root Cause**: `executeNodeHttpsTransport` calls `https.request({ ... })` without specifying `agent: false`. In Node 19+ (including the locked Node 22 LTS CI/Docker runtime and local Node 26 host), `https.globalAgent.keepAlive` defaults to `true`. `https.globalAgent.getName(options)` keys pooled sockets by `host:port` and TLS parameters, **not** by `options.lookup` or `req.pinnedAddress`. If a keep-alive TLS socket for the same `hostname:port` already exists in `https.globalAgent` (for example from a prior request before DNS records changed or from another caller in the same Node process), `https.request` reuses that pooled socket without invoking `createPinnedLookup`, weakening the per-request pinned-IP guarantee and leaving idle keep-alive sockets open in the global pool after request completion.
- **Concrete Fix**:
  1. Add `agent: false` inside the `https.request({ ... })` options object at `src/core/shared/ssrf.ts:569-586` so every outbound SSRF-protected HTTPS request creates a dedicated connection that unconditionally invokes `createPinnedLookup(req.pinnedAddress, req.pinnedFamily)` and closes cleanly without pooling in `https.globalAgent`.
  2. Add a regression check in `tests/unit/rbac-ssrf.test.ts` verifying that consecutive `executeNodeHttpsTransport` calls against the loopback server do not leave pooled sockets in `https.globalAgent` (or always honor a changed `pinnedAddress`).

### Finding #2 — `[MINOR]` `src/core/queue/engine.ts:183-199` and `src/core/queue/engine.ts:803-820`: Idempotent replay of `enqueueMonitorRunJob` and `retryJob` returns ISO strings instead of `Date` instances on PostgreSQL

- **Root Cause**: `enqueueMonitorRunJob` and `retryJob` store full domain records (`JobRecord`, `CreditReservationRecord`, `CreditAccountRecord`, all containing `Date` properties such as `runAt`, `createdAt`, `updatedAt`, `settledAt`, `expiresAt`) inside `executeIdempotent` (`idempotency_keys.response_body` `jsonb`) and cast `existing.responseBody as T` on replay (`src/core/credits/idempotency.ts:120`). On `MemoryStorageAdapter`, `structuredClone` preserves `Date` instances, whereas on `PostgresStorageAdapter`, PostgreSQL `jsonb` serializes all `Date` values to ISO strings and returns strings on replay. Consequently, any TypeScript caller or dual-storage parity test accessing `replayed.job.runAt.getTime()` or asserting `expect(replayed.job).toEqual(first.job)` succeeds on `MemoryStorageAdapter` but fails or throws `TypeError` on `PostgresStorageAdapter`. Additionally, `tests/unit/queue-engine.test.ts` does not yet exercise `enqueueMonitorRunJob` or `retryJob` with `idempotencyKey`.
- **Concrete Fix**:
  1. Add lightweight date-rehydration helpers in `src/core/queue/engine.ts` (coercing `string | Date | null` timestamp fields on `JobRecord`, `CreditReservationRecord`, and `CreditAccountRecord` back to `Date | null`) and apply them when `result.replayed === true` in both `enqueueMonitorRunJob` (`engine.ts:183-199`) and `retryJob` (`engine.ts:803-820`).
  2. Add a dual-storage (`memory` + `postgres`/PGlite) assertion in `tests/unit/queue-engine.test.ts` verifying that idempotent replays of `enqueueMonitorRunJob` and `retryJob` return identical `Date` instances (`instanceof Date`) with zero duplicate credit reservations.

---

VERDICT: REVISE


---

## Round 2 Recheck

- **Scope**: Zero-context verification of Round 1 findings across `src/core/shared/ssrf.ts`, `src/core/queue/engine.ts`, `tests/unit/rbac-ssrf.test.ts`, and `tests/unit/queue-engine.test.ts`.
- **Verification Executed (Read-Only)**:
  - `npm run typecheck && npm run lint && npm run test:unit` — passed (`5` test files, `56` tests passed across both `memory` and `postgres`/PGlite drivers, zero skipped tests).
  - Static hygiene check across all 4 inspected files — zero personal paths, zero hardcoded secrets/private keys, zero local proxy addresses.

### Finding Closure Matrix

| Finding | Severity | Status | Verification Evidence |
| --- | :---: | :---: | --- |
| Finding #1: `executeNodeHttpsTransport` `agent: false` | MAJOR | **CLOSED** | `src/core/shared/ssrf.ts:578` now sets `agent: false` inside `https.request(...)`, disabling `https.globalAgent` keep-alive socket reuse so every outbound request unconditionally invokes `createPinnedLookup`. `tests/unit/rbac-ssrf.test.ts:616-639` verifies via `server.on('secureConnection', ...)` and `https.globalAgent.freeSockets` that 2 consecutive loopback requests establish 2 distinct TLS connections and leave `0` pooled sockets. |
| Finding #2: PostgreSQL `jsonb` `Date` rehydration on idempotent replay | MINOR | **CLOSED** | `src/core/queue/engine.ts:44-105` introduces `toDate`, `toNullableDate`, `rehydrateJobRecord`, `rehydrateCreditReservationRecord`, `rehydrateCreditAccountRecord`, `rehydrateEnqueueMonitorRunBody`, and `rehydrateRetryJobBody` covering every `Date` / `Date | null` property on `JobRecord` (`runAt`, `lockedAt`, `leaseExpiresAt`, `startedAt`, `completedAt`, `createdAt`, `updatedAt`), `CreditReservationRecord` (`expiresAt`, `createdAt`, `settledAt`), and `CreditAccountRecord` (`updatedAt`), applied on `result.replayed === true` in both `enqueueMonitorRunJob` (`engine.ts:255-257`) and `retryJob` (`engine.ts:885-887`). `tests/unit/queue-engine.test.ts:758-842` verifies `instanceof Date`, deep record equality (`toEqual`), and zero duplicate credit reservations across both `memory` and `postgres` (PGlite). |

VERDICT: CLEAN
