# Step 2B — Independent Architecture & Implementation Plan Review (`arch-impl`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 2B — Independent Read-Only Plan Review
- **Reviewer Role**: Architecture & Implementation Plan Reviewer (`arch-impl`)
- **Target Plan**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
- **Truth Sources Audited**: `AGENTS.md`, `INITIAL_BRIEF.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`
- **Date**: 2026-12-30

---

## Executive Summary

`02-dev-plan.md` establishes a cohesive architecture for SignalFlow AI across all 6 UI pages, 25 contract endpoints (26 HTTP handlers in 22 Next.js route files), 13 PostgreSQL tables, 5 credit/execution guardrails, and a 10-step implementation sequence (`Step 4.1`–`Step 4.10`). Step 4.4 and Step 4.5 are genuinely file-disjoint after Step 4.3, and prior Step 1 naming/status-code drifts (`targetUrl`, lowercase enums, `201`/`200` idempotent run semantics, paid manual retry) were cleanly reconciled.

However, deep architectural and compile-order verification surfaced **3 `[BLOCKER]`**, **6 `[MAJOR]`**, and **1 `[MINOR]`** defects that will cause compile failures (`tsc --noEmit`), broken `docker compose up`, runtime crashes, or CI false failures if executed as written. The plan requires targeted revisions before Gate 1 approval.

---

## Audit Checklist Overview

| Audit Dimension | Status | Findings |
| --- | --- | --- |
| 1. Module Boundaries & Zero-Next.js Decoupling | Needs Revision | `ARCH-04`, `ARCH-06`, `ARCH-08` |
| 2. Drizzle Schema, Migrations & Dual-Storage Parity | Needs Revision | `ARCH-03`, `ARCH-05`, `ARCH-07` |
| 3. Dependency Ordering & Step Atomicity | Needs Revision | `ARCH-01`, `ARCH-06` (Step 4.4 vs 4.5 orthogonality verified clean) |
| 4. Toolchain & Runtime Reality (`00-baseline.md`) | Needs Revision | `ARCH-02`, `ARCH-03`, `ARCH-08`, `ARCH-09` |
| 5. Deliverable Completeness | Needs Revision | `ARCH-02`, `ARCH-10` |

---

## Detailed Findings

### ARCH-01 `[BLOCKER]` — Step 4.2 Forward-References Step 4.3 Engines in `pg-concurrency.test.ts` & Leaves Storage/Domain Boundary Undefined

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 3, Step 4.2 (`Exact Target Files to Create/Modify`, `Co-delivered Automated Tests`) vs Step 4.3 (`Core Design & Edge-Case Invariants`).
- **Root Cause & Concrete Failure Scenario**:
  - Step 4.2 creates `tests/integration/pg-concurrency.test.ts` to test real PostgreSQL 16 `FOR UPDATE SKIP LOCKED` claim skipping and 20-way parallel credit serialization, yet `src/core/credits/service.ts` (atomic 2-phase reserve/commit/refund, monthly rollover, and cap checks) and `src/core/queue/engine.ts` (`claimNextJob`, fencing tokens, and stale-lock recovery) do not exist until Step 4.3.
  - Because `npm run typecheck` (`tsc --noEmit`) compiles `tests/` in Step 4.2, importing `CreditService` or `QueueEngine` from `pg-concurrency.test.ts` causes Step 4.2 to fail compilation. Conversely, if `pg-concurrency.test.ts` only tests raw SQL/adapter calls in Step 4.2, CI's `postgres:16-alpine` integration job never exercises the real Step 4.3 `CreditService` and `QueueEngine` concurrency transactions.
  - Additionally, Step 4.2 does not define which repository operations live on `StorageAdapter` / `TransactionalUnitOfWork` versus orchestration in Step 4.3 services.
- **Actionable Fix Recommendation**:
  1. Move `tests/integration/pg-concurrency.test.ts` from Step 4.2 to Step 4.3 so it tests the real `CreditService` and `QueueEngine` against `PostgresStorageAdapter` (`pg.Pool`).
  2. Explicitly specify the `StorageAdapter` / `TransactionalUnitOfWork` method contract in Step 4.2 (e.g., `runInTransaction`, `lockCreditAccount`, `claimNextQueuedJobRow`, `reclaimExpiredJobRows`, CRUD/ledger/idempotency/rate-limit repository methods) so Step 4.2 and Step 4.3 implementers share a locked interface boundary.

---

### ARCH-02 `[BLOCKER]` — `Dockerfile` (`output: 'standalone'`) and `docker-compose.yml` Cannot Boot `web + worker + postgres`

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.1 (`Standardized package.json Scripts`), Section 3, Step 4.1 (`next.config.ts`, `Dockerfile`, `docker-compose.yml`) and Step 4.2 (`migrate.ts`, `seed-data.ts`).
- **Root Cause & Concrete Failure Scenario**:
  - `INITIAL_BRIEF.md` requires one-command `docker compose up` (`web + worker + postgres`). Two fatal runtime gaps exist in the current plan:
    1. **Standalone Image Incompatible with Worker**: Step 4.1 enables `output: 'standalone'` in `next.config.ts` while running `worker` via `npm run worker` (`tsx src/worker/main.ts`). A standard Next.js standalone runner image copies only `.next/standalone` and `.next/static` and omits `tsx`, `src/worker/`, `src/core/`, and `drizzle/`. Starting the `worker` container from that image crashes immediately (`tsx: not found` or missing `src/worker/main.ts`).
    2. **Missing Automatic Migration & Idempotent Seed Bootstrap**: Neither `docker-compose.yml` nor the `web`/`worker` entrypoints run `npm run db:migrate` or seed initial workspaces (`tenant_cloudpulse`, `tenant_metricforge`) into PostgreSQL. On a fresh `postgres:16-alpine` volume, `web` and `worker` boot against an empty database and immediately crash with `relation "job_queue" does not exist` / `relation "tenants" does not exist`.
- **Actionable Fix Recommendation**:
  1. Design `Dockerfile` with explicit multi-stage targets: `web` (copying `.next/standalone`, `.next/static`, and `public/` if present, starting via `node server.js` on `PORT=3101`) and `worker` (retaining `node_modules` with `tsx`, `src/core/`, `src/worker/`, `drizzle/`, `tsconfig.json`, and `package.json`).
  2. Add an idempotent PostgreSQL seed script (`src/core/storage/postgres/seed.ts`, exposed as `"db:seed": "tsx src/core/storage/postgres/seed.ts"` in `package.json`) and a one-shot `migrate` service in `docker-compose.yml` (using the `worker` target to run `npm run db:migrate && npm run db:seed`) that both `web` and `worker` depend on via `condition: service_completed_successfully`.

---

### ARCH-03 `[BLOCKER]` — `AppDatabase = PgDatabase<PgQueryResultHKT, typeof schema>` Fails Strict TypeScript Assignability & Dev-Only `@electric-sql/pglite` Boundary Risk

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.1 (`Pinned Packages`), Section 3, Step 4.1 (`HR-14`), Step 4.2 (`Core Design & Edge-Case Invariants`, `src/core/storage/postgres/client.ts`, `migrate.ts`).
- **Root Cause & Concrete Failure Scenario**:
  - In `drizzle-orm` under TypeScript `strict: true`, `PgDatabase<TQueryResult, TFullSchema>` is invariant in `TQueryResult` (due to nested `transaction()` signatures). Consequently, neither `NodePgDatabase<typeof schema>` (`PgDatabase<NodePgQueryResultHKT, ...>`) nor `PgliteDatabase<typeof schema>` (`PgDatabase<PgliteQueryResultHKT, ...>`) is assignable to `PgDatabase<PgQueryResultHKT, typeof schema>`, causing `npm run typecheck` to fail in Step 4.2.
  - Furthermore, Step 4.1 correctly mandates that `@electric-sql/pglite` is a dev-only dependency never imported by runtime app code, yet Step 4.2 does not explicitly restrict `src/core/storage/postgres/migrate.ts` to `drizzle-orm/node-postgres/migrator` (and Section 2.1 omits a pinned version range for `@electric-sql/pglite`). Importing `drizzle-orm/pglite/migrator` in `src/core/storage/postgres/migrate.ts` breaks production installs (`npm ci --omit=dev`).
  - Finally, Step 4.1 checks PGlite compatibility on host Node `v26.12.1` (`HR-14`) without defining a contingency if PGlite WASM encounters a Node 26 regression.
- **Actionable Fix Recommendation**:
  1. Define a concrete, compiler-verified `AppDatabase` alias in `src/core/storage/postgres/client.ts` (for example, narrowing via a single documented `PgDatabase<any, typeof schema>` alias or an explicit Drizzle query-runner adapter interface) and add a compile-time assignability test in `tests/unit/storage-parity.test.ts` verifying both `drizzle(pool, { schema })` and `drizzle(pglite, { schema })` pass `tsc --noEmit`.
  2. Explicitly lock `src/core/storage/postgres/migrate.ts` to `drizzle-orm/node-postgres/migrator` only, invoking `drizzle-orm/pglite/migrator` exclusively inside `tests/unit/storage-parity.test.ts`.
  3. Pin `@electric-sql/pglite` to an explicit semver range in Section 2.1 and document a local fallback strategy in Step 4.1/4.2 if PGlite WASM fails on Node `v26.12.1` (e.g., verify SQL DDL via `drizzle-kit generate` + static SQL assertions locally while gating full PostgreSQL execution on CI `postgres:16-alpine`).

---

### ARCH-04 `[MAJOR]` — Missing `src/core/` Services for Monitors CRUD, Overview KPIs, Competitor Radar & Signal Queries

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.2 (`Locked Module Map`), Section 2.5 (Routes #5, #6–#8, #14, #15), Section 3, Steps 4.3–4.6.
- **Root Cause & Concrete Failure Scenario**:
  - Step 4.6 mandates that every `route.ts` "delegates all domain logic to `src/core/`". However, Section 2.2 and Steps 4.2–4.5 define domain services only for `tenant`, `credits`, `queue`, `connectors`, `ai`, and `crm`.
  - No `src/core/` service exists for:
    - Monitor CRUD, weighted cost enrichment, and `targetUrl` SSRF checks (`GET /api/monitors`, `POST /api/monitors`, `PATCH /api/monitors/[id]`);
    - Overview KPI calculation, 14-day signal-volume series, source-mix distribution, queue health counts, and top-5 high-intent list (`GET /api/overview`);
    - Competitor mention velocity, switching-intent spikes, comparison chart series, and pain-point cluster aggregation (`GET /api/competitors`);
    - Signal inbox filtering and triage/lead join enrichment (`GET /api/signals`).
  - Without dedicated core services, Step 4.6 must either push domain/aggregation logic into Next.js `src/app/api/*/route.ts` handlers (violating `AGENTS.md`'s framework-agnostic `src/core/` boundary) or create unlisted files outside the locked module map.
- **Actionable Fix Recommendation**:
  - Add `src/core/monitors/service.ts` (monitor CRUD + SSRF validation + enriched signal inbox queries) and `src/core/analytics/service.ts` (overview KPIs/time-series + competitor radar velocity/cluster aggregation) to Section 2.2 and assign them to Step 4.4 (or Step 4.5, preserving zero file overlap between Steps 4.4 and 4.5), accompanied by unit tests verifying Overview KPI formulas and Competitor cluster calculations.

---

### ARCH-05 `[MAJOR]` — Undefined Session Context Resolution in `STORAGE_DRIVER=postgres` Mode & `next/headers` Incompatibility with Vitest Route Tests

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.4, Section 2.5 (Routes #2–#4, #11), Section 3, Step 4.6 (`src/lib/api/session.ts`, `tests/unit/api-route-handlers.test.ts`).
- **Root Cause & Concrete Failure Scenario**:
  - **PostgreSQL Session Context Gap**: None of the 13 PostgreSQL tables store demo session preferences (`activeTenantId`, `activeRole`). Step 4.6 does not define how `src/lib/api/session.ts` resolves and persists `PATCH /api/session` when `STORAGE_DRIVER=postgres`. Routing Postgres requests through `MemorySessionStore` risks instantiating seeded `MemoryWorld` objects or accidentally serving in-memory data instead of Postgres.
  - **Vitest `next/headers` Crash**: Step 4.6 runs `tests/unit/api-route-handlers.test.ts` by invoking Next.js Route Handlers directly with Web `Request` objects in Vitest. If `src/lib/api/session.ts` calls `await cookies()` or `await headers()` from `next/headers`, direct Vitest invocation throws `cookies was called outside a request scope` at runtime.
  - **Postgres Mode `POST /api/jobs/process` Ambiguity**: Section 2.5 Route #11 describes `POST /api/jobs/process` for `memory` mode & deterministic tests without defining whether it is allowed or disabled in `STORAGE_DRIVER=postgres` mode (where `src/worker/` owns polling).
- **Actionable Fix Recommendation**:
  1. Explicitly mandate in Step 4.6 that `src/lib/api/session.ts` parses `sf_demo_session` and `x-demo-session-id` directly from the incoming `Request` (`request.headers.get('cookie')` and `request.headers.get('x-demo-session-id')`) and sets `Set-Cookie` on the returned `Response`, avoiding `next/headers` so Route Handlers execute natively in both Next.js 15 and Vitest.
  2. Define `STORAGE_DRIVER=postgres` session handling explicitly: persist `{ activeTenantId, activeRole }` in a lightweight HttpOnly cookie (or tiny preference-only map) and resolve all storage calls through the singleton `PostgresStorageAdapter` without allocating a `MemoryWorld`.
  3. Specify `POST /api/jobs/process` behavior in `postgres` mode explicitly (e.g., either permitted for `Owner`/`Analyst` manual single-tick drain using the same `QueueProcessor`, or returning `409`/`403` when `STORAGE_DRIVER=postgres` unless explicitly enabled).

---

### ARCH-06 `[MAJOR]` — Canonical Enum & Pricing Placement Risks Forward References or Circular Dependencies Between Step 4.2 and Steps 4.3–4.5

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.2, Section 2.3, Section 3, Step 4.2 (`src/core/storage/types.ts`, `seed-data.ts`) vs Steps 4.3–4.5 (`tenant/types.ts`, `credits/pricing.ts`, `queue/types.ts`, `connectors/types.ts`, `ai/schema.ts`, `crm/types.ts`).
- **Root Cause & Concrete Failure Scenario**:
  - Step 4.2 authors `src/core/storage/types.ts`, `postgres/schema.ts`, and `seed-data.ts`, all of which require the 8 canonical domain enums (`Role`, `SignalSource`, `JobStatus`, `BuyingStage`, `Priority`, `LeadStage`, `ReservationStatus`, `LedgerEntryType`) and weighted credit cost constants (for seeded `job_queue.credit_cost` and `ai_triages.credit_cost`). Yet `tenant/types.ts`, `credits/pricing.ts`, `queue/types.ts`, `connectors/types.ts`, `ai/schema.ts`, and `crm/types.ts` are not created until Steps 4.3–4.5.
  - Implementing Step 4.2 without a single lower-layer home for these constants forces either forward imports (breaking Step 4.2 `tsc --noEmit`), duplicated enum/pricing definitions (risking drift), or circular imports (`credits -> storage -> credits`).
  - Similarly, Step 4.1 (`src/core/shared/logger.ts`) and Step 4.5 (`src/core/ai/sanitizer.ts`) both independently specify secret redaction (`sk-*`, `Bearer *`, explicit secret arrays), creating avoidable duplication across security-critical scrubbing logic.
- **Actionable Fix Recommendation**:
  - Place canonical domain enums in `src/core/shared/domain-types.ts`, weighted integer credit costs in `src/core/shared/pricing.ts`, and `sanitizeText` in `src/core/shared/sanitizer.ts` in Step 4.1. Have `src/core/storage/*` (Step 4.2) and domain modules (Steps 4.3–4.5) import and re-export from `src/core/shared/` so the dependency DAG remains strictly acyclic and zero constants are duplicated.

---

### ARCH-07 `[MAJOR]` — Drizzle Schema & Seed Defects: Missing `ON DELETE SET NULL` on `reservation_id` FKs, Unwired `allow_http_feed` Column & Static Seed `monthly_period` Risk

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.3 (`Synthetic English B2B Seed Workspaces`), Section 2.4 (Tables 2, 4, 5, 7, 9, 10, 11), Section 2.5 (Routes #7, #8, #24), Section 3, Step 4.2 (`drizzle/0000_initial.sql`).
- **Root Cause & Concrete Failure Scenario**:
  1. **FK Cascade Failure**: Tables 5 (`credit_ledger`), 7 (`job_queue`), and 10 (`ai_triages`) define `reservation_id` as a nullable FK to `credit_reservations.id` without an `ON DELETE` action (defaulting to `NO ACTION`). When deleting a `tenants` row during test teardown or Postgres demo reset, `ON DELETE CASCADE` deletes sibling child tables in arbitrary order; if `credit_reservations` is deleted before referencing rows in `credit_ledger`, `job_queue`, or `ai_triages`, PostgreSQL raises `23503 foreign_key_violation`.
  2. **Dead / Contradictory `allow_http_feed` Flag**: Table 2 (`tenant_settings`) defines `allow_http_feed` with default `false`, yet neither `PATCH /api/workspace/settings`, `/workspace` UI, `POST /api/monitors`, nor `http_feed` exposes or enforces it. If checked by `http_feed`, custom feeds are permanently locked out with no toggle; if unchecked, it is a misleading security flag.
  3. **Missing Enum `CHECK` Constraints & Migration Journal Note**: `tenant_settings.updated_by_role`, `credit_reservations.reference_type`, `job_queue.job_type`, `signals.source`, and `ai_triages.human_approved_by_role` lack `CHECK` constraints (unlike `monitors.source` and `crm_audit_logs.actor_role`). Also, `drizzle-kit generate` creates random migration names unless `--name initial` is passed (`drizzle-kit generate --name initial`), and `drizzle/meta/_journal.json` must be generated by `drizzle-kit` rather than hand-written.
  4. **Clock-Dependent Seed `monthly_period` & `monthly_spent`**: Section 2.3 does not require `seed-data.ts` to derive `credit_accounts.monthly_period` from the injected `Clock` and reconcile `monthly_spent` with current-month seeded `commit` ledger rows. Hardcoding `'2026-12'` will silently roll over and zero `monthly_spent` on month boundaries (only 2 days away from `2026-12-30`).
- **Actionable Fix Recommendation**:
  1. Add `onDelete: 'set null'` to `reservation_id` FKs in `credit_ledger`, `job_queue`, and `ai_triages`, and add the missing enum `CHECK` constraints on Tables 2, 4, 7, 9, and 10.
  2. Decide `allow_http_feed` explicitly: either wire `allowHttpFeed` through `PATCH /api/workspace/settings`, `/workspace` UI, and `http_feed` enforcement, or remove the column if `http_feed` is governed solely by RBAC + SSRF checks.
  3. Require `seed-data.ts` to accept `now: Date` from `Clock`, compute `monthly_period` dynamically (`YYYY-MM` UTC), and reconcile seeded `monthly_spent` against current-month committed entries. Specify `npm run db:generate -- --name initial` in Step 4.2.

---

### ARCH-08 `[MAJOR]` — Toolchain & Build Traps: ESLint 9 Flat Config (`@eslint/eslintrc` + Ignores + Relative Imports), Vitest `@/` Alias & Next.js 15 `/triage` `useSearchParams` `<Suspense>`

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 2.1 (`Pinned Packages`), Section 3, Step 4.1 (`eslint.config.mjs`, `vitest.config.ts`), Step 4.8 (`src/app/triage/page.tsx`).
- **Root Cause & Concrete Failure Scenario**:
  1. **ESLint 9 + `eslint-config-next@15.5.31`**: `eslint-config-next@15.x` exports legacy `.eslintrc` configs and requires `@eslint/eslintrc` (`FlatCompat`) in `eslint.config.mjs`, which is missing from Section 2.1's pinned packages. Furthermore, `eslint .` without global `ignores` for `.next/**`, `drizzle/**`, `artifacts/**`, `portfolio-media/**`, `playwright-report/**`, and `test-results/**` fails on generated `.next/` artifacts whenever `npm run lint` runs after `npm run build`. Also, Step 4.1's `no-restricted-imports` rule blocks `@/app/*`, `@/components/*`, `@/lib/*` but does not block relative escapes (`../lib/*`, `../../lib/*`, `**/app/**`, `**/components/**`, `**/lib/**`).
  2. **Vitest `@/*` Alias & Playwright Exclusion**: Step 4.1 does not specify configuring `resolve.alias` (`@ -> ./src`) or excluding `tests/{e2e,api,evals}/` in `vitest.config.ts`. Without `@/` alias resolution, Step 4.6 (`api-route-handlers.test.ts`) and Step 4.7 (`byok-client-boundary.test.ts`) fail in Vitest on Next.js `@/` imports.
  3. **Next.js 15 `useSearchParams()` Build Error**: Step 4.8 specifies that `/triage` honors `?competitor=`, but does not require `src/app/triage/page.tsx` to read Next.js 15 async `searchParams: Promise<{ competitor?: string }>` on the server or wrap a `useSearchParams()` client child in `<Suspense>`. Rendering `useSearchParams()` without `<Suspense>` fails `npm run build` in Next.js 15.
- **Actionable Fix Recommendation**:
  1. Add `@eslint/eslintrc` to Section 2.1 devDependencies; require `FlatCompat`, full build/output `ignores`, and relative-path `no-restricted-imports` patterns in Step 4.1's `eslint.config.mjs`.
  2. Specify `resolve: { alias: { '@': path.resolve(__dirname, 'src') } }` and explicit `include`/`exclude` globs (excluding Playwright directories) in Step 4.1's `vitest.config.ts`.
  3. Specify in Step 4.8 that `src/app/triage/page.tsx` awaits `searchParams: Promise<{ competitor?: string }>` and passes `initialCompetitor` to `TriageView` (or wraps `useSearchParams()` in `<Suspense>`).

---

### ARCH-09 `[MAJOR]` — `scripts/delivery-audit.sh` Will False-Fail on Committed `AGENTS.md`, Self-Regexes & Test Fixtures Without Explicit Path Scoping

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 3, Step 4.10 (`scripts/delivery-audit.sh`).
- **Root Cause & Concrete Failure Scenario**:
  - Step 4.10 instructs `scripts/delivery-audit.sh` to scan `git ls-files` for hardcoded secrets, personal absolute paths, local proxy addresses, forbidden backdoor patterns, Redis/BullMQ references, and BYOK storage usage.
  - However, already-committed `AGENTS.md` literally contains policy examples for personal home-directory prefixes, local proxy `127.0.0.1:7890`, and `kill-switch`; `scripts/delivery-audit.sh` itself contains the regex patterns it checks; `docs/orca-runs/` documents architecture rules; and `tests/` contains synthetic `sk-test-*` API keys, SSRF test URLs (`http://127.0.0.1`), and `localStorage` boundary test strings.
  - Without explicit per-check path scoping and safe regex anchoring, `./scripts/delivery-audit.sh` will immediately false-fail on legitimate tracked repository files and block Step 4.10 and CI `quality-and-audit`.
- **Actionable Fix Recommendation**:
  - Lock explicit per-check scopes and false-positive-safe patterns in Step 4.10:
    - Personal paths (Check #2): match concrete usernames (`/(Users|home)/[A-Za-z0-9._-]+`, excluding `...` documentation placeholders in `AGENTS.md` and excluding `scripts/delivery-audit.sh` itself).
    - Local proxies (Check #3): scan `src/`, `scripts/` (excluding `delivery-audit.sh`), `.env.example`, `docker-compose.yml`, `Dockerfile`, `orca.yaml`, `.github/`.
    - Secrets (Check #1): match realistic provider token shapes while explicitly excluding synthetic `sk-test-*` / `test-placeholder` literals inside `tests/`.
    - Backdoors (#4), framework imports (#5), and BYOK storage (#9): scope strictly to `src/` (and `src/core` + `src/worker` for #5).
    - Redis/BullMQ (#6): scope strictly to `package.json`, `package-lock.json`, `docker-compose.yml`, `Dockerfile`, and `src/`.

---

### ARCH-10 `[MINOR]` — Layer 3 BYOK Refund Determinism vs SSRF Guard & Slice 5 Media / CI Playwright Setup Details

- **Reference**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` — Section 3, Step 4.9 (Layer 3 AI Output Evals) and Step 4.10 (`.github/workflows/ci.yml`, `scripts/capture-portfolio-media.ts`, `Step Verification Commands`).
- **Root Cause & Concrete Failure Scenario**:
  1. **Layer 3 BYOK Refund vs SSRF Pre-Flight**: Step 4.9 Layer 3 tests "invalid BYOK endpoint scrubbed error + exact credit refund" against the live Next.js server (`127.0.0.1:3101`). Because SSRF validation blocks `http://` and loopback/private hosts at pre-flight (`422 SSRF_BLOCKED`, before any credit reservation occurs), Playwright cannot point `x-byok-base-url` at a local mock HTTP server to test mid-stream `401`/`500` refund, while calling an external HTTPS host makes Playwright network-dependent and flaky. In addition, the plan does not clarify whether a DNS `ENOTFOUND` failure (e.g., RFC 2606 `https://nonexistent.invalid/v1`) maps to `422 SSRF_BLOCKED` (pre-flight) or `502 UPSTREAM_ERROR` (post-reserve).
  2. **Slice 5 Media Deliverables & CI Browser Install**: Step 4.10 omits the exact gitignored asset filenames required by `INITIAL_BRIEF.md` (`card4-cover-light.png`, `card4-cover-dark.png`, `card4-architecture-qa.png`, `card4-demo-video.mp4`), omits the local gitignored portfolio showcase copy draft listed in `INITIAL_BRIEF.md` Slice 5 (which must stay strictly in gitignored `portfolio-media/` with zero marketplace vocabulary in tracked files), omits running `npm run media:capture` in Step 4.10's local verification, and does not explicitly list `npx playwright install --with-deps chromium` in `.github/workflows/ci.yml` (`build-and-playwright`).
- **Actionable Fix Recommendation**:
  1. Specify `ssrf.ts` `ENOTFOUND` error mapping explicitly (`422 SSRF_BLOCKED` vs `502 UPSTREAM_ERROR`) and align Layer 3 Playwright expectations accordingly: Layer 3 asserts Zero-Key golden evals + pre-flight BYOK SSRF rejection (`422`, zero credit deduction, zero key echo), while `tests/unit/ai-triage-byok.test.ts` (via injected `FetchFn`) deterministically proves mid-stream BYOK `401`/`500`/timeout/Zod-error/abort atomic credit refunds without external network flakiness or production SSRF bypasses.
  2. List the exact gitignored `portfolio-media/` asset filenames and local showcase copy draft in Step 4.10, include `npm run media:capture` in Step 4.10 local verification, and explicitly include `npx playwright install --with-deps chromium` in `.github/workflows/ci.yml`.

---

VERDICT: REVISE
