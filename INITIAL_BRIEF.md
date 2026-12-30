# SignalFlow AI — Project & Architecture Brief

## 1. Product Vision & Scope

**SignalFlow AI** is an open-auditable, multi-tenant **AI Market Signal & Lead Triage SaaS** targeting English B2B SaaS and DevTools teams. It monitors public buyer-intent signals across developer and SaaS communities (`Reddit`, `GitHub Issues`, `Hacker News`, `Product Hunt`, `Web Communities`), scores and triages leads via streaming AI (Zero-Key deterministic mode + BYOK OpenAI-compatible SSE), routes qualified leads into a human-in-the-loop CRM pipeline, and enforces strict multi-tenant credit accounting.

### Dual Operating Modes (Single Codebase)
1. **Zero-DB Live Demo Mode (`STORAGE_DRIVER=memory`, default for Vercel / instant evaluation)**:
   - Zero login required; per-session isolated state pre-seeded with **2 switchable English B2B workspaces** (`CloudPulse DevTools` and `MetricForge Analytics`), **3 RBAC roles** (`Owner`, `Analyst`, `Viewer`), and a **1-click `Reset Demo`** action.
2. **Production Self-Hosted Mode (`STORAGE_DRIVER=postgres`)**:
   - Full **PostgreSQL + Drizzle ORM** persistence with a **transactional PostgreSQL job queue (`FOR UPDATE SKIP LOCKED`, intentionally zero Redis)**, standalone background worker process (`src/worker/`), and one-command `docker compose up` (`web + worker + postgres`).

---

## 2. Locked Technical Architecture

- **Web App**: Next.js 15 (`App Router`, `output: 'standalone'`), React 19, TypeScript (strict), local port **`3101`**.
- **UI System**: Tailwind CSS v4, Radix UI primitives (clean local source components in `src/components/ui/`), Recharts (analytics charts), `lucide-react`, full Light & Dark modes, responsive desktop sidebar + mobile bottom navigation.
- **Database & Queue**: PostgreSQL 16 + Drizzle ORM + SQL migrations + `FOR UPDATE SKIP LOCKED` transactional job queue (**no Redis / no BullMQ**).
- **Decoupled Core (`src/core/`)**: Pure TypeScript modules with **zero Next.js imports**:
  - `src/core/tenant/` — tenant scoping, RBAC permission matrix (`Owner` / `Analyst` / `Viewer`), workspace settings.
  - `src/core/credits/` — append-only credit ledger and **5 hard guardrails**:
    1. Weighted credit cost table per signal source & AI action;
    2. Atomic transactional reserve/commit/refund (zero negative drift under concurrent requests);
    3. Hard monthly & per-run credit ceilings;
    4. Idempotency & deduplication keys (`tenantId + source + externalId`, API idempotency headers);
    5. Rate limiting, SSRF-safe URL checks, bounded exponential backoff, and dead-letter handling with automatic credit refund.
  - `src/core/queue/` — transactional job queue engine (`queued`, `running`, `completed`, `failed`, `dead_letter`, `canceled`), lease expiration & stale-lock recovery, retry scheduling, with full parity across PostgreSQL and in-memory adapters.
  - `src/core/connectors/` — pluggable `SignalConnector` interface + deterministic realistic demo connectors (`Reddit`, `GitHub Issues`, `Hacker News`, `Product Hunt`, `Web Community`) + safe public HTTP feed connector skeleton.
  - `src/core/ai/` — lightweight OpenAI-compatible SSE streaming client (Zero-Key deterministic high-quality stream + BYOK in browser tab memory only, never persisted/logged/echoed in errors) + `Zod` output validation (`intentScore`, `buyingStage`, `priority`, `painPoints`, `recommendedAngle`, `humanReviewDraftReply`).
  - `src/core/crm/` — lead pipeline workflow (`New` → `Qualified` → `Contacted` → `Booked` → `Archived`), explicit **human-in-the-loop reply approval/copy confirmation**, audit log, and RFC-4180 formula-injection-safe CSV/JSON export.
  - `src/core/storage/` — repository interfaces + `memory` (session-isolated) & `postgres` (Drizzle ORM) implementations + seed module.
- **Standalone Worker (`src/worker/`)**: Separate Node/TypeScript daemon (`npm run worker`) claiming and executing jobs from the queue with graceful shutdown (`SIGINT`/`SIGTERM`).
- **Validation & QA Pyramid**:
  - **Vitest**: Core engine unit & concurrency tests (credit atomicity, 5 guardrails, queue lease/retry/dead-letter, RBAC, dedup, CSV formula escaping).
  - **Playwright (3-Layer Suite)**:
    1. UI E2E (Page Object Model): 6-page navigation, tenant/RBAC switching, monitor creation & job execution, streaming AI triage + human confirmation, CRM pipeline transitions & safe export, theme persistence, Reset Demo;
    2. API Contract & Security: Zod `400` validation, tenant isolation, idempotency deduplication, strict server-side RBAC `403` enforcement, SSRF rejection, BYOK secret non-leakage;
    3. AI Output Evals: Golden fixture schema conformance, intent/priority invariants, zero placeholder leaks, BYOK error resilience.
  - **Clean Delivery Audit**: `scripts/delivery-audit.sh` verifying zero hardcoded secrets, zero personal paths, zero backdoors, and clean artifacts.
  - **CI**: `.github/workflows/ci.yml` running typecheck, lint, delivery audit, Vitest, production build, and Playwright.

---

## 3. UI Pages (6 Core Views)

1. **Overview (`/`)**: KPI summary cards (Active Signals, Qualified Leads, Pipeline Value, Credits Remaining), Recharts signal-volume & source-mix charts, live queue health widget, recent high-intent feed.
2. **Monitors & Jobs (`/monitors`)**: Manage source/keyword monitors, enqueue manual runs, inspect live transactional job queue (`queued / running / completed / failed / dead_letter / canceled`), retry or cancel jobs (RBAC-gated).
3. **Competitor Radar (`/competitors`)**: Competitor mention velocity, complaint/pain-point clusters, switching-intent spikes, Recharts comparison visualizations.
4. **AI Lead Triage (`/triage`)**: Split-pane inbox with streaming SSE AI triage, intent score breakdown, editable draft response with explicit **human review & copy/approve confirmation** (no auto-posting), 1-click promote to CRM Pipeline.
5. **CRM Pipeline (`/pipeline`)**: Kanban & Table views (`New`, `Qualified`, `Contacted`, `Booked`, `Archived`), notes, stage transitions, formula-injection-safe CSV & JSON export.
6. **Credits & Workspace (`/workspace`)**: Credit balance gauge, weighted source/action cost table, Owner-only hard cap controls, filterable append-only credit ledger, RBAC role matrix, BYOK modal/settings (memory-only), and 1-click Reset Demo.

---

## 4. Engineering Slices & Deliverables

1. **Slice 1 — Foundation & Persistence**: Next.js 15 standalone + Tailwind v4 + Radix UI + Recharts scaffold on port `3101`, Drizzle PostgreSQL schema & migrations, `docker-compose.yml` (`web + worker + postgres`), `.env.example`, `orca.yaml`, `.worktreeinclude`.
2. **Slice 2 — Framework-Agnostic Core & Worker**: Complete `src/core/` (tenant/RBAC, credit ledger & 5 guardrails, `FOR UPDATE SKIP LOCKED` queue + memory parity, connectors) + standalone `src/worker/` + Vitest unit/concurrency test suite.
3. **Slice 3 — REST APIs & Streaming AI**: All Next.js API routes with Zod validation, session isolation, RBAC `403`, idempotency keys, streaming SSE AI triage (Zero-Key + memory-only BYOK), safe CSV/JSON export, and API contract tests.
4. **Slice 4 — 6-Page Responsive SaaS UI & Playwright Suite**: Full Light/Dark desktop+mobile UI across all 6 pages + 3-layer Playwright E2E/API/AI-Eval test suite.
5. **Slice 5 — Hardening, CI & Portfolio Media**: `scripts/delivery-audit.sh`, `.github/workflows/ci.yml`, polished `README.md`, and local portfolio showcase assets in `portfolio-media/` (gitignored):
   - Light & Dark hero cover screenshots (`card4-cover-light.png`, `card4-cover-dark.png`);
   - Architecture/QA/Credits spotlight screenshot (`card4-architecture-qa.png`);
   - Short interactive walkthrough video (`card4-demo-video.mp4` or `.webm`);
   - English Upwork Portfolio Card 4 copy draft (`portfolio-media/upwork-card4-copy.md`).

---

## 5. Non-Goals & Release Guardrails

- **Out of Scope**: OAuth/SSO login flows, real paid Stripe billing, real social-media auto-posting or CAPTCHA bypassing, Redis/external message brokers, or production cloud provisioning.
- **Release Discipline**: Complete all verification locally and merge cleanly into local `main`. Do **not** run `git push` and do **not** deploy to Vercel without explicit owner approval.
