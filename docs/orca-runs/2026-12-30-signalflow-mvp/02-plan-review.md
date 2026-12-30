# Step 2B-Triage — Independent Plan Review Arbitration & Deduplication Report

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 2B-Triage — Independent Plan Review Arbitrator
- **Target Plan**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
- **Inputs Audited**:
  - `AGENTS.md`
  - `INITIAL_BRIEF.md`
  - `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`
  - `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`
  - `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
  - `docs/orca-runs/2026-12-30-signalflow-mvp/02-plan-review-arch-impl.md` (`ARCH-01`..`ARCH-10`)
  - `docs/orca-runs/2026-12-30-signalflow-mvp/02-plan-review-sec-edge.md` (`SEC-01`..`SEC-11`)
  - `.gitignore`
- **Date**: `2026-12-30`

---

## 1. Executive Summary & Triage Counts

All 21 findings from both independent Step 2B reviewers (`ARCH-01`..`ARCH-10` and `SEC-01`..`SEC-11`) were verified directly against `02-dev-plan.md`, `AGENTS.md`, `INITIAL_BRIEF.md`, `00-baseline.md`, `01-context-and-spec.md`, and `.gitignore`.

| Classification | Count | Canonical / Source IDs |
| --- | ---: | --- |
| `CONFIRMED [BLOCKER]` | **7** | `T-01` (`ARCH-01`), `T-02` (`ARCH-02`), `T-03` (`ARCH-03`), `T-04` (`SEC-01`), `T-05` (`SEC-02`), `T-06` (`SEC-03`), `T-07` (`SEC-04`) |
| `CONFIRMED [MAJOR]` | **11** | `T-08` (`SEC-05` + `ARCH-09`), `T-09` (`ARCH-04`), `T-10` (`ARCH-05`), `T-11` (`ARCH-06`), `T-12` (`ARCH-07`), `T-13` (`ARCH-08`), `T-14` (`SEC-06`), `T-15` (`SEC-07`), `T-16` (`SEC-08`), `T-17` (`SEC-09`), `T-18` (`SEC-10`) |
| `CONFIRMED [MINOR]` | **2** | `T-19` (`ARCH-10`), `T-20` (`SEC-11`) |
| `DUPLICATE` | **1** | `ARCH-09` -> absorbed into `T-08` (plus 3 cross-cutting sub-point overlaps explicitly deduplicated below) |
| `FALSE_POSITIVE` | **0** | None wholly refuted (4 reviewer over-engineering/inaccuracy details calibrated in Section 4) |
| `NEEDS_HUMAN_CHECK` | **0** | Zero blocking scope questions (1 non-blocking Gate 1 transparency note recorded in `T-08`) |
| **Total Input Findings Adjudicated** | **21** | `10` (`arch-impl`) + `11` (`sec-edge`) = `21` -> `20` canonical revision items (`T-01`..`T-20`) |

### Key Cross-Finding Deduplications Applied
1. **`delivery-audit.sh` rules & false-fail scoping**: `ARCH-09` is classified as `DUPLICATE` and fully merged into `T-08` (`SEC-05`) so Step 2C writes one unified, false-positive-safe, untracked-aware `scripts/delivery-audit.sh` specification.
2. **`allow_http_feed` column & enforcement**: Consolidated exclusively into `T-16` (`SEC-08`) and removed from `T-12` (`ARCH-07`).
3. **Missing PostgreSQL startup seed on `docker compose up`**: Consolidated exclusively into `T-02` (`ARCH-02`) and removed from `T-18` (`SEC-10`).
4. **`POST /api/jobs/process` behavior in `STORAGE_DRIVER=postgres` mode**: Consolidated exclusively into `T-06` (`SEC-03`) and removed from `T-10` (`ARCH-05`).
5. **Relative `../` framework decoupling imports & `@electric-sql/pglite` ban in `src/`**: Enforced cleanly at two complementary gates — ESLint (`T-13`) and `scripts/delivery-audit.sh` (`T-08`).

---

## 2. Complete Finding-by-Finding Adjudication Ledger

| Source ID | Reviewer Severity | Final Status | Canonical ID | Adjudication Basis |
| --- | --- | --- | :---: | --- |
| `ARCH-01` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-01` | Verified: Step 4.2 lists `tests/integration/pg-concurrency.test.ts` before Step 4.3 `CreditService`/`QueueEngine` exist; `StorageAdapter` boundary unspecified. |
| `ARCH-02` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-02` | Verified: Next.js `output: 'standalone'` omits `tsx`/`src/worker`/`drizzle`; `docker-compose.yml` lacks migrate+seed bootstrap on fresh Postgres volume. |
| `ARCH-03` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-03` | Verified: `PgDatabase<PgQueryResultHKT, typeof schema>` fails strict TS invariance; `migrate.ts` not locked to `node-postgres/migrator`; `@electric-sql/pglite` unpinned with no Node 26 fallback. |
| `ARCH-04` | MAJOR | `CONFIRMED [MAJOR]` | `T-09` | Verified: Section 2.2 lacks `src/core/` services for Monitor CRUD, Overview KPIs, Competitor Radar, and enriched Signal queries. |
| `ARCH-05` | MAJOR | `CONFIRMED [MAJOR]` | `T-10` | Verified: `STORAGE_DRIVER=postgres` session context undefined; calling `next/headers` breaks Vitest direct Route Handler tests. (`POST /api/jobs/process` Postgres rule deduplicated into `T-06`.) |
| `ARCH-06` | MAJOR | `CONFIRMED [MAJOR]` | `T-11` | Verified: Step 4.2 needs enums/pricing created in Steps 4.3–4.5 (forward-ref/cycle risk); duplicate secret scrubbing in Step 4.1 `logger.ts` and Step 4.5 `ai/sanitizer.ts`. |
| `ARCH-07` | MAJOR | `CONFIRMED [MAJOR]` | `T-12` | Verified: missing `ON DELETE SET NULL` on 3 `reservation_id` FKs (`23503` cascade failure), missing enum `CHECK`s, missing `--name initial`, static seed `monthly_period` risk. (`allow_http_feed` deduplicated into `T-16`.) |
| `ARCH-08` | MAJOR | `CONFIRMED [MAJOR]` | `T-13` | Verified: missing `@eslint/eslintrc` for ESLint 9 + `eslint-config-next@15.5.31`, missing ESLint ignores & relative import bans, missing Vitest `@/` alias/excludes, Next.js 15 `/triage` `useSearchParams` build trap. |
| `ARCH-09` | MAJOR | `DUPLICATE` | `T-08` | Verified: `AGENTS.md` literally contains ellipsis path examples, `127.0.0.1:7890`, and `kill-switch`, and `tests/` contains synthetic keys/URLs. Fully merged into `T-08`. |
| `ARCH-10` | MINOR | `CONFIRMED [MINOR]` | `T-19` | Verified: Playwright Layer 3 BYOK refund collides with pre-flight SSRF & undefined `ENOTFOUND` mapping; Slice 5 `portfolio-media/` filenames, local showcase copy draft, `media:capture` verification, and CI `playwright install --with-deps chromium` omitted. |
| `SEC-01` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-04` | Verified: `dns.lookup` followed by global `fetch` allows DNS-rebinding TOCTOU; ports unrestricted; missing IPv6/CGNAT/single-label host blocks; BYOK query smuggling & unbounded response/decompression bomb. Calibrated to built-in `node:https` pinned `lookup`. |
| `SEC-02` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-05` | Verified: `ai_triage` reservations lack `expires_at`/sweeper and `ReadableStream.cancel()` hook; concurrent same-signal triage double-bills and races on `ai_triages`. |
| `SEC-03` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-06` | Verified: `POST /api/jobs/process` lacks `tenantId` scoping, `maxJobs` cap, and `postgres` mode gate; `cancel`/`retry` fallback lookup leaks cross-tenant `409` vs `404` oracle. |
| `SEC-04` | BLOCKER | `CONFIRMED [BLOCKER]` | `T-07` | Verified: concurrent `Idempotency-Key` `READ COMMITTED` race & expired key PK collision; `retryJob` lacks `retried_by_job_id` + `FOR UPDATE` double-click billing guard. Calibrated to atomic single-tx idempotency claim after pre-tx stateless/SSRF checks. |
| `SEC-05` | BLOCKER | `CONFIRMED [MAJOR]` | `T-08` | Verified & calibrated to `[MAJOR]` (absorbs `ARCH-09`): `.gitignore` misses `.env.*`/`*.pem`/`*.key`; `delivery-audit.sh` misses untracked files, `sk-proj-`/`sk-ant-`, relative imports, `pglite` in `src/`, CJK/marketplace vocab, and false-fail scoping; `INITIAL_BRIEF.md` line 65 contains third-party marketplace vocabulary. |
| `SEC-06` | MAJOR | `CONFIRMED [MAJOR]` | `T-14` | Verified: `Reset Demo` in `memory` mode races against `.unref()` drain timers, async connector fetches, and open SSE streams; constant `workerId` weakens fencing. |
| `SEC-07` | MAJOR | `CONFIRMED [MAJOR]` | `T-15` | Verified: cross-month refund underflow/cap bypass & stale read `monthly_spent`; multi-tenant batch `reclaimExpiredLeases` `40P01` deadlock; unbounded worker heartbeat renewal. |
| `SEC-08` | MAJOR | `CONFIRMED [MAJOR]` | `T-16` | Verified (absorbs `ARCH-07` `allow_http_feed` sub-point): `allow_http_feed` unwired/untoggleable; `http_feed` missing required `targetUrl`; ingested `signals.url` lacks `https:`/`http:` Stored XSS guard & item cap. |
| `SEC-09` | MAJOR | `CONFIRMED [MAJOR]` | `T-17` | Verified: `sanitizeText` regex metacharacter hazard & missing `gsk_`/`Error.cause` scrubbing; unvalidated `x-byok-model` secret persistence risk & missing `autoComplete="off"`. |
| `SEC-10` | MAJOR | `CONFIRMED [MAJOR]` | `T-18` | Verified (Postgres startup seed deduplicated into `T-02`; `Origin` CSRF & `Secure` cookie flags calibrated): rate-limiter `READ COMMITTED` TOCTOU & rollback bypass + `Viewer` quota DoS; `x-demo-session-id` cookie fixation; `/api/health` world allocation & raw `503`; body/int4 caps, merged cap validation, `POST /api/leads` field stripping, `Cache-Control: private, no-store`, Postgres `Reset Demo` Owner gate. |
| `SEC-11` | MINOR | `CONFIRMED [MINOR]` | `T-20` | Verified (noting Section 2.6 already specifies `"..."` quoting): expanded CSV formula prefixes (`|`, C1 controls, fullwidth) & dual `csv`/`json` export headers; `promoteSignal` `ON CONFLICT` concurrency race; `approved_reply_snapshot` sync on approve/re-triage; `/triage` checkbox auto-reset on edit. |

---

## 3. Canonical Revision Specifications for Step 2C (`02-dev-plan.md`)

Apply all 20 canonical items (`T-01`..`T-20`) cleanly in one pass. All items have been cross-checked for zero inter-item contradictions and preserve 100% file disjointness between Step 4.4 and Step 4.5.

### Blockers (`T-01` — `T-07`)

#### `T-01` `[BLOCKER]` — Move `pg-concurrency.test.ts` to Step 4.3 & Lock `StorageAdapter` Interface Boundary (`ARCH-01`)
- **Affected Sections in `02-dev-plan.md`**: Section 3 (Step 4.2, Step 4.3).
- **Exact Revision Specification**:
  1. Remove `tests/integration/pg-concurrency.test.ts` from Step 4.2 and assign it to Step 4.3 so it compiles cleanly and directly tests the real `CreditService` (20-way parallel reserve/cap serialization) and `QueueEngine` (multi-connection `FOR UPDATE SKIP LOCKED` non-blocking claim skipping and stale-lease recovery) against `PostgresStorageAdapter` (`pg.Pool`, auto-skipped locally when `DATABASE_URL` is unset, mandatory in CI `postgres:16-alpine`).
  2. Explicitly specify the `StorageAdapter` / `TransactionalUnitOfWork` method contract in Step 4.2:
     - Transaction control: `runInTransaction<T>(fn: (tx: TransactionalUnitOfWork) => Promise<T>): Promise<T>`.
     - Row locking & atomic primitives: `lockCreditAccount(tenantId)`, `lockTenantSettings(tenantId)`, `lockJobRow(tenantId, jobId)`, `claimNextQueuedJobRow({ workerId, now, leaseExpiresAt, tenantId? })`, `findAndLockNextExpiredJob({ now, tenantId? })`, `tryClaimIdempotencyKey(...)` / `finalizeIdempotencyKey(...)`, `recordRateLimitHitAndCount(tenantId, bucket, now, windowMs, limit)`, `sweepExpiredReservations({ now, tenantId? })`.
     - Tenant-scoped repositories (mandatory leading `tenantId` argument on every tenant-scoped method): tenants, tenant settings, credit accounts/reservations/ledger, monitors, jobs, signals (with `ON CONFLICT (tenant_id, source, external_id) DO NOTHING`), AI triages (with `ON CONFLICT (tenant_id, signal_id) DO UPDATE`), CRM leads (with `ON CONFLICT (tenant_id, signal_id) WHERE signal_id IS NOT NULL DO NOTHING`), and CRM audit logs.

#### `T-02` `[BLOCKER]` — Multi-Stage `Dockerfile` (`web` + `worker`) & One-Shot Postgres Migrate + Idempotent Seed Bootstrap (`ARCH-02`; absorbs Postgres seed sub-point of `SEC-10`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.1, Section 3 (Step 4.1, Step 4.2).
- **Exact Revision Specification**:
  1. Add `"db:seed": "tsx src/core/storage/postgres/seed.ts"` to Section 2.1 `package.json` scripts (Step 4.1).
  2. Add `src/core/storage/postgres/seed.ts` to Step 4.2 implementing an idempotent `seedPostgresIfEmpty(db, clock)` routine (`ON CONFLICT DO NOTHING` / early return if `tenants` already populated) that seeds `tenant_cloudpulse` and `tenant_metricforge` from `seed-data.ts` with reconciled credit ledgers (also reusable by tests and Postgres-mode reset when `ALLOW_DEMO_RESET=true`).
  3. Specify a clean multi-stage `Dockerfile` (Step 4.1) on `node:22-alpine` with explicit build targets:
     - `deps`: installs `npm ci`.
     - `builder`: builds Next.js standalone (`npm run build`).
     - `web`: minimal standalone stage copying `.next/standalone`, `.next/static` (and `public/` if present), exposing `PORT=3101`, `HOSTNAME=0.0.0.0`, `CMD ["node", "server.js"]`.
     - `worker`: dedicated runner stage retaining `node_modules` (including `tsx`), `package.json`, `tsconfig.json`, `src/core/`, `src/worker/`, and `drizzle/`, with `CMD ["npm", "run", "worker"]`.
  4. In `docker-compose.yml` (Step 4.1), define 4 services (strictly zero Redis): `postgres` (`postgres:16-alpine` with `pg_isready` healthcheck), one-shot `migrate` (`build: { context: ., target: worker }`, `command: ["sh", "-c", "npm run db:migrate && npm run db:seed"]`, `depends_on: { postgres: { condition: service_healthy } }`, `restart: "no"`), `web` (`target: web`, port `3101`, `depends_on` `postgres` healthy + `migrate` `service_completed_successfully`), and `worker` (`target: worker`, `depends_on` `postgres` healthy + `migrate` `service_completed_successfully`).

#### `T-03` `[BLOCKER]` — Compiler-Verified `AppDatabase` Alias, Strict Dev-Only PGlite Boundary & Node 26 Fallback (`ARCH-03`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.1, Section 3 (Step 4.1, Step 4.2).
- **Exact Revision Specification**:
  1. Pin `@electric-sql/pglite@^0.3.14` (or latest verified `0.3.x` semver range during Step 4.1 install) explicitly under devDependencies in Section 2.1.
  2. In `src/core/storage/postgres/client.ts` (Step 4.2), replace `PgDatabase<PgQueryResultHKT, typeof schema>` with `export type AppDatabase = PgDatabase<any, typeof schema>;` annotated with a single localized `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle PgDatabase is invariant in TQueryResult across node-postgres and PGlite test drivers` comment. **Never** import `@electric-sql/pglite` or `drizzle-orm/pglite` anywhere under `src/`. Add a compile-time assignability assertion in `tests/unit/storage-parity.test.ts` verifying both `drizzle(pool, { schema })` and `drizzle(pglite, { schema })` satisfy `AppDatabase` under `tsc --noEmit`.
  3. Lock `src/core/storage/postgres/migrate.ts` strictly to `drizzle-orm/node-postgres/migrator`; run `drizzle-orm/pglite/migrator` exclusively inside `tests/unit/storage-parity.test.ts`.
  4. Document the Node `v26.12.1` contingency in Steps 4.1/4.2: if `@electric-sql/pglite` WASM fails to initialize on local Node `v26.12.1` during Step 4.1's smoke test, annotate the local PGlite suite with an explicit Node-26 skip guard, validate generated SQL DDL via `drizzle-kit generate` + static SQL assertions locally, and gate full PostgreSQL execution on CI `postgres:16-alpine` (Node 22).

#### `T-04` `[BLOCKER]` — Pin SSRF DNS Lookup via Built-In `node:https`, Restrict Ports/IPv6/FQDN & Cap Outbound Streams (`SEC-01`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.6, Section 3 (Step 4.3, Step 4.4, Step 4.5), Section 4.2 (`HR-09`).
- **Exact Revision Specification**:
  1. Implement `safeFetch` in `src/core/shared/ssrf.ts` (Step 4.3) using Node's built-in `node:https` request with a custom `lookup` callback pinned to the already-validated globally routable IP address while preserving `servername: url.hostname` (TLS SNI + full certificate verification). This eliminates DNS-rebinding TOCTOU with zero extra dependencies and 100% compatibility across Node 22 and Node 26. Expose an optional dependency-injected `SafeTransport` hook so Vitest tests remain offline and deterministic.
  2. Tighten `validateExternalUrl(rawUrl, opts?)`:
     - Enforce `url.protocol === 'https:'`, `url.port === '' || url.port === '443'`, zero embedded `username`/`password`.
     - Reject raw IP literals (after normalizing/checking CIDR) and reject single-label hostnames (must be a multi-label FQDN after stripping a trailing dot; blocks Docker service names like `https://postgres/`, `https://web/`, `https://worker/`).
     - Support `disallowQueryOrHash: true` (mandatory for `x-byok-base-url` so appending `/chat/completions` cannot smuggle into query/fragment).
     - Expand CIDR blocklists to cover IPv4 (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`) and IPv6 (`::/128`, `::1/128`, `::/96`, `::ffff:0:0/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`), applied to every `dns.lookup(hostname, { all: true })` result.
  3. Send `Accept-Encoding: identity` on outbound `safeFetch` and BYOK requests to neutralize gzip decompression bombs cleanly, enforce streaming cumulative byte caps (`1 MiB` for `http_feed`, `256 KiB` for BYOK), and verify BYOK response `Content-Type` matches `text/event-stream` or `application/json`.
  4. Expand `tests/unit/rbac-ssrf.test.ts` and `tests/unit/ai-triage-byok.test.ts` with explicit vectors for `2002:7f00:0001::`, `fd00:ec2::254`, `100.100.100.200`, non-443 port (`https://example.com:5432`), single-label `https://postgres/`, BYOK query-smuggling, and oversize stream truncation/abort.

#### `T-05` `[BLOCKER]` — Prevent Orphaned `ai_triage` Reservations & Concurrent Same-Signal Triage Races (`SEC-02`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.4 (Table #4), Section 2.5 (Error Codes & Route #16), Section 3 (Steps 4.2, 4.3, 4.4, 4.5, 4.6), Section 4.2 (`HR-07`).
- **Exact Revision Specification**:
  1. In Section 2.4 Table #4 (`credit_reservations`), add nullable `expires_at` (`timestamptz`) and nullable `target_signal_id` (`text`, FK -> `signals.id` `ON DELETE SET NULL`), plus partial unique index `UNIQUE (tenant_id, target_signal_id) WHERE reference_type = 'ai_triage' AND status = 'reserved' AND target_signal_id IS NOT NULL` (enforced identically in `MemoryStorageAdapter`).
  2. Set `expires_at = now + 60_000ms` on all `ai_triage` reservations (exceeding the `20_000ms` BYOK timeout). Implement `sweepExpiredReservations(opts: { tenantId?: string })` in `CreditService` using the `WHERE status = 'reserved'` CAS guard to atomically refund expired `ai_triage` reservations. Invoke it lazily inside `CreditService.reserve` (for the active tenant, before checking concurrent triage / caps / balance) and `GET /api/workspace/credits`, as well as periodically in `src/worker/runner.ts`.
  3. Add `409 TRIAGE_IN_PROGRESS` to Section 2.5 error codes. Before reserving credits for `POST /api/signals/[id]/triage/stream`, if an active unexpired `reserved` `ai_triage` reservation already exists for `(tenantId, signalId)`, return `409 TRIAGE_IN_PROGRESS` (catching any concurrent partial-unique conflict identically).
  4. In `src/app/api/signals/[id]/triage/stream/route.ts` (Step 4.6), wire **both** `ReadableStream.cancel()` and `request.signal` `abort` into a single idempotent `settleOrRefundOnce()` finalizer that immediately aborts the upstream BYOK `AbortController` and atomically refunds uncommitted credits. Persist `ai_triages` via `ON CONFLICT (tenant_id, signal_id) DO UPDATE` inside the reservation-commit transaction.

#### `T-06` `[BLOCKER]` — Tenant-Scope `POST /api/jobs/process`, Gate Postgres Mode & Eliminate Cross-Tenant `409` Oracle (`SEC-03`; absorbs `POST /api/jobs/process` Postgres sub-point of `ARCH-05`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.5 (Routes #11, #12, #13), Section 3 (Steps 4.3, 4.4, 4.6), Section 4.2 (`HR-10`).
- **Exact Revision Specification**:
  1. Add optional `tenantId?: string` scoping to `reclaimExpiredLeases`, `claimNextJob`, and `drainQueuedJobs` (`src/worker/runner.ts` omits `tenantId` to process all tenants; `POST /api/jobs/process` MUST pass `tenantId: ctx.tenantId` so API-triggered ticks only reclaim, claim, execute, and return jobs belonging to `ctx.tenantId`).
  2. Validate `POST /api/jobs/process` body with Zod (`maxJobs: z.number().int().min(1).max(10).default(5)`), and return `403 FORBIDDEN` when `STORAGE_DRIVER=postgres` unless `ALLOW_TEST_QUEUE_PROCESS=true`.
  3. Require `WHERE id = $id AND tenant_id = $tenantId` on every primary AND fallback existence query across `cancelJob`, `retryJob`, monitor update/run, signal triage/approve/promote, and lead read/update so cross-tenant resource IDs unconditionally return `404 NOT_FOUND` (never `409`). Add explicit cross-tenant `404` tests for `cancel`/`retry` in `tests/unit/queue-engine.test.ts` and `tests/unit/api-route-handlers.test.ts`.

#### `T-07` `[BLOCKER]` — Atomic Single-Tx `Idempotency-Key` Claiming & Single-Use Locked `retryJob` Billing Guard (`SEC-04`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.4 (Tables #7, #8), Section 2.5 (Routes #7, #9, #12, #20), Section 3 (Steps 4.2, 4.3, 4.7).
- **Exact Revision Specification**:
  1. Make `response_status` and `response_body` nullable in Section 2.4 Table #8 (`idempotency_keys`).
  2. In `src/core/credits/idempotency.ts` (Step 4.3), ensure all stateless Zod, RBAC, and network SSRF checks execute strictly BEFORE opening the DB transaction. At the start of the atomic DB transaction, prune any matching expired row (`WHERE tenant_id = $t AND scope = $s AND key = $k AND expires_at <= $now`), then execute `INSERT INTO idempotency_keys (...) VALUES (..., response_status = NULL) ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING *`. If `0` rows are returned, load the existing row: throw `409 IDEMPOTENCY_KEY_CONFLICT` on `request_hash` mismatch, `409 IDEMPOTENCY_IN_PROGRESS` if `response_status IS NULL`, or replay `200` + `X-Idempotency-Replayed: true` with stored `response_body`. Finalize `response_status`, `response_body`, and `resource_id` before committing; any error rolls back automatically so failed `4xx`/`5xx` requests never poison the key.
  3. Add nullable `retried_by_job_id` (`text`) to Section 2.4 Table #7 (`job_queue`). Inside `retryJob` (Step 4.3), lock the target job row (`SELECT ... FOR UPDATE WHERE id = $id AND tenant_id = $tenantId`), return `404 NOT_FOUND` if missing, assert `status IN ('failed', 'dead_letter') AND retried_by_job_id IS NULL` (else `409 JOB_NOT_RETRYABLE`), and set `retried_by_job_id = newJob.id` atomically with the new credit reservation and queued job.
  4. In `/monitors` UI (Step 4.7), disable/hide `job-retry-btn-<id>` whenever `retriedByJobId` is non-null.

---

### Majors (`T-08` — `T-18`)

#### `T-08` `[MAJOR]` — Harden `.gitignore`, Scrub Tracked Marketplace Vocab & Path-Scope `scripts/delivery-audit.sh` (`SEC-05`; absorbs `ARCH-09` as `DUPLICATE`)
- **Affected Sections in `02-dev-plan.md`**: Section 3 (Step 4.1, Step 4.10), Section 4.1.
- **Exact Revision Specification**:
  1. In Step 4.1, update `.gitignore` to ignore `.env.*` with `!.env.example` (plus `*.pem` and `*.key`).
  2. In Step 4.10, scrub `INITIAL_BRIEF.md` line 65 from third-party marketplace vocabulary to neutral public-portfolio wording (`- English portfolio showcase copy draft (portfolio-media/showcase-copy.md).`) so all tracked files pass clean-delivery hygiene while preserving the local gitignored showcase copy deliverable. *(Gate 1 Transparency Note: highlight this single-line neutral-wording scrub explicitly in Gate 1 approval summary so the owner confirms it.)*
  3. In Step 4.10, specify POSIX-portable (`bash 3.2` + BSD `grep -E`) per-check scopes and false-positive-safe rules for `scripts/delivery-audit.sh`:
     - **File universe**: `git ls-files --cached --others --exclude-standard` (filtered to existing regular files `[ -f "$f" ]`), auditing both tracked and newly created non-gitignored files.
     - **Check #1 (Secrets)**: Match `sk-[A-Za-z0-9_-]{20,}`, `gsk_[A-Za-z0-9_-]{20,}`, `github_pat_[A-Za-z0-9_]{20,}`, `gh[pousr]_[A-Za-z0-9]{20,}`, `AKIA[0-9A-Z]{16}`, `AIza[0-9A-Za-z_-]{35}`, and `-----BEGIN .*PRIVATE KEY-----`; exclude `scripts/delivery-audit.sh` itself and synthetic `sk-test-`/`sk-fake-`/`test-placeholder` fixtures strictly inside `tests/`.
     - **Check #2 (Personal absolute paths)**: Match concrete home-directory prefixes (`/(Users|home)/[A-Za-z0-9_-][A-Za-z0-9._-]*`), which catches real machine paths while never false-failing on `AGENTS.md`'s ellipsis examples; exclude `scripts/delivery-audit.sh` itself.
     - **Check #3 (Local proxies)**: Scan `src/`, `scripts/` (excluding `delivery-audit.sh`), `.env.example`, `docker-compose.yml`, `Dockerfile`, `orca.yaml`, `.github/` for local proxy literals (`127\.0\.0\.1:(7890|7891|1080|8080|8118)`, `HTTP_PROXY=`, `HTTPS_PROXY=`, `ALL_PROXY=`).
     - **Check #4 (Backdoors / forbidden patterns)**: Scan `src/` only for forbidden lock/obfuscation/auto-post patterns.
     - **Check #5 (Framework decoupling & dev-only boundary)**: Scan `src/core/` and `src/worker/` for `next`, `react`, `@/(app|components|lib)`, and relative `\.\./(.*\/)?(app|components|lib)(/|['"])`; scan all of `src/` for `@electric-sql/pglite` and `drizzle-orm/pglite`.
     - **Check #6 (Zero Redis/BullMQ)**: Scope to `package.json`, `package-lock.json`, `docker-compose.yml`, `Dockerfile`, and `src/`.
     - **Check #7 (Artifacts / binaries / env leaks)**: Fail if any non-gitignored or tracked file exists under `artifacts/`, `portfolio-media/`, `.env*` (except `.env.example`), `*.pem`, `*.key`, or binary media (`*.png`, `*.jpg`, `*.webp`, `*.mp4`, `*.webm`) under `docs/orca-runs/`.
     - **Check #8 (`.env.example` safety)**: Verify zero real secrets or local proxies in `.env.example`.
     - **Check #9 (BYOK Web Storage ban)**: Scan `src/` ensuring `byok-context.tsx`, `/workspace`, and `/triage` never touch `localStorage`, `sessionStorage`, `document.cookie`, or `indexedDB`.
     - **Check #10 (English-only & Zero Marketplace/Private Business Vocab)**: Use a portable 1-line `node -e` UTF-8 check banning CJK ranges (`/[\u3400-\u9FFF\uF900-\uFAFF]/`) and case-insensitive third-party freelance marketplace / NDA-proposal vocabulary across non-lockfile text files (excluding `scripts/delivery-audit.sh`).

#### `T-09` `[MAJOR]` — Add `src/core/monitors/service.ts` & `src/core/analytics/service.ts` to Preserve Framework-Agnostic Boundary (`ARCH-04`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.2, Section 3 (Step 4.4, Step 4.6).
- **Exact Revision Specification**:
  1. Add `src/core/monitors/service.ts` (monitor CRUD, `targetUrl` SSRF + `allow_http_feed` enforcement, weighted cost enrichment, and enriched `listSignals` inbox queries) and `src/core/analytics/service.ts` (Overview KPIs, 14-day signal-volume series, source mix, queue health counts, top-5 high-intent list; Competitor Radar mention velocity, switching-intent spikes, comparison chart series, pain-point clusters) to Section 2.2's `src/core/` module map.
  2. Assign both files plus `tests/unit/monitors-analytics.test.ts` to Step 4.4 (consuming only `StorageAdapter`, `ssrf.ts`, `rbac.ts`, and `pricing.ts` from Steps 4.1–4.3, keeping Step 4.4 and Step 4.5 **100% file-disjoint**).
  3. Update Step 4.6 so `/api/monitors*`, `/api/overview`, `/api/competitors`, and `/api/signals` delegate 100% of logic to these two core services.

#### `T-10` `[MAJOR]` — Define `STORAGE_DRIVER=postgres` Session Context & Ban `next/headers` for Vitest Route Compatibility (`ARCH-05`)
- **Affected Sections in `02-dev-plan.md`**: Section 3 (Step 4.6).
- **Exact Revision Specification**:
  1. Mandate in Step 4.6 that `src/lib/api/session.ts` reads cookies and `x-demo-session-id` directly from `request.headers` (`cookie`, `x-demo-session-id`) and emits `Set-Cookie` directly on the returned `Response` — **never** calling `cookies()` or `headers()` from `next/headers` — so Route Handlers execute identically in Next.js 15 and Vitest `tests/unit/api-route-handlers.test.ts`.
  2. Explicitly specify `STORAGE_DRIVER=postgres` session resolution in `src/lib/api/session.ts`: never allocate `MemoryWorld` or access `MemorySessionStore` when `STORAGE_DRIVER=postgres`; store `{ activeTenantId, activeRole }` in a lightweight HttpOnly preference cookie (`sf_pg_ctx`, strictly validated against existing tenants and `Role` enum, defaulting to `tenant_cloudpulse` / `Owner` when absent or invalid; map `x-demo-session-id` to a tiny bounded preference-only map for headless API tests) and route all storage operations to the singleton `PostgresStorageAdapter`.

#### `T-11` `[MAJOR]` — Hoist Shared Domain Enums, Pricing & Unified Secret Sanitizer to `src/core/shared/` (`ARCH-06`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.2, Section 2.3, Section 3 (Steps 4.1, 4.2, 4.3, 4.5).
- **Exact Revision Specification**:
  1. Create `src/core/shared/domain-types.ts` (all 8 canonical domain enums & const tuples), `src/core/shared/pricing.ts` (canonical weighted integer credit cost table & helper), and `src/core/shared/sanitizer.ts` (single canonical secret-scrubbing module) in Step 4.1.
  2. Have `src/core/shared/logger.ts` (Step 4.1), `src/core/storage/*` (Step 4.2), and all domain modules in Steps 4.3–4.5 import from `src/core/shared/` (`src/core/credits/pricing.ts` becomes a thin re-export if retained; remove duplicate `src/core/ai/sanitizer.ts` from Step 4.5), keeping the module dependency graph strictly acyclic.

#### `T-12` `[MAJOR]` — Fix Drizzle `reservation_id` FK Cascade Actions, Missing Enum `CHECK`s, Migration Naming & Clock-Based Seed (`ARCH-07`; `allow_http_feed` deduplicated into `T-16`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.3, Section 2.4 (Tables #2, #4, #5, #7, #9, #10), Section 3 (Step 4.2).
- **Exact Revision Specification**:
  1. Add `onDelete: 'set null'` to nullable `reservation_id` FKs on Tables #5 (`credit_ledger`), #7 (`job_queue`), and #10 (`ai_triages`) so `ON DELETE CASCADE` from `tenants` never fails with `23503 foreign_key_violation`.
  2. Add missing enum `CHECK` constraints: `tenant_settings.updated_by_role IN ('Owner','Analyst','Viewer')`, `credit_reservations.reference_type IN ('job','ai_triage')`, `job_queue.job_type IN ('monitor_run','ai_triage_batch')`, `signals.source IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed')`, and `ai_triages.human_approved_by_role IS NULL OR ai_triages.human_approved_by_role IN ('Owner','Analyst','Viewer')`.
  3. Specify `npm run db:generate -- --name initial` in Step 4.2 so `drizzle-kit` generates `drizzle/0000_initial.sql` and `drizzle/meta/_journal.json` cleanly (never hand-written).
  4. Require `src/core/storage/seed-data.ts` to accept `now: Date` from `Clock`, compute `credit_accounts.monthly_period` (`YYYY-MM` UTC) and signal/job dates dynamically relative to `now`, and reconcile `monthly_spent` identically with current-month seeded `commit` ledger rows.

#### `T-13` `[MAJOR]` — Fix ESLint 9 Flat Config (`@eslint/eslintrc` + Ignores + Relative Bans), Vitest `@/` Alias & Next.js 15 `/triage` `searchParams` (`ARCH-08`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.1, Section 3 (Step 4.1, Step 4.8).
- **Exact Revision Specification**:
  1. Add `@eslint/eslintrc@^3.3.1` to Section 2.1 devDependencies. In Step 4.1 `eslint.config.mjs`, wire `FlatCompat` for `eslint-config-next@15.5.31`, configure global `ignores` (`.next/**`, `out/**`, `drizzle/**`, `coverage/**`, `playwright-report/**`, `test-results/**`, `artifacts/**`, `portfolio-media/**`, `next-env.d.ts`), expand `no-restricted-imports` in `src/core/**` and `src/worker/**` to ban both aliased (`@/app/**`, `@/components/**`, `@/lib/**`) and relative (`**/app/**`, `**/components/**`, `**/lib/**`, `../app/**`, `../components/**`, `../lib/**`, `../../**/{app,components,lib}/**`) escapes alongside `next`/`react`, and ban `@electric-sql/pglite` and `drizzle-orm/pglite` anywhere under `src/**`.
  2. In Step 4.1 `vitest.config.ts`, configure `resolve: { alias: { '@': path.resolve(__dirname, 'src') } }`, `include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts']`, and `exclude: ['tests/e2e/**', 'tests/api/**', 'tests/evals/**', 'node_modules/**', '.next/**']`.
  3. In Step 4.8 `src/app/triage/page.tsx`, implement an async Server Component awaiting Next.js 15 `searchParams: Promise<{ competitor?: string }>` and passing `initialCompetitor` to `<TriageView initialCompetitor={...} />` (avoiding bare `useSearchParams()` Next.js 15 build failure).

#### `T-14` `[MAJOR]` — Isolate `Reset Demo` Against In-Flight Memory Timers, Fetches & SSE Streams (`SEC-06`)
- **Affected Sections in `02-dev-plan.md`**: Section 3 (Step 4.2, Step 4.6).
- **Exact Revision Specification**:
  1. In `src/core/storage/memory/session-store.ts` (Step 4.2) and `src/lib/api/memory-worker.ts` (Step 4.6), track `{ adapter: MemoryStorageAdapter, abortController: AbortController, drainTimer: NodeJS.Timeout | null, epoch: number }` per `SessionEntry`, coalesce scheduled memory drains to at most 1 pending timer per session, and generate a unique `workerId` (`mem-worker-<uuid>`) per drain invocation.
  2. On `resetSession(sessionId)` and LRU/TTL eviction, clear `drainTimer`, invoke `abortController.abort()`, increment `epoch`, and swap in a fresh `MemoryStorageAdapter` + `MemoryWorld` + `AbortController` instance (never mutating the previous `MemoryWorld` in place). Link `memory-worker.ts` and `triage/stream/route.ts` to the session's `AbortSignal` so late callbacks cannot write into a reset session. Add a regression test in Step 4.6 (`tests/unit/api-route-handlers.test.ts`).

#### `T-15` `[MAJOR]` — Cross-Month Refund Safety, Per-Job `reclaimExpiredLeases` Transactions & Bounded Worker Heartbeat (`SEC-07`)
- **Affected Sections in `02-dev-plan.md`**: Section 3 (Step 4.3, Step 4.4).
- **Exact Revision Specification**:
  1. In `src/core/credits/service.ts` (Step 4.3), run lazy UTC `YYYY-MM` rollover inside `reserve`, `commit`, AND `refund` while holding `credit_accounts FOR UPDATE`; decrement `monthly_spent` strictly when `reservation.monthly_period === account.monthly_period` (post-rollover) using `GREATEST(0, monthly_spent - amount)`; compute `effectiveMonthlySpent` lazily on read endpoints (`GET /api/workspace/credits`, `GET /api/overview`). Add a `FakeClock` cross-month rollover refund test in `tests/unit/credits-guardrails.test.ts`.
  2. In `src/core/queue/engine.ts` (Step 4.3), run `reclaimExpiredLeases` as a bounded loop (default `batchSize = 20`) where each iteration executes an **independent atomic transaction** claiming `LIMIT 1 FOR UPDATE SKIP LOCKED` with fixed lock order (`job_queue -> credit_accounts`), preventing multi-tenant `40P01` deadlocks.
  3. In `src/worker/config.ts` and `src/worker/runner.ts` (Step 4.4), add `JOB_MAX_RUNTIME_MS` (default `30_000ms`), pass a per-job `AbortController` signal into `QueueProcessor` / connectors, stop heartbeat renewals once `JOB_MAX_RUNTIME_MS` elapses, and immediately abort the job on runtime timeout, `STALE_LEASE_CONFLICT` from `extendLease`, or shutdown grace expiry.

#### `T-16` `[MAJOR]` — Wire `allow_http_feed` End-to-End, Require `targetUrl` on `http_feed` & Prevent Stored XSS on Ingested `signals.url` (`SEC-08`; absorbs `allow_http_feed` sub-point of `ARCH-07`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.5 (Error Codes, Routes #7, #8, #9, #24), Section 2.7 (`/workspace` `data-testid`), Section 3 (Steps 4.4, 4.6, 4.7, 4.8).
- **Exact Revision Specification**:
  1. Add `422 HTTP_FEED_DISABLED` to Section 2.5 error codes and `settings-allow-http-feed-switch` to Section 2.7 `/workspace` `data-testid` registry.
  2. Expose `allowHttpFeed?: boolean` (Owner-only) in `PATCH /api/workspace/settings` and render `settings-allow-http-feed-switch` in `/workspace` (Step 4.8; keep seeded default `false`).
  3. On `POST /api/monitors` and `PATCH /api/monitors/[id]`: require non-empty `targetUrl` whenever effective `source === 'http_feed'` (`400 VALIDATION_ERROR`); run `validateExternalUrl(targetUrl)` FIRST whenever `targetUrl` is supplied (`422 SSRF_BLOCKED`, preserving SSRF precedence); then enforce `tenant_settings.allow_http_feed === true` for `source === 'http_feed'` on create, update, and `POST /api/monitors/[id]/run` (`422 HTTP_FEED_DISABLED`, pre-flight before reserving credits).
  4. In `src/core/connectors/http-feed.ts` (Step 4.4), cap ingested items at `50` per run, strip HTML tags with linear-time non-backtracking code, and validate every ingested item `url` via `new URL()` allowing strictly `https:` or `http:` (discarding `javascript:`/`data:` URIs or falling back to the validated feed URL). In `/overview` and `/triage` UI (Steps 4.7–4.8), render external signal links strictly when `https:`/`http:` with `target="_blank" rel="noopener noreferrer"`.

#### `T-17` `[MAJOR]` — Metacharacter-Safe BYOK Sanitizer, Recursive Error Scrubbing & Strict `x-byok-model` Validation (`SEC-09`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.6, Section 3 (Steps 4.1, 4.5, 4.6, 4.8), Section 4.2 (`HR-08`).
- **Exact Revision Specification**:
  1. In unified `src/core/shared/sanitizer.ts` (Step 4.1, per `T-11`), scrub raw, `.trim()`, and `encodeURIComponent()` forms of every supplied secret via literal `split/join` (never unescaped `new RegExp(secret)`), then apply regex redaction for `Bearer\s+\S+`, `sk-[A-Za-z0-9_-]{8,}`, `gsk_[A-Za-z0-9_-]{8,}`, and `AIza[0-9A-Za-z_-]{20,}`. In `src/core/shared/logger.ts`, recursively sanitize structured metadata and `Error` chains (`message`, `stack`, `cause`, bounded depth).
  2. Validate `x-byok-model` strictly against `/^[A-Za-z0-9._:/-]{1,64}$/` and reject (`400 VALIDATION_ERROR`) if it equals `x-byok-api-key` or matches secret prefixes (`sk-`, `gsk_`, `Bearer `). Explicitly forbid storing any `x-byok-*` header value in `credit_ledger.metadata` or `crm_audit_logs.metadata`. Add `autoComplete="off"` and `spellCheck={false}` on `byok-api-key-input` in Step 4.8.

#### `T-18` `[MAJOR]` — Fix Rate-Limiter Atomicity/Rollback, Lock Mutating Pre-Flight Order & Harden Session/API Boundaries (`SEC-10`; Postgres seed deduplicated into `T-02`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.5 (Routes #1, #2–#4, #20, #24), Section 3 (Steps 4.3, 4.6).
- **Exact Revision Specification**:
  1. Lock the canonical mutating-route pre-flight order across `src/lib/api/http.ts` and all mutating Route Handlers (Step 4.6):
     - **(1) Body Cap & Strict Zod Validation**: enforce `<= 64 KiB` JSON body cap (`400 VALIDATION_ERROR` / `413`), `int4`-safe `.max()` numeric bounds (`perRunCreditCap <= 1_000_000`, `monthlyCreditCap <= 10_000_000`, `rateLimitPerMinute <= 1_000`, `estimatedValueUsd <= 100_000_000`), bounded string/array lengths, explicit allowlisted fields (stripping client-supplied `tenantId`/`signalId`/`triageId` on `POST /api/leads`), escaped `%`/`_`/`\` wildcards on `ILIKE` `q` filters, and merged `nextPerRunCap <= nextMonthlyCap` validation on partial `PATCH /api/workspace/settings` (`400 VALIDATION_ERROR`).
     - **(2) Same-Origin Guard**: if an `Origin` header is present on a cookie-authenticated mutating request and does not match the request `Host` (or `ALLOWED_ORIGINS`), return `403 FORBIDDEN` (allow absent `Origin` for non-browser API clients / Vitest / Playwright API calls).
     - **(3) Server-Side RBAC (`403`)**: includes requiring `Owner` role on `POST /api/session/reset` whenever `STORAGE_DRIVER=postgres` and `ALLOW_DEMO_RESET=true` (keeping all demo roles allowed in session-isolated `memory` mode).
     - **(4) Tenant-Scoped Lookup (`404`)**.
     - **(5) Rate-Limit Commit (`429`)**: in `src/core/credits/rate-limit.ts` (Step 4.3), run rate-limit pruning (`>60s`), counting, and hit insertion in its own short committed transaction locked under `tenant_settings FOR UPDATE` so concurrent bursts cannot bypass `rate_limit_per_minute` and downstream `402`/`422` failures do not roll back the hit.
     - **(6) Outbound SSRF / `HTTP_FEED_DISABLED` Pre-Flight (`422`)** (outside DB tx).
     - **(7) Atomic DB Transaction**: idempotency claim (`T-07`) -> credit reserve -> domain mutation.
  2. Harden `src/lib/api/session.ts` and `http.ts` (Step 4.6):
     - Never echo `x-demo-session-id` into `Set-Cookie`. Mint `sf_demo_session` exclusively via `crypto.randomBytes(16).toString('hex')` with `HttpOnly; SameSite=Lax; Path=/` (adding `Secure` only when request protocol is `https:` or `x-forwarded-proto === 'https'`, never blindly on `NODE_ENV=production` so local `http://127.0.0.1:3101` builds work seamlessly).
     - Never allocate a `MemoryWorld` session on `GET /api/health` or malformed requests.
     - Emit `Cache-Control: private, no-store` on all `/api/*` JSON responses, and scrub `GET /api/health` `503` payloads (generic `"Database connectivity check failed"`, never raw `pg` connection details).

---

### Minors (`T-19` — `T-20`)

#### `T-19` `[MINOR]` — Align Layer 3 BYOK Eval with Offline SSRF Contract, Specify Exact Slice 5 Media Files & Add CI Playwright Browser Install (`ARCH-10`)
- **Affected Sections in `02-dev-plan.md`**: Section 3 (Steps 4.3, 4.9, 4.10).
- **Exact Revision Specification**:
  1. Specify in `src/core/shared/ssrf.ts` (Step 4.3) that DNS resolution errors (`ENOTFOUND` / `EAI_AGAIN`) map deterministically to `422 SSRF_BLOCKED` (scrubbed message `"Unable to resolve external hostname"`).
  2. Align Playwright Layer 3 (`tests/evals/ai-triage-evals.spec.ts`, Step 4.9) to verify Zero-Key golden evals across all 5 sources PLUS live pre-flight BYOK invalid/blocked endpoint rejection (`422 SSRF_BLOCKED`, zero credit deduction, zero API key echo), while proving post-reservation mid-stream BYOK `401`/`500`/timeout/Zod-error/client-abort atomic credit refunds deterministically via dependency-injected `SafeTransport` / `FetchFn` in `tests/unit/ai-triage-byok.test.ts` and `tests/unit/api-route-handlers.test.ts` (zero production SSRF bypass).
  3. In Step 4.10, list the exact gitignored `portfolio-media/` deliverables (`card4-cover-light.png`, `card4-cover-dark.png`, `card4-architecture-qa.png`, `card4-demo-video.mp4`, and `showcase-copy.md`), include `npm run media:capture` in Step 4.10 local verification against the built server on port `3101`, and explicitly include `npx playwright install --with-deps chromium` in `.github/workflows/ci.yml`'s `build-and-playwright` job.

#### `T-20` `[MINOR]` — Harden CSV Formula Prefixes/Headers, `promoteSignal` Concurrency & HITL Reply Snapshot Synchronization (`SEC-11`)
- **Affected Sections in `02-dev-plan.md`**: Section 2.5 (Routes #17, #18, #22), Section 2.6, Section 3 (Steps 4.5, 4.6, 4.8), Section 4.2 (`HR-11`).
- **Exact Revision Specification**:
  1. In `src/core/crm/export.ts` (Step 4.5) and `src/app/api/leads/export/route.ts` (Step 4.6), explicitly state that every CSV header and data cell is unconditionally double-quoted (`"..."` with `""` escaping), expand formula neutralization to `/^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/`, sanitize `<tenantSlug>` (`replace(/[^a-z0-9-]/gi, '')`) in `Content-Disposition`, and emit `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store` on both `csv` and `json` exports.
  2. In `src/core/crm/service.ts` (Step 4.5), implement `promoteSignal` using `INSERT ... ON CONFLICT (tenant_id, signal_id) WHERE signal_id IS NOT NULL DO NOTHING` with fallback read returning `200` + `alreadyPromoted: true`; enforce `humanConfirmed: z.literal(true)` and trimmed non-placeholder `draftReply` in `approveReply`; and synchronize any linked tenant `crm_leads` row (`approved_reply_snapshot`, `reply_approved_at`, `reply_copied_at`) on both `approveReply` and re-triage upsert (clearing stale approval snapshot upon re-triage).
  3. In `src/components/triage/triage-view.tsx` (Step 4.8), automatically reset `triage-human-confirm-checkbox` to `false` whenever `triage-draft-textarea` is edited.

---

## 4. Calibrations & Rejected Over-Engineering Traps

While zero findings were wholly false positives, four reviewer suggestions required pragmatic engineering calibration so Step 2C avoids introducing runtime breakage or unnecessary complexity:

1. **`SEC-01` (Avoid External `undici` Coupling)**: Rejected pulling an external `undici` npm dependency (risks runtime conflicts across Node 22 and Node 26). Pinned-lookup `node:https` + `servername` SNI + `Accept-Encoding: identity` achieves equivalent DNS-rebinding & decompression-bomb defense with zero extra dependencies (`T-04`).
2. **`SEC-04` (Avoid Stuck `in_progress` Rows on Crash)**: Rejected splitting idempotency pre-claim into a separate transaction (which risks orphaned `in_progress` keys on `SIGKILL`). Running stateless Zod/RBAC/SSRF checks before the DB transaction and performing `DELETE expired` + `INSERT ... ON CONFLICT DO NOTHING` inside the single atomic DB transaction lets PostgreSQL serialize concurrent keys natively with zero crash-poisoning (`T-07`).
3. **`SEC-10` (Preserve Non-Browser API & Local HTTP E2E Compatibility)**: Rejected rejecting missing `Origin` headers (would break Vitest, `curl`, and Playwright Layer 2) and setting `Secure` cookies unconditionally in `NODE_ENV=production` (would break local `http://127.0.0.1:3101` production builds). Calibrated to `SameSite=Lax` + validate `Origin` when present + `Secure` strictly on `https:` / `x-forwarded-proto: https` (`T-18`).
4. **`SEC-11` (Accurate Baseline Credit)**: Verified that `02-dev-plan.md` Section 2.6 already specifies wrapping cells in `"..."`; retained `T-20` for making quoting explicitly unconditional plus the verified formula-prefix, JSON export header, `promoteSignal` race, and HITL snapshot synchronization fixes.

---

## 5. Final Arbitration Verdict

- **Confirmed Revisions Required**: **20** (`7 BLOCKER`, `11 MAJOR`, `2 MINOR`)
- **Duplicates Absorbed**: **1** full duplicate (`ARCH-09` -> `T-08`) + **3** sub-point overlaps cleanly consolidated
- **False Positives**: **0**
- **Human-Check Blockers**: **0** (1 transparent Gate 1 note in `T-08` for scrubbing `INITIAL_BRIEF.md` line 65)

`TRIAGE_VERDICT: REVISE_REQUIRED`

---

## Step 2C Recheck Verification

- **Stage**: Step 2 Recheck — Independent Zero-Context Plan Recheck Verifier
- **Target Plan Verified**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
- **Date**: `2026-12-30`
- **Method**: Direct text verification of every canonical item (`T-01`..`T-20`) against the actual target sections of `02-dev-plan.md` (not relying on Section 5 Revision Closure Log), plus cross-step dependency/disjointness and `AGENTS.md` hygiene checks.

### Closure Verification Table (`T-01` — `T-20`)

| Canonical ID | Severity | Status | Verified Sections & Concrete Evidence in `02-dev-plan.md` |
| :---: | :---: | :---: | --- |
| `T-01` | `BLOCKER` | `CLOSED` | `tests/integration/pg-concurrency.test.ts` removed from Step 4.2 and assigned to Step 4.3 (`CreditService` 20-way parallel + `QueueEngine` `FOR UPDATE SKIP LOCKED` against `pg.Pool`); full `StorageAdapter` / `TransactionalUnitOfWork` contract locked in Step 4.2. |
| `T-02` | `BLOCKER` | `CLOSED` | `db:seed` added in Section 2.1 & Step 4.1; `src/core/storage/postgres/seed.ts` (`seedPostgresIfEmpty`) added in Section 2.2 & Step 4.2; 4-target multi-stage `Dockerfile` (`deps`/`builder`/`web`/`worker`) and 4-service `docker-compose.yml` (`postgres` + one-shot `migrate` + `web` + `worker`, zero Redis) specified in Step 4.1. |
| `T-03` | `BLOCKER` | `CLOSED` | `@electric-sql/pglite@^0.3.14` pinned in devDependencies (Section 2.1, Step 4.1); `AppDatabase = PgDatabase<any, typeof schema>` with single localized eslint-disable + compile-time assignability test in Step 4.2; `migrate.ts` locked to `node-postgres/migrator`; `pglite` banned under `src/`; Node 26 fallback guard documented in Steps 4.1–4.2. |
| `T-04` | `BLOCKER` | `CLOSED` | Built-in `node:https` pinned `lookup` + `servername` SNI + optional `SafeTransport` hook in Section 2.6 & Step 4.3; port `443`/empty, raw IP & single-label FQDN rejection, `disallowQueryOrHash: true`, all 14 IPv4 and 15 IPv6 CIDRs, `Accept-Encoding: identity`, `1 MiB`/`256 KiB` byte caps, BYOK `Content-Type` validation, and unit vectors verified across Section 2.6 & Steps 4.3–4.5. |
| `T-05` | `BLOCKER` | `CLOSED` | `credit_reservations.expires_at` (`60_000ms`), `target_signal_id` (`ON DELETE SET NULL`), and active `ai_triage` partial unique index added in Section 2.4 Table #4 & Step 4.2; `409 TRIAGE_IN_PROGRESS` in Section 2.5; `sweepExpiredReservations` wired in `reserve`, `GET /api/workspace/credits`, and worker; BOTH `ReadableStream.cancel()` and `request.signal` abort wired to `settleOrRefundOnce()` in Step 4.6; `ai_triages` atomic `ON CONFLICT` upsert in Step 4.5. |
| `T-06` | `BLOCKER` | `CLOSED` | Optional `tenantId` scoping added to `reclaimExpiredLeases`, `claimNextJob`, and `drainQueuedJobs` (Steps 4.2–4.4); `POST /api/jobs/process` tenant-scoped with Zod `maxJobs` (`1..10`, default `5`) and Postgres `403` gate (Section 2.5 Route #11, Step 4.6); mandatory `tenant_id` filter on primary & fallback lookups returning `404` (never `409` oracle) with unit tests in Steps 4.3 & 4.6. |
| `T-07` | `BLOCKER` | `CLOSED` | Nullable `response_status`/`response_body` on `idempotency_keys` (Section 2.4 Table #8) and single-tx expired-prune + `INSERT ... ON CONFLICT DO NOTHING` claiming after pre-tx checks (Step 4.3); `job_queue.retried_by_job_id` (Table #7) + `FOR UPDATE` single-use retry lock (`409 JOB_NOT_RETRYABLE`, Step 4.3); `/monitors` UI disables `job-retry-btn-<id>` when set (Step 4.7). |
| `T-08` | `MAJOR` | `CLOSED` | `.gitignore` updated in Step 4.1 (`.env.*`, `!.env.example`, `*.pem`, `*.key`); `INITIAL_BRIEF.md` line 65 neutral-wording scrub + Gate 1 note in Step 4.10; POSIX-portable (`bash 3.2` / BSD `grep -E`), untracked-aware (`git ls-files --cached --others --exclude-standard`), false-positive-safe path-scoped Checks #1–#10 specified in Step 4.10. |
| `T-09` | `MAJOR` | `CLOSED` | `src/core/monitors/service.ts`, `src/core/analytics/service.ts`, and `tests/unit/monitors-analytics.test.ts` added to Section 2.2 & Step 4.4 while keeping Step 4.4 and Step 4.5 100% file-disjoint; `/api/monitors*`, `/api/overview`, `/api/competitors`, and `/api/signals` delegate 100% to them in Section 2.5 & Step 4.6. |
| `T-10` | `MAJOR` | `CLOSED` | `next/headers` (`cookies()`/`headers()`) explicitly banned in `src/lib/api/session.ts` for Vitest Route Handler compatibility; `STORAGE_DRIVER=postgres` session context (`sf_pg_ctx` validated HttpOnly cookie + bounded preference map for `x-demo-session-id`, zero `MemoryWorld` allocation) locked in Section 2.5 Route #2 & Step 4.6. |
| `T-11` | `MAJOR` | `CLOSED` | `domain-types.ts`, `pricing.ts`, and unified `sanitizer.ts` hoisted to `src/core/shared/` in Step 4.1; duplicate `src/core/ai/sanitizer.ts` removed from Step 4.5; `src/core/credits/pricing.ts` kept as thin re-export; acyclic module graph verified across Section 2.2 & Steps 4.1–4.5. |
| `T-12` | `MAJOR` | `CLOSED` | `onDelete: 'set null'` added to all 3 nullable `reservation_id` FKs (Tables #5, #7, #10); all 5 missing enum `CHECK` constraints added (Tables #2, #4, #7, #9, #10); `npm run db:generate -- --name initial` locked in Step 4.2; `seed-data.ts` clock-driven (`now: Date`) with dynamic UTC `monthly_period` & reconciled `monthly_spent` (Section 2.3, Step 4.2). |
| `T-13` | `MAJOR` | `CLOSED` | `@eslint/eslintrc@^3.3.1` added in Section 2.1; `eslint.config.mjs` wires `FlatCompat`, global ignores, aliased & relative import bans in `src/core/**` & `src/worker/**`, and `pglite` ban under `src/**` (Step 4.1); `vitest.config.ts` sets `@` alias & include/exclude (Step 4.1); `/triage/page.tsx` locked as Next.js 15 async Server Component awaiting `searchParams` (Step 4.8). |
| `T-14` | `MAJOR` | `CLOSED` | `SessionEntry` tracks `{ adapter, abortController, drainTimer, epoch }` in Step 4.2; `memory-worker.ts` coalesces drains with unique `mem-worker-<uuid>` and links to session `AbortSignal` (Step 4.6); `resetSession` & eviction clear timers, abort signals, increment `epoch`, and swap fresh `MemoryWorld`, with regression test in Step 4.6. |
| `T-15` | `MAJOR` | `CLOSED` | Lazy UTC `YYYY-MM` rollover runs inside `reserve`, `commit`, and `refund` under `FOR UPDATE` with same-month-only `GREATEST(0, monthly_spent - amount)` + lazy `effectiveMonthlySpent` + `FakeClock` test (Step 4.3); `reclaimExpiredLeases` refactored to bounded per-job independent transactions (`job_queue -> credit_accounts`, Step 4.3); `JOB_MAX_RUNTIME_MS` (`30_000ms`) per-job `AbortController` & bounded heartbeat added in Step 4.4. |
| `T-16` | `MAJOR` | `CLOSED` | `422 HTTP_FEED_DISABLED` (Section 2.5) and `settings-allow-http-feed-switch` (Section 2.7) added; Owner-only `allowHttpFeed` exposed in `PATCH /api/workspace/settings` & `/workspace` (default `false`); required `targetUrl` (`400`) + SSRF-first (`422 SSRF_BLOCKED`) + `allow_http_feed` (`422 HTTP_FEED_DISABLED`) enforced in Steps 4.4 & 4.6; `http-feed.ts` 50-item cap / linear HTML strip / `https:`-`http:` URL guard & UI link protocol guard verified in Section 2.6 & Steps 4.4, 4.7–4.8. |
| `T-17` | `MAJOR` | `CLOSED` | Unified `sanitizer.ts` scrubs raw, `.trim()`, and `encodeURIComponent()` forms via literal `split/join` + `Bearer`/`sk-`/`gsk_`/`AIza` regexes, and `logger.ts` recursively scrubs metadata & `Error` chains (`cause`) (Section 2.6, Step 4.1); `x-byok-model` regex + secret rejection, zero `x-byok-*` DB metadata storage, and `autoComplete="off"`/`spellCheck={false}` on `byok-api-key-input` verified in Section 2.6 & Steps 4.5, 4.6, 4.8. |
| `T-18` | `MAJOR` | `CLOSED` | Canonical 7-step mutating-route pre-flight order (64 KiB body cap, `int4` bounds, merged settings caps, `POST /api/leads` field stripping, escaped `ILIKE` wildcards, Same-Origin guard, RBAC + Postgres Owner reset gate, `404`, committed rate-limit tx under `tenant_settings FOR UPDATE`, SSRF, atomic tx) locked in Steps 4.3 & 4.6; non-fixating random `sf_demo_session`, zero `MemoryWorld` on `/api/health`, scrubbed `503`, and `Cache-Control: private, no-store` verified in Section 2.5 & Step 4.6. |
| `T-19` | `MINOR` | `CLOSED` | `ENOTFOUND`/`EAI_AGAIN` mapped deterministically to `422 SSRF_BLOCKED` (Section 2.6, Step 4.3); Playwright Layer 3 aligned to Zero-Key golden evals + live pre-flight BYOK SSRF rejection with unit-level `SafeTransport` mid-stream refunds (Steps 4.5, 4.6, 4.9); exact `portfolio-media/` filenames, `npm run media:capture` verification, and CI `npx playwright install --with-deps chromium` specified in Step 4.10. |
| `T-20` | `MINOR` | `CLOSED` | Unconditional CSV double-quoting, expanded formula regex (`|`, C1, fullwidth), sanitized `<tenantSlug>`, and `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` + `Cache-Control: private, no-store` on BOTH `csv` & `json` exports verified in Section 2.5 Route #22, Section 2.6 & Steps 4.5–4.6; `promoteSignal` `ON CONFLICT` race safety, `approveReply` `humanConfirmed: z.literal(true)` + non-placeholder check, `approved_reply_snapshot` sync on approve/re-triage, and `/triage` checkbox auto-reset on edit verified in Steps 4.5 & 4.8. |

### Cross-Cutting Consistency & Hygiene Check
- **Zero New Contradictions or Forward-Reference Breaks**: Module dependency graph (`4.1 -> 4.2 -> 4.3 -> (4.4 || 4.5) -> 4.6 -> 4.7 -> 4.8 -> 4.9 -> 4.10`) is strictly acyclic; Step 4.4 and Step 4.5 remain 100% file-disjoint; all 22 Next.js `route.ts` files match the 25-endpoint (26-handler) contract in Section 2.5.
- **`AGENTS.md` Hygiene Clean**: Automated check of `02-dev-plan.md` confirms zero CJK characters, zero personal absolute paths, zero real secrets, and zero third-party freelance marketplace vocabulary. *(Non-blocking implementation note for Step 4.10: in `scripts/delivery-audit.sh` Check #1, match PEM private-key headers with `[A-Z0-9 ]+` rather than `.*` so the check never false-matches literal regex examples in documentation.)*

VERDICT: CLEAN
