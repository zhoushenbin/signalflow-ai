# SignalFlow AI

[![CI — Quality, PostgreSQL 16 Integration & Playwright QA](https://github.com/zhoushenbin/signalflow-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/zhoushenbin/signalflow-ai/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Vercel-000000?logo=vercel)](https://signalflow-ai-mocha.vercel.app)

**Live Interactive Demo:** https://signalflow-ai-mocha.vercel.app *(zero login required — session-isolated dual workspaces, switchable RBAC roles, streaming AI triage & 1-click Reset Demo)*

An open-auditable, multi-tenant **B2B Market Signal & Lead Triage SaaS** built for English B2B SaaS and DevTools teams. SignalFlow AI monitors public buyer-intent signals across developer communities (`Reddit`, `GitHub Issues`, `Hacker News`, `Product Hunt`, `Web Communities`, and optional safe public HTTPS feeds), runs streaming AI lead triage (Zero-Key deterministic engine or memory-only BYOK OpenAI-compatible SSE), routes qualified leads through a human-in-the-loop CRM pipeline, and enforces strict multi-tenant credit accounting on top of PostgreSQL — with **zero Redis**.

---

## Dual Operating Modes (Single Codebase)

1. **Zero-DB Live Demo Mode (`STORAGE_DRIVER=memory`, default)**
   - Starts immediately on port `3101` with zero database setup and zero login wall.
   - Per-session isolated state (`sf_demo_session` HttpOnly cookie, bounded LRU `200` sessions / `60m` idle TTL) pre-seeded with two switchable synthetic English B2B workspaces:
     - **CloudPulse DevTools** (`250` credits, `25` per-run cap, `500` monthly cap, competitors `TraceGrid`, `AlertStack`, `LogVault`)
     - **MetricForge Analytics** (`120` credits, `15` per-run cap, `300` monthly cap, competitors `ChartVortex`, `HeapPulse`, `FunnelIQ`)
   - Three switchable RBAC roles (`Owner`, `Analyst`, `Viewer`) and one-click **Reset Demo**.

2. **Self-Hosted Production Mode (`STORAGE_DRIVER=postgres`)**
   - Full **PostgreSQL 16 + Drizzle ORM** persistence (13 tables with CHECK/UNIQUE/FK constraints and partial queue indexes).
   - **Transactional PostgreSQL job queue (`FOR UPDATE SKIP LOCKED`)** with fencing-token leases, stale-lock reclamation, bounded exponential backoff, and dead-letter refunds — intentionally zero Redis / zero BullMQ.
   - Standalone background worker daemon (`npm run worker`, `src/worker/main.ts`) with graceful `SIGINT`/`SIGTERM` shutdown.
   - One-command **Docker Compose** stack (`postgres + migrate + web + worker`).

---

## Architecture & Module Map

The domain core (`src/core/`) and background worker (`src/worker/`) are strictly decoupled from Next.js and React (enforced by both ESLint `no-restricted-imports` and `scripts/delivery-audit.sh`).

```mermaid
flowchart LR
  UI["Next.js 15 App Router (src/app, src/components)"] --> API["REST & SSE Route Handlers (/api/**)"]
  API --> Session["Session & Security Glue (src/lib/api)"]
  Session --> Core["Framework-Agnostic Core (src/core)"]
  Worker["Standalone Daemon (src/worker)"] --> Core
  Core --> PG["PostgreSQL 16 + Drizzle (FOR UPDATE SKIP LOCKED)"]
  Core --> MEM["Session-Isolated Memory Adapter"]
  Core --> AI["Zero-Key / Memory-Only BYOK SSE"]
```

```text
src/
├── core/                         # 100% framework-agnostic (zero next/react/app/components/lib)
│   ├── shared/                   # Domain enums, pricing table, sanitizer, clock, IDs, errors, logger, SSRF
│   ├── storage/                  # StorageAdapter contract, clock-driven seed data, adapter factory
│   │   ├── memory/               # AsyncMutex transaction rollback, bounded LRU session store, adapter
│   │   └── postgres/             # 13-table Drizzle schema, pg client, migrator, idempotent seed, adapter
│   ├── tenant/                   # Workspace scoping & RBAC permission matrix (Owner / Analyst / Viewer)
│   ├── credits/                  # Append-only ledger, 2-phase reserve/commit/refund, idempotency, rate limit
│   ├── queue/                    # Transactional job queue, backoff, fencing tokens, processor
│   ├── monitors/                 # Monitor CRUD, SSRF + allow_http_feed gating, enriched signal search
│   ├── analytics/                # Overview KPIs, 14-day series, source mix, competitor velocity & clusters
│   ├── connectors/               # SignalConnector registry, 5 deterministic B2B connectors, safe http_feed
│   ├── ai/                       # Zod TriageResultSchema, Zero-Key streamer, memory-only BYOK SSE client
│   ├── crm/                      # Pipeline state machine, HITL approval sync, RFC-4180 safe CSV/JSON export
│   └── index.ts                  # Core barrel exports
├── worker/                       # Standalone background daemon (poll loop, lease heartbeat, graceful drain)
├── lib/                          # Next.js runtime API glue & browser React contexts
├── components/                   # Local Radix UI primitives, Tailwind v4 theme shell & 6 page views
└── app/                          # App Router pages & 22 thin REST/SSE Route Handler files (25 endpoints)
```

---

## Five Credit & Execution Guardrails

1. **Weighted Integer Cost Table** (`src/core/shared/pricing.ts`)

| Action / Signal Source | Credits |
| --- | :---: |
| `github_issues` | `2` |
| `hacker_news` | `2` |
| `reddit` | `3` |
| `product_hunt` | `3` |
| `http_feed` | `3` |
| `web_community` | `4` |
| `ai_triage` | `2` |
| `ai_draft_reply` | `1` |

2. **Atomic 2-Phase Accounting**: Every monitor run, paid retry, and AI triage reserves credits transactionally (`SELECT ... FOR UPDATE` in Postgres; `AsyncMutex` + snapshot rollback in Memory). Reservations commit on success or refund automatically on terminal failure, cancellation, timeout, or expiry sweep (`60s` TTL for `ai_triage`). Zero negative balance drift under parallel load; `SUM(credit_ledger.delta_available) === available_balance`.
3. **Hard Per-Run & Monthly Credit Caps**: Enforced atomically before reservation with lazy UTC `YYYY-MM` rollover and same-month-only refund adjustment (`GREATEST(0, monthly_spent - amount)`). Configurable by **Owner** only.
4. **Deduplication & Idempotency**: Signal ingestion deduplicates on `(tenant_id, source, external_id)`. Mutating endpoints (`POST /api/monitors`, `POST /api/monitors/[id]/run`, `POST /api/jobs/[id]/retry`, `POST /api/leads`) support atomic single-transaction `Idempotency-Key` replay (`X-Idempotency-Replayed: true`) with SHA-256 request-hash conflict detection (`409`).
5. **Rate Limits, SSRF Safety, Backoff & Dead-Letter**: Committed sliding-window per-tenant rate limiter (`429` with `Retry-After`), pinned `node:https` DNS lookup SSRF validator (strict HTTPS, port `443`, multi-label FQDN, expanded IPv4/IPv6/NAT64 CIDR blocklist, `Accept-Encoding: identity`, byte caps), bounded exponential backoff, and dead-letter transition with automatic refund.

---

## BYOK Memory-Only & Human-in-the-Loop Safety

- **Tab-Memory-Only BYOK**: User-supplied OpenAI-compatible API keys live strictly in React `useState` inside the active browser tab (`type="password"`, `autoComplete="off"`, `spellCheck={false}`). Keys are **never** written to `localStorage`, `sessionStorage`, `document.cookie`, `IndexedDB`, databases, server logs, error payloads, or audit metadata.
- **Secret Scrubbing**: `src/core/shared/sanitizer.ts` strips raw, trimmed, and URL-encoded secret forms via literal `split/join` (handling non-`sk-` custom gateway keys and regex metacharacters) and redacts `Bearer`, `sk-`, `gsk_`, and `AIza` patterns recursively across `logger.ts`.
- **Human-in-the-Loop Only**: Reply drafts require explicit human review (`humanConfirmed: true`), non-placeholder validation, and manual copy confirmation. Editing a draft resets the confirmation checkbox automatically. Zero autonomous posting and zero CAPTCHA or anti-bot circumvention exist in this repository.
- **Formula-Safe Exports**: `GET /api/leads/export` supports `csv` and `json` with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, sanitized tenant slug filenames, unconditional RFC-4180 double quoting, and formula-injection neutralization before newline normalization.

---

## 6 Core Views

| Route | View | Highlights |
| --- | --- | --- |
| `/` | **Overview** | KPI summary cards, 14-day signal-volume & source-mix Recharts visualizations, live queue health, high-intent feed |
| `/monitors` | **Monitors & Jobs** | Keyword/source monitor CRUD, cost preview, manual run, idle-stopping queue polling, cancel (`queued`) & paid single-use retry (`failed`/`dead_letter`) |
| `/competitors` | **Competitor Radar** | Mention velocity, switching-intent spikes, comparison chart, pain-point clusters linking to `/triage?competitor=<name>` |
| `/triage` | **AI Lead Triage** | Split-pane inbox, live SSE streaming triage (Zero-Key + BYOK), Zod-validated score/stage/priority/pain points, HITL approval & CRM promote |
| `/pipeline` | **CRM Pipeline** | Kanban (5 stages) & Table views, notes editor, immutable audit log, safe CSV & JSON exports |
| `/workspace` | **Credits & Workspace** | Credit gauge & monthly progress, cost table, Owner-only guardrails & `allowHttpFeed` toggle, filterable ledger, RBAC matrix, BYOK settings, Reset Demo |

All views support **Light & Dark modes** and responsive **Desktop sidebar (`1440x900`) + Mobile bottom navigation (`390x844`)** with zero horizontal overflow.

---

## Quick Start

### Option A: Zero-DB Live Demo (Port `3101`)

Requires **Node.js >= 22**.

```bash
npm ci
npm run build
npm run start
```

Open [http://127.0.0.1:3101](http://127.0.0.1:3101). For local development with hot reload:

```bash
npm run dev
```

### Option B: Self-Hosted Docker Compose (PostgreSQL 16 + Standalone Worker, Zero Redis)

```bash
cp .env.example .env
# Optional: customize POSTGRES_PASSWORD and port settings in .env
docker compose up --build
```

The Compose stack launches 4 services:
- `postgres` — `postgres:16-alpine` with `pg_isready` healthcheck and persistent volume
- `migrate` — one-shot job running `npm run db:migrate && npm run db:seed`
- `web` — minimal standalone Next.js 15 server exposed on `http://127.0.0.1:3101`
- `worker` — standalone background queue daemon (`npm run worker`)

### Running the Standalone Worker Outside Docker

```bash
export STORAGE_DRIVER=postgres
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/signalflow
npm run db:migrate
npm run db:seed
npm run worker
```

---

## Verification Pyramid

Every milestone is validated across all 7 automated gates:

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Strict `tsc --noEmit` across `src/`, `scripts/`, and `tests/` |
| `npm run lint` | ESLint 9 (`FlatCompat`) with `src/core/` & `src/worker/` decoupling and dev-only `pglite` bans |
| `npm run test:unit` | Vitest unit, concurrency, Route Handler, and dual-storage parity suite (`Memory` + `PGlite`) |
| `npm run test:integration` | Multi-connection `pg.Pool` tests against real `postgres:16-alpine` (`FOR UPDATE SKIP LOCKED`, races) |
| `npm run build` | Next.js 15 `output: 'standalone'` production build with security headers |
| `npm run test:e2e` | 3-layer Playwright suite (UI E2E POM, API Contract & Security, AI Output Evals) on port `3101` |
| `npm run audit:delivery` | Portable `bash 3.2` clean-delivery audit (10 checks: secrets, paths, proxies, decoupling, Redis, English) |

### Local Visual QA & Showcase Media Capture

```bash
# Requires ffmpeg/ffprobe and Chromium (or PLAYWRIGHT_CHROME_CHANNEL=chrome)
npm run media:capture
```

Writes gitignored outputs only:
- `artifacts/ui-shots/signalflow-mvp/` — 18 pure-ASCII Light/Dark desktop (`1440x900`) & mobile (`390x844`) QA screenshots
- `portfolio-media/` — `card4-cover-light.png` (`2880x1800`), `card4-cover-dark.png` (`2880x1800`), `card4-architecture-qa.png` (`2880x1800`), `card4-demo-video.mp4` (`1280x720` H.264 `yuv420p` `+faststart`), and `showcase-copy.md`

---

## Environment Variables

See [`.env.example`](.env.example) for the complete secret-free template:

- `PORT` — server port (default `3101`)
- `STORAGE_DRIVER` — `memory` (default live demo) or `postgres` (self-hosted production)
- `DATABASE_URL` — PostgreSQL connection URI (required when `STORAGE_DRIVER=postgres`)
- `DEMO_WORKER_AUTO_PROCESS` / `DEMO_JOB_DELAY_MS` — memory demo queue runner behavior
- `WORKER_POLL_INTERVAL_MS`, `WORKER_LEASE_DURATION_MS`, `WORKER_HEARTBEAT_INTERVAL_MS`, `JOB_MAX_RUNTIME_MS`, `WORKER_SHUTDOWN_GRACE_MS` — standalone worker tuning
- `ALLOW_DEMO_RESET` / `ALLOW_TEST_QUEUE_PROCESS` — keep `false` in public production deployments
- `ALLOWED_ORIGINS` — optional comma-separated allowlist for cookie-authenticated mutations

---

## Clean Self-Hostable Standards

- Zero backdoors, license time-locks, hardware binding, or outbound telemetry.
- Zero hardcoded secrets, personal filesystem paths, or local proxy settings.
- Zero third-party message brokers (PostgreSQL handles persistence and job queueing transactionally).
- All seeded workspaces, signals, and CRM records use synthetic English B2B data.
