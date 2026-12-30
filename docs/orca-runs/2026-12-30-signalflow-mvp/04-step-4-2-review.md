# Step 4.2B — Independent Code Review: Persistence, Schema & Dual Storage Adapters

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.2B (Single-Step High-Risk Persistence Diff Review)
- **Reviewed Scope**:
  - `src/core/storage/types.ts`
  - `src/core/storage/seed-data.ts`
  - `src/core/storage/factory.ts`
  - `src/core/storage/postgres/{schema,client,migrate,seed,adapter}.ts`
  - `src/core/storage/memory/{mutex,session-store,adapter}.ts`
  - `drizzle/0000_initial.sql`, `drizzle/meta/_journal.json`
  - `tests/unit/storage-parity.test.ts`
- **Read-Only Verification Executed**:
  - `npm run typecheck` — PASS (`0` errors)
  - `npm run lint` — PASS (`0` errors)
  - `npm run test:unit` — PASS (`2` files, `28/28` tests, including all `18` `Memory` + `PGlite` parity tests with zero skips)
  - Import & hygiene scan — PASS (`0` `next`/`react`/`pglite` imports in `src/core/**`; `0` personal absolute paths)

---

## Audit Checklist Summary

1. **Schema & Generated SQL (`src/core/storage/postgres/schema.ts`, `drizzle/0000_initial.sql`)**: **PASS**. All 13 tables, `CHECK` constraints (`available_balance >= 0`, `attempts <= max_attempts`, enum checks, cap checks), `UNIQUE` constraints, partial unique indexes (`credit_reservations_active_triage_signal_uidx`, `crm_leads_tenant_signal_uidx`), `job_queue` partial indexes (`job_queue_queued_claim_idx`, `job_queue_running_lease_idx`), and `ON DELETE SET NULL` FKs on nullable `reservation_id` and `target_signal_id` columns match Section 2.4 of `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`.
2. **Seed Data & Session Store (`src/core/storage/seed-data.ts`, `src/core/storage/postgres/seed.ts`, `src/core/storage/memory/session-store.ts`)**: **PASS**. `tenant_cloudpulse` seeds `>= 1` untriaged signal for every one of the 5 core sources (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`); ledger sums reconcile identically to `available_balance` (`250` / `120`), `reserved_balance` (`0`), and dynamic current-UTC-month `monthly_spent`; `MemorySessionStore` enforces `MAX_SESSIONS = 200`, `SESSION_TTL_MS = 3_600_000`, `Symbol.for('signalflow.sessionStore')`, timer cleanup, `abortController.abort()`, `epoch++`, and clean world swap without mutating the prior world.
3. **Boundaries & Test Integrity**: **PASS** with minor coverage gap tied to the findings below. Zero `next`, `react`, or `pglite` imports exist under `src/core/**`; `src/core/storage/postgres/adapter.ts` uses parameterized Drizzle queries exclusively (no SQL injection); `tests/unit/storage-parity.test.ts` runs real generated `drizzle/0000_initial.sql` migrations on `PGlite` and verifies compile-time `AppDatabase` assignability.
4. **PostgreSQL vs Memory Adapter Concurrency & Isolation Parity (`src/core/storage/postgres/adapter.ts`, `src/core/storage/memory/adapter.ts`)**: **REVISE** — 1 `BLOCKER`, 3 `MAJOR`, and 1 `MINOR` concrete defects identified below.

---

## Findings

### 1. `[BLOCKER]` `PostgresStorageAdapter` executes multi-statement locking and read-modify-write methods in autocommit mode (outside a transaction)
- **Locations**:
  - `src/core/storage/postgres/adapter.ts:1517-1540` (`PostgresStorageAdapter extends PostgresUnitOfWork`)
  - `src/core/storage/postgres/adapter.ts:857-902` (`claimNextQueuedJobRow`)
  - `src/core/storage/postgres/adapter.ts:629-683` (`recordRateLimitHitAndCount`)
  - `src/core/storage/postgres/adapter.ts:379-457` (`sweepExpiredReservations`)
  - `src/core/storage/postgres/adapter.ts:549-604` (`tryClaimIdempotencyKey`)
  - `src/core/storage/postgres/adapter.ts:1252-1293` (`promoteSignalToLead`)
- **Root Cause**:
  `MemoryStorageAdapter` wraps every top-level write method in `this.runInTransaction(...)` (serialized via `AsyncMutex`), guaranteeing atomic multi-statement execution when called directly on `StorageAdapter`. In contrast, `PostgresStorageAdapter` inherits all methods from `PostgresUnitOfWork` directly without opening a transaction for top-level calls. When any caller invokes these methods directly on `PostgresStorageAdapter` (as `tests/unit/storage-parity.test.ts` already does):
  1. **`claimNextQueuedJobRow`**: `SELECT ... FROM job_queue ... LIMIT 1 FOR UPDATE SKIP LOCKED` (lines 873-879) runs in autocommit mode and releases the row lock immediately before the follow-up `UPDATE` (lines 886-898). Because the `UPDATE` predicate (`WHERE id = candidate.id AND tenant_id = candidate.tenantId`) omits `status = 'queued'`, two concurrent `pg.Pool` workers can both select, overwrite, and return the **exact same job** (breaking `FOR UPDATE SKIP LOCKED` and `TC-INT-01`).
  2. **`recordRateLimitHitAndCount`**: `lockTenantSettings` (`SELECT ... FOR UPDATE`, line 634) releases its lock immediately before `DELETE`, `SELECT`, and `INSERT` execute as separate autocommit statements, allowing concurrent bursts across pooled connections to bypass `rate_limit_per_minute` (breaking `TC-UNIT-06` / `TC-INT-02`).
  3. **`sweepExpiredReservations`**: `SELECT ... FOR UPDATE SKIP LOCKED`, `settleCreditReservationIfReserved`, `lockCreditAccount`, `updateCreditAccount`, and `appendCreditLedgerEntry` run as separate autocommit statements with no transaction boundary or lock retention, risking lost refunds or balance drift under concurrency or partial failure.
  4. **`tryClaimIdempotencyKey` and `promoteSignalToLead`**: execute delete/insert/fallback-select sequences without transaction atomicity.
- **Concrete Fix**:
  1. Override `claimNextQueuedJobRow`, `recordRateLimitHitAndCount`, `sweepExpiredReservations`, `tryClaimIdempotencyKey`, and `promoteSignalToLead` on `PostgresStorageAdapter` to wrap execution in `this.runInTransaction((tx) => tx.<method>(...))` (keep `PostgresUnitOfWork` running directly on `tx` so calls already inside `runInTransaction` do not open nested savepoints).
  2. In `PostgresUnitOfWork.claimNextQueuedJobRow` (line 897), add `eq(jobQueue.status, 'queued')` and `eq(jobQueue.attempts, candidate.attempts)` to the `UPDATE ... WHERE` clause as defense-in-depth.

### 2. `[MAJOR]` Lock-order inversion and cross-tenant lock accumulation in `PostgresUnitOfWork.sweepExpiredReservations` (`40P01` deadlock risk)
- **Location**: `src/core/storage/postgres/adapter.ts:379-457` (specifically lines 391-416)
- **Root Cause**:
  `sweepExpiredReservations` acquires row locks on `credit_reservations` first (`SELECT ... FROM credit_reservations ... FOR UPDATE SKIP LOCKED`, lines 391-396) and updates `credit_reservations` (lines 403-408) **before** calling `lockCreditAccount(reservation.tenantId)` (`SELECT ... FROM credit_accounts ... FOR UPDATE`, line 413). Meanwhile, credit operations (`CreditService.reserve`, `commit`, `refund`, and `reclaimExpiredLeases`) lock `credit_accounts` first and then mutate `credit_reservations`. Under concurrent PostgreSQL load (e.g., background worker sweeping expired reservations while an API request reserves/commits/refunds credits for the same tenant), this AB-BA lock inversion can trigger PostgreSQL deadlocks (`40P01`). Additionally, when `params.tenantId` is omitted (worker cross-tenant sweep), locking multiple tenants' `credit_accounts` rows in arbitrary `expires_at` order inside a single transaction creates cross-tenant deadlock exposure.
- **Concrete Fix**:
  Enforce a single global lock hierarchy (`job_queue -> credit_accounts -> credit_reservations`):
  1. When `params.tenantId !== undefined`, call `await this.lockCreditAccount(params.tenantId)` **before** querying/updating expired `credit_reservations` for that tenant.
  2. On `PostgresStorageAdapter.sweepExpiredReservations` when `params.tenantId === undefined`, select expired candidate `(id, tenantId)` rows (bounded batch) outside a multi-tenant write lock and process each candidate in its own independent `this.runInTransaction` that calls `lockCreditAccount(candidate.tenantId)` first and then CAS-settles `credit_reservations` (`WHERE id = $id AND tenant_id = $tenantId AND status = 'reserved' AND expires_at <= $now`). If `PostgresUnitOfWork.sweepExpiredReservations` is ever invoked inside an existing transaction without `tenantId`, sort distinct candidate `tenantId`s ascending and lock `credit_accounts` before locking/updating `credit_reservations`.

### 3. `[MAJOR]` Dirty reads in `MemoryStorageAdapter` during active uncommitted transactions
- **Locations**:
  - `src/core/storage/memory/adapter.ts:1784-1796` (`runInTransaction`)
  - `src/core/storage/memory/adapter.ts:1799-2065` (read methods delegating directly to `this.uow`)
- **Root Cause**:
  `MemoryStorageAdapter.runInTransaction` snapshots `this.world` and then mutates `this.world` **in place** across `async`/`await` suspension points, restoring `this.world = snapshot` only if `fn` throws. Because all read methods on `MemoryStorageAdapter` (`getCreditAccount`, `listMonitors`, `listSignals`, `getJobById`, `findActiveTriageReservation`, `getCreditLedgerSummary`, etc.) bypass `this.mutex` and read directly from `this.world`, any concurrent reader running while a transaction is suspended between `await`s observes uncommitted partial mutations (dirty reads) — including mutations from transactions that subsequently throw and roll back. This breaks `READ COMMITTED` parity with PostgreSQL.
- **Concrete Fix**:
  Switch `MemoryStorageAdapter.runInTransaction` to copy-on-write commit (same single `structuredClone` cost, zero dirty reads, zero rollback leakage):
  ```ts
  async runInTransaction<T>(
    fn: (tx: TransactionalUnitOfWork) => Promise<T>,
  ): Promise<T> {
    return this.mutex.runExclusive(async () => {
      const workingWorld = structuredClone(this.world);
      const txUow = new MemoryUnitOfWork(() => workingWorld);
      const result = await fn(txUow);
      this.world = workingWorld;
      return result;
    });
  }
  ```
  Add a parity test in `tests/unit/storage-parity.test.ts` verifying that a concurrent read executed while a failing `runInTransaction` is suspended mid-flight never observes uncommitted state.

### 4. `[MAJOR]` Unsafe non-null assertion `existingRows[0]!` in `PostgresUnitOfWork.tryClaimIdempotencyKey` under concurrent expiry deletion
- **Location**: `src/core/storage/postgres/adapter.ts:549-604` (specifically lines 590-602)
- **Root Cause**:
  When `INSERT INTO idempotency_keys ... ON CONFLICT DO NOTHING RETURNING *` returns 0 rows, `tryClaimIdempotencyKey` executes a follow-up `SELECT` and returns `{ claimed: false, existing: existingRows[0]! }`. Under PostgreSQL `READ COMMITTED` concurrency around `expires_at <= now`, a concurrent transaction can delete the expired row between this transaction's `INSERT` conflict detection and its follow-up `SELECT`, leaving `existingRows[0]` as `undefined` at runtime and causing unhandled `TypeError` (`500`) crashes in callers expecting an `IdempotencyKeyRecord`.
- **Concrete Fix**:
  Wrap the `INSERT ... ON CONFLICT DO NOTHING` + fallback `SELECT` in a bounded retry loop (e.g., up to 2 attempts): if `existingRows[0]` is `undefined`, re-run the `INSERT ... ON CONFLICT DO NOTHING` attempt cleanly; if still unavailable after the bounded retry, throw a clear error instead of returning `undefined` typed as `IdempotencyKeyRecord`.

### 5. `[MINOR]` `getGlobalPostgresClient` / `getPostgresStorageAdapter` leaks the previous `Pool` and leaves the adapter singleton desynchronized on explicit `connectionString` override
- **Locations**:
  - `src/core/storage/postgres/client.ts:51-65`
  - `src/core/storage/factory.ts:31-44`
- **Root Cause**:
  When `getPostgresStorageAdapter(customUrl)` is called with an explicit `connectionString` differing from the cached `globalThis[PG_SINGLETON_SYMBOL].connectionString`, `getGlobalPostgresClient(customUrl)` creates a new `Pool` and overwrites `globalThis[PG_SINGLETON_SYMBOL]` without closing the previous `Pool` (leaking idle connections), while `getPostgresStorageAdapter` does not update `globalThis[PG_ADAPTER_SYMBOL]`, leaving the cached default adapter pointing to the orphaned pool.
- **Concrete Fix**:
  When `connectionString !== undefined` in `getPostgresStorageAdapter`, either route through a non-global pool or close the replaced global pool and keep `PG_SINGLETON_SYMBOL` and `PG_ADAPTER_SYMBOL` consistent (or document/use `createPostgresPool` + `createPostgresStorageAdapter` for explicit connection strings without mutating `globalThis`).

---

## Suggested Test Additions on Revision

When addressing Findings 1-4, add targeted tests to `tests/unit/storage-parity.test.ts` covering:
1. Concurrent `Promise.all` calls directly on `adapter.claimNextQueuedJobRow` and `adapter.recordRateLimitHitAndCount` (confirming top-level atomicity on both adapters);
2. Concurrent read isolation during a suspended, failing `runInTransaction` on `MemoryStorageAdapter` (proving zero dirty reads);
3. Direct parity assertions for `findActiveTriageReservation` (currently unexercised in `tests/unit/storage-parity.test.ts`).

VERDICT: REVISE


---

## Round 2 Recheck

- **Stage**: Step 4.2B Recheck (Single-Step Persistence Diff Recheck)
- **Inspected Files**:
  - `docs/orca-runs/2026-12-30-signalflow-mvp/04-step-4-2-review.md`
  - `src/core/storage/types.ts`
  - `src/core/storage/postgres/adapter.ts`
  - `src/core/storage/memory/adapter.ts`
  - `src/core/storage/postgres/client.ts`
  - `src/core/storage/factory.ts`
  - `tests/unit/storage-parity.test.ts`
- **Read-Only Verification Executed**:
  - `npm run typecheck` — PASS (`0` errors)
  - `npm run lint` — PASS (`0` errors)
  - `npm run test:unit` — PASS (`2` files, `31/31` tests, including all `21` `Memory` + `PGlite` parity and isolation tests with `0` skips)
  - Import & hygiene scan — PASS (`0` `next`/`react`/`pglite` imports in `src/core/**`; `0` personal absolute paths in `src/`, `tests/`, `docs/`)

### Finding Closure Matrix

1. **Finding 1 (`[BLOCKER]` — Autocommit multi-statement locking & read-modify-write in `PostgresStorageAdapter`)**: **CLOSED**.
   - `src/core/storage/types.ts` splits `StorageOperations` from `TransactionalUnitOfWork`, isolating all row-locking primitives (`lockTenantSettings`, `lockCreditAccount`, `lockJobRow`, `findAndLockNextExpiredJob`) strictly onto `TransactionalUnitOfWork` so they cannot be invoked on top-level `StorageAdapter` instances at compile time or runtime.
   - `PostgresStorageAdapter` (`src/core/storage/postgres/adapter.ts`) now composes `PostgresUnitOfWork` instead of extending it, and wraps all 5 multi-statement/locking methods (`claimNextQueuedJobRow`, `recordRateLimitHitAndCount`, `tryClaimIdempotencyKey`, `promoteSignalToLead`, and `sweepExpiredReservations`) in explicit transactions while keeping single-statement methods delegated directly to `this.uow`.
   - `PostgresUnitOfWork.claimNextQueuedJobRow` adds `eq(jobQueue.status, 'queued')` and `eq(jobQueue.attempts, candidate.attempts)` to the `UPDATE ... WHERE` predicate as defense-in-depth.
2. **Finding 2 (`[MAJOR]` — Lock-order inversion & cross-tenant lock accumulation in `sweepExpiredReservations`)**: **CLOSED**.
   - `PostgresUnitOfWork.sweepExpiredForTenant` now acquires `lockCreditAccount(tenantId)` (`credit_accounts`) **before** querying/locking/updating `credit_reservations`, strictly adhering to the global `job_queue -> credit_accounts -> credit_reservations` lock hierarchy.
   - Top-level cross-tenant `PostgresStorageAdapter.sweepExpiredReservations` (when `tenantId` is omitted) reads a bounded candidate batch (`CROSS_TENANT_SWEEP_BATCH_LIMIT = 100`) without holding multi-tenant write locks and settles each candidate in its own independent transaction via `sweepSingleExpiredReservation` (locking `credit_accounts` first, then CAS-updating `credit_reservations`).
   - Transactional cross-tenant `PostgresUnitOfWork.sweepExpiredReservations` sorts distinct candidate `tenantId`s ascending and delegates per-tenant to `sweepExpiredForTenant`.
3. **Finding 3 (`[MAJOR]` — Dirty reads in `MemoryStorageAdapter` during active uncommitted transactions)**: **CLOSED**.
   - `MemoryStorageAdapter.runInTransaction` (`src/core/storage/memory/adapter.ts`) now clones into an isolated `workingWorld`, binds `txUow` strictly to `workingWorld`, and atomically commits `this.world = workingWorld` only upon successful return. External readers continue observing only committed `this.world` (`READ COMMITTED` parity), while in-transaction reads observe staged writes and failed transactions discard `workingWorld` with zero leakage.
4. **Finding 4 (`[MAJOR]` — Unsafe `existingRows[0]!` non-null assertion in `PostgresUnitOfWork.tryClaimIdempotencyKey`)**: **CLOSED**.
   - `PostgresUnitOfWork.tryClaimIdempotencyKey` (`src/core/storage/postgres/adapter.ts`) removes the `!` assertion and wraps expired-row cleanup, `INSERT ... ON CONFLICT DO NOTHING`, and fallback `SELECT` in a bounded retry loop (`maxAttempts = 3`), throwing an explicit descriptive `Error` if all attempts fail under concurrent expiry deletion.
5. **Finding 5 (`[MINOR]` — `Pool` leak and singleton desynchronization in `getGlobalPostgresClient` / `getPostgresStorageAdapter`)**: **CLOSED**.
   - `getGlobalPostgresClient` (`src/core/storage/postgres/client.ts`) and `getPostgresStorageAdapter` (`src/core/storage/factory.ts`) no longer accept ad-hoc `connectionString` overrides; both resolve `DATABASE_URL` consistently, cache `{ adapter, connectionString }` on `PG_ADAPTER_SYMBOL` in sync with `PG_SINGLETON_SYMBOL`, close any replaced global pool on URL change, and direct custom/test callers to `createPostgresPool` + `createPostgresDb` + `createPostgresStorageAdapter`.

### Test Coverage & Regression Assessment

- `tests/unit/storage-parity.test.ts` adds dual-driver parity tests for concurrent top-level `claimNextQueuedJobRow` (8 workers across 5 jobs), concurrent `recordRateLimitHitAndCount` (10 requests against limit 3), `findActiveTriageReservation` (tenant isolation + expiry boundary), cross-tenant `sweepExpiredReservations`, runtime absence of `lock*` primitives on top-level adapters, and deterministic barrier-synchronized dirty-read isolation on `MemoryStorageAdapter`.
- Zero regressions observed across typechecking, linting, unit/parity suites, and repository hygiene checks.

VERDICT: CLEAN
