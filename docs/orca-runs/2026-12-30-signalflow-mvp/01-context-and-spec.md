# Step 1 — Unified Context, Architecture & Specification Contract

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Repository**: `signalflow-ai`
- **Worktree Branch**: `zhoushenbin/signalflow-mvp` (base `main@50ca51f`)
- **Pipeline Tier**: **Deep Tier** (hits multiple high-risk triggers: PostgreSQL DDL/migrations, multi-tenant RBAC, atomic credit ledger & caps, `FOR UPDATE SKIP LOCKED` transactional job queue, BYOK/SSRF security boundaries, and full multi-module greenfield architecture)
- **Source Inputs**: `AGENTS.md`, `INITIAL_BRIEF.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, `01-research-arch-dataflow.md`, `01-research-ui-api-security.md`

---

## 1. Confirmed Scope & Hard Non-Goals

### In Scope (Owner-Approved)
1. **Dual-Mode Single Codebase**:
   - **Zero-DB Live Demo Mode (`STORAGE_DRIVER=memory`, default)**: Zero login required; per-session isolated state (`sf_demo_session` HttpOnly cookie + `x-demo-session-id` header for API tests; bounded LRU max 200 sessions / 60m TTL on `globalThis`); pre-seeded with 2 synthetic English B2B workspaces (`CloudPulse DevTools` and `MetricForge Analytics`), 3 switchable RBAC roles (`Owner`, `Analyst`, `Viewer`), and 1-click `Reset Demo`.
   - **Self-Hosted Production Mode (`STORAGE_DRIVER=postgres`)**: PostgreSQL 16 + Drizzle ORM + SQL migrations + `FOR UPDATE SKIP LOCKED` transactional job queue (strictly zero Redis) + standalone background worker daemon (`src/worker/`, `npm run worker`) + `docker-compose.yml` (`web + worker + postgres`).
2. **Framework-Agnostic Domain Core (`src/core/`) & Standalone Worker (`src/worker/`)**:
   - Strictly zero `next`, `next/*`, `react`, `react-dom`, `src/app/*`, `src/components/*`, or `src/lib/*` imports (enforced by both ESLint `no-restricted-imports` and `scripts/delivery-audit.sh`).
   - Modules: `shared`, `tenant`, `credits`, `queue`, `connectors`, `ai`, `crm`, `storage`.
3. **Five Credit & Execution Guardrails**:
   - (1) Weighted integer credit cost table per source & AI action;
   - (2) Atomic 2-phase reserve -> commit / refund accounting with `SELECT ... FOR UPDATE` (PG) / `AsyncMutex` + `structuredClone` rollback (Memory) guaranteeing zero negative balance drift under concurrency;
   - (3) Hard per-run and monthly credit ceilings (Owner-only configurable, enforced atomically at reserve time);
   - (4) Signal deduplication (`tenantId + source + externalId`) and API `Idempotency-Key` deduplication with SHA-256 request fingerprint check;
   - (5) Sliding-window rate limiting, SSRF URL validator (blocking non-HTTPS, embedded creds, loopback/private/link-local/IPv4-mapped IPv6/metadata hosts & DNS-resolved private IPs + redirect blocking), bounded exponential backoff, and dead-letter transition with atomic credit refund.
4. **Streaming AI Triage (Zero-Key + BYOK) & Human-in-the-Loop CRM**:
   - SSE streaming (`POST /api/signals/[id]/triage/stream`) with deterministic Zero-Key mode and memory-only BYOK OpenAI-compatible mode (`x-byok-api-key`, `x-byok-base-url`, `x-byok-model`; zero persistence/logging/error-echoing; automatic credit refund on stream failure/abort).
   - Strict Zod `TriageResultSchema` validation + intent/priority consistency invariants + zero placeholder leaks.
   - CRM pipeline (`New` -> `Qualified` -> `Contacted` -> `Booked` -> `Archived`), explicit human-in-the-loop draft approval/copy confirmation audit trail (never auto-posting), and RFC-4180 formula-injection-safe CSV & JSON export.
5. **6-Page Responsive SaaS UI (Light & Dark Mode, Desktop Sidebar + Mobile Bottom Nav, Port `3101`)**:
   - `/` Overview, `/monitors` Monitors & Jobs, `/competitors` Competitor Radar, `/triage` AI Lead Triage, `/pipeline` CRM Pipeline, `/workspace` Credits & Workspace.
6. **Full Verification Pyramid, CI & Local Portfolio Media**:
   - Vitest unit + concurrency + dual-storage parity (`MemoryStorageAdapter` + `PostgresStorageAdapter` on `@electric-sql/pglite` locally + `postgres:16-alpine` service container in CI).
   - Playwright 3-layer suite: Layer 1 UI E2E (POM, desktop + mobile + light/dark), Layer 2 API Contract & Security, Layer 3 AI Output Evals.
   - POSIX-portable `scripts/delivery-audit.sh`, `.github/workflows/ci.yml`, `orca.yaml`, `.worktreeinclude`, `README.md`, and gitignored `portfolio-media/` showcase assets (`card4-cover-light.png`, `card4-cover-dark.png`, `card4-architecture-qa.png`, `card4-demo-video.mp4`, copy draft).

### Explicitly Out of Scope (Non-Goals)
- OAuth/SSO authentication flows or real user accounts.
- Real Stripe/paid billing integration.
- Real autonomous social-media posting or CAPTCHA/anti-bot circumvention.
- Redis, BullMQ, RabbitMQ, or any external message broker.
- Auto `git push`, cloud deployment, or Vercel provisioning.

---

## 2. Locked Toolchain & Dependency Pins (Verified on Host)

Host environment (`00-baseline.md`): `Darwin arm64`, `Node v26.12.1`, `npm 11.20.0`, `bash 3.2.57`, BSD `grep`, `ffmpeg 9.0.2`, `cwebp 1.6.0`, `sips`, `Google Chrome.app`; no local `docker`/`psql`.

Mandatory dependency pins (avoiding `ERESOLVE` & major-version drift):
- `next@^15.5.31`, `react@^19.2.9`, `react-dom@^19.2.9`, `react-is@^19.3.1`
- `tailwindcss@^4.3.5`, `@tailwindcss/postcss@^4.3.5`, `recharts@^3.11.3`, `lucide-react@^1.96.0`, `next-themes@^0.4.6`
- `@radix-ui/react-dialog`, `@radix-ui/react-select`, `@radix-ui/react-tabs`, `@radix-ui/react-switch`, `@radix-ui/react-tooltip`, `@radix-ui/react-slot`
- `zod@^3.25.76` (v3 stable)
- `drizzle-orm@^0.45.4`, `drizzle-kit` (matching 0.30+/0.31+ compatible with `drizzle-orm@0.45.x`), `pg@^8.23.1`, `@types/pg`, `@electric-sql/pglite` (devDependency for local Postgres SQL/migration tests)
- `typescript@^5.9.3`, `eslint@^9.39.5`, `eslint-config-next@^15.5.31`, `tsx@^4.23.18`, `vitest@^3.2.7`, `@playwright/test@^1.66.1`
- Standard local port: **`3101`** everywhere (`package.json`, `playwright.config.ts`, `Dockerfile`, `docker-compose.yml`, `.env.example`, `orca.yaml`).

---

## 3. Unified Domain Enums, Pricing & API Contract

### 3.1 Canonical Enums
- `Role`: `'Owner' | 'Analyst' | 'Viewer'`
- `SignalSource`: `'reddit' | 'github_issues' | 'hacker_news' | 'product_hunt' | 'web_community' | 'http_feed'`
- `JobStatus`: `'queued' | 'running' | 'completed' | 'failed' | 'dead_letter' | 'canceled'`
- `BuyingStage`: `'awareness' | 'consideration' | 'evaluation' | 'decision'`
- `Priority`: `'low' | 'medium' | 'high' | 'urgent'`
- `LeadStage`: `'New' | 'Qualified' | 'Contacted' | 'Booked' | 'Archived'`
- `ReservationStatus`: `'reserved' | 'committed' | 'refunded'`
- `LedgerEntryType`: `'grant' | 'reserve' | 'commit' | 'refund' | 'adjustment'`

### 3.2 Canonical Weighted Credit Cost Table (Integer Credits)
- Sources: `reddit: 3`, `github_issues: 2`, `hacker_news: 2`, `product_hunt: 3`, `web_community: 4`, `http_feed: 3`
- AI Actions: `ai_triage: 2`, `ai_draft_reply: 1`
- Seed Workspaces:
  - `tenant_cloudpulse` (**CloudPulse DevTools**): balance `250`, per-run cap `25`, monthly cap `500`, rate limit `20/min`
  - `tenant_metricforge` (**MetricForge Analytics**): balance `120`, per-run cap `15`, monthly cap `300`, rate limit `15/min`

### 3.3 Unified REST & SSE API Surface (24 Endpoints)
Canonical error envelope: `{ error: { code, message, details?, requestId } }`.
Canonical error status codes:
- `400`: `VALIDATION_ERROR` (Zod validation failure, malformed headers/params, invalid stage transition)
- `402`: `INSUFFICIENT_CREDITS`
- `403`: `FORBIDDEN` (server-side RBAC denial)
- `404`: `NOT_FOUND` (including cross-tenant resource lookup isolation)
- `409`: `CONFLICT` (`IDEMPOTENCY_KEY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS`, `JOB_NOT_CANCELABLE`, `JOB_NOT_RETRYABLE`)
- `422`: `PER_RUN_CAP_EXCEEDED`, `MONTHLY_CAP_EXCEEDED`, `SSRF_BLOCKED`
- `429`: `RATE_LIMITED` (includes `Retry-After`)
- `502`: `UPSTREAM_ERROR` (BYOK upstream failure, scrubbed of all secrets)

Routes:
1. `GET /api/health`
2. `GET /api/session`
3. `PATCH /api/session` (all demo roles allowed so `Viewer` is never trapped)
4. `POST /api/session/reset` (all demo roles allowed in `memory` mode; `403` in `postgres` mode unless `ALLOW_DEMO_RESET=true`)
5. `GET /api/overview`
6. `GET /api/monitors`
7. `POST /api/monitors` (`Owner`/`Analyst`, optional `Idempotency-Key`, SSRF checks on `targetUrl`)
8. `PATCH /api/monitors/[id]` (`Owner`/`Analyst`, toggle `isActive` / update monitor)
9. `POST /api/monitors/[id]/run` (`Owner`/`Analyst`, supports `Idempotency-Key`, atomic reserve + enqueue; in `memory` mode triggers deterministic in-process execution unless `?mode=enqueue_only` for queue-cancel testing)
10. `GET /api/jobs`
11. `POST /api/jobs/process` (`Owner`/`Analyst`, deterministic in-process queue tick in `memory` mode for tests/manual drain)
12. `POST /api/jobs/[id]/retry` (`Owner`/`Analyst`, creates a NEW queued job + fresh credit reservation referencing terminal `failed`/`dead_letter` job; `409` for non-terminal)
13. `POST /api/jobs/[id]/cancel` (`Owner`/`Analyst`, cancels strictly `queued` jobs atomically with credit refund; `409` for `running`/terminal)
14. `GET /api/competitors`
15. `GET /api/signals`
16. `POST /api/signals/[id]/triage/stream` (`Owner`/`Analyst`, SSE streaming with `meta`/`delta`/`result`/`error`/`done`; BYOK via headers `x-byok-api-key`, `x-byok-base-url`, `x-byok-model`; reserves before stream, commits on persist, refunds on error/abort)
17. `POST /api/signals/[id]/approve-reply` (`Owner`/`Analyst`, requires `humanConfirmed: true`, logs audit trail, never auto-posts)
18. `POST /api/signals/[id]/promote` (`Owner`/`Analyst`, idempotent per `(tenantId, signalId)`)
19. `GET /api/leads`
20. `POST /api/leads` (`Owner`/`Analyst`)
21. `GET /api/leads/[id]` & `PATCH /api/leads/[id]` (`PATCH`: `Owner`/`Analyst`, validates stage transition & appends audit log)
22. `GET /api/leads/export` (`?format=csv|json`, RFC-4180 formula-injection-safe CSV & JSON)
23. `GET /api/workspace/credits`
24. `PATCH /api/workspace/settings` (**`Owner` ONLY**; `Analyst` & `Viewer` -> `403`)
25. `GET /api/workspace/ledger`

---

## 4. Resolved Engineering Decisions

1. **Memory-Mode Job Execution**: Use a deterministic in-process session worker runner with configurable delay (`DEMO_JOB_DELAY_MS`, default `250ms`; supports `?mode=enqueue_only` + `POST /api/jobs/process` so UI shows live `queued -> running -> completed` transitions while tests can deterministically inspect `queued`, test `cancel`, and trigger `process` without timer flakiness). Pre-seed representative `completed`, `failed`, and `dead_letter` jobs per workspace so evaluators immediately see full queue states and can exercise Retry.
2. **Manual Retry Integrity**: Retrying a `failed` or `dead_letter` job NEVER mutates the terminal row for free; it atomically creates a **new** `queued` job with a fresh `credit_reservation` (`payload.retriedFromJobId`), preserving immutable audit and credit ledger invariants.
3. **Cancel Race Safety**: `cancelJob` strictly cancels `queued` jobs via atomic conditional update (`WHERE status = 'queued'`), returning `409 JOB_NOT_CANCELABLE` for `running` or terminal jobs, eliminating cancel-vs-commit races.
4. **Local PostgreSQL Adapter Verification**: Use `@electric-sql/pglite` (`devDependency`) with unified `AppDatabase` typing so 100% of `PostgresStorageAdapter` SQL queries, Drizzle migrations, CHECK/UNIQUE/FK constraints, and rollback paths run locally in Vitest, supplemented by real `postgres:16-alpine` multi-connection `FOR UPDATE SKIP LOCKED` contention tests in `.github/workflows/ci.yml`.
5. **Run Artifacts Hygiene**: Keep `docs/orca-runs/2026-12-30-signalflow-mvp/` strictly pure-text English Markdown with zero personal paths, zero secrets, zero private business vocabulary, and zero binary files so `scripts/delivery-audit.sh` passes 100%.

---

## 5. High-Risk Triggers (Explicit Red Flags for Gate 1)

1. **Database DDL & Migrations**: 13-table PostgreSQL 16 Drizzle schema + SQL migrations (`drizzle/`).
2. **Atomic Multi-Tenant Credit Ledger & Concurrency**: 2-phase reserve/commit/refund + monthly/per-run ceilings with zero negative balance drift under parallel requests.
3. **Transactional Job Queue (`FOR UPDATE SKIP LOCKED`)**: Fencing-token lease claiming, stale-lock recovery, bounded backoff, dead-letter refund, and Memory/Postgres semantic parity.
4. **Server-Side RBAC & Tenant Isolation**: Strict `403` enforcement (`Owner` vs `Analyst` vs `Viewer`) and `404` cross-tenant isolation across all 25 routes.
5. **BYOK Secret Zero-Leakage & SSRF Defense**: Tab-memory-only API key, zero logging/echoing, strict HTTPS + IPv4/IPv6/DNS SSRF validator, and RFC-4180 CSV formula-injection neutralization.
