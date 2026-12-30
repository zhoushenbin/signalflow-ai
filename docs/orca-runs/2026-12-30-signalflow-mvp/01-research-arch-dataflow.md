# Step 1 — Core Architecture, Persistence, Queue & Domain Engine Research

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 1 — Architecture & Data-Flow Research
- **Role**: Architecture & Data-Flow Researcher
- **Date**: 2026-12-30
- **Baseline Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`
- **Standards Reference**: `AGENTS.md`, `INITIAL_BRIEF.md`

---

## 1. Executive Summary

SignalFlow AI requires a single, cleanly auditable TypeScript codebase that runs identically across two deployment topologies:

1. **Zero-DB Live Demo Mode (`STORAGE_DRIVER=memory`)**: Per-session isolated in-memory persistence pre-seeded with two English B2B workspaces (`CloudPulse DevTools` and `MetricForge Analytics`), three RBAC roles (`Owner`, `Analyst`, `Viewer`), and one-click `Reset Demo`.
2. **Self-Hosted Production Mode (`STORAGE_DRIVER=postgres`)**: PostgreSQL 16 + Drizzle ORM persistence with a transactional `FOR UPDATE SKIP LOCKED` job queue (intentionally zero Redis) and a standalone background worker daemon (`src/worker/`).

This research report locks the recommended architecture for:
- A strictly decoupled, framework-agnostic domain core (`src/core/`) and worker runtime (`src/worker/`) with zero Next.js/React imports and automated static boundary enforcement;
- A normalized PostgreSQL 16 Drizzle schema and transactional contract achieving full semantic parity with the session-isolated `memory` adapter, plus a 3-tier verification strategy combining `memory` concurrency stress tests, in-process `@electric-sql/pglite` real-Postgres SQL/migration verification locally (mitigating the host's lack of Docker/Postgres), and a real `postgres:16` service container in GitHub Actions CI;
- Exact mathematical invariants for all five credit and execution guardrails;
- Pluggable connectors, dual-mode SSE AI triage (Zero-Key deterministic + memory-only BYOK), CRM state machine with human-in-the-loop auditability, and RFC-4180 formula-safe export;
- A prioritized high-risk edge-case inventory for Step 2 (contract locking) and Step 3 (implementation & verification).

---

## 2. Decoupled Module Graph & Zero-Next.js Boundary

### 2.1 Target Directory Layout

```text
src/
├── core/                         # 100% framework-agnostic domain & infrastructure core
│   ├── shared/                   # Shared primitives: Result/DomainError, Clock, IdGen, Logger, Zod schemas
│   │   ├── clock.ts              # Clock interface (SystemClock / FakeClock for deterministic tests)
│   │   ├── errors.ts             # Typed DomainError hierarchy + HTTP status mapping metadata
│   │   ├── ids.ts                # Prefixable ULID/UUID generator (crypto.randomUUID)
│   │   ├── logger.ts             # Structured JSON logger with secret-redaction filter
│   │   └── ssrf.ts               # SSRF URL validator & DNS-rebinding-aware fetch guard
│   ├── tenant/                   # Tenant context, RBAC permission matrix, workspace settings
│   │   ├── types.ts              # TenantId, Role ('Owner' | 'Analyst' | 'Viewer'), WorkspaceSettings
│   │   ├── rbac.ts               # Declarative permission matrix + assertPermission()
│   │   └── service.ts            # Workspace read/update, cap update (Owner-only), demo reset
│   ├── credits/                  # Append-only credit ledger + 5 guardrails
│   │   ├── pricing.ts            # Integer weighted credit cost table (sources + AI actions)
│   │   ├── types.ts              # Account, Reservation, LedgerEntry, CapPolicy, RateLimitStatus
│   │   ├── idempotency.ts        # Canonical JSON SHA-256 request hashing & key lifecycle helpers
│   │   ├── rate-limit.ts         # Sliding-window rate-limit policy & Retry-After calculator
│   │   └── service.ts            # Atomic reserve/commit/refund orchestration & ledger queries
│   ├── queue/                    # Transactional job queue engine (PostgreSQL + Memory parity)
│   │   ├── types.ts              # JobStatus, JobType, JobRecord, EnqueueInput, ClaimOptions
│   │   ├── backoff.ts            # Bounded exponential backoff + deterministic jitter helper
│   │   ├── engine.ts             # enqueueJobWithCredits, claimNextJob, reclaimExpiredLeases,
│   │   │                         # extendLease, completeJob, failJob, cancelJob
│   │   └── processor.ts          # Job dispatcher binding queue jobs -> connectors / AI handlers
│   ├── connectors/               # Pluggable signal ingestion connectors
│   │   ├── types.ts              # SignalConnector interface, RawSignal, ConnectorRunContext
│   │   ├── registry.ts           # Registry mapping source slug -> SignalConnector implementation
│   │   ├── demo-fixtures.ts      # Synthetic B2B datasets for CloudPulse & MetricForge
│   │   ├── demo-connectors.ts    # 5 deterministic connectors (reddit, github_issues, hacker_news,
│   │   │                         # product_hunt, web_community)
│   │   └── http-feed.ts          # SSRF-safe public RSS/Atom/JSON feed connector skeleton
│   ├── ai/                       # Dual-mode SSE triage engine (Zero-Key + BYOK)
│   │   ├── schema.ts             # TriageResultSchema (Zod), TriageStreamEvent union
│   │   ├── sanitizer.ts          # Zero-leakage secret scrubbing for errors/logs
│   │   ├── zero-key-engine.ts    # Deterministic rubric-driven triage & token-chunked SSE emitter
│   │   ├── byok-client.ts        # OpenAI-compatible SSE client (AbortController, zero persistence)
│   │   └── service.ts            # Credit-guarded triage runner (reserve -> stream -> commit/refund)
│   ├── crm/                      # Lead pipeline state machine, audit trail, safe export
│   │   ├── types.ts              # LeadStage, LeadRecord, AuditLogRecord
│   │   ├── state-machine.ts      # Allowed transitions, human-approval enforcement
│   │   ├── export.ts             # RFC-4180 formula-injection-safe CSV & sanitized JSON exporter
│   │   └── service.ts            # Lead CRUD, promote-from-triage, stage transition, approve/copy
│   ├── storage/                  # Storage abstraction, Drizzle PG adapter, Memory adapter, Seeding
│   │   ├── types.ts              # StorageAdapter & TransactionalUnitOfWork interfaces
│   │   ├── seed-data.ts          # Deterministic synthetic B2B seed generator (2 workspaces)
│   │   ├── memory/               # Session-isolated in-memory adapter
│   │   │   ├── mutex.ts          # AsyncMutex + transactional snapshot/rollback container
│   │   │   ├── session-store.ts  # LRU + TTL multi-session registry for Zero-DB Live Demo
│   │   │   └── adapter.ts        # MemoryStorageAdapter implementing StorageAdapter
│   │   ├── postgres/             # Drizzle ORM PostgreSQL 16 adapter
│   │   │   ├── schema.ts         # Complete Drizzle pgTable definitions & constraints
│   │   │   ├── client.ts         # AppDatabase = PgDatabase<PgQueryResultHKT, typeof schema>
│   │   │   ├── migrate.ts        # Programmatic migration runner (node-postgres & pglite)
│   │   │   └── adapter.ts        # PostgresStorageAdapter with FOR UPDATE SKIP LOCKED
│   │   └── factory.ts            # Driver resolver (STORAGE_DRIVER=memory|postgres)
│   └── index.ts                  # Clean barrel exports for consumers (Next.js API & Worker)
├── worker/                       # Standalone background job daemon (zero Next.js imports)
│   ├── config.ts                 # Worker env parser (concurrency, poll interval, lease ms, heartbeat)
│   ├── runner.ts                 # Poll loop, lease renewal heartbeat, stale-lock sweeper, shutdown
│   └── main.ts                   # CLI entrypoint (`npm run worker`) handling SIGINT / SIGTERM
├── app/                          # Next.js 15 App Router UI & REST/SSE Route Handlers (thin adapter)
├── components/                   # React UI components & Radix primitives (UI-only)
└── lib/                          # Next.js-specific session cookie, API client & request context glue
```

### 2.2 Acyclic Module Dependency Graph

Dependencies flow strictly downward so no circular imports or framework leaks can occur:

```text
src/app/** (Next.js Route Handlers & Pages)     src/worker/** (Standalone Daemon)
        │                                               │
        ├──────────────────┬────────────────────────────┘
        ▼                  ▼
   src/core/crm       src/core/ai       src/core/queue ──▶ src/core/connectors
        │                  │                  │                     │
        └─────────┬────────┴────────┬─────────┘                     │
                  ▼                 ▼                               ▼
           src/core/credits   src/core/tenant               src/core/shared
                  │                 │                         (ssrf, errors,
                  └────────┬────────┘                          clock, logger)
                           ▼
                   src/core/storage (StorageAdapter interfaces + memory/postgres)
```

Key architectural guarantees:
- **Zero Framework Coupling**: Neither `src/core/**` nor `src/worker/**` may import from `next`, `next/*`, `react`, `react-dom`, `src/app/*`, `src/components/*`, or `src/lib/*`.
- **No Browser Globals in Core**: `src/core/**` uses standard Web/Node primitives (`fetch`, `URL`, `AbortController`, `TextEncoder`, `ReadableStream`, `crypto`) and injectable `Clock` / `FetchFn` dependencies so every module executes identically in Next.js Node runtime, standalone worker processes, and Vitest.
- **Worker-to-Core Coupling**: `src/worker/` imports only `src/core/storage/factory`, `src/core/queue/engine`, `src/core/queue/processor`, and `src/core/shared/logger`. In `STORAGE_DRIVER=postgres` mode, the worker runs as an independent container/process; in `STORAGE_DRIVER=memory` live demo mode, the web server can optionally execute an in-process drain tick (or explicit `Process Queue` trigger + background micro-worker scoped to the session) since `memory` storage is process-local.

### 2.3 Automated Static Boundary Verification

Enforce the zero-Next.js boundary via two complementary gates:

1. **ESLint `no-restricted-imports` rule** scoped to `files: ['src/core/**/*.ts', 'src/worker/**/*.ts']`:
   - Disallow patterns: `next`, `next/*`, `react`, `react/*`, `react-dom`, `react-dom/*`, `@/app/*`, `@/components/*`, `@/lib/*`.
2. **Audit check in `scripts/delivery-audit.sh`** (POSIX/BSD `grep -rnE` compatible with macOS `bash 3.2` and Linux CI):
   ```sh
   if grep -rnE "from ['\"](next(/|$)|react(-dom)?(/|$)|@/app/|@/components/|@/lib/)" src/core src/worker; then
     echo "FAIL: Forbidden UI/Next.js import detected inside src/core or src/worker"
     exit 1
   fi
   ```

---

## 3. Dual-Storage Parity (`memory` vs `postgres`)

### 3.1 Complete Drizzle ORM PostgreSQL 16 Schema

All tables live in `src/core/storage/postgres/schema.ts` and generate versioned SQL migrations in `drizzle/` via `drizzle-kit generate`. Every tenant-owned entity carries `tenant_id` (foreign-keyed to `tenants.id`) and composite indexes leading with `tenant_id` to guarantee tenant-scoped query plans and prevent cross-tenant leakage.

#### Entity-Relationship Summary

| Table | Primary Key | Key Columns | Unique / Check / FK Constraints | Purpose & Indexes |
| --- | --- | --- | --- | --- |
| `tenants` | `id` (`text`, e.g. `tnt_cloudpulse`) | `slug`, `name`, `industry`, `domain`, `product_summary`, `created_at`, `updated_at` | `UNIQUE(slug)` | Multi-tenant workspace root |
| `tenant_settings` | `tenant_id` (`text` PK & FK -> `tenants.id` CASCADE) | `per_run_credit_cap` (`integer`), `monthly_credit_cap` (`integer`), `rate_limit_per_minute` (`integer`), `allow_http_feed` (`boolean`), `updated_by_role` (`text`), `updated_at` (`timestamptz`) | `CHECK (per_run_credit_cap > 0)`, `CHECK (monthly_credit_cap >= per_run_credit_cap)`, `CHECK (rate_limit_per_minute > 0)` | Owner-configurable execution guardrails |
| `credit_accounts` | `tenant_id` (`text` PK & FK -> `tenants.id` CASCADE) | `available_balance` (`integer`), `reserved_balance` (`integer`), `monthly_spent` (`integer`), `monthly_period` (`text`, `YYYY-MM` UTC), `updated_at` (`timestamptz`) | `CHECK (available_balance >= 0)`, `CHECK (reserved_balance >= 0)`, `CHECK (monthly_spent >= 0)` | Single row locked via `SELECT ... FOR UPDATE` per tenant for zero-drift concurrency |
| `credit_reservations` | `id` (`text`, `res_*`) | `tenant_id` (FK), `action_type` (`text`), `amount` (`integer`), `status` (`reserved \| committed \| refunded`), `monthly_period` (`text`), `reference_type` (`job \| ai_triage`), `reference_id` (`text`), `created_at`, `settled_at` | `CHECK (amount > 0)`, `CHECK (status IN ('reserved','committed','refunded'))`, `UNIQUE (tenant_id, reference_type, reference_id)` | Ensures each job/triage reserves once and settles (commit or refund) at most once |
| `credit_ledger` | `id` (`text`, `led_*`) | `tenant_id` (FK), `reservation_id` (`text` nullable FK -> `credit_reservations.id`), `entry_type` (`grant \| reserve \| commit \| refund \| adjustment`), `delta_available` (`integer`), `delta_reserved` (`integer`), `available_after` (`integer`), `reserved_after` (`integer`), `action_type` (`text`), `actor_role` (`text`), `reason` (`text`), `metadata` (`jsonb`), `created_at` (`timestamptz`) | `CHECK (available_after >= 0)`, `CHECK (reserved_after >= 0)`, `CHECK (entry_type IN ('grant','reserve','commit','refund','adjustment'))` | Strictly append-only immutable accounting log; index `(tenant_id, created_at DESC)` |
| `monitors` | `id` (`text`, `mon_*`) | `tenant_id` (FK), `name` (`text`), `source` (`text`), `keywords` (`jsonb` `string[]`), `competitors` (`jsonb` `string[]`), `target_url` (`text` nullable), `is_active` (`boolean`), `cadence_minutes` (`integer`), `last_run_at` (`timestamptz`), `created_at`, `updated_at` | `CHECK (source IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed'))`, `CHECK (cadence_minutes >= 5)` | Source & keyword monitor definitions; index `(tenant_id, is_active, source)` |
| `job_queue` | `id` (`text`, `job_*`) | `tenant_id` (FK), `monitor_id` (nullable FK -> `monitors.id` SET NULL), `job_type` (`monitor_run \| ai_triage_batch`), `status` (`queued \| running \| completed \| failed \| dead_letter \| canceled`), `priority` (`integer` default 0), `payload` (`jsonb`), `idempotency_key` (`text` nullable), `reservation_id` (nullable FK -> `credit_reservations.id`), `credit_cost` (`integer`), `attempts` (`integer` default 0), `max_attempts` (`integer` default 3), `run_at` (`timestamptz`), `locked_at` (`timestamptz`), `lease_expires_at` (`timestamptz`), `worker_id` (`text`), `last_error` (`text`), `result_summary` (`jsonb`), `started_at`, `completed_at`, `created_at`, `updated_at` | `CHECK (status IN ('queued','running','completed','failed','dead_letter','canceled'))`, `CHECK (attempts >= 0 AND max_attempts >= 1 AND attempts <= max_attempts)`, `CHECK (credit_cost >= 0)` | Transactional queue; partial indexes: `(priority DESC, run_at ASC, created_at ASC) WHERE status = 'queued'`, `(lease_expires_at ASC) WHERE status = 'running'`, `(tenant_id, created_at DESC)` |
| `idempotency_keys` | `(tenant_id, scope, key)` composite PK | `tenant_id` (FK), `scope` (`text`), `key` (`text`), `request_hash` (`text` SHA-256 hex), `response_status` (`integer`), `response_body` (`jsonb`), `resource_id` (`text`), `created_at`, `expires_at` | `PRIMARY KEY (tenant_id, scope, key)` | Guarantees exact-once execution for retried API requests; index `(expires_at)` for pruning |
| `signals` | `id` (`text`, `sig_*`) | `tenant_id` (FK), `monitor_id` (nullable FK -> `monitors.id` SET NULL), `job_id` (nullable FK -> `job_queue.id` SET NULL), `source` (`text`), `external_id` (`text`), `url` (`text`), `author` (`text`), `community` (`text`), `title` (`text`), `body` (`text`), `matched_keywords` (`jsonb` `string[]`), `competitor_mentions` (`jsonb` `string[]`), `engagement_score` (`integer`), `published_at` (`timestamptz`), `ingested_at` (`timestamptz`) | `UNIQUE (tenant_id, source, external_id)` | Deduplicated market signals; indexes `(tenant_id, published_at DESC)`, `(tenant_id, source, ingested_at DESC)` |
| `ai_triages` | `id` (`text`, `tri_*`) | `tenant_id` (FK), `signal_id` (FK -> `signals.id` CASCADE), `intent_score` (`integer`), `buying_stage` (`awareness \| consideration \| evaluation \| decision`), `priority` (`low \| medium \| high \| urgent`), `pain_points` (`jsonb` `string[]`), `recommended_angle` (`text`), `human_review_draft_reply` (`text`), `edited_draft_reply` (`text` nullable), `model_mode` (`zero_key \| byok`), `model_id` (`text`), `credit_cost` (`integer`), `reservation_id` (nullable FK), `human_approved_at` (`timestamptz`), `human_approved_by_role` (`text`), `reply_copied_at` (`timestamptz`), `created_at`, `updated_at` | `UNIQUE (tenant_id, signal_id)`, `CHECK (intent_score >= 0 AND intent_score <= 100)`, `CHECK (buying_stage IN ('awareness','consideration','evaluation','decision'))`, `CHECK (priority IN ('low','medium','high','urgent'))`, `CHECK (model_mode IN ('zero_key','byok'))` | Structured AI scoring & human-review draft state per signal; index `(tenant_id, intent_score DESC)` |
| `crm_leads` | `id` (`text`, `lead_*`) | `tenant_id` (FK), `signal_id` (FK -> `signals.id` CASCADE), `triage_id` (nullable FK -> `ai_triages.id` SET NULL), `company_or_handle` (`text`), `title` (`text`), `source` (`text`), `stage` (`New \| Qualified \| Contacted \| Booked \| Archived`), `estimated_value_usd` (`integer`), `notes` (`text`), `approved_reply_snapshot` (`text` nullable), `reply_approved_at` (`timestamptz`), `reply_copied_at` (`timestamptz`), `created_at`, `updated_at` | `UNIQUE (tenant_id, signal_id)`, `CHECK (stage IN ('New','Qualified','Contacted','Booked','Archived'))`, `CHECK (estimated_value_usd >= 0)` | Pipeline entity (1 lead per signal per tenant); index `(tenant_id, stage, updated_at DESC)` |
| `crm_audit_logs` | `id` (`text`, `aud_*`) | `tenant_id` (FK), `actor_role` (`Owner \| Analyst \| Viewer`), `entity_type` (`lead \| triage \| monitor \| job \| settings \| workspace`), `entity_id` (`text`), `action` (`text`), `from_state` (`text` nullable), `to_state` (`text` nullable), `metadata` (`jsonb`), `created_at` (`timestamptz`) | `CHECK (actor_role IN ('Owner','Analyst','Viewer'))` | Immutable compliance & HITL audit log; index `(tenant_id, created_at DESC)`, `(tenant_id, entity_type, entity_id)` |
| `rate_limit_hits` | `id` (`text`) | `tenant_id` (FK), `bucket` (`text`), `created_at` (`timestamptz`) | `INDEX (tenant_id, bucket, created_at DESC)` | Zero-Redis sliding-window rate limiter store in PostgreSQL mode |

#### Design Rationale for Critical Schema Choices
- **Separate `credit_accounts` + `credit_reservations` + `credit_ledger`**: Locking a single `credit_accounts` row per tenant (`SELECT ... FOR UPDATE`) serializes concurrent balance checks cleanly without table locks. `credit_reservations` enforces at-most-once settlement (`WHERE status = 'reserved'`), eliminating double-refund bugs if a worker retry and a lease sweeper race. `credit_ledger` remains strictly append-only (no `UPDATE` or `DELETE` statements ever issued against it).
- **Integer-Only Credits**: Credits are stored strictly as PostgreSQL `integer` (`int4`). No floating-point arithmetic is permitted anywhere in pricing or accounting.
- **No Unbounded Job Loops**: `CHECK (attempts <= max_attempts)` at the database layer enforces retry bounds even if application logic has a regression.

---

### 3.2 Transactional Job Queue Lifecycle (`FOR UPDATE SKIP LOCKED` + Memory Parity)

#### Canonical Job State Machine (6 States)

| State | Meaning | Credit Reservation State | Allowed Outgoing Transitions |
| --- | --- | --- | --- |
| `queued` | Ready to claim once `run_at <= now` | `reserved` | `running` (claim), `canceled` (user cancel + refund) |
| `running` | Actively leased by `worker_id` until `lease_expires_at` | `reserved` | `completed` (commit), `queued` (retryable failure or stale lease with `attempts < max_attempts`), `failed` (non-retryable terminal failure + refund), `dead_letter` (attempts exhausted or stale lease at `attempts >= max_attempts` + refund) |
| `completed` | Terminal success | `committed` | None |
| `failed` | Terminal non-retryable failure (e.g., SSRF policy rejection, monitor deleted, malformed config) | `refunded` | None (user may explicitly re-enqueue a *new* retry job via RBAC-gated retry action, reserving fresh credits) |
| `dead_letter` | Terminal retryable failure after `attempts == max_attempts` | `refunded` | None (manual operator retry creates a new linked job or re-queues atomically with fresh reservation — see below) |
| `canceled` | Canceled by Owner/Analyst while `queued` | `refunded` | None |

> **Manual Retry Semantics (Important Clarity)**: When an operator clicks **Retry** on a `failed` or `dead_letter` job in `/monitors`, because the original reservation was already **refunded**, retrying MUST atomically check caps & balance and create a **new** `credit_reservation` + **new** `queued` job (`payload.retriedFromJobId = oldJobId`) rather than mutating the terminal `dead_letter` row. This preserves full ledger immutability and prevents "free retries" after refund!

#### Exact Transactional Flows (PostgreSQL SQL & Memory Equivalent)

1. **Atomic Enqueue + Reserve (`enqueueMonitorRunJob`)** — 1 Transaction:
   - Check `idempotency_keys` for `(tenant_id, scope, idempotency_key)`:
     - If found and `request_hash` matches → return stored response immediately (no credit deduction, no duplicate job).
     - If found and `request_hash` differs → rollback & throw `IDEMPOTENCY_KEY_CONFLICT` (`409`).
   - Check sliding-window rate limit for `(tenant_id, 'monitor_run')`:
     - If exceeded → rollback & throw `RATE_LIMIT_EXCEEDED` (`429`, with `retryAfterSeconds`).
     - Otherwise insert hit record (`rate_limit_hits`).
   - Lock `credit_accounts` row for `tenant_id` via `SELECT ... FOR UPDATE`.
   - Roll over `monthly_spent = 0` and `monthly_period = currentUtcYYYYMM` if stored `monthly_period !== currentUtcYYYYMM`.
   - Validate all three hard credit checks atomically:
     1. `cost <= tenant_settings.per_run_credit_cap` (else throw `PER_RUN_CAP_EXCEEDED`, `422`);
     2. `account.monthly_spent + cost <= tenant_settings.monthly_credit_cap` (else throw `MONTHLY_CAP_EXCEEDED`, `422`);
     3. `account.available_balance >= cost` (else throw `INSUFFICIENT_CREDITS`, `402`).
   - Update `credit_accounts`: `available_balance -= cost`, `reserved_balance += cost`, `monthly_spent += cost`.
   - Insert `credit_reservations` (`status = 'reserved'`).
   - Insert `credit_ledger` (`entry_type = 'reserve'`, `delta_available = -cost`, `delta_reserved = +cost`).
   - Insert `job_queue` (`status = 'queued'`, `reservation_id`, `credit_cost = cost`, `attempts = 0`, `max_attempts = 3`, `run_at = now`).
   - Upsert `idempotency_keys` with `{ response_status: 202, resource_id: job.id, response_body }`.
   - `COMMIT`. If any step throws (even after balance update), `ROLLBACK` restores balance, ledger, and queue cleanly.

2. **Stale-Lock Sweeper (`reclaimExpiredLeases`)** — Runs on each worker tick before claiming:
   - Inside a transaction, query expired leases with `FOR UPDATE SKIP LOCKED`:
     ```sql
     SELECT id, tenant_id, attempts, max_attempts, reservation_id, credit_cost
     FROM job_queue
     WHERE status = 'running' AND lease_expires_at <= $now
     ORDER BY lease_expires_at ASC
     LIMIT $batchSize
     FOR UPDATE SKIP LOCKED;
     ```
   - For each expired job:
     - If `attempts >= max_attempts`: transition to `dead_letter` (`last_error = 'Worker lease expired after max attempts'`), lock `credit_accounts FOR UPDATE`, settle reservation `reserved -> refunded` (guarded by `WHERE status = 'reserved'`), restore `available_balance += cost`, `reserved_balance -= cost`, decrement `monthly_spent` (if `reservation.monthly_period === account.monthly_period`, floored at 0), append `credit_ledger (entry_type = 'refund')`.
     - Else (`attempts < max_attempts`): transition back to `queued`, set `run_at = now + computeBackoffMs(attempts)`, clear `worker_id` and `lease_expires_at`, set `last_error = 'Worker lease expired; re-queued for retry'`. Keep credit reservation `reserved`.

3. **Transactional Claim (`claimNextJob`)** — 1 Transaction:
   ```ts
   // Drizzle ORM expression (identical on node-postgres and pglite)
   return db.transaction(async (tx) => {
     const [candidate] = await tx
       .select()
       .from(jobQueue)
       .where(
         and(
           eq(jobQueue.status, 'queued'),
           lte(jobQueue.runAt, now),
           lt(jobQueue.attempts, jobQueue.maxAttempts),
         ),
       )
       .orderBy(desc(jobQueue.priority), asc(jobQueue.runAt), asc(jobQueue.createdAt))
       .limit(1)
       .for('update', { skipLocked: true });

     if (!candidate) return null;

     const leaseExpiresAt = new Date(now.getTime() + leaseDurationMs);
     const [claimed] = await tx
       .update(jobQueue)
       .set({
         status: 'running',
         attempts: sql`${jobQueue.attempts} + 1`,
         workerId,
         lockedAt: now,
         leaseExpiresAt,
         startedAt: candidate.startedAt ?? now,
         updatedAt: now,
       })
       .where(eq(jobQueue.id, candidate.id))
       .returning();

     return claimed;
   });
   ```
   - **Fencing Token Safety**: Every subsequent `extendLease`, `completeJob`, and `failJob` updates `job_queue` with `WHERE id = $jobId AND status = 'running' AND worker_id = $workerId AND attempts = $claimedAttempt`. If a slow worker loses its lease and another worker reclaims the job (incrementing `attempts`), the stale worker's late write affects `0` rows and aborts cleanly without corrupting state or double-committing credits!

4. **Atomic Completion + Credit Commit (`completeJob`)** — 1 Transaction:
   - Verify & update `job_queue` to `completed` using the fencing predicate (`id`, `status = 'running'`, `worker_id`, `attempts`). If `0` rows updated, throw `STALE_LEASE_CONFLICT` and roll back.
   - Insert ingested signals with `ON CONFLICT (tenant_id, source, external_id) DO NOTHING`, recording `{ fetched, inserted, deduplicated }` into `result_summary`.
   - Update `monitors.last_run_at = now`.
   - Lock `credit_accounts FOR UPDATE`, update `credit_reservations` `SET status = 'committed', settled_at = now WHERE id = $resId AND status = 'reserved'`.
   - Only if reservation transitioned (`1` row updated): decrement `credit_accounts.reserved_balance -= cost` and append `credit_ledger (entry_type = 'commit', delta_available = 0, delta_reserved = -cost)`.
   - `COMMIT`.

5. **Atomic Failure Handling (`failJob`)** — 1 Transaction:
   - Verify fencing predicate (`id`, `status = 'running'`, `worker_id`, `attempts`).
   - If `retryable && attempts < max_attempts`:
     - Update `job_queue` to `status = 'queued'`, `run_at = now + computeBackoffMs(attempts)`, `worker_id = null`, `lease_expires_at = null`, `last_error = sanitizedError`.
     - Reservation stays `reserved`.
   - Else (terminal failure):
     - Target status = `retryable ? 'dead_letter' : 'failed'`.
     - Update `job_queue` to target status, clear lease fields, set `completed_at = now`, `last_error = sanitizedError`.
     - Lock `credit_accounts FOR UPDATE`, transition `credit_reservations` from `reserved` to `refunded` (`WHERE status = 'reserved'`).
     - If `1` row transitioned: increment `available_balance += cost`, decrement `reserved_balance -= cost`, decrement `monthly_spent` (if same `monthly_period`, floored at `0`), append `credit_ledger (entry_type = 'refund', delta_available = +cost, delta_reserved = -cost)`.
   - `COMMIT`.

6. **Atomic Cancellation (`cancelJob`)** — 1 Transaction:
   - Attempt conditional update `UPDATE job_queue SET status = 'canceled', completed_at = now WHERE id = $jobId AND tenant_id = $tenantId AND status = 'queued' RETURNING *`.
   - If `0` rows updated: inspect current row; if missing return `404`, if `running` or already terminal return `409 Conflict` (`JOB_NOT_CANCELABLE`).
   - If `1` row updated: lock `credit_accounts FOR UPDATE`, transition reservation `reserved -> refunded`, refund `available_balance` / `reserved_balance` / `monthly_spent`, append `credit_ledger (entry_type = 'refund')`, append `crm_audit_logs`.
   - `COMMIT`.

#### Memory Adapter Parity & Concurrency Design (`src/core/storage/memory/`)

To ensure `MemoryStorageAdapter` behaves identically to `PostgresStorageAdapter` under concurrent `Promise.all` tests and multi-user live demos:

- **Session Isolation (`SessionStore`)**:
  - Live Demo requests carry a session token via an `HttpOnly`, `SameSite=Lax` cookie (`sf_demo_session`, or `X-SignalFlow-Session` header for API tests).
  - Each session owns an independent `MemoryWorld` seeded lazily on first access from `seed-data.ts`.
  - Eviction policy: `maxSessions = 200`, `idleTtlMs = 30 * 60 * 1000` (30 min) with LRU eviction so memory remains bounded in serverless/long-lived Node processes.
  - `Reset Demo` acquires the session's `AsyncMutex`, replaces its `MemoryWorld` with a fresh deterministic seed snapshot, and logs a clean reset event.
- **Transactional Atomicity + Serialization (`AsyncMutex` + Snapshot Rollback)**:
  - Each `MemoryWorld` has an `AsyncMutex` (FIFO promise queue) guarding `runInTransaction(fn)`.
  - Entering `runInTransaction`: acquire mutex → take a structured clone (`structuredClone(world.state)`) → execute `await fn(txRepo)` (allowing async yields inside tests to stress interleaving!) → on success commit live state; on thrown error restore the snapshot verbatim before releasing the mutex.
  - Because `runInTransaction` serializes transactional critical sections and enforces all unique/check invariants identically to PostgreSQL (throwing typed `StorageConstraintError` on duplicate keys or negative balances), concurrent `Promise.all` credit deductions and concurrent `claimNextJob` calls cannot produce negative drift or double-claim races!

---

### 3.3 Verifying the PostgreSQL Adapter Locally Without Docker (`@electric-sql/pglite` + CI `postgres:16`)

As documented in `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, the local host has neither `docker` nor local `postgres`/`psql` binaries. Relying solely on static TypeScript checks for `PostgresStorageAdapter` would leave real SQL syntax, DDL migrations, constraints, and Drizzle query builders unverified until CI.

#### Evaluation of `@electric-sql/pglite` + `drizzle-orm/pglite`

| Verification Capability | `MemoryStorageAdapter` (Vitest) | `PostgresStorageAdapter` on `@electric-sql/pglite` (Local Vitest) | `PostgresStorageAdapter` on `postgres:16-alpine` (GitHub Actions CI) |
| --- | --- | --- | --- |
| Drizzle SQL migrations (`drizzle/*.sql`) execution | No | **Yes** (real Postgres WASM DDL parser) | **Yes** |
| `CHECK`, `FOREIGN KEY`, `UNIQUE`, partial indexes | Simulated in TS | **Yes** (enforced by real Postgres engine) | **Yes** |
| `FOR UPDATE SKIP LOCKED` SQL syntax & single-worker claim | Simulated in TS | **Yes** (compiled & executed by Postgres planner) | **Yes** |
| True multi-connection uncommitted row lock skipping | Async mutex simulation | **No** (PGlite runs single-user WASM mode; connections serialize) | **Yes** (`pg.Pool` parallel connections) |
| Transactional `ROLLBACK` on mid-tx error | Snapshot rollback | **Yes** (real Postgres `ROLLBACK`) | **Yes** |
| Zero external daemon / works offline on macOS arm64 | **Yes** | **Yes** (npm devDependency only) | Requires Docker / CI service |

#### Recommended 3-Tier Persistence Test Strategy
1. **Unified Drizzle Database Typing**: Define `export type AppDatabase = PgDatabase<PgQueryResultHKT, typeof schema>;` in `src/core/storage/postgres/client.ts`. Both `drizzle(pool, { schema })` (`drizzle-orm/node-postgres`) and `drizzle(pglite, { schema })` (`drizzle-orm/pglite`) satisfy `AppDatabase`, so **100% of production `PostgresStorageAdapter` query code runs unmodified** in both PGlite tests and real PostgreSQL 16.
2. **Shared Storage Contract Suite (`tests/unit/storage-parity.test.ts`)**: Write one parameterized Vitest contract suite covering migrations, credit reserve/commit/refund, cap checks, idempotency conflict, signal deduplication (`ON CONFLICT DO NOTHING`), queue claim/extend/reclaim/retry/dead-letter, CRM transitions, and rollback atomicity — and execute it against **both**:
   - `MemoryStorageAdapter` (including 20x parallel `Promise.all` credit & queue race tests);
   - `PostgresStorageAdapter` backed by an ephemeral in-memory `new PGlite()` instance bootstrapped via the real SQL files in `drizzle/`.
3. **CI Real-Postgres Contention Test (`tests/integration/pg-concurrency.test.ts`)**: In `.github/workflows/ci.yml`, spin up a `postgres:16-alpine` service container and run a dedicated `pg.Pool({ max: 10 })` test proving:
   - Connection A opens a transaction and locks Job #1 with `FOR UPDATE SKIP LOCKED` without committing yet;
   - Connection B concurrently runs `claimNextJob` and immediately receives Job #2 (proving non-blocking row skipping);
   - 20 concurrent `pg.Pool` transactions attempt to deduct credits from a tenant with balance for only 5 runs → exactly 5 succeed, 15 return `INSUFFICIENT_CREDITS`, `available_balance === 0`, and ledger sum reconciles exactly.

> **Node `v26.12.1` Risk Mitigation**: During Slice 1 `npm install`, immediately smoke-test `new PGlite()` on Node `v26.12.1`. `@electric-sql/pglite` is pure WASM/JS (no native C++ `node-gyp` addon), so it has high compatibility across Node versions; if any edge incompatibility occurs on Node 26, fallback is documented as static `drizzle-kit` SQL verification locally + full `postgres:16` execution in CI.

---

## 4. Five Credit & Execution Guardrails — Exact Invariants

### 4.1 Guardrail 1: Weighted Credit Cost Table

Defined in `src/core/credits/pricing.ts` as immutable integer constants exposed via `GET /api/workspace` so UI and backend share one source of truth:

| Category | Action / Source Key | Credit Cost (Integer) | Rationale |
| --- | --- | --- | --- |
| Signal Ingestion | `reddit` | `3` | High-volume threaded community scan |
| Signal Ingestion | `github_issues` | `2` | Structured issue/discussion API payload |
| Signal Ingestion | `hacker_news` | `2` | Fast lightweight public item feed |
| Signal Ingestion | `product_hunt` | `3` | Launch comment & maker signal extraction |
| Signal Ingestion | `web_community` | `4` | Multi-forum / web community crawl weight |
| Signal Ingestion | `http_feed` | `3` | Public RSS/Atom/JSON feed fetch + parse |
| AI Triage | `ai_triage` | `2` | Structured intent scoring + pain-point extraction + draft reply |
| AI Triage | `ai_draft_reply` | `1` | Standalone draft reply regeneration |

**Default Synthetic Workspace Seed Budgets**:
- `CloudPulse DevTools`: Starting `available_balance = 250`, `per_run_credit_cap = 25`, `monthly_credit_cap = 500`, `rate_limit_per_minute = 20`.
- `MetricForge Analytics`: Starting `available_balance = 120`, `per_run_credit_cap = 15`, `monthly_credit_cap = 300`, `rate_limit_per_minute = 15`.

### 4.2 Guardrail 2: Atomic Reserve → Commit / Refund Accounting Invariants

Every billable action follows a strict 2-phase reservation lifecycle:

```text
                     ┌──────────────────────────┐
                     │        RESERVE           │
                     │ available -= C           │
                     │ reserved  += C           │
                     │ monthly   += C           │
                     │ ledger: 'reserve'        │
                     └────────────┬─────────────┘
                                  │
                 ┌────────────────┴────────────────┐
                 ▼                                 ▼
     ┌───────────────────────┐         ┌───────────────────────┐
     │   COMMIT (Success)    │         │  REFUND (Fail/Cancel/ │
     │ reserved  -= C        │         │          Dead-Letter) │
     │ (available unchanged) │         │ available += C        │
     │ (monthly unchanged)   │         │ reserved  -= C        │
     │ ledger: 'commit'      │         │ monthly   -= C (*)    │
     └───────────────────────┘         │ ledger: 'refund'      │
                                       └───────────────────────┘
     (*) monthly decremented only if reservation.monthly_period == account.monthly_period
```

**Hard Mathematical Invariants (asserted in Vitest)**:
1. `account.available_balance >= 0` and `account.reserved_balance >= 0` at every observable point.
2. **Ledger Reconciliation**:
   - `SUM(ledger.delta_available) === account.available_balance`
   - `SUM(ledger.delta_reserved) === account.reserved_balance`
3. **At-Most-Once Settlement**: Transitioning a reservation from `reserved` to `committed` or `refunded` is guarded by `status === 'reserved'`. Calling `commit` or `refund` twice for the same `reservation_id` is a safe idempotent no-op (never double-credits a tenant!).
4. **No Negative Drift Under Concurrency**: Under `N` concurrent requests where `N * cost > available_balance`, exactly `floor(available_balance / cost)` requests succeed; all others fail cleanly with `INSUFFICIENT_CREDITS` (`402`) and write zero ledger entries.

### 4.3 Guardrail 3: Hard Per-Run & Monthly Credit Ceilings

- Only the `Owner` role may update `per_run_credit_cap` and `monthly_credit_cap` (`Analyst` and `Viewer` receive `403 Forbidden`).
- Validation invariants on update:
  - Both must be positive integers (`>= 1`, upper bound e.g. `1_000_000`).
  - `per_run_credit_cap <= monthly_credit_cap`.
- **Enforcement Order (inside `credit_accounts FOR UPDATE` tx)**:
  1. Check `cost <= per_run_credit_cap` → else `422 PER_RUN_CAP_EXCEEDED`.
  2. Check `monthly_spent + cost <= monthly_credit_cap` → else `422 MONTHLY_CAP_EXCEEDED` (counting both committed AND active reserved credits prevents concurrent cap bypass!).
  3. Check `available_balance >= cost` → else `402 INSUFFICIENT_CREDITS`.
- **UTC Month Rollover**: Computed lazily inside the locked transaction via `formatUtcYearMonth(clock.now())` (`YYYY-MM`). No external cron job is required to reset monthly counters.

### 4.4 Guardrail 4: Signal Deduplication & API Idempotency

1. **Signal Deduplication**:
   - Natural key: `(tenant_id, source, external_id)`.
   - `external_id` is canonicalized per connector (trimmed, lowercase where case-insensitive, stripped of tracking query params for URL-based IDs).
   - Inserted via `INSERT ... ON CONFLICT (tenant_id, source, external_id) DO NOTHING RETURNING id`.
   - Re-running a monitor produces a valid `completed` job whose `result_summary` transparently reports `{ fetchedCount, insertedCount, deduplicatedCount }`, creating zero duplicate signals and zero duplicate CRM leads.
2. **API Idempotency (`Idempotency-Key` Header)**:
   - Supported on all state-mutating / credit-spending endpoints (`POST /api/monitors/[id]/run`, `POST /api/jobs/[id]/retry`, `POST /api/triage`, `POST /api/leads`).
   - Validation: optional string, `1..128` ASCII printable characters (`^[A-Za-z0-9._:-]{1,128}$`); invalid format returns `400`.
   - Request fingerprint: `SHA-256` of canonicalized JSON payload (sorted keys) + tenant ID + route scope.
   - Replay behavior:
     - Exact `(tenant_id, scope, key)` hit + matching `request_hash` → returns original HTTP status + original JSON body + header `X-Idempotency-Replayed: true`, spending **0 extra credits**.
     - Exact `(tenant_id, scope, key)` hit + mismatched `request_hash` → returns `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`).
     - Concurrent duplicate collision on PK insert → caught cleanly and mapped to `409 Conflict` (`IDEMPOTENCY_IN_PROGRESS`) so two concurrent requests with the same key can never double-charge.
   - TTL: 24 hours (`expires_at = now + 24h`).

### 4.5 Guardrail 5: Rate Limiting, SSRF Defense, Backoff & Dead-Letter Refund

#### Sliding-Window Rate Limiter
- Buckets per tenant:
  - `monitor_run`: default `tenant_settings.rate_limit_per_minute` (e.g., 20/min)
  - `ai_triage`: default `30/min`
  - `api_write`: default `60/min`
- Algorithm: Sliding 60-second window using `clock.now()`.
  - `memory` mode: per-tenant `number[]` timestamps pruned inside the mutex.
  - `postgres` mode: `DELETE FROM rate_limit_hits WHERE created_at < now - 60s` (or periodic prune) + `SELECT COUNT(*), MIN(created_at) FROM rate_limit_hits WHERE tenant_id = $t AND bucket = $b AND created_at >= now - 60s`.
- On limit breach: reject with `429 Too Many Requests`, `Retry-After` (ceiling seconds until oldest hit expires), `X-RateLimit-Limit`, `X-RateLimit-Remaining: 0`.

#### SSRF URL Safety Validator (`src/core/shared/ssrf.ts`)
Applied to all user-supplied monitor `target_url` values AND optional BYOK custom `baseUrl` values:

1. **Syntactic & Scheme Validation**:
   - Parse with `new URL(rawUrl)`. Reject malformed URLs or lengths `> 2048`.
   - Allow strictly `https:` by default (allow `http:` only if `allowHttp: true` is explicitly passed in non-sensitive feed tests; reject `file:`, `ftp:`, `gopher:`, `data:`, `javascript:`, `ws:`, `wss:`).
   - Reject embedded credentials (`url.username !== '' || url.password !== ''`).
   - Restrict ports to `''`, `'443'` (and `'80'` only if `http:` allowed).
2. **Hostname Blocklist**:
   - Normalize hostname (lowercase, strip trailing `.`, strip IPv6 brackets).
   - Reject `localhost`, `*.localhost`, `*.local`, `*.internal`, `*.home.arpa`, `metadata.google.internal`, `metadata`, `instance-data`.
3. **IP Literal & Resolved IP CIDR Blocklist** (applied both to literal hostnames and to **every** A/AAAA address returned by `dns.lookup(hostname, { all: true })`):
   - **IPv4 blocked ranges**:
     - `0.0.0.0/8` (this network / unspecified)
     - `10.0.0.0/8` (RFC 1918 private)
     - `100.64.0.0/10` (RFC 6598 CGNAT)
     - `127.0.0.0/8` (loopback)
     - `169.254.0.0/16` (link-local & cloud IMDS `169.254.169.254`)
     - `172.16.0.0/12` (RFC 1918 private)
     - `192.0.0.0/24` (IETF protocol assignments)
     - `192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24` (TEST-NET)
     - `192.168.0.0/16` (RFC 1918 private)
     - `198.18.0.0/15` (benchmarking)
     - `224.0.0.0/4` (multicast)
     - `240.0.0.0/4` (reserved & broadcast `255.255.255.255`)
   - **IPv6 blocked ranges**:
     - `::/128` (unspecified), `::1/128` (loopback)
     - `::ffff:0:0/96` (IPv4-mapped IPv6 — extract embedded IPv4 and run full IPv4 blocklist!)
     - `64:ff9b::/96` (NAT64 well-known prefix — extract embedded IPv4 and check!)
     - `fc00::/7` (ULA private), `fe80::/10` (link-local), `ff00::/8` (multicast), `2001:db8::/32` (documentation)
   - Note: `new URL('http://2130706433/')` or `http://0x7f000001/` is automatically canonicalized by WHATWG `URL` in Node.js to `127.0.0.1`, which is then caught by the IPv4 checker. Explicitly assert this in unit tests!
4. **Redirect & DNS Rebinding Defense (`safeFetch`)**:
   - Execute `safeFetch(url, options)` with `redirect: 'manual'`, follow at most `3` `3xx` redirects, re-running full SSRF + DNS validation on every `Location` header target.
   - Enforce `AbortController` timeout (default `8_000ms` for feeds, `20_000ms` for BYOK LLM) and hard response byte cap (e.g. `1 MiB` for feeds) via streaming reader so oversized responses cannot OOM the worker.
   - **DNS Rebinding Note**: For production self-hosted deployments, document and support a custom DNS lookup hook (checking resolved IP immediately inside the connection setup) to close the TOCTOU window between pre-flight `dns.lookup` and socket `connect`.

#### Bounded Exponential Backoff & Dead-Letter Transition
- Formula (`src/core/queue/backoff.ts`):
  ```ts
  // attempt is 1-based (1 = first failure, 2 = second failure, ...)
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(exponential * jitterRatio * randomFn()); // jitterRatio = 0.2
  return Math.min(maxDelayMs, exponential + jitter);
  ```
- Defaults: `baseDelayMs = 5_000`, `maxDelayMs = 300_000` (5 min), `maxAttempts = 3`, `jitterRatio = 0.2` (injectable `randomFn` for deterministic unit tests).
- Retryability classification:
  - `retryable: true`: transient network timeout, HTTP `429`/`502`/`503`/`504`, simulated transient worker fault (`payload.simulateFailure === 'transient'`).
  - `retryable: false`: SSRF violation, monitor missing, invalid connector config, HTTP `400`/`401`/`403`/`404`, simulated permanent fault (`payload.simulateFailure === 'permanent'`).
- On terminal failure (`failed` or `dead_letter`), credit refund runs inside the **same DB transaction** as the status update.

---

## 5. Connectors, Streaming AI & CRM State Machine

### 5.1 Pluggable `SignalConnector` Contract

```ts
export type SignalSource =
  | 'reddit'
  | 'github_issues'
  | 'hacker_news'
  | 'product_hunt'
  | 'web_community'
  | 'http_feed';

export interface RawSignalInput {
  externalId: string;
  source: SignalSource;
  url: string;
  author: string;
  community: string;
  title: string;
  body: string;
  matchedKeywords: string[];
  competitorMentions: string[];
  engagementScore: number;
  publishedAt: Date;
}

export interface ConnectorContext {
  tenantId: string;
  monitor: MonitorRecord;
  now: Date;
  runIndex: number; // enables deterministic fresh-batch + dedup demonstration
  signal?: AbortSignal;
}

export interface SignalConnector {
  readonly source: SignalSource;
  readonly displayName: string;
  readonly creditCost: number;
  validateMonitorConfig(input: { keywords: string[]; targetUrl?: string | null }): Promise<void>;
  fetchSignals(ctx: ConnectorContext): Promise<RawSignalInput[]>;
}
```

#### Five Deterministic B2B Demo Connectors + Safe Public Feed Skeleton
- **Two Synthetic Workspaces**:
  1. **`CloudPulse DevTools`**: Cloud observability, distributed tracing, and alert routing SaaS. Synthetic competitors tracked: `TraceGrid`, `AlertStack`, `LogVault`.
  2. **`MetricForge Analytics`**: Warehouse-native product analytics & funnel attribution SaaS. Synthetic competitors tracked: `ChartVortex`, `HeapPulse`, `FunnelIQ`.
- **Five Deterministic Connectors (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`)**:
  - Curated realistic English B2B buyer-intent fixtures (pricing frustration, slow query complaints, migration requests, SOC2/self-hosting questions, feature gaps).
  - Keyword matching filters/scores fixtures against the monitor's configured `keywords` and `competitors`, generating deterministic `externalId` values (`${source}:${tenantSlug}:${fixtureKey}`).
  - First run of a newly created monitor yields 2–4 realistic signals; re-running the identical monitor demonstrates idempotent deduplication (`insertedCount: 0, deduplicatedCount: N`) while creating a monitor with new keywords surfaces fresh matching signals.
- **Public HTTP/RSS Feed Connector Skeleton (`http_feed`)**:
  - Validates `targetUrl` via `validateExternalUrl` (SSRF guard) both on monitor save and on job execution.
  - Fetches via `safeFetch` (timeout + redirect re-check + 1 MiB cap) and parses standard RSS 2.0 / Atom `<item>`/`<entry>` or JSON Feed items using lightweight regex/safe XML parsing without external entity expansion (zero XXE risk).
  - Disabled by default in Zero-DB demo mode unless `allow_http_feed` is toggled or explicitly tested with a mocked `FetchFn`.

---

### 5.2 Streaming SSE AI Triage Engine (Zero-Key + BYOK)

#### Strict Zod Output Contract (`src/core/ai/schema.ts`)

```ts
export const TriageResultSchema = z.object({
  intentScore: z.number().int().min(0).max(100),
  buyingStage: z.enum(['awareness', 'consideration', 'evaluation', 'decision']),
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  painPoints: z.array(z.string().min(4).max(240)).min(1).max(5),
  recommendedAngle: z.string().min(10).max(500),
  humanReviewDraftReply: z.string().min(20).max(1500),
});
```

Additional AI Eval Invariants enforced by `TriageResultSchema` + deterministic post-checks:
- **Intent-to-Priority Consistency**:
  - `intentScore >= 85` → `priority` in `['high', 'urgent']`
  - `intentScore >= 65` → `priority` in `['medium', 'high', 'urgent']`
  - `intentScore < 40` → `priority` in `['low', 'medium']`
- **Zero Placeholder Leaks**: Reject/flag drafts containing unsubstituted template tokens (`TODO`, `TBD`, `[Insert`, `{{`, `}}`, `<company>`, `Lorem ipsum`).

#### SSE Wire Protocol (`text/event-stream; charset=utf-8`)

```text
event: meta
data: {"requestId":"req_...","signalId":"sig_...","mode":"zero_key","model":"signalflow-deterministic-v1","creditCost":2}

event: delta
data: {"field":"recommendedAngle","chunk":"Lead with zero-config OpenTelemetry..."}

event: delta
data: {"field":"humanReviewDraftReply","chunk":"Hi — saw your note about TraceGrid..."}

event: result
data: {"triageId":"tri_...","result":{...TriageResult...},"creditsRemaining":248}

event: done
data: {"status":"ok"}
```

On error (timeout, BYOK 401/429/500, schema validation failure):
```text
event: error
data: {"code":"AI_PROVIDER_ERROR","message":"Upstream model request failed (HTTP 401). Reserved credits were refunded.","refundedCredits":2}
```

#### Dual Execution Modes & BYOK Security Boundary
1. **Zero-Key Deterministic Mode (Default)**:
   - Scores signal deterministically from buying-intent cues (migration/pricing/switching terms, competitor mentions, engagement score, matched monitor keywords, workspace product profile).
   - Streams realistic word/clause chunks over SSE so users experience genuine real-time streaming UX with zero external API keys and 100% deterministic reliability in CI/Playwright.
2. **BYOK OpenAI-Compatible Mode**:
   - Client holds `{ apiKey, baseUrl, model }` exclusively in React component/context memory (`useState`). **Never** written to `localStorage`, `sessionStorage`, `document.cookie`, `IndexedDB`, or URL query strings. Reloading the browser tab wipes the key cleanly.
   - Sent only on `POST /api/triage/stream` via request headers:
     - `X-SignalFlow-BYOK-Key`: Bearer key
     - `X-SignalFlow-BYOK-Base-Url`: Optional custom base URL (defaults to `https://api.openai.com/v1`; any custom URL MUST pass the SSRF validator!)
     - `X-SignalFlow-BYOK-Model`: Optional model slug (defaults to `gpt-4o-mini`)
   - Server reads the header into a local request-scoped variable only, passes it to `fetch(endpoint, { headers: { Authorization: ... }, signal: abortController.signal })`, parses upstream SSE `data: [DONE]` chunks, extracts the structured JSON object, and validates it with `TriageResultSchema.parse()`.
   - **Zero-Leakage Guarantee (`src/core/ai/sanitizer.ts`)**: Before any error is logged or returned in HTTP/SSE responses, `sanitizeText(msg, [byokKey])` replaces any occurrence of the raw key, any `sk-[A-Za-z0-9_-]+` / `Bearer\s+\S+` pattern, and strips provider request headers. Never persist `byokKey` in `credit_ledger.metadata`, `crm_audit_logs`, or `ai_triages`.
3. **Credit Reservation Around Streaming**:
   - Reserve `ai_triage` credits (`2` credits) synchronously *before* opening the SSE stream (so cap/balance/rate-limit errors return proper HTTP `402`/`422`/`429` JSON immediately before SSE headers are flushed!).
   - Commit reservation atomically when `TriageResult` is persisted to `ai_triages`.
   - Refund reservation automatically inside a `finally` block if the upstream BYOK call fails, times out, violates Zod schema, or the client disconnects before completion!

---

### 5.3 CRM Pipeline State Machine, Human-in-the-Loop Audit & Safe Export

#### Pipeline Stages & Allowed Transitions (`src/core/crm/state-machine.ts`)

| From Stage | Allowed To Stages | Notes |
| --- | --- | --- |
| `New` | `Qualified`, `Archived` | Initial stage when promoted from Triage |
| `Qualified` | `New`, `Contacted`, `Archived` | Ready for human outreach review |
| `Contacted` | `Qualified`, `Booked`, `Archived` | Human confirmed outreach/reply sent manually |
| `Booked` | `Contacted`, `Archived` | Meeting/demo booked; contributes to Pipeline Value KPI |
| `Archived` | `New`, `Qualified` | Re-openable for reactivation |

- Transitioning to the same stage (`from === to`) is rejected as a no-op (`400`) or ignored cleanly; invalid stage names fail Zod validation (`400`).
- Every transition, note edit, and human reply approval writes an immutable `crm_audit_logs` record (`tenant_id`, `actor_role`, `entity_type`, `entity_id`, `action`, `from_state`, `to_state`, `metadata`, `created_at`).

#### Explicit Human-in-the-Loop Reply Confirmation
- SignalFlow AI **never** posts to Reddit, GitHub, Hacker News, Product Hunt, or any third-party site automatically.
- In `/triage` and `/pipeline`:
  1. User reviews and optionally edits `humanReviewDraftReply`.
  2. User explicitly clicks **Approve Draft** (`POST /api/triage/[id]/approve` — `Owner` or `Analyst` only, `Viewer` gets `403`), which persists `edited_draft_reply`, `human_approved_at`, `human_approved_by_role`, and logs `reply_approved` in `crm_audit_logs`.
  3. User clicks **Copy Approved Reply** (`POST /api/triage/[id]/confirm-copy`), recording `reply_copied_at` and logging `reply_copied_for_manual_send` in `crm_audit_logs` for manual human posting.

#### RFC-4180 Formula-Injection-Safe CSV & JSON Export (`src/core/crm/export.ts`)

Spreadsheet applications (Excel, Google Sheets, LibreOffice Calc) execute formulas when a cell begins with `=`, `+`, `-`, `@`, `\t`, or `\r` (including when preceded by leading whitespace or control characters).

**Exact Neutralization Algorithm (`escapeCsvCell`)**:
1. Coerce `null` / `undefined` to `""`; convert primitives via `String(value)`.
2. Normalize line endings inside cell content (`\r\n` and standalone `\r` normalized to `\n` so raw carriage returns cannot break row structure or smuggle formulas).
3. Detect formula trigger: `const FORMULA_TRIGGER = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;`
   - If matched, prepend a single ASCII apostrophe `'` to the cell value (`'${str}`), neutralizing execution across Excel, Google Sheets, and Calc.
   - Edge case: legitimate negative numbers or leading hyphens like `-100` or `- follow up` are prefixed as `'-100` / `'- follow up` for safety in text/lead exports (numeric KPI columns like `estimated_value_usd` and `intent_score` are guaranteed non-negative integers `>= 0` by schema, so they never trigger false positives!).
4. RFC-4180 quoting: double every embedded `"` (`str.replace(/"/g, '""')`), and wrap the cell in double quotes (`"${escaped}"`) whenever it contains `,`, `"`, `\n`, `\r`, or starts with `'` (or unconditionally quote all string cells for uniform RFC-4180 safety).
5. Join columns with `,` and rows with `\r\n` per RFC-4180.
6. HTTP response headers:
   - CSV: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="signalflow-leads-<tenantSlug>.csv"`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
   - JSON: `Content-Type: application/json; charset=utf-8`, `Content-Disposition: attachment; filename="signalflow-leads-<tenantSlug>.json"`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.

---

## 6. RBAC Permission Matrix (`src/core/tenant/rbac.ts`)

Every mutating API route MUST enforce RBAC on the server (never UI-only hiding), returning `403 Forbidden` with structured `{ error: { code: 'FORBIDDEN', requiredRole, currentRole } }` on denial.

| Action / Resource | `Owner` | `Analyst` | `Viewer` |
| --- | :---: | :---: | :---: |
| Read overview, monitors, jobs, competitors, signals, triages, leads, ledger | Allow | Allow | Allow |
| Export CRM leads (CSV / JSON) | Allow | Allow | Allow |
| Create / edit / pause monitors | Allow | Allow | **403** |
| Enqueue monitor run / retry / cancel job | Allow | Allow | **403** |
| Run AI triage stream (Zero-Key or BYOK) | Allow | Allow | **403** |
| Edit / approve / confirm-copy draft reply | Allow | Allow | **403** |
| Promote triage to CRM lead / transition lead stage / edit notes | Allow | Allow | **403** |
| Update per-run & monthly credit caps (`tenant_settings`) | Allow | **403** | **403** |
| Grant manual credit adjustment (demo/admin) | Allow | **403** | **403** |
| Reset Demo workspace | Allow | Allow (demo convenience) or Owner-only? *See §7.2* | **403** |

---

## 7. High-Risk Triggers, Edge-Case Inventory & Open Decisions

### 7.1 High-Risk Edge Cases (Must Be Locked in Step 2 & Tested in Step 3)

| ID | Risk Area | Failure Scenario | Required Architectural Defense |
| --- | --- | --- | --- |
| **HR-01** | Concurrency / Credits | 20 concurrent monitor runs or AI triages race against remaining balance or monthly cap | Single locked `credit_accounts` row (`FOR UPDATE` in PG / `AsyncMutex` in Memory); count `monthly_spent` at **reserve** time, not commit time; assert `CHECK (available_balance >= 0)` |
| **HR-02** | Double Refund Race | Worker lease expires while slow worker finishes/fails; both sweeper and worker try to refund the same reservation | Fencing predicate (`WHERE id = $id AND status = 'running' AND worker_id = $workerId AND attempts = $claimedAttempt`) + reservation CAS (`WHERE id = $resId AND status = 'reserved'`) |
| **HR-03** | Stale Worker Overwrite | Worker A stalls past `lease_expires_at`, Worker B reclaims and completes job, Worker A wakes up and calls `completeJob` or `failJob` | Strict fencing on `worker_id` + `attempts`; Worker A receives `0` rows affected (`STALE_LEASE_CONFLICT`) and aborts without touching signals or credits |
| **HR-04** | Final-Attempt Crash Loop | Worker crashes on `attempts == max_attempts`; naive claim re-claims expired lease and executes attempt `max_attempts + 1` | `reclaimExpiredLeases` explicitly transitions expired leases with `attempts >= max_attempts` directly to `dead_letter` + atomic refund; `claimNextJob` enforces `attempts < max_attempts`; DB enforces `CHECK (attempts <= max_attempts)` |
| **HR-05** | Free Retry After Refund | Operator clicks Retry on a `dead_letter` / `failed` job whose credits were already refunded | Retry NEVER mutates a terminal row back to `queued` without billing; it creates a new reservation + new `queued` job via the standard guardrail pipeline |
| **HR-06** | Partial Tx Rollback Leak | Credit reserve succeeds, then job insert or idempotency write throws | Entire reserve + ledger + job + idempotency sequence executes in one atomic DB transaction (`ROLLBACK` in PG; `structuredClone` snapshot restore in Memory) |
| **HR-07** | SSE Stream Disconnect / Mid-Stream Error | Client closes tab mid-SSE or BYOK upstream returns invalid JSON after credits were reserved | Reserve before stream; track `settled` flag; `try/catch/finally` guarantees automatic refund if stream exits without a valid persisted `TriageResult` |
| **HR-08** | BYOK Secret Leakage | Upstream OpenAI error message or Axios/Fetch stack trace echoes `Authorization` header or API key into server logs or SSE `error` event | `sanitizeText` strips exact key + `sk-*`/`Bearer *` patterns in logger, error serializer, and SSE error frame; BYOK key never stored in DB, cookies, or `localStorage` |
| **HR-09** | SSRF Bypass Vectors | Decimal IP (`http://2130706433`), IPv4-mapped IPv6 (`http://[::ffff:169.254.169.254]`), `302` redirect from public URL to `127.0.0.1`, DNS rebinding | WHATWG `URL` canonicalization + full IPv4/IPv6/mapped-IPv4 CIDR blocklist + `dns.lookup({ all: true })` + `redirect: 'manual'` re-validation (max 3 hops) + response size & timeout caps |
| **HR-10** | Cross-Tenant Data Leak | User switches workspace or passes another tenant's `monitorId` / `jobId` / `signalId` / `leadId` in API URL | Every repository query filters `AND tenant_id = $activeTenantId` (never lookup by `id` alone!); API contract tests explicitly attempt cross-tenant ID access and assert `404` |
| **HR-11** | CSV Formula Injection Variants | Lead title/note starts with ` =CMD(...)`, `\t+SUM(...)`, `\r@IMPORTXML`, or multiline `-1+1` | Strip/check leading whitespace & control chars via `/^[\s\u0000-\u001F]*[=+\-@\t\r]/`, normalize CR/LF, prefix `'`, apply strict RFC-4180 quoting |
| **HR-12** | Memory Demo Unbounded Growth / State Bleed | Multiple Playwright tests or public visitors share one Node process in `STORAGE_DRIVER=memory` mode | Strict per-session `MemoryWorld` keyed by `sf_demo_session` cookie (or `X-SignalFlow-Session` header) with LRU eviction (`maxSessions = 200`, 30m idle TTL); no global shared mutable arrays |
| **HR-13** | Memory Demo Queue Execution Without Standalone Worker | In Vercel / Zero-DB Live Demo mode (`STORAGE_DRIVER=memory`), there is no separate `npm run worker` container | Provide a clean **in-process session drain helper** (`drainQueuedJobs(session, { maxJobs })`) callable automatically (async micro-tick / `after()`) or via a deterministic **Process Queue Now** button on `/monitors` so demo jobs smoothly transition `queued -> running -> completed` while keeping `src/worker/` identical for `postgres` mode |
| **HR-14** | Node `v26.12.1` + Toolchain Compatibility | Local host runs Node `26.12.1` and macOS `bash 3.2` / BSD `grep` | Verify `@electric-sql/pglite`, `drizzle-orm`, `next@15`, `vitest`, and `playwright` on Node `26.12.1` in Slice 1; write `scripts/delivery-audit.sh` in strictly POSIX-compatible bash 3.2 without GNU `grep -P` |

### 7.2 Minor Open Engineering Trade-Offs (For Step 2 Contract Lock)

All major architectural choices are already locked by `AGENTS.md` and `INITIAL_BRIEF.md`. Only two minor UX/contract nuances should be explicitly confirmed in Step 2:

1. **RBAC on `Reset Demo`**: Should `POST /api/workspace/reset` be permitted for `Owner` only, or allowed for any role in `STORAGE_DRIVER=memory` Live Demo mode so an evaluator who switched to `Viewer` to test RBAC `403`s can still click `Reset Demo` without first switching back to `Owner`?
   - **Recommended Resolution**: Permit `Reset Demo` in `STORAGE_DRIVER=memory` mode regardless of active simulated role (returning `404`/`403` in `STORAGE_DRIVER=postgres` production mode), because switching to `Viewer` and resetting the sandbox is a core demo evaluation flow, while keeping all workspace configuration mutations (`PATCH /api/workspace/settings`) strictly `Owner`-only (`403` for `Analyst`/`Viewer`).
2. **Memory-Mode Job Processing Cadence**: When a user enqueues a monitor run in `STORAGE_DRIVER=memory` mode, should the job remain `queued` briefly (e.g., 400–800ms) before an in-process worker loop claims and completes it—making `queued -> running -> completed` visibly observable in `/monitors`—while still allowing instant deterministic execution in unit/E2E tests via an explicit drain/trigger option?
   - **Recommended Resolution**: Yes — run a lightweight session-scoped in-process worker tick with a short configurable delay (`DEMO_WORKER_AUTO_PROCESS=true`, `DEMO_JOB_DELAY_MS=400`, set to `0` or manual `POST /api/jobs/process` in deterministic tests) so evaluators observe real state progression without flakiness in Playwright tests.
