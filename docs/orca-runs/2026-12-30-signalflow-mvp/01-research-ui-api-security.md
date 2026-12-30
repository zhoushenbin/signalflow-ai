# Step 1 Research — Web App, REST API, Security, 6-Page UI & Verification Pyramid

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 1 — Research (UI, API, Security & Verification)
- **Target Repository**: `signalflow-ai` (greenfield)
- **Reference Baseline**: `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`
- **Local Standards**: `AGENTS.md`, `INITIAL_BRIEF.md`, `.gitignore`

---

## 1. Executive Summary & Critical Findings

Live registry and toolchain inspection against the local host environment (`Node v26.12.1`, `npm 11.20.0`, `Darwin 25.2.0 arm64`, `bash 3.2.57`, BSD `grep 2.6.0-FreeBSD`) surfaced five high-impact engineering constraints that must be pinned before Slice 1 scaffolding begins:

1. **Major-Version Drift on npm `latest` (`eslint`, `typescript`, `zod`)**:
   - `eslint` `latest` is `10.17.0`, but `eslint-config-next@15.5.31` requires `eslint: "^7.23.0 || ^8.0.0 || ^9.0.0"`. Unpinned `eslint` installation will fail with `ERESOLVE`. **Pin `eslint@^9.39.5`.**
   - `typescript` `latest` is `7.1.2`, but `@typescript-eslint/parser@8.79.0` requires `typescript: ">=4.8.4 <6.1.0"`. Unpinned TypeScript will break ESLint and Next.js 15 type tooling. **Pin `typescript@^5.9.3`.**
   - `zod` `latest` is `4.6.7`, whereas `3.25.76` is the latest v3 release. Zod v4 changes error structures (`.errors` vs `.issues`) and `z.record()` signatures. **Pin `zod@^3.25.76`** for stable interoperability across Drizzle, API validators, and AI output evals.
2. **React 19 + Recharts Compatibility**:
   - `recharts@3.11.3` natively supports React 19 (`^19.0.0`), removing Recharts v2 peer-dependency conflicts, but declares `react-is` (`^19.0.0`) as a peer dependency and still triggers Next.js SSR measurement warnings if `ResponsiveContainer` renders before client mount. **Install `recharts@^3.11.3` alongside `react-is@^19.3.1` and wrap charts in a client-mounted container with explicit minimum height.**
3. **Dual-Mode Queue Execution Bridge (`memory` vs `postgres`)**:
   - In `postgres` mode, `src/worker/` runs as a standalone daemon claiming jobs via `FOR UPDATE SKIP LOCKED`. In zero-DB Live Demo mode (`STORAGE_DRIVER=memory`), there is no separate worker OS process on Vercel or in single-process Next.js mode. **Design an in-process asynchronous job runner hook for `memory` mode** (using the exact same `src/core/queue/` state transitions, lease logic, and credit commit/refund engine) so `POST /api/monitors/[id]/run` and `POST /api/jobs/[id]/retry` execute deterministically end-to-end in Live Demo and Playwright tests.
4. **macOS POSIX Portability for `scripts/delivery-audit.sh`**:
   - The host runs `bash 3.2.57` and BSD `grep 2.6.0-FreeBSD`. The audit script must strictly avoid bash 4+ syntax (`declare -A`, `mapfile`, `globstar`) and GNU-only `grep -P` flags so it passes identically on macOS and Ubuntu GitHub Actions runners.
5. **Playwright Browser Cache & Local Media Tooling**:
   - No cached Playwright Chromium binary is installed yet, while `Google Chrome.app`, `ffmpeg 9.0.2`, `cwebp 1.6.0`, and `sips` are ready. Install bundled Chromium via `npx playwright install chromium` in Slice 4 (with an optional env-gated `channel: 'chrome'` fallback for offline runs) and use Playwright `recordVideo` + `ffmpeg` for gitignored `portfolio-media/` assets.

---

## 2. Next.js 15 + React 19 + Tailwind v4 Toolchain & Compatibility

### 2.1 Recommended Dependency Version Pins

All versions below were verified against the live npm registry during Step 1:

| Package | Recommended Pin | Key Compatibility Note |
| --- | --- | --- |
| `next` | `^15.5.31` | Latest 15.5.x; `engines.node: ">=20.0.0"`; supports React 19; `output: 'standalone'` |
| `react` / `react-dom` | `^19.2.9` | Matches Next.js 15.5.x, Radix UI, `next-themes`, and Recharts v3 peer deps |
| `react-is` | `^19.3.1` | Required peer dependency of `recharts@3.x` for React 19 |
| `tailwindcss` / `@tailwindcss/postcss` | `^4.3.5` | CSS-first config (`@import "tailwindcss";`, `@theme inline`, `@custom-variant dark`) |
| `recharts` | `^3.11.3` | Native React 19 support; use client-only mounted wrapper to avoid SSR `-1` width warnings |
| `@radix-ui/react-dialog`, `select`, `tabs`, `switch`, `tooltip`, `slot` | `^1.x` (latest) | Native React 19 peer dependency support (`^19.0`) |
| `lucide-react` | `^1.96.0` | Tree-shakeable crisp icons for sidebar, mobile nav, KPIs, and badges |
| `next-themes` | `^0.4.6` | Native React 19 support; zero-flicker class-based Light/Dark switching |
| `zod` | `^3.25.76` | Stable v3 API across Route Handlers, core schemas, and AI evals |
| `drizzle-orm` | `^0.45.4` | PostgreSQL ORM + `sql` tag for `FOR UPDATE SKIP LOCKED` transactions |
| `pg` / `@types/pg` | `^8.23.1` | Add `pg` to `serverExternalPackages` in `next.config.ts` |
| `typescript` | `^5.9.3` | Avoids TS 7 incompatibility with Next.js 15 and `@typescript-eslint/parser` (`<6.1.0`) |
| `eslint` / `eslint-config-next` | `^9.39.5` / `^15.5.31` | Avoids ESLint 10 `ERESOLVE` error against `eslint-config-next@15` |
| `tsx` | `^4.23.18` | Executes `src/worker/index.ts` and seed/capture scripts directly with `tsconfig.json` paths |
| `vitest` | `^3.2.7` | Stable Vite 6 test runner for `src/core/` unit and concurrency suites (or `^5.1.2` if Node 24+ native preferred) |
| `@playwright/test` | `^1.66.1` | 3-layer UI E2E, API contract/security, and AI eval test runner |

### 2.2 Node `v26.12.1` & Next.js 15 Runtime Precautions

1. **Docker & CI Node Baseline**: While the local host runs Node `v26.12.1`, pin `Dockerfile` (`node:22-alpine`) and `.github/workflows/ci.yml` (`node-version: '22'`) to Node 22 LTS for production predictability while verifying zero deprecation failures on local Node 26.
2. **Next.js 15 Async Request APIs**: Every dynamic Route Handler (`src/app/api/**/[id]/**/route.ts`) must type and await `context.params: Promise<{ id: string }>` and await `cookies()` / `headers()` per Next.js 15's breaking async request API contract.
3. **Dynamic Node.js Runtime on API & SSE Routes**:
   - Export `export const runtime = 'nodejs';` and `export const dynamic = 'force-dynamic';` on all API and SSE routes so Next.js never attempts static pre-rendering or Edge runtime bundling (required for `pg`, `dns.lookup` SSRF validation, `crypto.randomBytes`, and in-memory session storage).
4. **Standalone Build Configuration (`next.config.ts`)**:
   - Set `output: 'standalone'` and `serverExternalPackages: ['pg']`.
   - Disable `X-Powered-By` (`poweredByHeader: false`) and add baseline security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`).
5. **Tailwind CSS v4 Setup**:
   - `postcss.config.mjs` registers `@tailwindcss/postcss` only (no legacy `autoprefixer` plugin needed).
   - `src/app/globals.css` defines `@import "tailwindcss";`, `@custom-variant dark (&:where(.dark, .dark *));`, and `@theme inline { ... }` mapping semantic design tokens to utility classes.
6. **ESLint Architectural Boundary Enforcement (`eslint.config.mjs`)**:
   - Enforce `no-restricted-imports` targeting `src/core/**` and `src/worker/**` to ban `next`, `next/*`, `react`, and `react-dom`, guaranteeing the domain core stays strictly framework-agnostic at lint time in addition to `scripts/delivery-audit.sh`.
7. **Standalone Worker (`tsx`) Hygiene**:
   - Ensure `src/worker/index.ts` handles `SIGINT` and `SIGTERM` by stopping new claims, awaiting in-flight job completion (bounded grace period, e.g., `10s`), and closing the `pg` Pool cleanly.

### 2.3 Port `3101` Standardization & Orchestration Configs

Standardize port `3101` across every runtime surface:

| File | Port `3101` Configuration |
| --- | --- |
| `package.json` | `"dev": "next dev -p 3101 -H 127.0.0.1"`, `"start": "next start -p ${PORT:-3101} -H 0.0.0.0"` |
| `playwright.config.ts` | `baseURL: process.env.BASE_URL ?? 'http://127.0.0.1:3101'`, `webServer.url: 'http://127.0.0.1:3101/api/health'` |
| `Dockerfile` | `ENV PORT=3101`, `ENV HOSTNAME=0.0.0.0`, `EXPOSE 3101`, `HEALTHCHECK` hitting `http://127.0.0.1:3101/api/health` |
| `docker-compose.yml` | `web` maps `"3101:3101"`, sets `STORAGE_DRIVER=postgres`, `DATABASE_URL`; `worker` runs `npm run worker` with same `DATABASE_URL`; `postgres` uses `postgres:16-alpine` with `pg_isready` healthcheck |
| `.env.example` | `PORT=3101`, `STORAGE_DRIVER=memory`, `DATABASE_URL=postgresql://signalflow:signalflow@localhost:5432/signalflow`, `DEMO_SESSION_TTL_MS=3600000`, `WORKER_POLL_INTERVAL_MS=1500` (zero real secrets) |
| `orca.yaml` | Defines worktree lifecycle scripts (`setup: npm ci`, `dev: npm run dev`, `test: npm run test:unit`, `port: 3101`) using repo-relative commands only |
| `.worktreeinclude` | Includes `.env` and `.env.local` so new Orca worktrees inherit local environment overrides without committing them |

---

## 3. REST API, SSE & Security Architecture

### 3.1 Session Isolation (`STORAGE_DRIVER=memory`)

1. **Session Identifier Resolution**:
   - Primary browser transport: `HttpOnly`, `SameSite=Lax`, `Path=/` cookie named `sf_demo_session` (add `Secure` automatically when `x-forwarded-proto === 'https'` or production TLS).
   - Automated API/Playwright test fallback: optional request header `x-demo-session-id` validated strictly against `/^[A-Za-z0-9_-]{8,64}$/` (malformed values return `400 Bad Request`). If neither cookie nor header is present, the server generates a cryptographically random 128-bit ID (`crypto.randomBytes(16).toString('hex')`), seeds a fresh isolated `MemoryStore`, and sets `sf_demo_session` on the response.
2. **Bounded LRU + TTL Registry**:
   - Store sessions in `globalThis.__signalflowSessions` (survives Next.js dev HMR reloads) backed by a bounded `Map<string, SessionEntry>` with:
     - `MAX_SESSIONS = 200` (evicts least-recently-accessed session when full);
     - `SESSION_TTL_MS = 60 * 60 * 1000` (60 minutes idle expiry, swept lazily on access).
3. **Server-Authoritative Context**:
   - Each session stores `{ activeTenantId, activeRole, store, lastAccessedAt }`.
   - Pre-seeded workspaces (100% synthetic English B2B data):
     - `tenant_cloudpulse` — **CloudPulse DevTools** (cloud observability & CI/CD reliability SaaS; default active workspace)
     - `tenant_metricforge` — **MetricForge Analytics** (product analytics & warehouse BI SaaS)
   - Switchable RBAC roles: `Owner` (default), `Analyst`, `Viewer`.
   - Every API route resolves `{ sessionId, tenantId, role }` strictly from the server-side session record. Changing workspace or role happens exclusively through `PATCH /api/session` so client components cannot accidentally spoof cross-tenant IDs in arbitrary request bodies.
   - **Tenant Isolation Invariant**: Every repository query filters by `tenantId`. Accessing a monitor, job, signal, or lead ID belonging to `MetricForge Analytics` while `CloudPulse DevTools` is active MUST return `404 Not Found` (never `200` and never leaking existence via `403`).

### 3.2 Complete REST API & SSE Route Inventory

All non-streaming JSON errors use a single canonical envelope:
```json
{
  "error": {
    "code": "VALIDATION_ERROR | FORBIDDEN | NOT_FOUND | CONFLICT | INSUFFICIENT_CREDITS | RATE_LIMITED | SSRF_BLOCKED | UPSTREAM_ERROR",
    "message": "Human-readable explanation without secrets",
    "details": {},
    "requestId": "req_..."
  }
}
```

| # | Method & Route | Allowed Roles | Idempotency | Request Validation (Zod) & Core Behavior | Key Status Codes |
| --- | --- | --- | --- | --- | --- |
| 1 | `GET /api/health` | Public | N/A | Returns `{ status: "ok", driver, port: 3101, dbConnected, uptimeSec, timestamp }`. Checks `SELECT 1` in `postgres` mode. | `200`, `503` |
| 2 | `GET /api/session` | Public (Session) | N/A | Returns active session metadata: `sessionId` (masked/short), `activeTenantId`, `activeRole`, list of available tenants, permission flags for active role, storage driver. | `200` |
| 3 | `PATCH /api/session` | Any Demo Role (`Owner`/`Analyst`/`Viewer`) | N/A | Switches `activeTenantId` (`tenant_cloudpulse` \| `tenant_metricforge`) and/or `activeRole` (`Owner` \| `Analyst` \| `Viewer`). Allowed for `Viewer` so evaluators are never locked out of switching roles back. | `200`, `400` |
| 4 | `POST /api/session/reset` | Any Demo Role (`Owner`/`Analyst`/`Viewer`) | N/A | Re-seeds the current session's `MemoryStore` (or resets demo fixtures in memory mode; returns `403`/`405` if disabled in production `postgres` mode unless `ALLOW_DEMO_RESET=true`). Resets to default `CloudPulse DevTools` + `Owner`. | `200`, `403` |
| 5 | `GET /api/overview` | `Owner`, `Analyst`, `Viewer` | N/A | Aggregates tenant-scoped KPIs (`activeSignals`, `qualifiedLeads`, `pipelineValueUsd`, `creditsRemaining`, `monthlyCap`), 14-day signal volume series, source mix distribution, queue health counts, and top 5 high-intent signals. | `200` |
| 6 | `GET /api/monitors` | `Owner`, `Analyst`, `Viewer` | N/A | Lists tenant monitors with source, keywords, schedule, active state, estimated credit cost per run, and last run status. | `200` |
| 7 | `POST /api/monitors` | `Owner`, `Analyst` | Optional `Idempotency-Key` | Creates a monitor (`name`, `source`, `keywords[]`, `competitors[]`, optional `feedUrl`). Runs SSRF validator on `feedUrl` when `source === 'web_community'` or custom URL is provided. | `201`, `400`, `403`, `422` |
| 8 | `POST /api/monitors/[id]/run` | `Owner`, `Analyst` | **Required/Supported `Idempotency-Key`** | Checks tenant ownership (`404`), rate limit (`429`), monthly/per-run caps & balance (`409` `INSUFFICIENT_CREDITS` / `CAP_EXCEEDED`), atomically reserves weighted credits + appends ledger entry + enqueues `monitor_run` job. In `memory` mode, schedules deterministic async execution (or executes via micro-tick) so queue transitions (`queued -> running -> completed`) materialize cleanly. Duplicate `Idempotency-Key` returns original job with `200` and zero extra deduction. | `201`, `200`, `400`, `403`, `404`, `409`, `429` |
| 9 | `GET /api/jobs` | `Owner`, `Analyst`, `Viewer` | N/A | Lists tenant jobs filterable by `status` (`queued`, `running`, `completed`, `failed`, `dead_letter`, `canceled`), `monitorId`, and `limit`. Includes attempt count, max attempts, reserved/committed/refunded credit amounts, lease expiry, and error message. | `200`, `400` |
| 10 | `POST /api/jobs/[id]/retry` | `Owner`, `Analyst` | Optional `Idempotency-Key` | Re-queues a `failed` or `dead_letter` job (rejects `queued`/`running`/`completed` with `409`). If previous attempt refunded credits, atomically re-reserves credits before re-queueing. | `200`, `403`, `404`, `409` |
| 11 | `POST /api/jobs/[id]/cancel` | `Owner`, `Analyst` | Optional `Idempotency-Key` | Cancels a `queued` or `running` job, marks status `canceled`, and atomically appends a `refund` ledger entry restoring reserved credits if not yet committed. | `200`, `403`, `404`, `409` |
| 12 | `GET /api/competitors` | `Owner`, `Analyst`, `Viewer` | N/A | Returns tenant competitor radar metrics: competitor list, mention velocity over time, switching-intent spike score, and pain-point clusters linked to signal IDs. | `200` |
| 13 | `GET /api/signals` | `Owner`, `Analyst`, `Viewer` | N/A | Filterable signal inbox (`source`, `priority`, `buyingStage`, `triageStatus`, `competitor`, `q`, `limit`, `offset`) sorted by `intentScore desc, createdAt desc`. | `200`, `400` |
| 14 | `POST /api/signals/[id]/triage/stream` | `Owner`, `Analyst` | Optional `Idempotency-Key` | Streams AI triage over SSE (`Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`). Accepts optional BYOK headers (`x-byok-api-key`, `x-byok-base-url`, `x-byok-model`). Validates SSRF on BYOK base URL, reserves AI triage credits atomically, streams `event: meta`, `event: delta`, `event: result` (Zod-validated), `event: done`, commits credits on success, and refunds credits + emits scrubbed `event: error` on failure/abort. | `200` (SSE), `400`, `403`, `404`, `409`, `422`, `429` |
| 15 | `POST /api/signals/[id]/approve-reply` | `Owner`, `Analyst` | N/A | Records explicit human-in-the-loop review (`draftReply` non-empty string, `humanConfirmed: z.literal(true)`, `deliveryChannel: 'manual_copy'`). Persists approval timestamp, actor role, and audit entry. Never triggers any outbound posting. | `200`, `400`, `403`, `404` |
| 16 | `POST /api/signals/[id]/promote` | `Owner`, `Analyst` | Built-in (`tenantId + signalId`) | Promotes a signal to a CRM lead in `New` (or `Qualified` if already triaged with score `>= 75`). Deduplicates by `(tenantId, signalId)` so repeated clicks return `200` with existing lead and `alreadyPromoted: true`. | `201`, `200`, `403`, `404` |
| 17 | `GET /api/leads` | `Owner`, `Analyst`, `Viewer` | N/A | Lists CRM leads filterable by `stage` (`New`, `Qualified`, `Contacted`, `Booked`, `Archived`), `priority`, `q`. | `200`, `400` |
| 18 | `POST /api/leads` | `Owner`, `Analyst` | Optional `Idempotency-Key` | Optional manual lead creation (`company`, `contactHandle`, `stage`, `estimatedValueUsd`, `notes`) with Zod validation. | `201`, `400`, `403` |
| 19 | `GET /api/leads/[id]` & `PATCH /api/leads/[id]` | GET: All; PATCH: `Owner`, `Analyst` | N/A | Fetches lead detail + audit trail (`GET`), or updates `stage`, `notes`, `estimatedValueUsd`, `nextAction` (`PATCH`), validating allowed CRM transitions and appending an immutable audit entry. | `200`, `400`, `403`, `404` |
| 20 | `GET /api/leads/export` | `Owner`, `Analyst`, `Viewer` | N/A | `?format=csv\|json` (default `csv`). Exports tenant-scoped leads. CSV follows RFC-4180 and neutralizes formula injection by prefixing `'`, returning `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="signalflow-leads.csv"`, `X-Content-Type-Options: nosniff`. | `200`, `400` |
| 21 | `GET /api/workspace/credits` | `Owner`, `Analyst`, `Viewer` | N/A | Returns current credit balance, monthly spent, monthly cap, per-run cap, rate limit config, and weighted cost table per signal source and AI action. | `200` |
| 22 | `PATCH /api/workspace/settings` | **`Owner` ONLY** | N/A | Updates workspace guardrails (`monthlyCreditCap`, `perRunCreditCap`, `rateLimitPerMinute`, `lowBalanceThresholdPct`). Rejects `Analyst` and `Viewer` with `403 Forbidden`. | `200`, `400`, `403` |
| 23 | `GET /api/workspace/ledger` | `Owner`, `Analyst`, `Viewer` | N/A | Returns filterable append-only credit ledger (`entryType`, `actionType`, `limit`, `offset`) plus running balance verification metadata. | `200`, `400` |

> **Design Note on Optional Companion Endpoints**: Adding `PATCH /api/monitors/[id]` (toggle `enabled` status, `Owner`/`Analyst`) is helpful for monitor management on `/monitors` and uses the exact same `requireRole(ctx, ['Owner', 'Analyst'])` guard.

### 3.3 Server-Side RBAC Enforcement Matrix

RBAC MUST be enforced inside every Route Handler via a shared server guard `requirePermission(ctx, permission)` returning `403 Forbidden` with structured JSON—never gated solely in React UI components.

| Capability / Endpoint Group | `Owner` | `Analyst` | `Viewer` |
| --- | --- | --- | --- |
| Read Overview, Monitors, Jobs, Competitors, Signals, Leads, Credits, Ledger | Allow (`200`) | Allow (`200`) | Allow (`200`) |
| Export Leads CSV / JSON (`GET /api/leads/export`) | Allow (`200`) | Allow (`200`) | Allow (`200`) |
| Demo Session Switch & Reset (`PATCH /api/session`, `POST /api/session/reset`) | Allow (`200`) | Allow (`200`) | Allow (`200`) |
| Create/Toggle Monitor (`POST /api/monitors`) | Allow (`201`) | Allow (`201`) | **Deny (`403`)** |
| Enqueue Run, Retry Job, Cancel Job | Allow | Allow | **Deny (`403`)** |
| Stream AI Triage (`POST /api/signals/[id]/triage/stream`) | Allow (SSE) | Allow (SSE) | **Deny (`403`)** |
| Approve Human Reply & Promote Lead | Allow | Allow | **Deny (`403`)** |
| Mutate CRM Lead Stage/Notes (`PATCH /api/leads/[id]`) | Allow | Allow | **Deny (`403`)** |
| Update Credit Caps & Workspace Guardrails (`PATCH /api/workspace/settings`) | **Allow (`200`)** | **Deny (`403`)** | **Deny (`403`)** |

### 3.4 BYOK Security Boundary & SSRF Guardrails

1. **Client Memory-Only Contract**:
   - Store BYOK state (`{ enabled, apiKey, baseUrl, model }`) strictly in a React `useState` provider (`ByokContext`) mounted in the root app shell.
   - **Hard prohibition**: Zero reads/writes to `localStorage`, `sessionStorage`, `document.cookie`, `IndexedDB`, or URL query strings. Reloading the tab wipes the key by design.
   - Display a persistent trust indicator inside the BYOK dialog and triage header: *"Held in browser tab memory only — never stored on disk, database, or server logs."*
2. **Header-Only Request Transport**:
   - Transmit BYOK credentials on `POST /api/signals/[id]/triage/stream` via request headers (`x-byok-api-key`, `x-byok-base-url`, `x-byok-model`) rather than URL query parameters or persisted payload fields.
   - Never echo `x-byok-api-key` in response headers, SSE chunks, error messages, audit logs, or credit ledger metadata.
3. **SSRF Validation (`src/core/security/ssrf.ts`)**:
   - Applied identically to: (a) BYOK `x-byok-base-url` (defaulting to `https://api.openai.com/v1` when omitted), and (b) custom feed URLs on `POST /api/monitors`.
   - Validation steps:
     1. Parse via `new URL(input)`; allow **`https:` protocol ONLY** (block `http:`, `file:`, `ftp:`, `data:`, `javascript:`).
     2. Reject embedded credentials (`url.username || url.password`) and non-standard ports outside `443` (optional strict mode).
     3. Reject raw IP literals, `localhost`, `*.local`, `*.localhost`, `*.internal`, and cloud metadata hostnames (`metadata.google.internal`, `169.254.169.254`).
     4. Resolve DNS via `dns.lookup(hostname, { all: true })` and verify **every** returned IPv4/IPv6 record is globally routable (blocking `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 `::ffff:*` private ranges).
     5. Execute upstream `fetch` with `redirect: 'error'` and an `AbortController` timeout (`20_000 ms`) to prevent 302 redirect bypasses to internal endpoints.
4. **Error Scrubbing & Credit Refund on BYOK Failure**:
   - Before writing any SSE `error` event or HTTP error response, pass strings through `redactSecrets(text, [byokKey])` which removes the exact supplied key, `Bearer <token>`, and `sk-[A-Za-z0-9_-]{8,}` patterns.
   - If the upstream OpenAI-compatible endpoint returns `401`, `429`, `5xx`, malformed JSON, invalid Zod schema, or times out, **atomically refund the reserved AI triage credits** and stream a structured, scrubbed `event: error` with a 1-click UI action to retry in Zero-Key deterministic mode.

### 3.5 SSE Streaming Protocol Contract (`/api/signals/[id]/triage/stream`)

Use deterministic SSE frame types so both the React client and Layer 3 Playwright AI Evals can parse streams cleanly:

- `event: meta` — `{ mode: "zero_key" | "byok", model: string, creditsReserved: number, ledgerEntryId: string }`
- `event: delta` — `{ section: "reasoning" | "draft", chunk: string }` (streamed incrementally for crisp live UX)
- `event: result` — Full Zod-validated `TriageResult`:
  - `intentScore`: integer `0..100`
  - `buyingStage`: `"Awareness" | "Evaluation" | "Decision" | "ChurnRisk"`
  - `priority`: `"Critical" | "High" | "Medium" | "Low"`
  - `painPoints`: `string[]` (2–5 concrete items)
  - `recommendedAngle`: `string`
  - `humanReviewDraftReply`: `string` (natural English, zero placeholders)
  - `confidence`: number `0..1`
- `event: error` — `{ code: string, message: string, refunded: boolean }` (scrubbed of any secrets)
- `event: done` — `{ creditsCommitted: number, remainingBalance: number, durationMs: number }`

### 3.6 CSV Formula-Injection Neutralization (`GET /api/leads/export`)

Implement RFC-4180 CSV serialization in `src/core/crm/export.ts`:
- Convert null/undefined to `""`; normalize newlines.
- If a trimmed or raw cell starts with `=`, `+`, `-`, `@`, `\t` (`0x09`), or `\r` (`0x0D`), prefix it with a single quote (`'`) **before** RFC-4180 double-quote escaping.
- Wrap cells containing `,`, `"`, `\n`, or `\r` in double quotes and double internal quotes (`""`).
- Emit UTF-8 without unsafe HTML rendering headers (`Content-Type: text/csv; charset=utf-8`, `X-Content-Type-Options: nosniff`).

---

## 4. 6-Page Responsive SaaS UI Architecture

### 4.1 Visual Aesthetic & Tailwind CSS v4 Token System

- **Aesthetic Direction**: High-craft B2B DevTools intelligence console (inspired by Linear, Stripe, and Vercel)—clean information density, crisp 1px borders, tabular numbers (`tabular-nums`) for KPIs/credits/scores, restrained color usage where semantic badges carry instant meaning, and generous contrast in both Light and Dark themes.
- **Typography**: `Inter` (UI) and `JetBrains Mono` (IDs, credit deltas, job leases, SSE status) loaded via `next/font/google` with system font stack fallbacks (`ui-sans-serif`, `ui-monospace`) so offline environments degrade cleanly.
- **Theme Provider**: `next-themes` with `attribute="class"`, `defaultTheme="light"`, `enableSystem={false}` (prevents OS dark-mode variance during deterministic E2E and visual captures), and `suppressHydrationWarning` on `<html>`.
- **Semantic Color Tokens (`src/app/globals.css`)**:

| Token | Light Mode Value | Dark Mode Value | Usage |
| --- | --- | --- | --- |
| `--bg-canvas` | `#F8FAFC` (Slate 50) | `#090B10` (Deep Obsidian) | App background canvas |
| `--bg-surface` | `#FFFFFF` | `#11151E` | Cards, sidebar, drawers |
| `--bg-elevated` | `#F1F5F9` | `#181E2B` | Subtle table headers, hover wells |
| `--border-subtle` | `#E2E8F0` | `#232B3B` | 1px card/table hairlines |
| `--text-primary` | `#0F172A` | `#F1F5F9` | Headings, KPI figures |
| `--text-secondary` | `#475569` | `#94A3B8` | Metadata, secondary labels |
| `--accent-primary` | `#4F46E5` (Indigo 600) | `#6366F1` (Indigo 500) | Primary CTAs, active nav |
| `--status-success` | `#059669` | `#10B981` | Qualified, Completed, Approved |
| `--status-warning` | `#D97706` | `#F59E0B` | Queued, Medium Intent, Cap Warning |
| `--status-danger` | `#DC2626` | `#F43F5E` | Failed, Dead Letter, Critical Intent |
| `--chart-1..5` | Indigo, Cyan, Emerald, Amber, Violet | Brightened equivalents for dark contrast | Recharts series palette |

### 4.2 Responsive App Shell (Desktop Sidebar + Mobile Bottom Nav)

- **Desktop (`>= 1024px`)**:
  - Left fixed sidebar (`w-64`): SignalFlow AI brand header, Workspace Switcher (`CloudPulse DevTools` / `MetricForge Analytics`), 6 primary navigation items with live count pills, bottom utility stack (RBAC Role Switcher, Theme Toggle, BYOK status trigger, `Reset Demo` button).
  - Top contextual header (`h-14`): Page title + subtitle, active workspace/role status pill, and read-only warning strip whenever `Viewer` role is selected.
- **Mobile (`< 1024px`, verified at `390x844`)**:
  - Compact top bar (`h-14`): Brand mark, quick Workspace/Role drawer button (`Radix Dialog`), Theme toggle.
  - Fixed bottom navigation bar (`pb-[env(safe-area-inset-bottom)]`): 6 compact icon + short-label navigation buttons (`Overview`, `Monitors`, `Radar`, `Triage`, `Pipeline`, `Credits`) with `min-h-[44px]` touch targets. Main content adds bottom padding (`pb-20 lg:pb-6`) so bottom controls are never obscured.
  - Zero horizontal page overflow (`document.documentElement.scrollWidth <= window.innerWidth`) across all 6 views on mobile and desktop.

### 4.3 Page-by-Page Breakdown, States & `data-testid` Contract

Every interactive element, metric card, filter, and modal MUST carry stable `data-testid` attributes to anchor Layer 1 Playwright Page Object Models:

#### Global Shell `data-testid` Contract
- `sidebar-nav`, `mobile-bottom-nav`, `nav-link-overview`, `nav-link-monitors`, `nav-link-competitors`, `nav-link-triage`, `nav-link-pipeline`, `nav-link-workspace`
- `tenant-switcher`, `role-switcher`, `role-readonly-banner`, `theme-toggle`, `byok-status-badge`, `reset-demo-btn`

#### 1. Overview (`/`)
- **Components**:
  - 4 KPI cards (`Active Signals`, `Qualified Leads`, `Pipeline Value`, `Credits Remaining`) with delta indicators and `tabular-nums`.
  - 14-Day Signal Volume Area/Bar Chart (`Recharts` inside client-mounted `ChartFrame`).
  - Source Mix Breakdown Chart (`Reddit`, `GitHub Issues`, `Hacker News`, `Product Hunt`, `Web Community`).
  - Live Queue Health Bar (`queued`, `running`, `completed`, `failed`, `dead_letter`, `canceled` counts + link to `/monitors`).
  - High-Intent Signals Preview Table (top 5 leads with score badge, source chip, and "Triage" jump link).
- **States**: Skeleton loading cards; empty state if tenant has zero signals (with CTA to `/monitors`); inline error retry banner if `/api/overview` fails.
- **Stable `data-testid`s**: `page-overview`, `kpi-active-signals`, `kpi-qualified-leads`, `kpi-pipeline-value`, `kpi-credits-remaining`, `chart-signal-volume`, `chart-source-mix`, `queue-health-widget`, `overview-high-intent-list`.

#### 2. Monitors & Jobs (`/monitors`)
- **Components**:
  - Header action bar: "New Monitor" button opening Radix Dialog (Name, Source selector, Keywords comma-input, Optional Custom Feed URL with HTTPS/SSRF hint, Live Credit Cost Preview).
  - Monitor Cards Grid/Table: source badge, keyword chips, cost per run, last run timestamp, "Run Now" button (disabled with tooltip for `Viewer`), toggle active switch.
  - Transactional Job Queue Table: status filter tabs (`All`, `Queued`, `Running`, `Completed`, `Failed`, `Dead Letter`, `Canceled`), job ID, monitor name, status pill, attempt counter (`1/3`), credit delta (`-5 reserved`, `settled`, `+5 refunded`), error reason tooltip, RBAC-gated `Retry` and `Cancel` buttons.
  - Auto-polls `GET /api/jobs` every `1.5s` only while any job is in `queued` or `running` state (stops polling once idle to keep Playwright network assertions deterministic).
- **States**: Empty monitors state; empty filtered jobs state; credit-cap exceeded inline alert (`409`); `Viewer` read-only disabled controls with server-enforced `403` badge.
- **Stable `data-testid`s**: `page-monitors`, `new-monitor-btn`, `monitor-dialog`, `monitor-name-input`, `monitor-source-select`, `monitor-keywords-input`, `monitor-feed-url-input`, `monitor-submit-btn`, `monitor-card-<id>`, `monitor-run-btn-<id>`, `jobs-table`, `jobs-filter-<status>`, `job-row-<id>`, `job-retry-btn-<id>`, `job-cancel-btn-<id>`.

#### 3. Competitor Radar (`/competitors`)
- **Components**:
  - Competitor summary cards (mention volume, 7d velocity delta, switching-intent score).
  - Recharts Grouped Bar / Multi-Series Comparison Chart (Mentions vs Switching Intent across tracked competitors).
  - Pain-Point Cluster Grid (clustered complaints such as *Pricing Surprise*, *Webhook Flakiness*, *Query Latency*, *Alert Fatigue*) with evidence quotes and "View Matching Signals" link routing to `/triage?competitor=<name>`.
- **States**: Loading skeletons; empty competitor state; competitor filter selector.
- **Stable `data-testid`s**: `page-competitors`, `competitor-summary-grid`, `chart-competitor-comparison`, `competitor-cluster-list`, `competitor-card-<slug>`.

#### 4. AI Lead Triage (`/triage`)
- **Components**:
  - Split-pane workspace (`grid-cols-1 lg:grid-cols-12`):
    - Left Pane (`lg:col-span-5`): Filter bar (Source, Priority, Triage Status, Search) + scrollable Signal List cards showing source icon, author handle, title snippet, intent score pill, and promoted badge.
    - Right Pane (`lg:col-span-7`): Selected Signal full context (source permalink metadata, raw signal body, detected competitor tags) + Streaming AI Triage card:
      - Mode pill (`Zero-Key Deterministic` vs `BYOK Live`), credit cost indicator, **"Run AI Triage"** button (`Abort` during stream).
      - Live streamed reasoning/status output -> structured result grid (`Intent Score 0–100`, `Buying Stage`, `Priority`, `Pain Points` tags, `Recommended Angle`).
      - **Human-in-the-Loop Reply Panel**: Editable `textarea` pre-filled with `humanReviewDraftReply`, explicit safety notice (*"Human review required — SignalFlow never auto-posts externally"*), confirmation checkbox (`I have reviewed and edited this draft for manual outreach`), **"Approve & Copy Reply"** button (calls `POST /api/signals/[id]/approve-reply`, copies to clipboard with fallback), and **"Promote to CRM Pipeline"** button (`POST /api/signals/[id]/promote`).
- **States**: No signal selected placeholder; streaming progress state with live chunks; BYOK error banner with 1-click "Retry in Zero-Key Mode" fallback; already-promoted badge linking to `/pipeline`.
- **Stable `data-testid`s**: `page-triage`, `triage-filter-source`, `triage-filter-search`, `signal-list`, `signal-item-<id>`, `triage-detail-pane`, `run-triage-btn`, `triage-stream-status`, `triage-intent-score`, `triage-buying-stage`, `triage-priority`, `triage-pain-points`, `triage-draft-textarea`, `triage-human-confirm-checkbox`, `triage-approve-reply-btn`, `triage-approved-badge`, `triage-promote-btn`.

#### 5. CRM Pipeline (`/pipeline`)
- **Components**:
  - Toolbar: View toggle (`Kanban` / `Table` via Radix Tabs), Search & Priority filters, **"Export CSV"** and **"Export JSON"** buttons triggering `GET /api/leads/export?format=csv|json`.
  - Kanban View: 5 columns (`New`, `Qualified`, `Contacted`, `Booked`, `Archived`) with lead count + stage total value; lead cards have explicit stage quick-move dropdown (`Radix Select`) for accessible keyboard/touch & deterministic Playwright transitions (avoiding brittle HTML5 drag-only UX).
  - Table View: Sortable dense B2B table with company, source, intent score, stage selector, deal value, last updated, and "Inspect" action.
  - Lead Detail Drawer/Modal (`Radix Dialog`): Full notes editor, stage transition control, deal value input, approved reply snapshot, and chronological Audit Log.
- **States**: Empty column drop-well; empty filtered pipeline; save success toast; `Viewer` read-only lock on stage/notes editing while keeping Export enabled.
- **Stable `data-testid`s**: `page-pipeline`, `pipeline-view-kanban`, `pipeline-view-table`, `pipeline-export-csv-btn`, `pipeline-export-json-btn`, `pipeline-column-<stage>`, `lead-card-<id>`, `lead-stage-select-<id>`, `lead-detail-dialog`, `lead-notes-textarea`, `lead-save-btn`, `lead-audit-log`.

#### 6. Credits & Workspace (`/workspace`)
- **Components**:
  - Credit Balance Overview Card: Remaining credits, monthly usage progress bar, per-run cap badge, projected burn.
  - Weighted Credit Cost Table: Exact credit weights for each source (`Reddit`, `GitHub Issues`, `Hacker News`, `Product Hunt`, `Web Community`) and AI action (`AI Lead Triage`).
  - **Owner-Only Guardrail Controls**: Form for `monthlyCreditCap`, `perRunCreditCap`, `rateLimitPerMinute` — editable for `Owner`, visibly locked with "Owner permission required (403 enforced server-side)" notice for `Analyst` and `Viewer`.
  - Append-Only Credit Ledger Table: Filterable by type (`All`, `Reserve`, `Commit`, `Refund`, `Grant`) showing immutable ledger ID, timestamp, action, delta (`-5`, `+5`), resulting balance, and linked job/signal ID.
  - RBAC Permission Matrix Card: Clean visual reference of `Owner` / `Analyst` / `Viewer` capabilities.
  - **BYOK Configuration Panel**: Memory-only API Key password input, Base URL input (`https://api.openai.com/v1`), Model input (`gpt-4o-mini`), "Save in Tab Memory" and "Clear Key" buttons, explicit zero-persistence security notice.
  - **Demo Controls Card**: Active tenant switcher summary + 1-click **"Reset Demo Workspace"** button.
- **States**: Owner-only lock banner for non-Owners; validation error messages for invalid cap bounds; BYOK active/inactive status badges; ledger filter empty state.
- **Stable `data-testid`s**: `page-workspace`, `credit-balance-value`, `credit-monthly-progress`, `credit-cost-table`, `settings-monthly-cap-input`, `settings-per-run-cap-input`, `settings-rate-limit-input`, `settings-save-btn`, `settings-owner-only-notice`, `ledger-table`, `ledger-filter-<type>`, `rbac-matrix`, `byok-api-key-input`, `byok-base-url-input`, `byok-model-input`, `byok-save-btn`, `byok-clear-btn`, `workspace-reset-demo-btn`.

---

## 5. Verification Pyramid & Local Media Capture Strategy

### 5.1 Test Directory Layout

```text
tests/
  unit/                  # Vitest: src/core/* (credits, 5 guardrails, queue, RBAC, SSRF, CSV, AI parser)
  integration/           # Vitest: PostgreSQL 16 FOR UPDATE SKIP LOCKED & migration tests (runs when DATABASE_URL set)
  pages/                 # Playwright Page Object Models (AppShellPage, OverviewPage, MonitorsPage, TriagePage, PipelinePage, WorkspacePage)
  e2e/                   # Layer 1: 6-page UI E2E (desktop + 390x844 mobile + light/dark + reset demo)
  api/                   # Layer 2: API Contract & Security (Zod 400, tenant isolation, idempotency, RBAC 403, SSRF, BYOK non-leak, CSV escaping)
  evals/                 # Layer 3: AI Output Evals (golden fixtures, Zod schema, invariants, zero placeholders, BYOK failure refund)
```

### 5.2 Vitest Unit & Concurrency Coverage

- **Credit Atomicity**: Fire 20 concurrent `reserveCredits()` calls via `Promise.all` against a balance of 15 credits -> assert exact total reserved `<= 15`, zero negative balance drift, exact sum of ledger deltas equals `balance - initialGrant`.
- **Five Guardrails**: Weighted cost calculation, monthly & per-run ceiling rejections, `tenantId + source + externalId` deduplication, sliding-window rate limiter, SSRF URL validator (blocking private IPv4/IPv6, loopback, link-local metadata, `http://`, embedded auth), exponential backoff capping, and `dead_letter` transition with automatic refund.
- **Queue Engine**: Lease claim, stale-lease recovery after expiry, retry counter progression, cancellation refund, parity suite running identical assertions against `MemoryStorage` and (when `DATABASE_URL` is configured in CI) `PostgresStorage`.
- **CRM & Export**: Stage transition validation, human-in-the-loop approval record immutability, RFC-4180 CSV formula-injection tests (`=1+1`, `+cmd`, `-2+3`, `@SUM(A1)`, `\t=1`, quoted commas/newlines).

### 5.3 Playwright 3-Layer Verification Architecture

| Layer | Suite Path | Execution Mode | Key Assertions |
| --- | --- | --- | --- |
| **Layer 1: UI E2E (POM)** | `tests/e2e/*.spec.ts` | Browser (Desktop `1440x900` + Mobile `390x844`) | Zero `console.error` / `pageerror`, zero horizontal overflow, all 6 pages render live data, tenant switch isolates counts/records, monitor create + manual run + queue transition + retry/cancel, streaming SSE triage + human review approval + CRM promote, Kanban/Table transition + CSV download, Light/Dark theme persistence across reload, Reset Demo restores baseline |
| **Layer 2: API Contract & Security** | `tests/api/*.spec.ts` | Playwright `APIRequestContext` (`x-demo-session-id` isolated per test) | Malformed payloads return `400` with structured JSON; cross-tenant IDs return `404`; duplicate `Idempotency-Key` on `/api/monitors/[id]/run` deducts credits once; `Viewer` gets `403` on all write routes; `Analyst` gets `403` on `PATCH /api/workspace/settings`; SSRF URLs (`http://127.0.0.1`, `https://169.254.169.254`, `file:///etc/passwd`) rejected with `400`/`422`; BYOK test key never appears in error responses/headers; CSV export escapes `=CMD` payload with leading `'` |
| **Layer 3: AI Output Evals** | `tests/evals/*.spec.ts` | Playwright `APIRequestContext` parsing SSE frames | Golden fixtures across all 5 sources pass `TriageResultSchema.parse()`; `intentScore` in `[0, 100]`; `Critical`/`High` priority aligns with high intent scores; `painPoints.length >= 2`; zero banned placeholders (`TODO`, `TBD`, `[Insert`, `Lorem ipsum`); invalid BYOK endpoint fails gracefully with scrubbed error and full credit refund |

### 5.4 Local Browser & Portfolio Media Capture Pipeline

1. **Browser Provisioning**:
   - Default setup in Slice 4: run `npx playwright install chromium` once so Playwright uses its deterministic bundled Chromium binary (identical to CI).
   - Offline fallback in `playwright.config.ts`: if `process.env.PLAYWRIGHT_CHROME_CHANNEL === 'chrome'`, use `channel: 'chrome'` (leveraging the host's installed `Google Chrome.app`).
2. **Portfolio Media Generator (`scripts/capture-portfolio-media.ts`)**:
   - Runs against a running local production server (`http://127.0.0.1:3101`) with a freshly reset demo session and writes outputs exclusively into gitignored `portfolio-media/`:
     - `portfolio-media/card4-cover-light.png` (`1440x900`, `deviceScaleFactor: 2`): Overview (`/`) in Light mode showing KPIs, Recharts charts, queue health, and high-intent feed.
     - `portfolio-media/card4-cover-dark.png` (`1440x900`, `deviceScaleFactor: 2`): AI Lead Triage (`/triage`) in Dark mode with completed AI intent breakdown + human-in-the-loop reply panel visible.
     - `portfolio-media/card4-architecture-qa.png` (`1440x900`, `deviceScaleFactor: 2`): Credits & Workspace (`/workspace`) highlighting balance gauge, weighted cost table, Owner guardrail caps, and append-only credit ledger.
     - `portfolio-media/card4-demo-video.mp4` (`1280x720`, 15–25s): Captured via Playwright `recordVideo` (smooth scripted tour across Overview -> Tenant Switch -> Monitor Run -> Streaming AI Triage + Human Approval -> CRM Pipeline -> Credits Ledger -> Dark Mode) and transcoded via local `ffmpeg 9.0.2`:
       ```sh
       ffmpeg -y -i <raw.webm> -c:v libx264 -pix_fmt yuv420p -crf 22 -movflags +faststart portfolio-media/card4-demo-video.mp4
       ```
     - Portfolio showcase copy draft kept strictly inside gitignored `portfolio-media/` (never tracked in Git).
3. **Visual QA Captures (`artifacts/ui-shots/`)**:
   - Separate verification script or Playwright helper captures Light + Dark desktop (`1440x900`) and mobile (`390x844`) views of all 6 pages into gitignored `artifacts/ui-shots/` for visual inspection.

---

## 6. Clean Delivery Audit, CI Pipeline & Worktree Automation

### 6.1 `scripts/delivery-audit.sh` Specification

Must use `#!/usr/bin/env bash`, `set -euo pipefail`, and strictly **bash 3.2 + POSIX/BSD `grep -E`** compatible commands (no `grep -P`, no `declare -A`, no `mapfile`). Scan tracked files via `git ls-files` so `node_modules/`, `.next/`, `artifacts/`, and `portfolio-media/` are excluded cleanly while guaranteeing every committed file is audited.

| Check # | Audit Rule | Detection Strategy (BSD/GNU Portable) |
| --- | --- | --- |
| 1 | Zero hardcoded secrets / private keys | `grep -En` across tracked files for `BEGIN (RSA\|EC\|OPENSSH\|PRIVATE) KEY`, `sk-[A-Za-z0-9]{20,}`, `ghp_[A-Za-z0-9]{20,}`, `AKIA[0-9A-Z]{16}`, `xox[baprs]-` (excluding `scripts/delivery-audit.sh` itself) |
| 2 | Zero personal machine paths | `grep -En '(\/(Users|home)\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\)'` across tracked files (excluding `AGENTS.md` example text and `scripts/delivery-audit.sh`) |
| 3 | Zero local proxy hardcoding | `grep -En '(127\.0\.0\.1:(789[0-9]|1080|8118)|localhost:(789[0-9]|1080|8118)|ALL_PROXY=|HTTPS_PROXY=http)'` |
| 4 | Zero backdoors / forbidden patterns | `grep -En '(kill[-_]?switch|license[-_]?lock|hardware[-_]?bind|eval\(|new Function\(|captcha[-_]?bypass|auto[-_]?post)'` across `src/` (excluding comments documenting policy bans if needed, or strictly banning in `src/`) |
| 5 | `src/core/` & `src/worker/` framework decoupling | `grep -En "from ['\"]next(/|['\"])|require\(['\"]next(/|['\"])|from ['\"]react(-dom)?['\"]"` across `src/core/` and `src/worker/` -> FAIL on any match |
| 6 | Zero Redis / BullMQ dependencies | `grep -Eni '(ioredis|bullmq|\"redis\"|redis:)'` across `package.json`, `docker-compose.yml`, and `src/` |
| 7 | Clean Git hygiene (no tracked binaries or local captures) | Fail if `git ls-files` contains any path under `artifacts/` or `portfolio-media/`, any `.env` / `.env.local` file, or any tracked binary media (`*.png`, `*.jpg`, `*.jpeg`, `*.webp`, `*.mp4`, `*.webm`, `*.mov`) under `docs/orca-runs/` |
| 8 | `.env.example` safety check | Verify `.env.example` exists and contains no live-looking tokens or personal paths |
| 9 | BYOK persistence guard | Scan `src/` for `localStorage`, `sessionStorage`, or `document.cookie` referencing `byok` or `apiKey` (case-insensitive) -> FAIL on match |
| 10 | Executable & summary report | Print per-check `PASS`/`FAIL` summary and exit non-zero on any violation |

### 6.2 `.github/workflows/ci.yml` Specification

- **Triggers**: `push` on `main`, `pull_request` on `main`.
- **Concurrency**: `group: ci-${{ github.ref }}`, `cancel-in-progress: true`.
- **Jobs**:
  1. `quality-and-audit` (`ubuntu-latest`, Node 22):
     - `actions/checkout@v4`
     - `actions/setup-node@v4` (`node-version: 22`, `cache: 'npm'`)
     - `npm ci`
     - `npm run typecheck`
     - `npm run lint`
     - `chmod +x scripts/delivery-audit.sh && ./scripts/delivery-audit.sh`
  2. `unit-and-postgres-integration` (`ubuntu-latest`, Node 22, service `postgres:16-alpine` on port `5432` with `pg_isready` healthcheck):
     - `npm ci`
     - `npm run db:migrate` (applies Drizzle SQL migrations to live PostgreSQL 16)
     - `npm run test:unit`
     - `npm run test:integration` (verifies `FOR UPDATE SKIP LOCKED` multi-client queue claims, lease recovery, and concurrent credit reservations against PostgreSQL 16)
  3. `build-and-playwright` (`ubuntu-latest`, Node 22, `needs: [quality-and-audit]`):
     - `npm ci`
     - `npx playwright install --with-deps chromium`
     - `npm run build`
     - Run `npm run test:e2e` (Playwright starts the built Next.js server on port `3101` with `STORAGE_DRIVER=memory` and executes Layers 1, 2, and 3)
     - Upload `playwright-report/` artifact on `if: failure()` (`retention-days: 7`).

---

## 7. Edge Cases, Regression Risks & Open Decisions for Step 2

### 7.1 High-Priority Edge Cases to Bake into Step 2 & Step 3

1. **SSE Abort & Client Disconnect Credit Accounting**: If a user cancels a running AI triage stream or closes the tab mid-stream before Zod validation finishes, the server's `request.signal` abort handler must cleanly refund the reserved credits (only if not yet committed) so balance never leaks.
2. **Concurrent Credit Reservation Race**: Two rapid clicks on "Run Now" without an `Idempotency-Key` (or two parallel API calls) when balance equals 1 run cost must allow exactly one `201` and reject the second with `409 INSUFFICIENT_CREDITS` (no negative balance).
3. **Stale Queue Polling & Playwright Determinism**: In `memory` mode, if `POST /api/monitors/[id]/run` completes in `~300ms` via an internal deterministic timer, the UI polling interval must cleanly observe `queued -> running -> completed` without leaving dangling timers that block Playwright `networkidle` or Node test teardown.
4. **Recharts SSR Hydration Warnings**: Rendering `ResponsiveContainer` during Next.js SSR logs `The width(-1) and height(-1) of chart should be greater than 0` and can trigger console-error assertions in Playwright Layer 1. Use a shared `ClientChartContainer` component that renders a sized skeleton placeholder until mounted on the client.
5. **Radix Portal + Dark Mode Class Propagation**: Ensure `next-themes` applies `.dark` to `<html>` (the default) so Radix Dialog/Select/Tooltip portals mounted directly under `<body>` automatically inherit Dark Mode CSS variables.
6. **IPv4-Mapped IPv6 SSRF Bypass**: Attackers can pass IPv6 forms like `::ffff:127.0.0.1` or DNS names resolving to private IPv6/IPv4 addresses. Always normalize and check every `dns.lookup(..., { all: true })` result before issuing `fetch`.
7. **Viewer Role Trap in Live Demo**: If `PATCH /api/session` or `POST /api/session/reset` were mistakenly gated to `Owner`, switching to `Viewer` would trap the evaluator with no way to return to `Owner`. Explicitly whitelist session-control routes for all demo roles while strictly gating all domain mutation routes.
8. **CSV Export Encoding & Excel Injection**: Ensure fields starting with leading spaces/tabs followed by `=`, `+`, `-`, `@` are neutralized, and verify exported CSV preserves valid RFC-4180 column alignment when lead notes contain commas, quotes, or newlines.
9. **Next.js 15 Dev HMR Double-Instantiation**: Without storing the in-memory session registry on `globalThis`, Next.js dev mode route recompilation resets sessions mid-evaluation. Always attach the session map to a typed `globalThis` symbol.
10. **Clean Working Tree Before Final Merge**: Keep `docs/orca-runs/` untracked or excluded from final public `main` commits per repository clean-delivery rules if public portfolio history should contain only product code and docs.

### 7.2 Open Decisions for Step 2 Plan Lock

1. **`memory` Mode Job Execution Strategy**: Recommend executing enqueued jobs in `memory` mode via an in-process deterministic async runner (`~250ms` queued -> running -> completed transition, with an explicit test seed fixture for `failed` / `dead_letter` states and optional `?sync=true` or deterministic fail-keyword trigger for testing dead-letter + refund). Alternative: synchronous completion inside `POST /api/monitors/[id]/run` (simpler, but skips visible `queued/running` transitions in UI).
2. **`vitest` Major Version**: Recommend `vitest@^3.2.7` (battle-tested with Node 22 CI and Node 26 local) unless Step 2 prefers `vitest@^5.1.2` for newer Node 24/26 native engine alignment.
3. **Final Git Disposition of `docs/orca-runs/`**: Confirm in Step 2 whether `docs/orca-runs/` should remain local-only / deleted before final merge to `main` so public repository history contains strictly deliverable product code and `README.md`.
