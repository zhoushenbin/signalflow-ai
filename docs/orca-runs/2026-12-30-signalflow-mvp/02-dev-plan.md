# Step 2C — Revised Atomic Deep-Tier Development Plan & Frozen Engineering Contract

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Repository**: `signalflow-ai` (greenfield)
- **Worktree Branch**: `zhoushenbin/signalflow-mvp` (base `main@50ca51f`)
- **Pipeline Tier**: **Deep Tier**
- **Stage**: Step 2C — Plan Reviser (Arbitrated Revision Incorporating `T-01` through `T-20`)
- **Date**: 2026-12-30
- **Truth Sources**: `AGENTS.md`, `INITIAL_BRIEF.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, `01-context-and-spec.md`, `01-research-arch-dataflow.md`, `01-research-ui-api-security.md`, `02-plan-review.md`

---

## 1. Scope, Non-Goals & High-Risk Triggers

### 1.1 Confirmed Scope
1. **Dual-Mode Single Codebase**:
   - **Zero-DB Live Demo Mode (`STORAGE_DRIVER=memory`, default)**: Zero login required; per-session isolated state (`sf_demo_session` HttpOnly cookie + `x-demo-session-id` API test header; bounded LRU max `200` sessions / `60m` idle TTL anchored via `Symbol.for('signalflow.sessionStore')` on `globalThis`); pre-seeded with 2 synthetic English B2B workspaces (`CloudPulse DevTools` and `MetricForge Analytics`), 3 switchable RBAC roles (`Owner`, `Analyst`, `Viewer`), and 1-click `Reset Demo`.
   - **Self-Hosted Production Mode (`STORAGE_DRIVER=postgres`)**: PostgreSQL 16 + Drizzle ORM + SQL migrations + idempotent startup seed + `FOR UPDATE SKIP LOCKED` transactional job queue (strictly zero Redis) + standalone background worker daemon (`src/worker/`, `npm run worker`) + multi-stage `Dockerfile` (`web` + `worker`) & 4-service `docker-compose.yml` (`postgres + migrate + web + worker`).
2. **Framework-Agnostic Core (`src/core/`) & Standalone Worker (`src/worker/`)**:
   - Zero aliased or relative imports from `next`, `next/*`, `react`, `react-dom`, `src/app/*`, `src/components/*`, or `src/lib/*`, and zero `@electric-sql/pglite` / `drizzle-orm/pglite` imports anywhere under `src/` (enforced by ESLint `no-restricted-imports` and `scripts/delivery-audit.sh`).
3. **Five Credit & Execution Guardrails**:
   - Weighted integer credit cost table per signal source and AI action;
   - Atomic 2-phase reserve -> commit / refund accounting with zero negative balance drift under concurrency;
   - Owner-configurable hard per-run and monthly credit caps;
   - Signal deduplication (`tenant_id + source + external_id`) and API `Idempotency-Key` deduplication with SHA-256 request fingerprinting;
   - Sliding-window rate limiting, SSRF URL safety validation, bounded exponential backoff, and dead-letter transition with automatic credit refund.
4. **Streaming AI Triage (Zero-Key + Memory-Only BYOK) & HITL CRM**:
   - SSE streaming triage (`POST /api/signals/[id]/triage/stream`) with deterministic Zero-Key mode and browser-tab-memory-only OpenAI-compatible BYOK mode;
   - Strict Zod `TriageResultSchema` validation, intent-to-priority consistency invariants, zero placeholder leaks, and atomic credit refund on stream error/abort;
   - CRM pipeline state machine (`New -> Qualified -> Contacted -> Booked -> Archived`), explicit human-in-the-loop reply approval/copy confirmation audit trail (never auto-posting), and RFC-4180 formula-injection-safe CSV & JSON export.
5. **6-Page Responsive SaaS UI (Port `3101`, Light & Dark Modes)**:
   - `/` Overview, `/monitors` Monitors & Jobs, `/competitors` Competitor Radar, `/triage` AI Lead Triage, `/pipeline` CRM Pipeline, `/workspace` Credits & Workspace; Desktop Sidebar + Mobile Bottom Navigation (`390x844` zero horizontal overflow).
6. **Full Verification Pyramid, CI & Local Showcase Media Script**:
   - Vitest unit, concurrency, and dual-storage parity (`MemoryStorageAdapter` + `PostgresStorageAdapter` on `@electric-sql/pglite` locally + `postgres:16-alpine` service container in CI);
   - Playwright 3-layer suite (UI E2E POM, API Contract & Security, AI Output Evals);
   - POSIX-portable `scripts/delivery-audit.sh`, `.github/workflows/ci.yml`, `orca.yaml`, `.worktreeinclude`, `README.md`, and `scripts/capture-portfolio-media.ts` writing strictly to gitignored `portfolio-media/`.

### 1.2 Explicit Non-Goals
- OAuth/SSO authentication flows or real user accounts.
- Real Stripe or paid billing integrations.
- Autonomous social-media posting or CAPTCHA/anti-bot circumvention.
- Redis, BullMQ, RabbitMQ, or any external message broker.
- Automated `git push`, cloud host provisioning, or external deployment.

### 1.3 Five High-Risk Triggers Justifying Deep Tier
1. **Database DDL & Migrations**: 13-table PostgreSQL 16 Drizzle schema with CHECK/UNIQUE/FK constraints, partial queue indexes, and generated SQL migrations (`drizzle/`).
2. **Atomic Multi-Tenant Credit Ledger & Concurrency**: 2-phase reserve/commit/refund accounting with `SELECT ... FOR UPDATE` (PostgreSQL) and `AsyncMutex` + snapshot rollback (Memory), ensuring zero negative balance drift and exact ledger sum reconciliation under parallel requests.
3. **Transactional Job Queue (`FOR UPDATE SKIP LOCKED`)**: Fencing-token lease claims (`worker_id` + `attempts`), stale-lock sweeper, bounded exponential backoff, dead-letter refund, paid manual retry semantics, and Memory/Postgres parity.
4. **Server-Side RBAC & Multi-Tenant Isolation**: Strict server-side `403 Forbidden` enforcement (`Owner` vs `Analyst` vs `Viewer`) and `404 Not Found` cross-tenant isolation across all API endpoints.
5. **BYOK Secret Zero-Leakage, SSRF Defense & Export Safety**: Tab-memory-only BYOK key handling, secret-scrubbed logs/errors/SSE events, strict HTTPS + IPv4/IPv6/DNS SSRF validator, and RFC-4180 CSV formula-injection neutralization.

---

## 2. Frozen Architecture, Schema & API Contract

### 2.1 Locked Toolchain, Dependency Pins & Port Standardization
- **Standard Local Port**: **`3101`** across `package.json`, `playwright.config.ts`, `Dockerfile`, `docker-compose.yml`, `.env.example`, and `orca.yaml`.
- **Docker & CI Node Baseline**: `node:22-alpine` / Node `22` LTS; verified locally on host Node `v26.12.1` and macOS `bash 3.2` / BSD `grep`.
- **Pinned Packages**:
  - Runtime: `next@^15.5.31`, `react@^19.2.9`, `react-dom@^19.2.9`, `react-is@^19.3.1`, `tailwindcss@^4.3.5`, `@tailwindcss/postcss@^4.3.5`, `recharts@^3.11.3`, `lucide-react@^1.96.0`, `next-themes@^0.4.6`, `@radix-ui/react-dialog`, `@radix-ui/react-select`, `@radix-ui/react-tabs`, `@radix-ui/react-switch`, `@radix-ui/react-tooltip`, `@radix-ui/react-slot`, `zod@^3.25.76`, `drizzle-orm@^0.45.4`, `pg@^8.23.1`
  - Dev / Test: `typescript@^5.9.3`, `eslint@^9.39.5`, `@eslint/eslintrc@^3.3.1`, `eslint-config-next@^15.5.31`, `@types/node`, `@types/react`, `@types/react-dom`, `@types/pg`, `drizzle-kit@^0.31.4` (compatible with `drizzle-orm@0.45.x`), `@electric-sql/pglite@^0.3.14` (or latest verified `0.3.x` semver range during Step 4.1 install; dev-only for local Postgres SQL/migration tests; never imported anywhere under `src/`), `tsx@^4.23.18`, `vitest@^3.2.7`, `@playwright/test@^1.66.1`
- **Standardized `package.json` Scripts**:
  - `dev`: `next dev -p 3101 -H 127.0.0.1`
  - `build`: `next build`
  - `start`: `next start -p ${PORT:-3101} -H 0.0.0.0`
  - `worker`: `tsx src/worker/main.ts`
  - `typecheck`: `tsc --noEmit`
  - `lint`: `eslint .`
  - `db:generate`: `drizzle-kit generate`
  - `db:migrate`: `tsx src/core/storage/postgres/migrate.ts`
  - `db:seed`: `tsx src/core/storage/postgres/seed.ts`
  - `test:unit`: `vitest run tests/unit`
  - `test:integration`: `vitest run tests/integration`
  - `test:e2e`: `playwright test`
  - `audit:delivery`: `bash scripts/delivery-audit.sh`
  - `media:capture`: `tsx scripts/capture-portfolio-media.ts`

### 2.2 Locked Module Map & Acyclic Dependency Boundary

```text
src/
├── core/                         # 100% framework-agnostic (ZERO next/react/app/components/lib imports; ZERO pglite imports under src/)
│   ├── shared/                   # domain-types.ts, pricing.ts, sanitizer.ts, clock.ts, ids.ts, errors.ts, logger.ts, ssrf.ts
│   ├── storage/                  # types.ts, seed-data.ts, factory.ts
│   │   ├── memory/               # mutex.ts, session-store.ts, adapter.ts
│   │   └── postgres/             # schema.ts, client.ts, migrate.ts, seed.ts, adapter.ts
│   ├── tenant/                   # types.ts, rbac.ts, service.ts
│   ├── credits/                  # pricing.ts (re-export), types.ts, idempotency.ts, rate-limit.ts, service.ts
│   ├── queue/                    # types.ts, backoff.ts, engine.ts, processor.ts
│   ├── monitors/                 # service.ts (monitor CRUD, targetUrl SSRF + allow_http_feed, weighted cost, enriched listSignals)
│   ├── analytics/                # service.ts (Overview KPIs/series/source-mix/queue-health/top-5; Competitor Radar metrics/clusters)
│   ├── connectors/               # types.ts, registry.ts, demo-fixtures.ts, demo-connectors.ts, http-feed.ts
│   ├── ai/                       # schema.ts, zero-key-engine.ts, byok-client.ts, service.ts (uses core/shared/sanitizer.ts)
│   ├── crm/                      # types.ts, state-machine.ts, export.ts, service.ts
│   └── index.ts                  # Framework-agnostic barrel exports
├── worker/                       # Standalone background daemon (ZERO next/react/app/components/lib imports)
│   ├── config.ts                 # Env parser (poll interval, lease duration, heartbeat, shutdown grace)
│   ├── runner.ts                 # Poll loop, lease renewal heartbeat, stale-lock sweep, shutdown
│   └── main.ts                   # CLI entrypoint handling SIGINT / SIGTERM
├── lib/                          # Next.js-specific runtime & browser glue
│   ├── api/                      # session.ts, http.ts, memory-worker.ts
│   └── client/                   # api-client.ts, session-context.tsx, byok-context.tsx, formatters.ts
├── components/                   # React UI components & local Radix primitives
│   ├── ui/                       # button, card, badge, input, textarea, dialog, select, tabs, switch, tooltip, skeleton, client-chart-container
│   ├── shell/                    # theme-provider.tsx, app-shell.tsx
│   ├── overview/                 # overview-view.tsx
│   ├── monitors/                 # monitors-view.tsx
│   ├── competitors/              # competitors-view.tsx
│   ├── triage/                   # triage-view.tsx
│   ├── pipeline/                 # pipeline-view.tsx
│   └── workspace/                # workspace-view.tsx
└── app/                          # Next.js 15 App Router pages & thin REST/SSE Route Handlers
    ├── globals.css, layout.tsx, page.tsx
    ├── monitors/page.tsx, competitors/page.tsx, triage/page.tsx, pipeline/page.tsx, workspace/page.tsx
    └── api/**                    # 22 route.ts files (25 contract endpoints / 26 HTTP method handlers)
```

### 2.3 Canonical Domain Enums, Pricing & Seed Baselines
- All 8 canonical domain enums & const tuples live in `src/core/shared/domain-types.ts` (so storage, credits, queue, monitors, analytics, connectors, AI, and CRM form a strictly acyclic graph):
  - `Role`: `'Owner' | 'Analyst' | 'Viewer'`
  - `SignalSource`: `'reddit' | 'github_issues' | 'hacker_news' | 'product_hunt' | 'web_community' | 'http_feed'`
  - `JobStatus`: `'queued' | 'running' | 'completed' | 'failed' | 'dead_letter' | 'canceled'`
  - `BuyingStage`: `'awareness' | 'consideration' | 'evaluation' | 'decision'` *(UI formats display labels cleanly; wire/DB values are strictly lowercase)*
  - `Priority`: `'low' | 'medium' | 'high' | 'urgent'` *(UI formats display labels cleanly; wire/DB values are strictly lowercase)*
  - `LeadStage`: `'New' | 'Qualified' | 'Contacted' | 'Booked' | 'Archived'`
  - `ReservationStatus`: `'reserved' | 'committed' | 'refunded'`
  - `LedgerEntryType`: `'grant' | 'reserve' | 'commit' | 'refund' | 'adjustment'`
- **Weighted Integer Credit Cost Table (`src/core/shared/pricing.ts`; re-exported via `src/core/credits/pricing.ts`)**:
  - Sources: `reddit: 3`, `github_issues: 2`, `hacker_news: 2`, `product_hunt: 3`, `web_community: 4`, `http_feed: 3`
  - AI Actions: `ai_triage: 2`, `ai_draft_reply: 1`
- **Synthetic English B2B Seed Workspaces (`src/core/storage/seed-data.ts`)**:
  - Accepts `now: Date` from `Clock`, computes `credit_accounts.monthly_period` (`YYYY-MM` UTC) and signal/job timestamps dynamically relative to `now`, reconciles `monthly_spent` identically with current-month seeded `commit` ledger rows, and defaults `allow_http_feed = false` for both workspaces.
  - `tenant_cloudpulse` (**CloudPulse DevTools**, slug `cloudpulse-devtools`, competitors `TraceGrid`, `AlertStack`, `LogVault`): `available_balance = 250`, `reserved_balance = 0`, `per_run_credit_cap = 25`, `monthly_credit_cap = 500`, `rate_limit_per_minute = 20`, `low_balance_threshold_pct = 20`, `allow_http_feed = false`. Seeded with 5 monitors, 5 jobs (`3 completed`, `1 failed`, `1 dead_letter`), 12 signals distributed across the last 14 days, 5 triages (leaving 7 untriaged signals ready for live streaming triage), 5 CRM leads across all 5 stages, and reconciled `credit_ledger` (`SUM(delta_available) === 250`, `SUM(delta_reserved) === 0`).
  - `tenant_metricforge` (**MetricForge Analytics**, slug `metricforge-analytics`, competitors `ChartVortex`, `HeapPulse`, `FunnelIQ`): `available_balance = 120`, `reserved_balance = 0`, `per_run_credit_cap = 15`, `monthly_credit_cap = 300`, `rate_limit_per_minute = 15`, `low_balance_threshold_pct = 20`, `allow_http_feed = false`. Seeded with 4 monitors, 4 jobs (`2 completed`, `1 failed`, `1 dead_letter`), 9 signals, 3 triages, 4 CRM leads, and reconciled `credit_ledger` (`SUM(delta_available) === 120`, `SUM(delta_reserved) === 0`).
- **Overview KPI Formulas**:
  - `activeSignals`: total signals for active tenant.
  - `qualifiedLeads`: count of tenant `crm_leads` in `stage IN ('Qualified', 'Contacted', 'Booked')`.
  - `pipelineValueUsd`: sum of `estimated_value_usd` for tenant `crm_leads` where `stage != 'Archived'`.
  - `creditsRemaining`: `credit_accounts.available_balance`.

### 2.4 Exact 13-Table Drizzle PostgreSQL 16 Schema (`src/core/storage/postgres/schema.ts`)

Every tenant-scoped table carries `tenant_id` FK -> `tenants.id` (`ON DELETE CASCADE`) and leading-`tenant_id` indexes.

| # | Table | Primary Key | Key Columns | Constraints & Indexes |
| --- | --- | --- | --- | --- |
| 1 | `tenants` | `id` (`text`) | `slug`, `name`, `industry`, `domain`, `product_summary`, `created_at`, `updated_at` | `UNIQUE(slug)` |
| 2 | `tenant_settings` | `tenant_id` (PK & FK) | `per_run_credit_cap`, `monthly_credit_cap`, `rate_limit_per_minute`, `low_balance_threshold_pct` (default `20`), `allow_http_feed` (default `false`), `updated_by_role`, `updated_at` | `CHECK (per_run_credit_cap >= 1)`, `CHECK (monthly_credit_cap >= per_run_credit_cap)`, `CHECK (rate_limit_per_minute >= 1)`, `CHECK (low_balance_threshold_pct BETWEEN 1 AND 90)`, `CHECK (updated_by_role IN ('Owner','Analyst','Viewer'))` |
| 3 | `credit_accounts` | `tenant_id` (PK & FK) | `available_balance`, `reserved_balance`, `monthly_spent`, `monthly_period` (`YYYY-MM`), `updated_at` | `CHECK (available_balance >= 0)`, `CHECK (reserved_balance >= 0)`, `CHECK (monthly_spent >= 0)` (locked via `SELECT ... FOR UPDATE`) |
| 4 | `credit_reservations` | `id` (`res_*`) | `tenant_id` (FK), `action_type`, `amount`, `status`, `monthly_period`, `reference_type` (`job \| ai_triage`), `reference_id` (`jobId` or unique `treq_*`), `target_signal_id` (nullable `text`, FK -> `signals.id` `ON DELETE SET NULL`), `expires_at` (nullable `timestamptz`), `created_at`, `settled_at` | `CHECK (amount > 0)`, `CHECK (status IN ('reserved','committed','refunded'))`, `CHECK (reference_type IN ('job','ai_triage'))`, `UNIQUE (tenant_id, reference_type, reference_id)`; Partial `UNIQUE INDEX (tenant_id, target_signal_id) WHERE reference_type = 'ai_triage' AND status = 'reserved' AND target_signal_id IS NOT NULL` |
| 5 | `credit_ledger` | `id` (`led_*`) | `tenant_id` (FK), `reservation_id` (nullable FK `ON DELETE SET NULL`), `entry_type`, `delta_available`, `delta_reserved`, `available_after`, `reserved_after`, `action_type`, `actor_role`, `reason`, `metadata` (`jsonb`), `created_at` | Strictly append-only; `CHECK (available_after >= 0)`, `CHECK (reserved_after >= 0)`, `CHECK (entry_type IN ('grant','reserve','commit','refund','adjustment'))`; `INDEX (tenant_id, created_at DESC)` |
| 6 | `monitors` | `id` (`mon_*`) | `tenant_id` (FK), `name`, `source`, `keywords` (`jsonb` `string[]`), `competitors` (`jsonb` `string[]`), `target_url` (nullable `text`), `is_active` (default `true`), `cadence_minutes` (default `60`), `last_run_at`, `created_at`, `updated_at` | `CHECK (source IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed'))`, `CHECK (cadence_minutes >= 5)`; `INDEX (tenant_id, is_active, source)` |
| 7 | `job_queue` | `id` (`job_*`) | `tenant_id` (FK), `monitor_id` (nullable FK `SET NULL`), `job_type` (`monitor_run \| ai_triage_batch`), `status`, `priority` (default `0`), `payload` (`jsonb`), `idempotency_key` (nullable), `reservation_id` (nullable FK `ON DELETE SET NULL`), `retried_by_job_id` (nullable `text`), `credit_cost`, `attempts` (default `0`), `max_attempts` (default `3`), `run_at`, `locked_at`, `lease_expires_at`, `worker_id`, `last_error`, `result_summary` (`jsonb`), `started_at`, `completed_at`, `created_at`, `updated_at` | `CHECK (job_type IN ('monitor_run','ai_triage_batch'))`, `CHECK (status IN ('queued','running','completed','failed','dead_letter','canceled'))`, `CHECK (attempts >= 0 AND max_attempts >= 1 AND attempts <= max_attempts)`, `CHECK (credit_cost >= 0)`; Partial `INDEX (priority DESC, run_at ASC, created_at ASC) WHERE status = 'queued'`; Partial `INDEX (lease_expires_at ASC) WHERE status = 'running'`; `INDEX (tenant_id, created_at DESC)` |
| 8 | `idempotency_keys` | `(tenant_id, scope, key)` | `tenant_id` (FK), `scope`, `key`, `request_hash` (SHA-256 hex), `response_status` (nullable `integer`), `response_body` (nullable `jsonb`), `resource_id`, `created_at`, `expires_at` | Composite PK `(tenant_id, scope, key)`; `INDEX (expires_at)` |
| 9 | `signals` | `id` (`sig_*`) | `tenant_id` (FK), `monitor_id` (nullable FK `SET NULL`), `job_id` (nullable FK `SET NULL`), `source`, `external_id`, `url`, `author`, `community`, `title`, `body`, `matched_keywords` (`jsonb`), `competitor_mentions` (`jsonb`), `engagement_score` (default `0`), `published_at`, `ingested_at` | `CHECK (source IN ('reddit','github_issues','hacker_news','product_hunt','web_community','http_feed'))`, `UNIQUE (tenant_id, source, external_id)`; `INDEX (tenant_id, published_at DESC)`; `INDEX (tenant_id, source, ingested_at DESC)` |
| 10 | `ai_triages` | `id` (`tri_*`) | `tenant_id` (FK), `signal_id` (FK `CASCADE`), `intent_score` (`0..100`), `buying_stage`, `priority`, `confidence` (`real` `0..1`), `pain_points` (`jsonb`), `recommended_angle`, `human_review_draft_reply`, `edited_draft_reply` (nullable), `model_mode` (`zero_key \| byok`), `model_id`, `credit_cost`, `reservation_id` (nullable FK `ON DELETE SET NULL`), `human_approved_at`, `human_approved_by_role`, `reply_copied_at`, `created_at`, `updated_at` | `UNIQUE (tenant_id, signal_id)`; `CHECK (intent_score BETWEEN 0 AND 100)`, `CHECK (confidence >= 0 AND confidence <= 1)`, `CHECK (buying_stage IN ('awareness','consideration','evaluation','decision'))`, `CHECK (priority IN ('low','medium','high','urgent'))`, `CHECK (model_mode IN ('zero_key','byok'))`, `CHECK (human_approved_by_role IS NULL OR human_approved_by_role IN ('Owner','Analyst','Viewer'))`; `INDEX (tenant_id, intent_score DESC)` |
| 11 | `crm_leads` | `id` (`lead_*`) | `tenant_id` (FK), `signal_id` (nullable FK `SET NULL`), `triage_id` (nullable FK `SET NULL`), `company_or_handle`, `title`, `source`, `stage`, `estimated_value_usd`, `notes`, `next_action` (nullable), `approved_reply_snapshot` (nullable), `reply_approved_at`, `reply_copied_at`, `created_at`, `updated_at` | Partial `UNIQUE INDEX (tenant_id, signal_id) WHERE signal_id IS NOT NULL` (deduplicates signal promotions while permitting multiple manual `POST /api/leads` rows with `signal_id IS NULL`); `CHECK (stage IN ('New','Qualified','Contacted','Booked','Archived'))`, `CHECK (estimated_value_usd >= 0)`; `INDEX (tenant_id, stage, updated_at DESC)` |
| 12 | `crm_audit_logs` | `id` (`aud_*`) | `tenant_id` (FK), `actor_role`, `entity_type`, `entity_id`, `action`, `from_state`, `to_state`, `metadata` (`jsonb`), `created_at` | `CHECK (actor_role IN ('Owner','Analyst','Viewer'))`; `INDEX (tenant_id, created_at DESC)`, `INDEX (tenant_id, entity_type, entity_id)` |
| 13 | `rate_limit_hits` | `id` (`rl_*`) | `tenant_id` (FK), `bucket`, `created_at` | `INDEX (tenant_id, bucket, created_at DESC)` |

### 2.5 Exact 25-Route REST & SSE API Contract, RBAC Matrix & Error Codes

**Canonical Error Envelope**:
```json
{ "error": { "code": "STRING", "message": "Human-readable scrubbed message", "details": {}, "requestId": "req_..." } }
```

**Unified HTTP Status Codes & Response Headers**:
- All `/api/*` JSON responses emit `Cache-Control: private, no-store`.
- `200 OK` — read success, update success, or idempotent replay (with `X-Idempotency-Replayed: true`).
- `201 Created` — new monitor, manual run job, retried job, promoted/manual lead created.
- `400 Bad Request` / `413 Payload Too Large` — `VALIDATION_ERROR` (Zod failure, JSON body `> 64 KiB`, `int4` overflow, invalid `x-byok-model`, missing `targetUrl` for `http_feed`, merged `nextPerRunCap > nextMonthlyCap`, malformed `x-demo-session-id` or `Idempotency-Key`, invalid CRM stage transition, missing triage before reply approval).
- `402 Payment Required` — `INSUFFICIENT_CREDITS`.
- `403 Forbidden` — `FORBIDDEN` (server-side RBAC denial, cross-origin `Origin` mismatch on cookie-authenticated mutations, `POST /api/jobs/process` in `postgres` mode unless `ALLOW_TEST_QUEUE_PROCESS=true`, or `POST /api/session/reset` in `postgres` mode unless `ALLOW_DEMO_RESET=true` AND `Owner` role).
- `404 Not Found` — `NOT_FOUND` (missing record OR cross-tenant resource lookup isolation across primary and fallback queries).
- `409 Conflict` — `IDEMPOTENCY_KEY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS`, `TRIAGE_IN_PROGRESS`, `JOB_NOT_CANCELABLE`, `JOB_NOT_RETRYABLE`, `STALE_LEASE_CONFLICT`.
- `422 Unprocessable Entity` — `PER_RUN_CAP_EXCEEDED`, `MONTHLY_CAP_EXCEEDED`, `SSRF_BLOCKED`, `HTTP_FEED_DISABLED`.
- `429 Too Many Requests` — `RATE_LIMITED` (includes `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining: 0`).
- `502 Bad Gateway` — `UPSTREAM_ERROR` (BYOK upstream failure, scrubbed of all secrets).
- `503 Service Unavailable` — `SERVICE_UNAVAILABLE` (PostgreSQL connectivity failure on `/api/health`, scrubbed message `"Database connectivity check failed"`).

**Complete 25-Endpoint Contract (26 HTTP Method Handlers across 22 Next.js `route.ts` Files)**:

| # | Method & Path | Route File | Owner | Analyst | Viewer | Idempotency / Guardrails & Notes |
| --- | --- | --- | :---: | :---: | :---: | --- |
| 1 | `GET /api/health` | `src/app/api/health/route.ts` | Public | Public | Public | `{ status, driver, port: 3101, dbConnected, uptimeSec, timestamp }`; never allocates a `MemoryWorld` session; runs `SELECT 1` in `postgres` mode (scrubbed `503` `"Database connectivity check failed"` if unreachable) |
| 2 | `GET /api/session` | `src/app/api/session/route.ts` | Allow | Allow | Allow | `memory`: resolves/mints random `sf_demo_session` HttpOnly cookie (`crypto.randomBytes(16).toString('hex')`, never echoing `x-demo-session-id` into `Set-Cookie`) or reads `x-demo-session-id`; `postgres`: uses validated HttpOnly preference cookie `sf_pg_ctx` (never allocates `MemoryWorld`); returns active tenant, role, permissions, tenant list, driver |
| 3 | `PATCH /api/session` | `src/app/api/session/route.ts` | Allow | Allow | Allow | Switches `activeTenantId` / `activeRole`; permitted for `Viewer` so evaluators are never trapped |
| 4 | `POST /api/session/reset` | `src/app/api/session/reset/route.ts` | Allow* | Allow* | Allow* | `memory`: aborts in-flight drain timers/fetches/SSE streams and swaps in a fresh baseline session (`CloudPulse DevTools` + `Owner`, all roles allowed); `*postgres`: requires `ALLOW_DEMO_RESET=true` AND `Owner` role (`403` for `Analyst`/`Viewer` or when disabled) |
| 5 | `GET /api/overview` | `src/app/api/overview/route.ts` | Allow | Allow | Allow | Delegates to `src/core/analytics/service.ts`: KPIs, lazy `effectiveMonthlySpent`, 14-day volume series, source mix, queue status counts, top 5 high-intent signals |
| 6 | `GET /api/monitors` | `src/app/api/monitors/route.ts` | Allow | Allow | Allow | Delegates to `src/core/monitors/service.ts`: lists tenant monitors with weighted credit cost and last run status |
| 7 | `POST /api/monitors` | `src/app/api/monitors/route.ts` | Allow | Allow | **403** | Atomic single-tx optional `Idempotency-Key`; requires non-empty `targetUrl` if `source === 'http_feed'` (`400`); validates `targetUrl` via SSRF FIRST (`422 SSRF_BLOCKED`), then enforces `allow_http_feed === true` (`422 HTTP_FEED_DISABLED`) |
| 8 | `PATCH /api/monitors/[id]` | `src/app/api/monitors/[id]/route.ts` | Allow | Allow | **403** | Updates `name`, `keywords`, `competitors`, `targetUrl`, `isActive`, `cadenceMinutes`; requires non-empty `targetUrl` if effective `source === 'http_feed'` (`400`), SSRF FIRST (`422 SSRF_BLOCKED`), then `allow_http_feed` (`422 HTTP_FEED_DISABLED`); `404` on cross-tenant ID |
| 9 | `POST /api/monitors/[id]/run` | `src/app/api/monitors/[id]/run/route.ts` | Allow | Allow | **403** | Atomic single-tx `Idempotency-Key` (`201` fresh, `200` + `X-Idempotency-Replayed: true` on match, `409` on hash mismatch/in-progress); pre-flight rate limit (`429`), SSRF (`422 SSRF_BLOCKED`), `allow_http_feed` (`422 HTTP_FEED_DISABLED`), caps (`422`), balance (`402`), atomic reserve + enqueue; in `memory` mode schedules coalesced session runner unless `?mode=enqueue_only` |
| 10 | `GET /api/jobs` | `src/app/api/jobs/route.ts` | Allow | Allow | Allow | Lists tenant jobs filtered by `status`, `monitorId`, `limit` (includes `retriedByJobId`) |
| 11 | `POST /api/jobs/process` | `src/app/api/jobs/process/route.ts` | Allow | Allow | **403** | Strictly tenant-scoped (`tenantId: ctx.tenantId`) deterministic queue tick (`reclaimExpiredLeases` + drain up to Zod-validated `maxJobs` `1..10`, default `5`); returns `403 FORBIDDEN` in `postgres` mode unless `ALLOW_TEST_QUEUE_PROCESS=true` |
| 12 | `POST /api/jobs/[id]/retry` | `src/app/api/jobs/[id]/retry/route.ts` | Allow | Allow | **403** | Atomic single-tx optional `Idempotency-Key`; cross-tenant ID unconditionally returns `404 NOT_FOUND`; locks target job `FOR UPDATE`, requires `status IN ('failed','dead_letter') AND retried_by_job_id IS NULL` (`409 JOB_NOT_RETRYABLE` otherwise), sets `retried_by_job_id = newJob.id` atomically with fresh reservation and new `queued` job (`payload.retriedFromJobId`) |
| 13 | `POST /api/jobs/[id]/cancel` | `src/app/api/jobs/[id]/cancel/route.ts` | Allow | Allow | **403** | Cross-tenant ID unconditionally returns `404 NOT_FOUND`; strictly cancels `queued` jobs via conditional update + atomic credit refund (`409 JOB_NOT_CANCELABLE` for `running` or terminal jobs) |
| 14 | `GET /api/competitors` | `src/app/api/competitors/route.ts` | Allow | Allow | Allow | Delegates to `src/core/analytics/service.ts`: competitor velocity, switching-intent spikes, comparison chart series, pain-point clusters |
| 15 | `GET /api/signals` | `src/app/api/signals/route.ts` | Allow | Allow | Allow | Delegates to `src/core/monitors/service.ts`: filterable by `source`, `priority`, `buyingStage`, `triageStatus`, `competitor`, `q` (`ILIKE` wildcards escaped), `limit`, `offset`; enriched with `triage` and `promotedLeadId` |
| 16 | `POST /api/signals/[id]/triage/stream` | `src/app/api/signals/[id]/triage/stream/route.ts` | Allow | Allow | **403** | Pre-flight RBAC, tenant `404`, `x-byok-model` validation (`400`), BYOK `x-byok-base-url` SSRF with `disallowQueryOrHash: true` (`422`), rate limit (`429`), lazy sweep of expired tenant reservations, concurrent-triage check (`409 TRIAGE_IN_PROGRESS`), caps (`422`), balance (`402`), atomic reserve (`expires_at = now + 60_000ms`, `target_signal_id`) BEFORE opening SSE (`meta`, `delta`, `result`, `error`, `done`); wires both `ReadableStream.cancel()` and `request.signal` abort to `settleOrRefundOnce()`; commits via `ON CONFLICT (tenant_id, signal_id) DO UPDATE` (clearing stale linked lead approval snapshot); auto-refunds on BYOK failure/invalid schema/abort |
| 17 | `POST /api/signals/[id]/approve-reply` | `src/app/api/signals/[id]/approve-reply/route.ts` | Allow | Allow | **403** | Requires `humanConfirmed: z.literal(true)`, trimmed non-placeholder `draftReply`, `deliveryChannel: 'manual_copy'`; persists approval + copy timestamps & audit trail and syncs linked tenant `crm_leads` (`approved_reply_snapshot`, `reply_approved_at`, `reply_copied_at`); zero external posting |
| 18 | `POST /api/signals/[id]/promote` | `src/app/api/signals/[id]/promote/route.ts` | Allow | Allow | **403** | Race-safe `INSERT ... ON CONFLICT (tenant_id, signal_id) WHERE signal_id IS NOT NULL DO NOTHING` with fallback read returning `200` + `alreadyPromoted: true` (or `201` on creation); sets `Qualified` if triaged with `intentScore >= 75` else `New` |
| 19 | `GET /api/leads` | `src/app/api/leads/route.ts` | Allow | Allow | Allow | Filterable by `stage`, `priority`, `q` (`ILIKE` wildcards escaped) |
| 20 | `POST /api/leads` | `src/app/api/leads/route.ts` | Allow | Allow | **403** | Strict field allowlist stripping client-supplied `tenantId`/`signalId`/`triageId` (`signal_id = null`), `int4`-safe `estimatedValueUsd <= 100_000_000`, atomic single-tx optional `Idempotency-Key`, writes `crm_audit_logs` |
| 21a | `GET /api/leads/[id]` | `src/app/api/leads/[id]/route.ts` | Allow | Allow | Allow | Returns lead detail + chronological `crm_audit_logs`; `404` on cross-tenant ID |
| 21b | `PATCH /api/leads/[id]` | `src/app/api/leads/[id]/route.ts` | Allow | Allow | **403** | Validates allowed CRM stage transition (`400` on invalid transition), updates `notes`/`estimatedValueUsd` (`<= 100_000_000`)/`nextAction`, appends immutable audit log |
| 22 | `GET /api/leads/export` | `src/app/api/leads/export/route.ts` | Allow | Allow | Allow | `?format=csv\|json`; unconditionally double-quoted RFC-4180 CSV with expanded formula neutralization; sanitized `<tenantSlug>` in `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store` on **both** `csv` and `json` exports |
| 23 | `GET /api/workspace/credits` | `src/app/api/workspace/credits/route.ts` | Allow | Allow | Allow | Sweeps expired tenant reservations, returns balance, reserved balance, lazy `effectiveMonthlySpent`, caps, rate limit, `allowHttpFeed`, weighted cost table |
| 24 | `PATCH /api/workspace/settings` | `src/app/api/workspace/settings/route.ts` | **Allow** | **403** | **403** | **Owner ONLY**; updates `perRunCreditCap` (`<= 1_000_000`), `monthlyCreditCap` (`<= 10_000_000`, validates merged `nextPerRunCap <= nextMonthlyCap` on partial updates), `rateLimitPerMinute` (`<= 1_000`), `lowBalanceThresholdPct` (`1..90`), `allowHttpFeed` (boolean) + audit log |
| 25 | `GET /api/workspace/ledger` | `src/app/api/workspace/ledger/route.ts` | Allow | Allow | Allow | Filterable append-only ledger (`entryType`, `actionType`, `limit`, `offset`) + reconciliation summary |

### 2.6 Frozen Security & Safety Invariants
- **BYOK Zero-Leakage & Secret Sanitization**: Stored strictly in React `useState` (`ByokContext`) — zero `localStorage`, `sessionStorage`, `document.cookie`, `IndexedDB`, or query string storage; `byok-api-key-input` renders `type="password"`, `autoComplete="off"`, and `spellCheck={false}`. Sent only via `x-byok-api-key`, `x-byok-base-url` (validated with `disallowQueryOrHash: true`), and `x-byok-model` (strictly matched against `/^[A-Za-z0-9._:/-]{1,64}$/` and rejected with `400 VALIDATION_ERROR` if equal to `x-byok-api-key` or matching `sk-`, `gsk_`, or `Bearer `). Never persist any `x-byok-*` header value into `credit_ledger.metadata` or `crm_audit_logs.metadata`. Upstream BYOK requests use pinned `node:https` `safeFetch` with `redirect: 'error'`, `Accept-Encoding: identity`, `20_000ms` abort timeout, `256 KiB` cumulative byte cap, and `Content-Type` verification (`text/event-stream` or `application/json`). Unified `src/core/shared/sanitizer.ts` scrubs raw, `.trim()`, and `encodeURIComponent()` forms of every supplied secret via literal `split/join` (never unescaped `new RegExp(secret)`), then regex-redacts `Bearer\s+\S+`, `sk-[A-Za-z0-9_-]{8,}`, `gsk_[A-Za-z0-9_-]{8,}`, and `AIza[0-9A-Za-z_-]{20,}`. `src/core/shared/logger.ts` recursively sanitizes structured metadata and `Error` chains (`message`, `stack`, `cause`, bounded depth).
- **SSRF Defense (`src/core/shared/ssrf.ts`)**: `safeFetch` uses Node's built-in `node:https` request with a custom `lookup` callback pinned to the already-validated globally routable IP address while preserving `servername: url.hostname` (TLS SNI + certificate verification, eliminating DNS-rebinding TOCTOU with zero extra dependencies), plus an optional dependency-injected `SafeTransport` hook for deterministic offline Vitest testing. `validateExternalUrl(rawUrl, opts?)` enforces `url.protocol === 'https:'`, `url.port === '' || url.port === '443'`, zero embedded `username`/`password`, rejects raw IP literals and single-label hostnames (multi-label FQDN required after stripping trailing dot — blocks Docker service names like `https://postgres/`, `https://web/`, `https://worker/`), supports `disallowQueryOrHash: true` (mandatory for `x-byok-base-url`), and applies full IPv4 (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4`, `240.0.0.0/4`) and IPv6 (`::/128`, `::1/128`, `::/96`, `::ffff:0:0/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/32`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`) CIDR blocklists to every `dns.lookup(hostname, { all: true })` result. DNS errors (`ENOTFOUND` / `EAI_AGAIN`) map deterministically to `422 SSRF_BLOCKED` (`"Unable to resolve external hostname"`). Outbound `safeFetch` sends `Accept-Encoding: identity` (neutralizing gzip decompression bombs) and enforces streaming cumulative byte caps (`1 MiB` for `http_feed`, `256 KiB` for BYOK), with `redirect: 'manual'` (max 3 re-validated hops) and `8_000ms` timeout for `http_feed`.
- **RFC-4180 Formula-Safe CSV & Export Headers (`src/core/crm/export.ts`)**: Normalize `\r\n`/`\r` inside cells to `\n`; prefix `'` whenever `/^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/` matches; unconditionally double-quote every CSV header and data cell (`"..."` with `""` escaping); join rows with `\r\n`; sanitize `<tenantSlug>` (`replace(/[^a-z0-9-]/gi, '')`) in `Content-Disposition: attachment`; emit `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store` on both `csv` and `json` exports.
- **Stored XSS Defense & HITL Only**: `http_feed` strips HTML tags with linear-time non-backtracking code, caps ingested items at `50` per run, and validates every ingested item `url` via `new URL()` allowing strictly `https:` or `http:` (discarding `javascript:`/`data:` URIs or falling back to the validated feed URL); `/overview` and `/triage` render external links strictly when `https:`/`http:` with `target="_blank" rel="noopener noreferrer"`. Zero automated outbound social/community posting anywhere in the codebase.

### 2.7 Exact 6-Page UI Contract, Design Tokens & `data-testid` Registry

- **Light / Dark Design Tokens (`src/app/globals.css`)**:
  - `next-themes` (`attribute="class"`, `defaultTheme="light"`, `enableSystem={false}`, `suppressHydrationWarning` on `<html>`), `@custom-variant dark (&:where(.dark, .dark *));`.
  - Light: `--bg-canvas: #F8FAFC`, `--bg-surface: #FFFFFF`, `--bg-elevated: #F1F5F9`, `--border-subtle: #E2E8F0`, `--text-primary: #0F172A`, `--text-secondary: #475569`, `--accent-primary: #4F46E5`, `--status-success: #059669`, `--status-warning: #D97706`, `--status-danger: #DC2626`.
  - Dark: `--bg-canvas: #090B10`, `--bg-surface: #11151E`, `--bg-elevated: #181E2B`, `--border-subtle: #232B3B`, `--text-primary: #F1F5F9`, `--text-secondary: #94A3B8`, `--accent-primary: #6366F1`, `--status-success: #10B981`, `--status-warning: #F59E0B`, `--status-danger: #F43F5E`.
  - Typography: `Inter` (UI) + `JetBrains Mono` (IDs, tabular credit deltas, leases) with system fallbacks; `tabular-nums` on all numeric KPIs and ledger deltas.
- **Responsive Layout**:
  - Desktop (`>= 1024px`): Fixed left sidebar (`w-64`), top contextual header (`h-14`), read-only banner when `Viewer` is active.
  - Mobile (`< 1024px`, verified at `390x844`): Compact top header (`h-14`) with workspace/role drawer + theme toggle; fixed bottom nav with 6 touch-friendly (`min-h-[44px]`) items and safe-area padding (`pb-20 lg:pb-6` on main content); zero horizontal overflow (`scrollWidth <= innerWidth`).
- **Locked `data-testid` Contract**:
  - **Shell**: `sidebar-nav`, `mobile-bottom-nav`, `nav-link-overview`, `nav-link-monitors`, `nav-link-competitors`, `nav-link-triage`, `nav-link-pipeline`, `nav-link-workspace`, `tenant-switcher`, `role-switcher`, `role-readonly-banner`, `theme-toggle`, `byok-status-badge`, `reset-demo-btn`.
  - **Overview (`/`)**: `page-overview`, `kpi-active-signals`, `kpi-qualified-leads`, `kpi-pipeline-value`, `kpi-credits-remaining`, `chart-signal-volume`, `chart-source-mix`, `queue-health-widget`, `overview-high-intent-list`.
  - **Monitors & Jobs (`/monitors`)**: `page-monitors`, `new-monitor-btn`, `monitor-dialog`, `monitor-name-input`, `monitor-source-select`, `monitor-keywords-input`, `monitor-feed-url-input` *(binds to `targetUrl`)*, `monitor-submit-btn`, `monitor-card-<id>`, `monitor-run-btn-<id>`, `jobs-table`, `jobs-filter-<status>`, `job-row-<id>`, `job-retry-btn-<id>`, `job-cancel-btn-<id>`.
  - **Competitor Radar (`/competitors`)**: `page-competitors`, `competitor-summary-grid`, `chart-competitor-comparison`, `competitor-cluster-list`, `competitor-card-<slug>`.
  - **AI Lead Triage (`/triage`)**: `page-triage`, `triage-filter-source`, `triage-filter-search`, `signal-list`, `signal-item-<id>`, `triage-detail-pane`, `run-triage-btn`, `triage-stream-status`, `triage-intent-score`, `triage-buying-stage`, `triage-priority`, `triage-pain-points`, `triage-draft-textarea`, `triage-human-confirm-checkbox`, `triage-approve-reply-btn`, `triage-approved-badge`, `triage-promote-btn`.
  - **CRM Pipeline (`/pipeline`)**: `page-pipeline`, `pipeline-view-kanban`, `pipeline-view-table`, `pipeline-export-csv-btn`, `pipeline-export-json-btn`, `pipeline-column-<stage>`, `lead-card-<id>`, `lead-stage-select-<id>`, `lead-detail-dialog`, `lead-notes-textarea`, `lead-save-btn`, `lead-audit-log`.
  - **Credits & Workspace (`/workspace`)**: `page-workspace`, `credit-balance-value`, `credit-monthly-progress`, `credit-cost-table`, `settings-monthly-cap-input`, `settings-per-run-cap-input`, `settings-rate-limit-input`, `settings-allow-http-feed-switch`, `settings-save-btn`, `settings-owner-only-notice`, `ledger-table`, `ledger-filter-<type>`, `rbac-matrix`, `byok-api-key-input`, `byok-base-url-input`, `byok-model-input`, `byok-save-btn`, `byok-clear-btn`, `workspace-reset-demo-btn`.

---

## 3. Atomic Step-by-Step Implementation Plan (Step 4.1 — Step 4.10)

Every step produces an independently compilable, tested, reviewable milestone mapped to `INITIAL_BRIEF.md`'s 5 slices.

| Step | Slice | Title | Risk Tier & Model | Parallelism |
| --- | --- | --- | --- | --- |
| **4.1** | 1A | Foundation, Next.js 15 / Tailwind v4 Scaffold, Shared Primitives & Infra Configs | `Standard -> Helium high` | Sequential (root dependency) |
| **4.2** | 1B | 13-Table Drizzle Schema, SQL Migrations & Dual Storage Adapters | `High-Risk Core -> Neon high` | Sequential after 4.1 |
| **4.3** | 2A | Tenant/RBAC, Credit Ledger, 5 Guardrails, SSRF & Transactional Queue Engine | `High-Risk Core -> Neon high` | Sequential after 4.2 |
| **4.4** | 2B | Pluggable Connectors, Core Monitor/Analytics Services, Queue Processor & Standalone Worker (`src/worker/`) | `Standard -> Helium high` | **Parallelizable with 4.5** (100% disjoint files after 4.3) |
| **4.5** | 2C | Streaming AI Triage (Zero-Key + BYOK SSE), CRM State Machine & Safe Export | `High-Risk Core -> Neon high` | **Parallelizable with 4.4** (100% disjoint files after 4.3) |
| **4.6** | 3 | Thin Next.js REST & SSE API Layer (25 Endpoints / 22 Route Files) & Session Glue | `High-Risk Core -> Neon high` | Sequential after 4.4 + 4.5 |
| **4.7** | 4A | UI Design System, Responsive App Shell & Pages 1–3 (`/`, `/monitors`, `/competitors`) | `Standard -> Helium high` | Sequential after 4.6 |
| **4.8** | 4B | Pages 4–6 UI (`/triage`, `/pipeline`, `/workspace`) | `Standard -> Helium high` | Sequential after 4.7 |
| **4.9** | 4C | 3-Layer Playwright Suite (UI E2E POM, API Contract & Security, AI Evals) | `Standard -> Helium high` | Sequential after 4.8 |
| **4.10** | 5 | Delivery Audit Script, GitHub Actions CI, `README.md` & Portfolio Media Script | `Standard -> Helium high` | Sequential after 4.9 |

---

### Step 4.1 — Foundation, Next.js 15 / Tailwind v4 Scaffold, Shared Primitives & Infra Configs
- **Risk Tier & Assigned Coding Model**: `Standard -> Helium high` (`gemini-helium`, `effort: high`)
- **Orthogonality / Parallelism Note**: Strictly sequential prerequisite; creates `package.json`, `tsconfig.json`, lint/test configs, `.gitignore` hardening, and hoisted shared domain/pricing/sanitizer/error/clock/logger primitives consumed by every subsequent step.
- **Exact Target Files to Create/Modify**:
  - `.gitignore`
  - `package.json`, `package-lock.json`
  - `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs`, `vitest.config.ts`, `drizzle.config.ts`
  - `src/app/globals.css`, `src/app/layout.tsx`, `src/app/page.tsx` (minimal clean landing placeholder until Step 4.7)
  - `src/core/shared/domain-types.ts`, `src/core/shared/pricing.ts`, `src/core/shared/sanitizer.ts`, `src/core/shared/clock.ts`, `src/core/shared/ids.ts`, `src/core/shared/errors.ts`, `src/core/shared/logger.ts`
  - `.env.example`, `Dockerfile`, `docker-compose.yml`, `orca.yaml`, `.worktreeinclude`
  - `tests/unit/shared-primitives.test.ts`
- **Core Design & Edge-Case Invariants**:
  - `.gitignore`: ignore `.env.*` with `!.env.example`, plus `*.pem` and `*.key`.
  - Pin exact dependency versions from Section 2.1 (`typescript@^5.9.3`, `eslint@^9.39.5`, `@eslint/eslintrc@^3.3.1`, `eslint-config-next@^15.5.31`, `zod@^3.25.76`, `recharts@^3.11.3` + `react-is@^19.3.1`, `drizzle-orm@^0.45.4`, `@electric-sql/pglite@^0.3.14` or latest verified `0.3.x` semver range as devDependency only). Include `"db:seed": "tsx src/core/storage/postgres/seed.ts"` in `package.json` scripts.
  - `next.config.ts`: `output: 'standalone'`, `poweredByHeader: false`, `serverExternalPackages: ['pg']`, security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`).
  - `eslint.config.mjs`: wire `FlatCompat` from `@eslint/eslintrc` for `eslint-config-next@^15.5.31`; configure global `ignores` (`.next/**`, `out/**`, `drizzle/**`, `coverage/**`, `playwright-report/**`, `test-results/**`, `artifacts/**`, `portfolio-media/**`, `next-env.d.ts`); enforce `no-restricted-imports` in `src/core/**` and `src/worker/**` banning `next`, `next/*`, `react`, `react/*`, `react-dom`, `react-dom/*`, aliased `@/app/**`, `@/components/**`, `@/lib/**`, AND relative escapes (`**/app/**`, `**/components/**`, `**/lib/**`, `../app/**`, `../components/**`, `../lib/**`, `../../**/{app,components,lib}/**`); also ban `@electric-sql/pglite` and `drizzle-orm/pglite` anywhere under `src/**`.
  - `vitest.config.ts`: configure `resolve: { alias: { '@': path.resolve(__dirname, 'src') } }`, `include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts']`, and `exclude: ['tests/e2e/**', 'tests/api/**', 'tests/evals/**', 'node_modules/**', '.next/**']`.
  - Hoist shared primitives in `src/core/shared/` so all downstream modules remain strictly acyclic: `domain-types.ts` (all 8 canonical domain enums & const tuples), `pricing.ts` (canonical weighted integer credit cost table & helper), and unified `sanitizer.ts` (scrubbing raw, `.trim()`, and `encodeURIComponent()` forms of every supplied secret via literal `split/join` — never unescaped `new RegExp(secret)` — then regex-redacting `Bearer\s+\S+`, `sk-[A-Za-z0-9_-]{8,}`, `gsk_[A-Za-z0-9_-]{8,}`, and `AIza[0-9A-Za-z_-]{20,}`).
  - `src/core/shared/errors.ts`: typed `DomainError` subclasses mapping 1:1 to canonical HTTP statuses (`400`, `402`, `403`, `404`, `409`, `413`, `422`, `429`, `502`).
  - `src/core/shared/logger.ts`: structured JSON logger consuming `sanitizer.ts` and recursively sanitizing structured metadata and `Error` chains (`message`, `stack`, `cause`, bounded depth) before stdout write.
  - Multi-stage `Dockerfile` on `node:22-alpine` with 4 explicit targets: `deps` (`npm ci`), `builder` (`npm run build`), `web` (minimal standalone stage copying `.next/standalone`, `.next/static`, and `public/` if present, `PORT=3101`, `HOSTNAME=0.0.0.0`, `CMD ["node", "server.js"]`), and `worker` (dedicated runner stage retaining `node_modules` including `tsx`, `package.json`, `tsconfig.json`, `src/core/`, `src/worker/`, and `drizzle/`, `CMD ["npm", "run", "worker"]`).
  - 4-service `docker-compose.yml` (strictly zero Redis): `postgres` (`postgres:16-alpine` with `pg_isready` healthcheck), one-shot `migrate` (`build: { context: ., target: worker }`, `command: ["sh", "-c", "npm run db:migrate && npm run db:seed"]`, `depends_on: { postgres: { condition: service_healthy } }`, `restart: "no"`), `web` (`target: web`, port `3101`, `depends_on` `postgres` healthy + `migrate` `service_completed_successfully`), and `worker` (`target: worker`, `depends_on` `postgres` healthy + `migrate` `service_completed_successfully`).
  - `.env.example`, `orca.yaml`, `.worktreeinclude`: strictly secret-free, repo-relative commands, standardized on port `3101`.
  - Node `v26.12.1` contingency: smoke-test `@electric-sql/pglite` WASM initialization in `tests/unit/shared-primitives.test.ts`; if local PGlite WASM fails on Node `v26.12.1`, annotate local PGlite tests with an explicit Node-26 skip guard, validate generated SQL DDL via `drizzle-kit generate` + static SQL assertions locally, and gate full PostgreSQL execution on CI `postgres:16-alpine` (Node 22).
- **Co-delivered Automated Tests**: `tests/unit/shared-primitives.test.ts` verifying `DomainError` status codes, `domain-types.ts` + `pricing.ts`, `sanitizer.ts` (regex metacharacters, `.trim()`, `encodeURIComponent()`, `gsk_`, `AIza`), recursive `logger.ts` `Error.cause` redaction, `FakeClock`, prefixable ID generation, and `@electric-sql/pglite` compatibility on local Node runtime (`HR-14`).
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit && npm run build`
- **Rollback Boundary**: Single step commit; `git revert` cleanly returns repository to `main@50ca51f` without side effects.

---

### Step 4.2 — 13-Table Drizzle Schema, SQL Migrations & Dual Storage Adapters (`Memory` + `Postgres`)
- **Risk Tier & Assigned Coding Model**: `High-Risk Core -> Neon high` (`gemini-4-neon`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential after Step 4.1. Must complete before Step 4.3 because RBAC, credit ledger, and queue engine depend on `StorageAdapter` and `TransactionalUnitOfWork`. (`tests/integration/pg-concurrency.test.ts` is assigned to Step 4.3 once `CreditService` and `QueueEngine` exist.)
- **Exact Target Files to Create/Modify**:
  - `src/core/storage/types.ts`
  - `src/core/storage/seed-data.ts`
  - `src/core/storage/postgres/schema.ts`
  - `drizzle/0000_initial.sql`, `drizzle/meta/*` (generated via `npm run db:generate -- --name initial`)
  - `src/core/storage/postgres/client.ts`
  - `src/core/storage/postgres/migrate.ts`
  - `src/core/storage/postgres/seed.ts`
  - `src/core/storage/postgres/adapter.ts`
  - `src/core/storage/memory/mutex.ts`
  - `src/core/storage/memory/session-store.ts`
  - `src/core/storage/memory/adapter.ts`
  - `src/core/storage/factory.ts`
  - `tests/unit/storage-parity.test.ts`
- **Core Design & Edge-Case Invariants**:
  - **Locked `StorageAdapter` / `TransactionalUnitOfWork` Contract (`src/core/storage/types.ts`)**:
    - Transaction control: `runInTransaction<T>(fn: (tx: TransactionalUnitOfWork) => Promise<T>): Promise<T>`.
    - Row locking & atomic primitives: `lockCreditAccount(tenantId)`, `lockTenantSettings(tenantId)`, `lockJobRow(tenantId, jobId)`, `claimNextQueuedJobRow({ workerId, now, leaseExpiresAt, tenantId? })`, `findAndLockNextExpiredJob({ now, tenantId? })`, `tryClaimIdempotencyKey(...)` / `finalizeIdempotencyKey(...)`, `recordRateLimitHitAndCount(tenantId, bucket, now, windowMs, limit)`, `sweepExpiredReservations({ now, tenantId? })`.
    - Tenant-scoped repositories (mandatory leading `tenantId` argument on every tenant-scoped method, filtering `WHERE tenant_id = $tenantId` — `HR-10`): tenants, tenant settings, credit accounts/reservations/ledger, monitors, jobs, signals (with `ON CONFLICT (tenant_id, source, external_id) DO NOTHING`), AI triages (with `ON CONFLICT (tenant_id, signal_id) DO UPDATE`), CRM leads (with `ON CONFLICT (tenant_id, signal_id) WHERE signal_id IS NOT NULL DO NOTHING`), and CRM audit logs.
  - Exact 13-table schema matching Section 2.4, importing enums/pricing exclusively from `src/core/shared/`: `onDelete: 'set null'` on nullable `reservation_id` FKs in Tables #5 (`credit_ledger`), #7 (`job_queue`), and #10 (`ai_triages`) so `tenants` `ON DELETE CASCADE` never throws `23503`; all enum `CHECK` constraints (`tenant_settings.updated_by_role`, `credit_reservations.reference_type`, `job_queue.job_type`, `signals.source`, `ai_triages.human_approved_by_role`); `credit_reservations.expires_at` + `target_signal_id` (FK `ON DELETE SET NULL`) + partial unique index `UNIQUE (tenant_id, target_signal_id) WHERE reference_type = 'ai_triage' AND status = 'reserved' AND target_signal_id IS NOT NULL` (enforced identically in `MemoryStorageAdapter`); nullable `idempotency_keys.response_status`/`response_body`; nullable `job_queue.retried_by_job_id`; partial unique index on `crm_leads(tenant_id, signal_id) WHERE signal_id IS NOT NULL`; `CHECK (attempts <= max_attempts)`; `CHECK (available_balance >= 0)`; partial indexes on `job_queue`.
  - Generate migrations via `npm run db:generate -- --name initial` producing `drizzle/0000_initial.sql` and `drizzle/meta/_journal.json` (never hand-written).
  - Compiler-verified `AppDatabase` alias in `src/core/storage/postgres/client.ts`: `export type AppDatabase = PgDatabase<any, typeof schema>;` annotated with a single localized `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle PgDatabase is invariant in TQueryResult across node-postgres and PGlite test drivers` comment. **Never** import `@electric-sql/pglite` or `drizzle-orm/pglite` anywhere under `src/`. Lock `src/core/storage/postgres/migrate.ts` strictly to `drizzle-orm/node-postgres/migrator`; run `drizzle-orm/pglite/migrator` exclusively inside `tests/unit/storage-parity.test.ts` (honoring the Node-26 fallback guard if local PGlite WASM failed in Step 4.1).
  - `src/core/storage/postgres/seed.ts`: idempotent `seedPostgresIfEmpty(db, clock)` (`ON CONFLICT DO NOTHING` / early return if `tenants` already populated) seeding `tenant_cloudpulse` and `tenant_metricforge` from `seed-data.ts` with reconciled credit ledgers (reusable by tests and Postgres-mode reset when `ALLOW_DEMO_RESET=true`).
  - `MemoryStorageAdapter`: `AsyncMutex` serializing `runInTransaction(fn)` with `structuredClone` snapshot rollback on error, enforcing every UNIQUE (including active `ai_triage` partial unique index and `crm_leads` partial unique index) and CHECK invariant identically to PostgreSQL (`HR-06`).
  - `SessionStore` (`src/core/storage/memory/session-store.ts`): bounded LRU (`MAX_SESSIONS = 200`, `SESSION_TTL_MS = 3_600_000`) on `globalThis[Symbol.for('signalflow.sessionStore')]` (`HR-12`). Each `SessionEntry` tracks `{ adapter: MemoryStorageAdapter, abortController: AbortController, drainTimer: NodeJS.Timeout | null, epoch: number }`; on `resetSession(sessionId)` and LRU/TTL eviction, clears `drainTimer`, invokes `abortController.abort()`, increments `epoch`, and swaps in a fresh `MemoryStorageAdapter` + `MemoryWorld` + `AbortController` instance (never mutating the previous `MemoryWorld` in place).
  - `seed-data.ts`: accepts `now: Date` from `Clock`, computes `credit_accounts.monthly_period` (`YYYY-MM` UTC) and signal/job timestamps dynamically relative to `now`, reconciles `monthly_spent` identically with current-month seeded `commit` ledger rows, sets `allow_http_feed = false`, and seeds deterministic synthetic English B2B datasets for `tenant_cloudpulse` (`250` credits) and `tenant_metricforge` (`120` credits) where `SUM(ledger.delta_available) === available_balance` and `SUM(ledger.delta_reserved) === 0`.
- **Co-delivered Automated Tests**:
  - `tests/unit/storage-parity.test.ts`: parameterized contract suite executed against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` (on ephemeral `new PGlite()` migrated via `drizzle/` SQL files using `drizzle-orm/pglite/migrator`), including a compile-time assignability assertion verifying both `drizzle(pool, { schema })` and `drizzle(pglite, { schema })` satisfy `AppDatabase` under `tsc --noEmit`, verifying migrations, CHECK/UNIQUE/FK constraints (`ON DELETE CASCADE` on tenant with populated `reservation_id` FKs without `23503`), rollback atomicity, `seedPostgresIfEmpty` idempotency, signal deduplication (`ON CONFLICT DO NOTHING`), cross-tenant `null`/`404` isolation, LRU/TTL session eviction + `AbortController` abort firing, and `Reset Demo` world swap.
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit`
- **Rollback Boundary**: Isolated to `src/core/storage/`, `drizzle/`, and storage parity test; reverting restores Step 4.1 clean build.

---

### Step 4.3 — Tenant/RBAC, Credit Ledger, 5 Guardrails, SSRF Validator & Transactional Queue Engine
- **Risk Tier & Assigned Coding Model**: `High-Risk Core -> Neon high` (`gemini-4-neon`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential after Step 4.2. Unlocks Step 4.4 and Step 4.5 (which have 100% disjoint file footprints once Step 4.3 lands). Includes `tests/integration/pg-concurrency.test.ts` testing real `CreditService` and `QueueEngine` concurrency against PostgreSQL 16.
- **Exact Target Files to Create/Modify**:
  - `src/core/shared/ssrf.ts`
  - `src/core/tenant/types.ts`, `src/core/tenant/rbac.ts`, `src/core/tenant/service.ts`
  - `src/core/credits/pricing.ts` *(thin re-export of `src/core/shared/pricing.ts`)*, `src/core/credits/types.ts`, `src/core/credits/idempotency.ts`, `src/core/credits/rate-limit.ts`, `src/core/credits/service.ts`
  - `src/core/queue/types.ts`, `src/core/queue/backoff.ts`, `src/core/queue/engine.ts`
  - `tests/unit/credits-guardrails.test.ts`
  - `tests/unit/queue-engine.test.ts`
  - `tests/unit/rbac-ssrf.test.ts`
  - `tests/integration/pg-concurrency.test.ts`
- **Core Design & Edge-Case Invariants**:
  - **Credit Accounting & Reservation Expiry (`HR-01`, `HR-02`, `HR-06`, `HR-07`)**: Integer-only weighted costs imported from `src/core/shared/pricing.ts`; lazy UTC `YYYY-MM` rollover runs inside `reserve`, `commit`, AND `refund` while holding `credit_accounts FOR UPDATE`; reserve order (`per_run_credit_cap` `422` -> `monthly_credit_cap` `422` -> `available_balance` `402`); `monthly_spent` incremented on reserve and decremented on refund strictly when `reservation.monthly_period === account.monthly_period` (post-rollover) via `GREATEST(0, monthly_spent - amount)`; compute `effectiveMonthlySpent` lazily on read endpoints (`GET /api/workspace/credits`, `GET /api/overview`); CAS guard `WHERE id = $resId AND status = 'reserved'` prevents double-commit/double-refund. All `ai_triage` reservations set `expires_at = now + 60_000ms` and `target_signal_id`; implement `sweepExpiredReservations({ tenantId? })` using the CAS guard (invoked lazily inside `CreditService.reserve` for the active tenant before concurrent/cap/balance checks, in `GET /api/workspace/credits`, and periodically in `src/worker/runner.ts`); reject active unexpired concurrent triage on `(tenantId, signalId)` with `409 TRIAGE_IN_PROGRESS` (catching partial-unique conflicts identically).
  - **Atomic Single-Tx Idempotency & Committed Sliding-Window Rate Limits**:
    - `idempotency.ts`: all stateless Zod, RBAC, and network SSRF checks execute strictly BEFORE opening the DB transaction. Inside the single atomic DB transaction: prune any matching expired row (`WHERE tenant_id = $t AND scope = $s AND key = $k AND expires_at <= $now`), then execute `INSERT INTO idempotency_keys (...) VALUES (..., response_status = NULL) ON CONFLICT (tenant_id, scope, key) DO NOTHING RETURNING *`. If `0` rows are returned, load the existing row and throw `409 IDEMPOTENCY_KEY_CONFLICT` on SHA-256 `request_hash` mismatch, `409 IDEMPOTENCY_IN_PROGRESS` if `response_status IS NULL`, or replay `200` + `X-Idempotency-Replayed: true` with `response_body`. Finalize `response_status`, `response_body`, and `resource_id` before committing; any error rolls back automatically so failed `4xx`/`5xx` requests never poison the key.
    - `rate-limit.ts`: execute sliding-window (`>60s`) pruning, counting, and hit insertion in its own short committed transaction locked under `tenant_settings FOR UPDATE` so concurrent bursts cannot bypass `rate_limit_per_minute` and downstream `402`/`422` failures do not roll back the hit; return `429` + `Retry-After`.
  - **Transactional Queue (`HR-02`, `HR-03`, `HR-04`, `HR-05`, `HR-10`)**:
    - Optional `tenantId?: string` scoping on `reclaimExpiredLeases` and `claimNextJob` (`src/worker/runner.ts` omits `tenantId`; `POST /api/jobs/process` MUST pass `tenantId: ctx.tenantId`).
    - `claimNextJob` via `FOR UPDATE SKIP LOCKED` (`status = 'queued' AND run_at <= now AND attempts < max_attempts`); fencing predicate `(id, status = 'running', worker_id, attempts)` on `extendLease`, `completeJob`, and `failJob` rejecting stale workers (`STALE_LEASE_CONFLICT`).
    - `reclaimExpiredLeases` executes as a bounded loop (default `batchSize = 20`) where each iteration runs an **independent atomic transaction** claiming `LIMIT 1 FOR UPDATE SKIP LOCKED` with fixed lock order (`job_queue -> credit_accounts`), eliminating multi-tenant `40P01` deadlocks and moving expired leases at `attempts >= max_attempts` directly to `dead_letter` + atomic refund.
    - `cancelJob` and `retryJob` filter `WHERE id = $id AND tenant_id = $tenantId` on every primary AND fallback existence query so cross-tenant IDs unconditionally return `404 NOT_FOUND` (never `409`).
    - `cancelJob` is strictly conditional on `status = 'queued'` (`409 JOB_NOT_CANCELABLE` for `running`/terminal) + atomic refund.
    - `retryJob` locks the target job row (`SELECT ... FOR UPDATE WHERE id = $id AND tenant_id = $tenantId`), returns `404 NOT_FOUND` if missing, asserts `status IN ('failed', 'dead_letter') AND retried_by_job_id IS NULL` (else `409 JOB_NOT_RETRYABLE`), and sets `retried_by_job_id = newJob.id` atomically with a fresh credit reservation and NEW `queued` job (never free retry and immune to double-click double-billing).
  - **Pinned-Lookup SSRF (`HR-09`)**:
    - Implement `safeFetch` in `src/core/shared/ssrf.ts` using Node's built-in `node:https` request with a custom `lookup` callback pinned to the already-validated globally routable IP address while preserving `servername: url.hostname` (TLS SNI + full cert verification; zero extra dependencies), plus an optional dependency-injected `SafeTransport` hook for deterministic offline Vitest tests.
    - `validateExternalUrl(rawUrl, opts?)`: enforce `https:`, port `''` or `'443'`, zero embedded creds, reject raw IP literals and single-label hostnames (multi-label FQDN required after stripping trailing dot — blocks `https://postgres/`, `https://web/`, `https://worker/`), support `disallowQueryOrHash: true` (mandatory for `x-byok-base-url`), enforce expanded IPv4 & IPv6 CIDR blocklists (Section 2.6) on every `dns.lookup(hostname, { all: true })` result, and map `ENOTFOUND`/`EAI_AGAIN` deterministically to `422 SSRF_BLOCKED` (`"Unable to resolve external hostname"`).
    - Send `Accept-Encoding: identity` on outbound `safeFetch` requests, enforce streaming cumulative byte caps (`1 MiB` for `http_feed`, `256 KiB` for BYOK), and support `redirect: 'manual'` (max 3 re-validated hops) or `redirect: 'error'` (BYOK).
  - **RBAC (`HR-10`)**: Declarative matrix matching Section 2.5; `PATCH /api/workspace/settings` strictly `Owner`-only; all mutations denied (`403`) for `Viewer`.
- **Co-delivered Automated Tests**:
  - `tests/unit/credits-guardrails.test.ts` (20x concurrent `Promise.all` balance & monthly-cap races on `Memory` + SQL checks on `PGlite`, ledger reconciliation, `FakeClock` UTC month rollover + cross-month refund safety, `sweepExpiredReservations` & `409 TRIAGE_IN_PROGRESS`, single-tx idempotency replay/conflict/expired-overwrite/error-rollback non-poisoning, committed sliding-window rate limit surviving downstream `402`/`422`).
  - `tests/unit/queue-engine.test.ts` (claim, tenant-scoped claim/reclaim, extendLease, stale-worker fencing rejection, per-job bounded `reclaimExpiredLeases`, expired-lease retry vs final-attempt `dead_letter` refund, `queued`-only cancel refund, `running` cancel `409`, cross-tenant `404` on `cancel`/`retry`, paid manual retry setting `retried_by_job_id` + double-retry `409 JOB_NOT_RETRYABLE`, bounded backoff).
  - `tests/unit/rbac-ssrf.test.ts` (full RBAC role/action matrix + comprehensive SSRF bypass vector suite: `http://`, `file://`, embedded creds, `localhost`, `127.0.0.1`, `169.254.169.254`, `100.100.100.200`, decimal `2130706433`, `::1`, `::ffff:127.0.0.1`, `::ffff:169.254.169.254`, `2002:7f00:0001::`, `fd00:ec2::254`, non-443 port `https://example.com:5432`, single-label `https://postgres/`, BYOK query-smuggling, `ENOTFOUND -> 422 SSRF_BLOCKED`, DNS-resolved private IP, redirect-to-private-IP block, oversize stream abort).
  - `tests/integration/pg-concurrency.test.ts`: multi-connection `pg.Pool` test directly exercising `CreditService` (20-way parallel reserve/cap serialization) and `QueueEngine` (`FOR UPDATE SKIP LOCKED` non-blocking claim skipping + stale-lease recovery) against `PostgresStorageAdapter` (auto-skipped locally when `DATABASE_URL` is unset; mandatory in CI `postgres:16-alpine`).
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit`
- **Rollback Boundary**: Isolated to `src/core/shared/ssrf.ts`, `src/core/tenant/`, `src/core/credits/`, `src/core/queue/{types,backoff,engine}.ts`, 3 unit test files, and `tests/integration/pg-concurrency.test.ts`.

---

### Step 4.4 — Pluggable Connectors, Core Monitor/Analytics Services, Queue Processor & Standalone Worker (`src/worker/`)
- **Risk Tier & Assigned Coding Model**: `Standard -> Helium high` (`gemini-helium`, `effort: high`)
- **Orthogonality / Parallelism Note**: **100% file-disjoint from Step 4.5** after Step 4.3 completes (touches only `src/core/monitors/*`, `src/core/analytics/*`, `src/core/connectors/*`, `src/core/queue/processor.ts`, `src/worker/*`, and its 3 test files; consumes only `StorageAdapter`, `ssrf.ts`, `rbac.ts`, and `pricing.ts` from Steps 4.1–4.3; `src/core/index.ts` is deferred to Step 4.6). Can run in parallel with Step 4.5 in an isolated child worktree or sequentially.
- **Exact Target Files to Create/Modify**:
  - `src/core/monitors/service.ts`
  - `src/core/analytics/service.ts`
  - `src/core/connectors/types.ts`, `src/core/connectors/registry.ts`, `src/core/connectors/demo-fixtures.ts`, `src/core/connectors/demo-connectors.ts`, `src/core/connectors/http-feed.ts`
  - `src/core/queue/processor.ts`
  - `src/worker/config.ts`, `src/worker/runner.ts`, `src/worker/main.ts`
  - `tests/unit/monitors-analytics.test.ts`
  - `tests/unit/connectors-processor.test.ts`
  - `tests/unit/worker-runner.test.ts`
- **Core Design & Edge-Case Invariants**:
  - `src/core/monitors/service.ts`: framework-agnostic monitor CRUD, weighted cost enrichment, enriched `listSignals` inbox queries (escaping `%`/`_`/`\` wildcards on `ILIKE` `q` filters), and `http_feed` validation order: require non-empty `targetUrl` whenever effective `source === 'http_feed'` (`400 VALIDATION_ERROR`); run `validateExternalUrl(targetUrl)` FIRST whenever `targetUrl` is supplied (`422 SSRF_BLOCKED`); then enforce `tenant_settings.allow_http_feed === true` (`422 HTTP_FEED_DISABLED`) on create, update, and manual run pre-flight (before reserving credits).
  - `src/core/analytics/service.ts`: framework-agnostic Overview KPIs (including lazy `effectiveMonthlySpent`), 14-day signal-volume series, source mix, queue health counts, top-5 high-intent signals, and Competitor Radar mention velocity, switching-intent spikes, comparison chart series, and pain-point clusters.
  - Five deterministic English B2B demo connectors (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`) with realistic CloudPulse & MetricForge buyer-intent fixtures and canonical `externalId` generation proving `tenant_id + source + external_id` deduplication across repeated runs.
  - `http_feed` connector validates `targetUrl` via `validateExternalUrl` both on monitor config validation and on execution, fetches via pinned `node:https` `safeFetch` (`Accept-Encoding: identity`, `redirect: 'manual'`, max 3 hops, `8_000ms` timeout, `1 MiB` cumulative cap), parses RSS/Atom/JSON safely without XXE risk, caps ingested items at `50` per run, strips HTML tags with linear-time non-backtracking code, and validates every ingested item `url` via `new URL()` allowing strictly `https:` or `http:` (discarding `javascript:`/`data:` URIs or falling back to the validated feed URL).
  - `QueueProcessor`: executes claimed jobs via `ConnectorRegistry` honoring a per-job `AbortSignal`, classifies retryable vs non-retryable failures cleanly, and exposes `drainQueuedJobs(storage, opts)` supporting optional `tenantId?: string` for tenant-scoped deterministic `memory` mode execution (`HR-13`).
  - `src/worker/`: standalone zero-Next.js daemon (`npm run worker`) polling queue across all tenants, reclaiming expired leases, periodically calling `CreditService.sweepExpiredReservations({})`, enforcing `JOB_MAX_RUNTIME_MS` (default `30_000ms`) with a per-job `AbortController` passed into `QueueProcessor`/connectors, stopping heartbeat renewals once `JOB_MAX_RUNTIME_MS` elapses, immediately aborting the job on runtime timeout, `STALE_LEASE_CONFLICT` from `extendLease`, or shutdown grace expiry, and handling `SIGINT`/`SIGTERM` cleanly.
- **Co-delivered Automated Tests**:
  - `tests/unit/monitors-analytics.test.ts` (monitor CRUD, `http_feed` required `targetUrl` + SSRF-before-`HTTP_FEED_DISABLED` order, enriched `listSignals` + `ILIKE` wildcard escaping, Overview KPIs & Competitor Radar aggregations).
  - `tests/unit/connectors-processor.test.ts` (all 5 connectors + `http_feed` RSS/Atom/JSON parsing, 50-item cap, linear HTML stripping, `javascript:`/`data:` URL sanitization, SSRF rejection, signal deduplication `{ fetched, inserted, deduplicated }`, retryable vs permanent fault dead-letter refund, per-job `AbortSignal` cancellation).
  - `tests/unit/worker-runner.test.ts` (poll tick execution, lease heartbeat extension, `JOB_MAX_RUNTIME_MS` timeout abort, `STALE_LEASE_CONFLICT` abort, periodic `sweepExpiredReservations`, graceful shutdown awaiting in-flight job within grace window).
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit`
- **Rollback Boundary**: Isolated to `src/core/monitors/`, `src/core/analytics/`, `src/core/connectors/`, `src/core/queue/processor.ts`, `src/worker/`, and 3 unit tests.

---

### Step 4.5 — Streaming AI Triage Engine (Zero-Key + BYOK SSE), CRM Pipeline State Machine & Safe Export
- **Risk Tier & Assigned Coding Model**: `High-Risk Core -> Neon high` (`gemini-4-neon`, `effort: high`)
- **Orthogonality / Parallelism Note**: **100% file-disjoint from Step 4.4** after Step 4.3 completes (touches only `src/core/ai/*`, `src/core/crm/*`, and its 2 test files; consumes unified `src/core/shared/sanitizer.ts` from Step 4.1). Can run in parallel with Step 4.4 or sequentially.
- **Exact Target Files to Create/Modify**:
  - `src/core/ai/schema.ts`, `src/core/ai/zero-key-engine.ts`, `src/core/ai/byok-client.ts`, `src/core/ai/service.ts`
  - `src/core/crm/types.ts`, `src/core/crm/state-machine.ts`, `src/core/crm/export.ts`, `src/core/crm/service.ts`
  - `tests/unit/ai-triage-byok.test.ts`
  - `tests/unit/crm-export.test.ts`
- **Core Design & Edge-Case Invariants**:
  - **Zod & Eval Invariants**: Strict `TriageResultSchema` (`intentScore` int `0..100`, `buyingStage`, `priority`, `confidence` `0..1`, `painPoints` 2..5 items, `recommendedAngle`, `humanReviewDraftReply`), intent-to-priority consistency check (`>=85 -> high|urgent`, `>=65 -> medium|high|urgent`, `<40 -> low|medium`), and zero banned placeholder strings (`TODO`, `TBD`, `[Insert`, `{{`, `}}`, `<company>`, `Lorem ipsum`).
  - **BYOK Zero-Leakage, Concurrency Guard & Streaming Refund (`HR-07`, `HR-08`)**: Pre-flight `x-byok-model` validation (`/^[A-Za-z0-9._:/-]{1,64}$/`, rejecting `400 VALIDATION_ERROR` if equal to `x-byok-api-key` or matching `sk-`/`gsk_`/`Bearer `) and SSRF check on custom `baseUrl` with `disallowQueryOrHash: true`; upstream BYOK client uses pinned `node:https` `safeFetch` (`redirect: 'error'`, `Accept-Encoding: identity`, `20_000ms` timeout, `256 KiB` cumulative byte cap, verifying response `Content-Type` matches `text/event-stream` or `application/json`) with dependency-injected `SafeTransport`/`FetchFn` for offline unit tests; sweep expired tenant reservations, reject active concurrent same-signal triage with `409 TRIAGE_IN_PROGRESS`, and reserve `ai_triage` (`2` credits) with `reference_id = treq_<uuid>`, `target_signal_id = signalId`, and `expires_at = now + 60_000ms` BEFORE opening SSE stream; scrub all logs/errors/SSE messages via unified `src/core/shared/sanitizer.ts` and never store any `x-byok-*` header value in `credit_ledger.metadata` or `crm_audit_logs.metadata`; guarantee atomic credit refund on HTTP error, malformed JSON, oversize stream, Zod failure, or `AbortSignal`; persist `ai_triages` via `ON CONFLICT (tenant_id, signal_id) DO UPDATE` inside the reservation-commit transaction, resetting human-approval timestamps and clearing any stale `approved_reply_snapshot` / `reply_approved_at` / `reply_copied_at` on linked tenant `crm_leads`.
  - **CRM HITL & Safe Export (`HR-11`)**: Explicit allowed stage transition table (`New`, `Qualified`, `Contacted`, `Booked`, `Archived`); `approveReply` enforces `humanConfirmed: z.literal(true)` and trimmed non-placeholder `draftReply`, logs `reply_approved` / `reply_copied_for_manual_send` in `crm_audit_logs`, synchronizes any linked tenant `crm_leads` row (`approved_reply_snapshot`, `reply_approved_at`, `reply_copied_at`), and never posts externally; `promoteSignal` uses race-safe `INSERT ... ON CONFLICT (tenant_id, signal_id) WHERE signal_id IS NOT NULL DO NOTHING` with fallback read returning `200` + `alreadyPromoted: true` (`Qualified` if triaged with `intentScore >= 75` else `New`); `exportLeadsCsv` neutralizes `/^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/` with leading `'`, normalizes embedded `\r`/`\r\n`, unconditionally double-quotes every CSV header and data cell (`"..."` with `""` escaping), joins with `\r\n`, and sanitizes `<tenantSlug>` (`replace(/[^a-z0-9-]/gi, '')`).
- **Co-delivered Automated Tests**:
  - `tests/unit/ai-triage-byok.test.ts` (Zero-Key deterministic streaming & invariants across all 5 sources, mocked BYOK OpenAI-compatible SSE stream success via injected `SafeTransport`/`FetchFn`, BYOK query-smuggling & oversize `>256 KiB` rejection, `x-byok-model` secret rejection, `409 TRIAGE_IN_PROGRESS` concurrent same-signal triage & `expires_at` expiry sweep, BYOK `401`/`500`/timeout/invalid-Zod/client-abort atomic credit refund + assertion that raw test API key NEVER appears in error messages, SSE frames, logs, or DB records, and re-triage upsert clearing linked lead approval snapshot).
  - `tests/unit/crm-export.test.ts` (valid/invalid stage transitions, HITL `humanConfirmed: z.literal(true)` + non-placeholder gate, `crm_leads.approved_reply_snapshot` synchronization on approve & re-triage, concurrent idempotent `promoteSignal` & manual lead creation with `signal_id = null`, RFC-4180 unconditional CSV quoting and escaping for `=1+1`, `+cmd`, ` -2+3`, `|calc`, `\t@SUM(A1)`, `\r=1`, `\u0085=1`, `\uFF1D1+1`, commas, quotes, newlines, and `<tenantSlug>` filename sanitization).
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit`
- **Rollback Boundary**: Isolated to `src/core/ai/`, `src/core/crm/`, and 2 unit tests.

---

### Step 4.6 — Thin Next.js REST & SSE API Layer (All 25 Contract Endpoints / 22 Route Files) & Session Security Glue
- **Risk Tier & Assigned Coding Model**: `High-Risk Core -> Neon high` (`gemini-4-neon`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential after Step 4.4 and Step 4.5 (creates `src/core/index.ts` unifying all core exports and binds all 22 Next.js `route.ts` files). Must complete before Step 4.7 UI integration.
- **Exact Target Files to Create/Modify**:
  - `src/core/index.ts`
  - `src/lib/api/session.ts`, `src/lib/api/http.ts`, `src/lib/api/memory-worker.ts`
  - `src/app/api/health/route.ts`
  - `src/app/api/session/route.ts`, `src/app/api/session/reset/route.ts`
  - `src/app/api/overview/route.ts`
  - `src/app/api/monitors/route.ts`, `src/app/api/monitors/[id]/route.ts`, `src/app/api/monitors/[id]/run/route.ts`
  - `src/app/api/jobs/route.ts`, `src/app/api/jobs/process/route.ts`, `src/app/api/jobs/[id]/retry/route.ts`, `src/app/api/jobs/[id]/cancel/route.ts`
  - `src/app/api/competitors/route.ts`
  - `src/app/api/signals/route.ts`, `src/app/api/signals/[id]/triage/stream/route.ts`, `src/app/api/signals/[id]/approve-reply/route.ts`, `src/app/api/signals/[id]/promote/route.ts`
  - `src/app/api/leads/route.ts`, `src/app/api/leads/[id]/route.ts`, `src/app/api/leads/export/route.ts`
  - `src/app/api/workspace/credits/route.ts`, `src/app/api/workspace/settings/route.ts`, `src/app/api/workspace/ledger/route.ts`
  - `tests/unit/api-route-handlers.test.ts`
- **Core Design & Edge-Case Invariants**:
  - Every `route.ts` exports `export const runtime = 'nodejs';` and `export const dynamic = 'force-dynamic';`, awaits `context.params: Promise<{ id: string }>` (Next.js 15), emits `Cache-Control: private, no-store` on all JSON responses, and delegates 100% of business/query logic to `src/core/` (including `/api/monitors*`, `/api/overview`, `/api/competitors`, and `/api/signals` delegating to `src/core/monitors/service.ts` and `src/core/analytics/service.ts`).
  - **Vitest-Compatible Dual-Mode Session Layer (`src/lib/api/session.ts`)**:
    - Reads `cookie` and `x-demo-session-id` directly from `request.headers` and emits `Set-Cookie` directly on the returned `Response` — **never** calling `cookies()` or `headers()` from `next/headers` — so Route Handlers run identically in Next.js 15 and Vitest.
    - Never allocates a `MemoryWorld` session on `GET /api/health` or malformed requests (`GET /api/health` scrubs `503` failures to generic `"Database connectivity check failed"`).
    - In `STORAGE_DRIVER=memory` mode: validates `x-demo-session-id` (`/^[A-Za-z0-9_-]{8,64}$/`, malformed -> `400`), never echoes `x-demo-session-id` into `Set-Cookie`, and mints `sf_demo_session` exclusively via `crypto.randomBytes(16).toString('hex')` with `HttpOnly; SameSite=Lax; Path=/` (adding `Secure` only when request protocol is `https:` or `x-forwarded-proto === 'https'`, never blindly on `NODE_ENV=production`).
    - In `STORAGE_DRIVER=postgres` mode: NEVER allocates `MemoryWorld` or accesses `MemorySessionStore`; stores `{ activeTenantId, activeRole }` in a lightweight HttpOnly preference cookie (`sf_pg_ctx`, strictly validated against existing tenants and `Role` enum, defaulting to `tenant_cloudpulse` / `Owner` when absent or invalid; maps `x-demo-session-id` to a tiny bounded preference-only map for headless API tests) and routes all storage operations to singleton `PostgresStorageAdapter`.
  - **Canonical 7-Step Mutating-Route Pre-Flight Order (`src/lib/api/http.ts` & Route Handlers)**:
    1. **Body Cap & Strict Zod Validation**: enforce `<= 64 KiB` JSON body cap (`400`/`413`), `int4`-safe `.max()` bounds (`perRunCreditCap <= 1_000_000`, `monthlyCreditCap <= 10_000_000`, `rateLimitPerMinute <= 1_000`, `estimatedValueUsd <= 100_000_000`), bounded string/array lengths, explicit allowlisted fields (stripping client-supplied `tenantId`/`signalId`/`triageId` on `POST /api/leads`), escaped `%`/`_`/`\` wildcards on `ILIKE` `q` filters, and merged `nextPerRunCap <= nextMonthlyCap` validation on partial `PATCH /api/workspace/settings` (`400 VALIDATION_ERROR`).
    2. **Same-Origin Guard**: if an `Origin` header is present on a cookie-authenticated mutating request and does not match the request `Host` (or `ALLOWED_ORIGINS`), return `403 FORBIDDEN` (allow absent `Origin` for non-browser API clients / Vitest / Playwright Layer 2).
    3. **Server-Side RBAC (`403`)**: includes requiring `Owner` role on `POST /api/session/reset` whenever `STORAGE_DRIVER=postgres` and `ALLOW_DEMO_RESET=true` (all demo roles remain allowed in session-isolated `memory` mode), and Owner-only `allowHttpFeed?: boolean` on `PATCH /api/workspace/settings`.
    4. **Tenant-Scoped Lookup (`404`)**: primary and fallback queries strictly enforce `tenant_id = ctx.tenantId`.
    5. **Rate-Limit Commit (`429`)**: short committed transaction locked under `tenant_settings FOR UPDATE` so downstream `402`/`422` failures never roll back the hit.
    6. **Outbound SSRF / `HTTP_FEED_DISABLED` Pre-Flight (`422`)** (outside DB tx; SSRF checked before `HTTP_FEED_DISABLED`).
    7. **Atomic DB Transaction**: idempotency claim -> credit reserve -> domain mutation.
  - **Session-Isolated Memory Runner (`src/lib/api/memory-worker.ts`)**: coalesces scheduled `.unref()` drains (`DEMO_JOB_DELAY_MS`, default `250ms`, skipped on `?mode=enqueue_only` or `DEMO_WORKER_AUTO_PROCESS=false`) to at most 1 pending timer per `SessionEntry`, generates a unique `workerId` (`mem-worker-<uuid>`) per drain invocation, and links drain execution to the session's `AbortSignal` so `Reset Demo` / eviction immediately cancels in-flight work without mutating the fresh `MemoryWorld` (`HR-13`).
  - `POST /api/jobs/process`: validates Zod body (`maxJobs: z.number().int().min(1).max(10).default(5)`), passes `tenantId: ctx.tenantId`, and returns `403 FORBIDDEN` when `STORAGE_DRIVER=postgres` unless `ALLOW_TEST_QUEUE_PROCESS=true`.
  - `POST /api/signals/[id]/triage/stream`: validates auth/tenant/`x-byok-model`/SSRF/rate-limit/concurrent-triage/caps/balance and reserves credits synchronously BEFORE returning `new Response(stream, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' } })`; wires **both** `ReadableStream.cancel()`, `request.signal` `abort`, and the session's `AbortSignal` into a single idempotent `settleOrRefundOnce()` finalizer that immediately aborts the upstream BYOK `AbortController` and atomically refunds uncommitted credits (`HR-07`, `HR-08`).
  - `GET /api/leads/export`: emits sanitized `<tenantSlug>` in `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store` on **both** `csv` and `json` responses.
- **Co-delivered Automated Tests**: `tests/unit/api-route-handlers.test.ts` exercising all 25 endpoints directly via Web `Request` / Route Handler invocations (RBAC `403`, cross-tenant `404` including `cancel`/`retry`, Zod `400` + `>64 KiB` body cap + `int4` bounds + merged settings cap + `POST /api/leads` field stripping, `Origin` mismatch `403` & absent `Origin` allowed, `x-demo-session-id` non-fixation, `/api/health` zero `MemoryWorld` allocation, `POST /api/jobs/process` tenant scoping + `maxJobs` + Postgres `403`, `allow_http_feed` toggle & `422 HTTP_FEED_DISABLED`, idempotency `201 -> 200` + `409` hash conflict, `402` balance, `422` caps & SSRF, `429` rate limit, SSE streaming + `ReadableStream.cancel()` refund + `409 TRIAGE_IN_PROGRESS` + dependency-injected BYOK mid-stream refund & scrubbing, `Reset Demo` isolation against in-flight drain timers/SSE streams, `csv` + `json` export headers & formula neutralization, `Viewer` able to switch/reset memory session without trap).
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit && npm run build`
- **Rollback Boundary**: Isolated to `src/core/index.ts`, `src/lib/api/`, `src/app/api/`, and API handler unit test.

---

### Step 4.7 — UI Design System, Responsive App Shell & Pages 1–3 (`/`, `/monitors`, `/competitors`)
- **Risk Tier & Assigned Coding Model**: `Standard -> Helium high` (`gemini-helium`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential after Step 4.6. Creates shared UI primitives, contexts, and app shell consumed by Step 4.8.
- **Exact Target Files to Create/Modify**:
  - `src/app/globals.css`, `src/app/layout.tsx`
  - `src/components/ui/button.tsx`, `card.tsx`, `badge.tsx`, `input.tsx`, `textarea.tsx`, `dialog.tsx`, `select.tsx`, `tabs.tsx`, `switch.tsx`, `tooltip.tsx`, `skeleton.tsx`, `client-chart-container.tsx`
  - `src/lib/client/api-client.ts`, `session-context.tsx`, `byok-context.tsx`, `formatters.ts`
  - `src/components/shell/theme-provider.tsx`, `app-shell.tsx`
  - `src/app/page.tsx`, `src/components/overview/overview-view.tsx`
  - `src/app/monitors/page.tsx`, `src/components/monitors/monitors-view.tsx`
  - `src/app/competitors/page.tsx`, `src/components/competitors/competitors-view.tsx`
  - `tests/unit/byok-client-boundary.test.ts`
- **Core Design & Edge-Case Invariants**:
  - Complete Light/Dark semantic tokens from Section 2.7; `ClientChartContainer` mounts Recharts only after client hydration so zero `width(-1)` SSR console errors occur.
  - `ByokContext` uses strictly React `useState` (zero `localStorage`, `sessionStorage`, `document.cookie`, or `IndexedDB`).
  - `AppShell`: desktop left sidebar (`w-64`), mobile compact top bar + fixed bottom nav (`min-h-[44px]`, `pb-20 lg:pb-6`), `Viewer` read-only banner, tenant/role switchers, Light/Dark toggle, BYOK status indicator, `Reset Demo` button.
  - `/overview`: renders external signal links strictly when URL protocol is `https:`/`http:` with `target="_blank" rel="noopener noreferrer"`.
  - `/monitors`: New Monitor Radix Dialog (`monitor-feed-url-input` wired to `targetUrl`), live weighted credit cost preview, Run Now + active toggle, job queue filter tabs + Retry/Cancel controls (disable/hide `job-retry-btn-<id>` whenever `retriedByJobId` is non-null), smart polling (`1.5s` ONLY while any job is `queued` or `running`, stopping cleanly when idle).
  - `/competitors`: summary cards, Recharts comparison bar chart, pain-point clusters linking cleanly to `/triage?competitor=<name>`.
  - Every `data-testid` from Section 2.7 for Shell, `/`, `/monitors`, and `/competitors` implemented verbatim.
- **Co-delivered Automated Tests**: `tests/unit/byok-client-boundary.test.ts` verifying `byok-context.tsx` has zero Web Storage/cookie calls, SSE client parser handles fragmented chunks/errors cleanly, and display formatters map lowercase enums cleanly.
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit && npm run build`
- **Rollback Boundary**: Isolated to `src/components/{ui,shell,overview,monitors,competitors}/`, `src/lib/client/`, `src/app/{globals.css,layout.tsx,page.tsx,monitors/,competitors/}`.

---

### Step 4.8 — Pages 4–6 UI (`/triage`, `/pipeline`, `/workspace`)
- **Risk Tier & Assigned Coding Model**: `Standard -> Helium high` (`gemini-helium`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential after Step 4.7 (consumes `src/components/ui/*`, `src/lib/client/*`, `AppShell`). Zero edits to `src/core/**` or `src/app/api/**`.
- **Exact Target Files to Create/Modify**:
  - `src/app/triage/page.tsx`, `src/components/triage/triage-view.tsx`
  - `src/app/pipeline/page.tsx`, `src/components/pipeline/pipeline-view.tsx`
  - `src/app/workspace/page.tsx`, `src/components/workspace/workspace-view.tsx`
- **Core Design & Edge-Case Invariants**:
  - `/triage`: `src/app/triage/page.tsx` MUST be an async Server Component awaiting Next.js 15 `searchParams: Promise<{ competitor?: string }>` and passing `initialCompetitor` to `<TriageView initialCompetitor={...} />` (never calling bare `useSearchParams()`). Split-pane inbox honoring `initialCompetitor`; source/search filters; renders external signal links strictly when URL protocol is `https:`/`http:` with `target="_blank" rel="noopener noreferrer"`; live streaming SSE triage (`Run AI Triage` + `Abort`), live reasoning/draft streaming chunks, structured score/stage/priority/pain-points display, BYOK failure banner with 1-click Zero-Key retry, editable draft textarea (`triage-draft-textarea`) that automatically resets `triage-human-confirm-checkbox` to `false` on any edit, mandatory `triage-human-confirm-checkbox` gating `Approve & Copy Reply` (clipboard write with safe fallback), `Promote to CRM Pipeline`, zero auto-posting controls.
  - `/pipeline`: Radix Tabs switching Kanban (`5` stage columns with accessible `Radix Select` quick-move dropdowns) and sortable Table view; Lead Detail Radix Dialog with notes editor, estimated deal value, approved reply snapshot, and chronological immutable audit log; CSV and JSON export triggers.
  - `/workspace`: credit balance gauge & monthly progress bar, weighted credit cost table, Owner-only cap/rate-limit & `settings-allow-http-feed-switch` (`allowHttpFeed`, default `false`) form (visibly locked with `settings-owner-only-notice` for `Analyst`/`Viewer`), filterable append-only ledger table, RBAC matrix card, memory-only BYOK config panel (`byok-api-key-input` with `type="password"`, `autoComplete="off"`, `spellCheck={false}`, zero-persistence trust notice, Save/Clear), 1-click `Reset Demo`.
  - Every `data-testid` from Section 2.7 for `/triage`, `/pipeline`, and `/workspace` implemented verbatim; zero horizontal overflow at `1440x900` and `390x844`; full Light & Dark contrast.
- **Co-delivered Automated Tests**: Verified via typecheck, lint, unit suite, and production build; full interactive coverage runs in Step 4.9.
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit && npm run build`
- **Rollback Boundary**: Isolated to `src/app/{triage,pipeline,workspace}/` and `src/components/{triage,pipeline,workspace}/`.

---

### Step 4.9 — 3-Layer Playwright Verification Suite (UI E2E POM, API Contract & Security, AI Evals)
- **Risk Tier & Assigned Coding Model**: `Standard -> Helium high` (`gemini-helium`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential after Step 4.8 (validates the full production build on port `3101`). Strictly disjoint from `src/`.
- **Exact Target Files to Create/Modify**:
  - `playwright.config.ts`
  - `tests/pages/app-shell.page.ts`, `overview.page.ts`, `monitors.page.ts`, `competitors.page.ts`, `triage.page.ts`, `pipeline.page.ts`, `workspace.page.ts`
  - `tests/e2e/full-saas-flows.spec.ts` (Layer 1)
  - `tests/api/contract-security.spec.ts` (Layer 2)
  - `tests/evals/ai-triage-evals.spec.ts` (Layer 3)
- **Core Design & Edge-Case Invariants**:
  - Provision Playwright Chromium via `npx playwright install chromium` (with optional `PLAYWRIGHT_CHROME_CHANNEL=chrome` env fallback).
  - `playwright.config.ts` launches built app on `http://127.0.0.1:3101` (`webServer.url: 'http://127.0.0.1:3101/api/health'`, `STORAGE_DRIVER=memory`), zero flaky sleeps.
  - **Layer 1 (UI E2E POM)**: Desktop (`1440x900`) + Mobile (`390x844`), zero `console.error`/`pageerror`, zero horizontal overflow across all 6 pages, workspace switch isolates counts/data, RBAC `Viewer`/`Analyst`/`Owner` UI & server enforcement, monitor creation + manual run + queue transition + retry pre-seeded `dead_letter` (verifying retry button disables after retry) + cancel queued job, streaming AI triage + human confirmation (verifying checkbox resets on draft edit) + approve/copy + CRM promote, Kanban/Table transition + CSV/JSON download, Light/Dark persistence across reload, `Reset Demo` baseline restoration.
  - **Layer 2 (API Contract & Security)**: Isolated `x-demo-session-id` per test; Zod `400`, cross-tenant `404` (including `cancel`/`retry`), `Idempotency-Key` replay (`200` + `X-Idempotency-Replayed: true`, zero extra deduction) & hash mismatch (`409`), `402` balance exhaustion, `422` caps, `422 HTTP_FEED_DISABLED` & SSRF vectors (`http://127.0.0.1`, `https://169.254.169.254`, `https://[::ffff:127.0.0.1]`, `https://postgres/`, `https://example.com:5432`, `file:///etc/passwd`), `429` rate limit, RBAC `403` & `Origin` mismatch `403`, BYOK secret non-leakage in headers/error responses, CSV & JSON export headers (`Content-Disposition`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`) and CSV formula escaping (`=CMD`, `+SUM`, `-2+3`, `|calc`, `\t@IMPORT`).
  - **Layer 3 (AI Output Evals)**: Golden signals across all 5 sources; strict SSE frame order (`meta -> delta+ -> result -> done`), `TriageResultSchema.parse()`, intent-to-priority invariants, `painPoints.length >= 2`, zero banned placeholders, plus live pre-flight BYOK invalid/blocked endpoint rejection (`422 SSRF_BLOCKED`, zero credit deduction, zero API key echo). *(Post-reservation mid-stream BYOK `401`/`500`/timeout/Zod-error/client-abort atomic credit refunds are proven deterministically via dependency-injected `SafeTransport`/`FetchFn` in `tests/unit/ai-triage-byok.test.ts` and `tests/unit/api-route-handlers.test.ts` with zero production SSRF bypass.)*
- **Co-delivered Automated Tests**: Complete 3-layer Playwright suite (`npm run test:e2e`).
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run build && npm run test:e2e`
- **Rollback Boundary**: Isolated to `playwright.config.ts` and `tests/{pages,e2e,api,evals}/`.

---

### Step 4.10 — Clean Delivery Audit Script, GitHub Actions CI, `README.md` & Local Portfolio Media Script
- **Risk Tier & Assigned Coding Model**: `Standard -> Helium high` (`gemini-helium`, `effort: high`)
- **Orthogonality / Parallelism Note**: Sequential final step; audits the complete codebase and scripts visual capture against the finished build.
- **Exact Target Files to Create/Modify**:
  - `INITIAL_BRIEF.md` *(single-line neutral-wording scrub on line 65 per `T-08`; highlighted transparently in Gate 1)*
  - `scripts/delivery-audit.sh` (executable `chmod +x`)
  - `.github/workflows/ci.yml`
  - `scripts/capture-portfolio-media.ts`
  - `README.md`
- **Core Design & Edge-Case Invariants**:
  - `INITIAL_BRIEF.md` line 65 scrub: replace third-party marketplace vocabulary with neutral public-portfolio wording (`- English portfolio showcase copy draft (portfolio-media/showcase-copy.md).`) so every tracked file passes clean-delivery hygiene while preserving the local gitignored showcase copy deliverable *(Gate 1 Transparency Note: highlight this single-line scrub explicitly for owner confirmation)*.
  - `scripts/delivery-audit.sh`: strictly macOS `bash 3.2` + BSD `grep -E` portable (no `grep -P`, `declare -A`, `mapfile`, `globstar`); file universe is `git ls-files --cached --others --exclude-standard` filtered to existing regular files (`[ -f "$f" ]`), auditing both tracked and newly created non-gitignored files across 10 false-positive-safe path-scoped checks:
    1. **Secrets**: match `sk-[A-Za-z0-9_-]{20,}`, `gsk_[A-Za-z0-9_-]{20,}`, `github_pat_[A-Za-z0-9_]{20,}`, `gh[pousr]_[A-Za-z0-9]{20,}`, `AKIA[0-9A-Z]{16}`, `AIza[0-9A-Za-z_-]{35}`, and `-----BEGIN .*PRIVATE KEY-----`; exclude `scripts/delivery-audit.sh` itself and synthetic `sk-test-`/`sk-fake-`/`test-placeholder` fixtures strictly inside `tests/`.
    2. **Personal absolute paths**: match concrete home-directory prefixes (`/(Users|home)/[A-Za-z0-9_-][A-Za-z0-9._-]*`), catching real machine paths without false-failing on `AGENTS.md`'s ellipsis examples; exclude `scripts/delivery-audit.sh` itself.
    3. **Local proxies**: scan `src/`, `scripts/` (excluding `delivery-audit.sh`), `.env.example`, `docker-compose.yml`, `Dockerfile`, `orca.yaml`, `.github/` for local proxy literals (`127\.0\.0\.1:(7890|7891|1080|8080|8118)`, `HTTP_PROXY=`, `HTTPS_PROXY=`, `ALL_PROXY=`).
    4. **Backdoors / forbidden patterns**: scan `src/` only for forbidden lock/obfuscation/auto-post patterns.
    5. **Framework decoupling & dev-only boundary**: scan `src/core/` and `src/worker/` for `next`, `react`, `@/(app|components|lib)`, and relative `\.\./(.*\/)?(app|components|lib)(/|['"])`; scan all of `src/` for `@electric-sql/pglite` and `drizzle-orm/pglite`.
    6. **Zero Redis/BullMQ**: scope to `package.json`, `package-lock.json`, `docker-compose.yml`, `Dockerfile`, and `src/`.
    7. **Artifacts / binaries / env leaks**: fail if any non-gitignored or tracked file exists under `artifacts/`, `portfolio-media/`, `.env*` (except `.env.example`), `*.pem`, `*.key`, or binary media (`*.png`, `*.jpg`, `*.webp`, `*.mp4`, `*.webm`) under `docs/orca-runs/`.
    8. **`.env.example` safety**: verify zero real secrets or local proxies in `.env.example`.
    9. **BYOK Web Storage ban**: scan `src/` ensuring `byok-context.tsx`, `/workspace`, and `/triage` never touch `localStorage`, `sessionStorage`, `document.cookie`, or `indexedDB`.
    10. **English-only & Zero Marketplace/Private Business Vocab**: portable 1-line `node -e` UTF-8 check banning CJK ranges (`/[\u3400-\u9FFF\uF900-\uFAFF]/`) and case-insensitive third-party freelance marketplace / NDA-proposal vocabulary across non-lockfile text files (excluding `scripts/delivery-audit.sh`), concluding with a clear PASS/FAIL summary and non-zero exit on any violation.
  - `.github/workflows/ci.yml`: 3 jobs on Node `22`: `quality-and-audit` (`typecheck`, `lint`, `audit:delivery`), `unit-and-postgres-integration` (with `postgres:16-alpine` service running `db:migrate`, `db:seed`, `test:unit`, `test:integration`), and `build-and-playwright` (running `npx playwright install --with-deps chromium`, `npm run build`, and `npm run test:e2e`).
  - `scripts/capture-portfolio-media.ts`: runs against the built server on port `3101` to generate exact gitignored `portfolio-media/` deliverables: `card4-cover-light.png` (`1440x900`, `2x`), `card4-cover-dark.png` (`1440x900`, `2x`), `card4-architecture-qa.png`, `card4-demo-video.mp4` (`1280x720`, `ffmpeg` H.264 `yuv420p` `+faststart`), and `showcase-copy.md`, plus Light/Dark desktop+mobile QA captures into gitignored `artifacts/ui-shots/`.
  - `README.md`: crisp, natural English engineering documentation covering architecture, dual-mode Quick Start (Zero-DB Demo & Docker PostgreSQL), 5 credit & execution guardrails, BYOK & HITL security model, verification pyramid, and self-hosting guide (strictly zero private business or third-party marketplace vocabulary).
- **Co-delivered Automated Tests**: Full verification pyramid execution, local media capture verification against built port `3101` server, and audit script pass on macOS host.
- **Step Verification Commands**: `npm run typecheck && npm run lint && npm run test:unit && npm run build && npm run test:e2e && npm run media:capture && ./scripts/delivery-audit.sh`
- **Rollback Boundary**: Isolated to `INITIAL_BRIEF.md` (line 65), `scripts/`, `.github/workflows/ci.yml`, and `README.md`.

---

## 4. Anti-Regression & Verification Matrix

### 4.1 `AGENTS.md` Red-Line Enforcement Matrix

| `AGENTS.md` Red Line | Architectural Prevention | Automated Verification Gate |
| --- | --- | --- |
| Zero backdoors, time-locks, telemetry, obfuscation | Clean auditable TypeScript; zero hidden endpoints or fault triggers in prod code | `scripts/delivery-audit.sh` Check #4 + Step 5B Carbon security review |
| Zero hardcoded secrets, personal paths, local proxy addresses | Env-injected config; secret-free `.env.example`; `.gitignore` blocks `.env.*`/`*.pem`/`*.key`; repo-relative scripts only | `scripts/delivery-audit.sh` Checks #1, #2, #3, #7, #8 (tracked + untracked files) |
| Zero private business/client/NDA/marketplace data | 100% synthetic English B2B fixtures (`CloudPulse DevTools`, `MetricForge Analytics`); `INITIAL_BRIEF.md` line 65 neutralized | `scripts/delivery-audit.sh` Check #10 + `README.md` / fixture audit |
| Framework-agnostic `src/core/` & `src/worker/` + dev-only PGlite | Strict acyclic module graph; zero aliased/relative `next`/`react`/`app`/`components`/`lib` imports; zero `pglite` in `src/` | ESLint `no-restricted-imports` + `scripts/delivery-audit.sh` Check #5 |
| Transactional PostgreSQL queue, zero Redis | Drizzle ORM `FOR UPDATE SKIP LOCKED` + `Memory` parity; 4-service Docker Compose (`postgres + migrate + web + worker`) | `scripts/delivery-audit.sh` Check #6 + `storage-parity.test.ts` + CI `pg-concurrency.test.ts` (Step 4.3) |
| Five credit & execution guardrails | Integer pricing, locked 2-phase ledger, caps, dedup/single-tx idempotency, committed rate limit/pinned-lookup SSRF/backoff | `credits-guardrails.test.ts`, `queue-engine.test.ts`, `rbac-ssrf.test.ts`, Playwright Layer 2 |
| BYOK tab-memory-only & zero secret leakage | `ByokContext` (`useState` only), header transport, `x-byok-model` validation, unified literal `sanitizer.ts`, recursive `logger.ts` | `byok-client-boundary.test.ts`, `ai-triage-byok.test.ts`, `delivery-audit.sh` Check #9, Playwright Layer 2 & 3 |
| Human-in-the-loop only (no auto-post / CAPTCHA bypass) | Mandatory `humanConfirmed: z.literal(true)` gate + checkbox reset on edit + audit log + lead snapshot sync; zero outbound posting | `crm-export.test.ts`, Playwright Layer 1, `delivery-audit.sh` Check #4 |
| English only, port `3101`, clean gitignored media | Port `3101` pinned everywhere; `artifacts/` & `portfolio-media/` gitignored | `delivery-audit.sh` Checks #7 & #10 + `playwright.config.ts` + `npm run build` |

### 4.2 High-Risk Edge-Case Protection Matrix (`HR-01` — `HR-14`)

| ID | Risk Scenario | Locked Defense (Step) | Automated Verification Proof |
| --- | --- | --- | --- |
| **HR-01** | Concurrent credit balance / monthly cap race & cross-month refund drift | Single locked `credit_accounts` row (`FOR UPDATE` / `AsyncMutex`); lazy UTC `YYYY-MM` rollover inside `reserve`/`commit`/`refund`; same-month-only `GREATEST(0, monthly_spent - amount)` refund; DB `CHECK >= 0` (Steps 4.2, 4.3) | `credits-guardrails.test.ts` (20x parallel `Promise.all` + `FakeClock` cross-month refund) + CI `pg-concurrency.test.ts` |
| **HR-02** | Double-refund race or multi-tenant `40P01` deadlock in lease reclamation | Fencing predicate `(id, status='running', worker_id, attempts)` + reservation CAS `WHERE status = 'reserved'` + bounded per-job independent `reclaimExpiredLeases` transactions (`job_queue -> credit_accounts` lock order) (Steps 4.2, 4.3) | `queue-engine.test.ts` + CI `pg-concurrency.test.ts` |
| **HR-03** | Stale worker late commit/fail or runaway heartbeat renewal | Fencing check returns 0 rows (`STALE_LEASE_CONFLICT`); `JOB_MAX_RUNTIME_MS` (`30s`) stops heartbeat renewal and aborts job via `AbortController` on timeout or `STALE_LEASE_CONFLICT` (Steps 4.3, 4.4) | `queue-engine.test.ts` + `worker-runner.test.ts` |
| **HR-04** | Final-attempt crash loop exceeding `max_attempts` | `reclaimExpiredLeases` sends `attempts >= max_attempts` directly to `dead_letter` + refund; DB `CHECK (attempts <= max_attempts)` (Steps 4.2, 4.3) | `queue-engine.test.ts` + `storage-parity.test.ts` (PGlite CHECK test) |
| **HR-05** | Free retry or double-click retry double-billing | `retryJob` locks row `FOR UPDATE`, requires `retried_by_job_id IS NULL` (`409 JOB_NOT_RETRYABLE` otherwise), sets `retried_by_job_id = newJob.id` atomically with fresh reservation; UI disables button when set (Steps 4.2, 4.3, 4.7) | `queue-engine.test.ts` + Playwright Layer 1 & 2 |
| **HR-06** | Partial transaction rollback leak or idempotency key poisoning | Atomic `db.transaction` (PG) / `structuredClone` rollback (Memory) spanning single-tx idempotency claim + reserve + ledger + job; errors roll back cleanly without poisoning key (Steps 4.2, 4.3) | `storage-parity.test.ts` + `credits-guardrails.test.ts` |
| **HR-07** | SSE disconnect / orphaned `ai_triage` reservation / concurrent same-signal double-billing | `expires_at` (`60s`) + `target_signal_id` partial unique index (`409 TRIAGE_IN_PROGRESS`); `sweepExpiredReservations` in `reserve`, `GET /api/workspace/credits`, and worker; BOTH `ReadableStream.cancel()` and `request.signal` abort wired to `settleOrRefundOnce()` (Steps 4.2–4.6) | `ai-triage-byok.test.ts` + `api-route-handlers.test.ts` + Playwright Layer 3 |
| **HR-08** | BYOK secret leak in logs, errors, SSE, DB metadata, or storage | `ByokContext` memory-only (`autoComplete="off"`); `x-byok-model` strict regex + secret rejection; zero `x-byok-*` metadata persistence; unified literal `split/join` `sanitizer.ts` (`.trim()`, `encodeURIComponent()`, `sk-`/`gsk_`/`AIza`/`Bearer`) + recursive `logger.ts`; `redirect: 'error'` (Steps 4.1, 4.5–4.8) | `shared-primitives.test.ts` + `ai-triage-byok.test.ts` + `byok-client-boundary.test.ts` + `delivery-audit.sh` #9 + Playwright Layer 2 & 3 |
| **HR-09** | SSRF bypass (DNS rebinding, non-443 ports, Docker single-label hosts, mapped IPv6, gzip bomb) & `http_feed` XSS | Pinned `node:https` `lookup` + `servername` SNI; `https:` + port `443`/empty + multi-label FQDN + expanded IPv4/IPv6 CIDR + `disallowQueryOrHash` + `ENOTFOUND -> 422 SSRF_BLOCKED`; `Accept-Encoding: identity` + byte caps; `allow_http_feed` toggle (`422 HTTP_FEED_DISABLED`); 50-item cap + `https:`/`http:` item URL guard (Steps 4.3, 4.4, 4.6–4.8) | `rbac-ssrf.test.ts` + `monitors-analytics.test.ts` + `connectors-processor.test.ts` + `api-route-handlers.test.ts` + Playwright Layer 2 |
| **HR-10** | Cross-tenant ID oracle, RBAC bypass, cross-tenant `/api/jobs/process`, or CSRF | Mandatory `tenantId` filter returning `404` on primary & fallback queries; tenant-scoped `POST /api/jobs/process` (`maxJobs 1..10`, Postgres `403` gate); Same-Origin guard; Owner-only Postgres `Reset Demo` & settings; committed rate-limit tx (Steps 4.2, 4.3, 4.6) | `storage-parity.test.ts` + `queue-engine.test.ts` + `rbac-ssrf.test.ts` + `api-route-handlers.test.ts` + Playwright Layer 2 |
| **HR-11** | CSV formula injection, export header sniffing, or stale HITL approval snapshot | Unconditional double-quoting + `/^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/` neutralization + sanitized `<tenantSlug>` + security headers on `csv` & `json`; `approveReply` & re-triage sync `crm_leads.approved_reply_snapshot`; `/triage` checkbox resets on edit (Steps 4.5, 4.6, 4.8) | `crm-export.test.ts` + `api-route-handlers.test.ts` + Playwright Layer 1 & 2 |
| **HR-12** | Memory demo RAM growth, cookie fixation, Postgres world leak, or `Reset Demo` timer/SSE races | Per-session `SessionEntry` `{ adapter, abortController, drainTimer, epoch }` aborted & swapped on reset/eviction; random `sf_demo_session` (`SameSite=Lax`, conditional `Secure`, never echoing `x-demo-session-id`); zero `MemoryWorld` on `/api/health` or `postgres` mode (`sf_pg_ctx`); LRU 200 / 60m TTL (Steps 4.2, 4.6) | `storage-parity.test.ts` + `api-route-handlers.test.ts` + Playwright Layer 1 & 2 |
| **HR-13** | Memory demo queue stall or Playwright timer flakiness | Coalesced `.unref()` session runner (`mem-worker-<uuid>`, `DEMO_JOB_DELAY_MS=250`) linked to session `AbortSignal` + `?mode=enqueue_only` + tenant-scoped `POST /api/jobs/process` + idle-stopping UI poll (Steps 4.4, 4.6, 4.7) | `api-route-handlers.test.ts` + Playwright Layer 1 & 2 |
| **HR-14** | Node `v26.12.1`, ESLint 9, Next.js 15 `searchParams`, or macOS `bash 3.2` drift | `@eslint/eslintrc` `FlatCompat`, Vitest `@/` alias, Next.js 15 async `searchParams` on `/triage`, local PGlite smoke test + Node-26 fallback guard, POSIX bash 3.2 `delivery-audit.sh`, CI Node 22 + `postgres:16-alpine` + `npx playwright install --with-deps chromium` (Steps 4.1, 4.2, 4.8, 4.10) | `shared-primitives.test.ts` + `npm run build` + `./scripts/delivery-audit.sh` + `.github/workflows/ci.yml` |

---

## 5. Revision Closure Log (`T-01` — `T-20`)

| Canonical ID | Severity | Arbitrated Revision Summary | Updated Sections in `02-dev-plan.md` |
| :---: | :---: | --- | --- |
| `T-01` | `BLOCKER` | Moved `tests/integration/pg-concurrency.test.ts` from Step 4.2 to Step 4.3; locked explicit `StorageAdapter` / `TransactionalUnitOfWork` interface boundary. | Section 3 (Step 4.2, Step 4.3), Section 4.1 |
| `T-02` | `BLOCKER` | Added `db:seed` script, `src/core/storage/postgres/seed.ts` (`seedPostgresIfEmpty`), multi-stage `Dockerfile` (`deps`/`builder`/`web`/`worker`), and 4-service `docker-compose.yml` (`postgres`, one-shot `migrate`, `web`, `worker`). | Section 1.1, Section 2.1, Section 2.2, Section 3 (Step 4.1, Step 4.2), Section 4.1 |
| `T-03` | `BLOCKER` | Pinned `@electric-sql/pglite@^0.3.14`; set `AppDatabase = PgDatabase<any, typeof schema>` with single localized eslint-disable + compile-time assignability test; locked `migrate.ts` to `node-postgres/migrator`; banned `pglite` under `src/`; documented Node 26 fallback. | Section 1.1, Section 2.1, Section 2.2, Section 3 (Step 4.1, Step 4.2), Section 4.2 (`HR-14`) |
| `T-04` | `BLOCKER` | Pinned `safeFetch` DNS lookup via built-in `node:https` + `servername` SNI + optional `SafeTransport` hook; restricted ports (`443`/empty), single-label hosts, raw IPs, BYOK query/hash, expanded IPv4/IPv6 CIDRs; added `Accept-Encoding: identity`, byte caps (`1 MiB`/`256 KiB`), and BYOK `Content-Type` validation. | Section 2.6, Section 3 (Steps 4.3, 4.4, 4.5), Section 4.2 (`HR-09`) |
| `T-05` | `BLOCKER` | Added `credit_reservations.expires_at` (`60s`), `target_signal_id`, and active `ai_triage` partial unique index (`409 TRIAGE_IN_PROGRESS`); added `sweepExpiredReservations` (reserve, credits read, worker); wired BOTH `ReadableStream.cancel()` and `request.signal` abort to `settleOrRefundOnce()`; atomic `ON CONFLICT` upsert on `ai_triages`. | Section 2.4 (Table #4), Section 2.5 (Error Codes, Route #16, #23), Section 3 (Steps 4.2, 4.3, 4.4, 4.5, 4.6), Section 4.2 (`HR-07`) |
| `T-06` | `BLOCKER` | Added optional `tenantId` scoping to queue claim/reclaim/drain; tenant-scoped `POST /api/jobs/process` with Zod `maxJobs` (`1..10`) and Postgres `403` gate; enforced `tenant_id` on primary & fallback existence lookups (`404`, never `409` oracle). | Section 2.5 (Routes #11, #12, #13), Section 3 (Steps 4.3, 4.4, 4.6, 4.9), Section 4.2 (`HR-10`) |
| `T-07` | `BLOCKER` | Made `idempotency_keys.response_status`/`response_body` nullable and switched to atomic single-tx expired-prune + `INSERT ... ON CONFLICT DO NOTHING` claiming after pre-tx checks; added `job_queue.retried_by_job_id` + `FOR UPDATE` single-use retry lock + `/monitors` UI button disable. | Section 2.4 (Tables #7, #8), Section 2.5 (Routes #7, #9, #12, #20), Section 3 (Steps 4.2, 4.3, 4.7), Section 4.2 (`HR-05`, `HR-06`) |
| `T-08` | `MAJOR` | Hardened `.gitignore` (`.env.*`, `*.pem`, `*.key`); added `INITIAL_BRIEF.md` line 65 neutral-wording scrub (with Gate 1 note); specified untracked-aware, POSIX-portable, false-positive-safe path-scoped Checks #1–#10 for `scripts/delivery-audit.sh`. | Section 1.1, Section 3 (Step 4.1, Step 4.10), Section 4.1 |
| `T-09` | `MAJOR` | Added `src/core/monitors/service.ts`, `src/core/analytics/service.ts`, and `tests/unit/monitors-analytics.test.ts` in Step 4.4 (preserving 100% file disjointness with Step 4.5); delegated `/api/monitors*`, `/api/overview`, `/api/competitors`, `/api/signals` in Step 4.6. | Section 2.2, Section 2.5 (Routes #5, #6, #14, #15), Section 3 (Summary Table, Step 4.4, Step 4.6) |
| `T-10` | `MAJOR` | Banned `next/headers` in `src/lib/api/session.ts` for Vitest compatibility; specified `STORAGE_DRIVER=postgres` session context (`sf_pg_ctx` HttpOnly cookie + bounded preference map for `x-demo-session-id`, zero `MemoryWorld` allocation). | Section 2.5 (Route #2), Section 3 (Step 4.6), Section 4.2 (`HR-12`) |
| `T-11` | `MAJOR` | Hoisted `domain-types.ts`, `pricing.ts`, and unified `sanitizer.ts` to `src/core/shared/` in Step 4.1; removed duplicate `src/core/ai/sanitizer.ts` from Step 4.5; kept `src/core/credits/pricing.ts` as thin re-export for strictly acyclic imports. | Section 2.2, Section 2.3, Section 3 (Steps 4.1, 4.2, 4.3, 4.5) |
| `T-12` | `MAJOR` | Added `ON DELETE SET NULL` to 3 nullable `reservation_id` FKs (#5, #7, #10); added 5 missing enum `CHECK` constraints (#2, #4, #7, #9, #10); locked `npm run db:generate -- --name initial`; made `seed-data.ts` clock-driven (`now: Date`) with dynamic `monthly_period`. | Section 2.3, Section 2.4 (Tables #2, #4, #5, #7, #9, #10), Section 3 (Step 4.2) |
| `T-13` | `MAJOR` | Added `@eslint/eslintrc@^3.3.1` `FlatCompat`, global ESLint ignores, relative import & `pglite` bans; configured Vitest `@/` alias & include/exclude; locked `/triage/page.tsx` as Next.js 15 async Server Component awaiting `searchParams`. | Section 2.1, Section 3 (Step 4.1, Step 4.8), Section 4.2 (`HR-14`) |
| `T-14` | `MAJOR` | Added `{ adapter, abortController, drainTimer, epoch }` to `SessionEntry`; coalesced memory drains with unique `mem-worker-<uuid>`; aborted timers/fetches/SSE streams and swapped fresh `MemoryWorld` on `Reset Demo` & eviction + regression test. | Section 2.5 (Route #4), Section 3 (Step 4.2, Step 4.6), Section 4.2 (`HR-12`, `HR-13`) |
| `T-15` | `MAJOR` | Added lazy UTC rollover inside `reserve`/`commit`/`refund` with same-month-only `GREATEST(0, monthly_spent - amount)` + lazy `effectiveMonthlySpent`; refactored `reclaimExpiredLeases` to bounded per-job independent transactions (`job_queue -> credit_accounts`); added `JOB_MAX_RUNTIME_MS` (`30s`) bounded worker heartbeat & abort. | Section 2.5 (Routes #5, #23), Section 3 (Step 4.3, Step 4.4), Section 4.2 (`HR-01`, `HR-02`, `HR-03`) |
| `T-16` | `MAJOR` | Added `422 HTTP_FEED_DISABLED`, `allowHttpFeed` (Owner-only) + `settings-allow-http-feed-switch`, required `targetUrl` + SSRF-before-`HTTP_FEED_DISABLED` order, `http-feed.ts` 50-item cap / linear HTML strip / `https:`-`http:` URL guard, and UI link protocol guard. | Section 2.3, Section 2.5 (Error Codes, Routes #7, #8, #9, #24), Section 2.6, Section 2.7, Section 3 (Steps 4.4, 4.6, 4.7, 4.8), Section 4.2 (`HR-09`) |
| `T-17` | `MAJOR` | Hardened unified `sanitizer.ts` with literal `split/join` (`.trim()`, `encodeURIComponent()`), `gsk_`/`AIza`, and recursive `logger.ts` `Error.cause` scrubbing; validated `x-byok-model` regex & secret rejection; banned `x-byok-*` metadata storage; added `autoComplete="off"` / `spellCheck={false}` on key input. | Section 2.5 (Route #16), Section 2.6, Section 3 (Steps 4.1, 4.5, 4.6, 4.8), Section 4.2 (`HR-08`) |
| `T-18` | `MAJOR` | Locked canonical 7-step mutating-route pre-flight order (64 KiB body cap, `int4` bounds, merged settings caps, `POST /api/leads` field stripping, escaped `ILIKE` wildcards, Same-Origin guard, RBAC + Postgres Owner reset gate, `404`, committed rate-limit tx under `tenant_settings FOR UPDATE`, SSRF, atomic tx); prevented cookie fixation, `/api/health` world allocation & raw `503`; added `Cache-Control: private, no-store`. | Section 2.5 (Error Codes, Routes #1, #2, #4, #15, #19, #20, #24), Section 3 (Step 4.3, Step 4.6), Section 4.2 (`HR-10`, `HR-12`) |
| `T-19` | `MINOR` | Mapped `ENOTFOUND`/`EAI_AGAIN` to `422 SSRF_BLOCKED`; aligned Playwright Layer 3 BYOK eval with live pre-flight SSRF rejection + unit-level `SafeTransport` mid-stream refunds; specified exact `portfolio-media/` filenames, `npm run media:capture` verification, and CI `npx playwright install --with-deps chromium`. | Section 2.6, Section 3 (Steps 4.3, 4.5, 4.9, 4.10), Section 4.2 (`HR-09`, `HR-14`) |
| `T-20` | `MINOR` | Enforced unconditional CSV double-quoting, expanded formula-prefix neutralization (`|`, C1, fullwidth), sanitized `<tenantSlug>`, and security headers on BOTH `csv` & `json` exports; made `promoteSignal` `ON CONFLICT` race-safe; tightened `approveReply` & synced `crm_leads.approved_reply_snapshot` on approve/re-triage; auto-reset `/triage` checkbox on draft edit. | Section 2.5 (Routes #17, #18, #22), Section 2.6, Section 3 (Steps 4.5, 4.6, 4.8, 4.9), Section 4.2 (`HR-11`) |
