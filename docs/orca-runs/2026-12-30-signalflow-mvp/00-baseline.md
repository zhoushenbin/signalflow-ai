# Step 0 — Environment Inspection & Pre-Change Baseline

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Repository**: `signalflow-ai` (greenfield)
- **Branch**: `zhoushenbin/signalflow-mvp`
- **Base Commit**: `50ca51f` (`chore: init signalflow-ai repo with brief and engineering standards`)
- **Stage**: Step 0 — Environment & Baseline Audit
- **Date**: 2026-12-30

---

## 1. Repository Layout & Git State

`git status` reports a clean working tree on branch `zhoushenbin/signalflow-mvp` with no remotes configured and no ignored files present.

### Git History (`git log -n 5 --oneline`)

```text
50ca51f (HEAD -> zhoushenbin/signalflow-mvp, main) chore: init signalflow-ai repo with brief and engineering standards
```

### Existing Tracked Files

```text
.gitignore
AGENTS.md
INITIAL_BRIEF.md
```

### Key Scaffolding & Automation Files Check

| Path | Status |
| --- | --- |
| `orca.yaml` | Absent |
| `.worktreeinclude` | Absent |
| `package.json` | Absent |
| `tsconfig.json` | Absent |
| `drizzle.config.ts` | Absent |
| `docker-compose.yml` | Absent |
| `.env.example` | Absent |
| `README.md` | Absent |
| `scripts/delivery-audit.sh` | Absent |
| `.github/workflows/ci.yml` | Absent |

---

## 2. Summary of Repository Standards & Brief

### `AGENTS.md` (Engineering & Deliverable Red Lines)
- **Security & Cleanliness**: Zero backdoors, time-locks, hardware bindings, hidden telemetry, or obfuscated code. Zero hardcoded secrets, personal absolute filesystem paths, or local proxy addresses. All fixtures/demo tenants/tests must use synthetic English B2B data only. Maintain `scripts/delivery-audit.sh`.
- **Architecture Boundaries**: Framework-agnostic `src/core/` (zero Next.js imports) and reusable `src/worker/`. PostgreSQL + Drizzle ORM with `FOR UPDATE SKIP LOCKED` transactional job queue (no Redis), maintaining full feature parity with the session-isolated `memory` adapter for Live Demo mode.
- **Five Credit & Execution Guardrails**: (1) weighted credit cost table, (2) atomic transactional reserve/commit/refund with zero negative drift under concurrency, (3) hard per-run and monthly credit caps, (4) idempotency & deduplication (`tenantId + source + externalId`), (5) rate limits, SSRF URL safety checks, bounded exponential backoff, and dead-letter transition.
- **BYOK & Human-in-the-Loop Safety**: BYOK OpenAI-compatible API keys live in browser tab memory only (never persisted, logged, or echoed). External replies require explicit human review/confirmation; no unsolicited posting or CAPTCHA/anti-bot circumvention.
- **Conventions**: English only; standardized local port `3101`; verification pyramid (`npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run build`, `npm run test:e2e`, `./scripts/delivery-audit.sh`); never auto-push or auto-deploy; keep `artifacts/ui-shots/` and `portfolio-media/` gitignored.

### `INITIAL_BRIEF.md` (Locked Scope & Slices)
- **Dual Modes**: Zero-DB Live Demo (`STORAGE_DRIVER=memory`, 2 synthetic workspaces: `CloudPulse DevTools` and `MetricForge Analytics`, 3 RBAC roles: `Owner`/`Analyst`/`Viewer`, 1-click Reset Demo) and self-hosted PostgreSQL (`STORAGE_DRIVER=postgres` with `docker compose up` running `web + worker + postgres`).
- **Stack**: Next.js 15 (`App Router`, `output: 'standalone'`), React 19, strict TypeScript, Tailwind CSS v4, Radix UI, Recharts, `lucide-react`, PostgreSQL 16 + Drizzle ORM, standalone `src/worker/`.
- **6 Core Views**: Overview (`/`), Monitors & Jobs (`/monitors`), Competitor Radar (`/competitors`), AI Lead Triage (`/triage`), CRM Pipeline (`/pipeline`), Credits & Workspace (`/workspace`).
- **Slices**: (1) Foundation & Persistence, (2) Framework-Agnostic Core & Worker, (3) REST APIs & Streaming AI, (4) 6-Page Responsive SaaS UI & 3-Layer Playwright Suite, (5) Hardening, CI & local `portfolio-media/` assets.
- **Non-Goals**: OAuth/SSO, real Stripe billing, real social auto-posting/CAPTCHA bypass, Redis/external brokers, or cloud provisioning.

### `.gitignore`
Ignores `node_modules/`, `.next/`, `out/`, `dist/`, `build/`, `*.tsbuildinfo`, `.env`, `.env*.local`, `coverage/`, `playwright-report/`, `test-results/`, `artifacts/`, `portfolio-media/`, `.DS_Store`, `*.log`, and `npm-debug.log*`.

---

## 3. Local Toolchain & Port Audit

### Host Platform
- **OS / Kernel / Arch**: `Darwin 25.2.0 arm64`
- **Shell (`bash`)**: `GNU bash, version 3.2.57(1)-release (arm64-apple-darwin25)`
- **Grep**: `grep (BSD grep, GNU compatible) 2.6.0-FreeBSD`

### Installed Tools & Runtimes

| Tool | Status / Version |
| --- | --- |
| `node` | `v26.12.1` (`darwin arm64`) |
| `npm` | `11.20.0` |
| `npx` | `11.20.0` |
| `corepack` | `0.33.0` |
| `pnpm` | Not installed |
| `yarn` | Not installed |
| `tsc` (global) | Not installed (greenfield; no `package.json`) |
| `vitest` (global) | Not installed (greenfield; no `package.json`) |
| `playwright` (global) | Not installed (greenfield; no `package.json`) |
| `tsx` (global) | Not installed |
| `psql` | Not installed |
| `postgres` | Not installed |
| `pg_isready` | Not installed |
| `pg_ctl` | Not installed |
| `initdb` | Not installed |
| `docker` | Not installed |
| `docker compose` | Not installed |
| `colima` | Not installed |
| `podman` | Not installed |
| `orbctl` | Not installed |
| `sqlite3` | `3.50.6` (system binary; SignalFlow uses Postgres/memory) |
| `python3` | `Python 3.15.1` |
| `ffmpeg` | `ffmpeg version 9.0.2` |
| `cwebp` | `1.6.0` |
| `sips` | `sips-316` |
| `curl` | `curl 8.7.1 (x86_64-apple-darwin25.0)` |
| `git` | `git version 2.50.1 (Apple Git-155)` |
| `jq` | `jq-1.7.1-apple` |
| `brew` | `Homebrew 7.0.21` |
| `rg` (`ripgrep`) | `ripgrep 15.0.0 (rev 3a612f88b8)` |
| `fd` | `fd 10.4.2` |
| `openssl` | `OpenSSL 4.1.1 1 Dec 2026` |
| `shasum` | `6.02` |
| `orca` CLI | Available on `PATH` |

### Browser & Container Desktop Apps Check
- **Container / DB Desktop Apps**: None detected in system applications (`Docker`, `OrbStack`, `Postgres`, etc. absent).
- **Browser**: `Google Chrome.app` is present.
- **Playwright Browser Cache**: The standard `ms-playwright` cache directory exists and contains only `.links` (no pre-downloaded Chromium binary visible), so Playwright browser setup (`npx playwright install chromium`) or explicit browser channel configuration will be needed when Slice 4 introduces E2E tests.

### Port `3101` Availability
- Checked with `lsof -nP -iTCP:3101 -sTCP:LISTEN`.
- **Result**: `FREE` (no TCP listener detected on port `3101`).

---

## 4. Pre-Change Build & Test Baseline

This is a **greenfield repository** with no `package.json`, no source directories (`src/`), no lockfile, no database schema, and no test configuration.

| Check | Baseline Status |
| --- | --- |
| `npm run typecheck` | N/A — `package.json` not yet created |
| `npm run lint` | N/A — `package.json` / linter config not yet created |
| `npm run test:unit` | N/A — Vitest not yet installed or configured |
| `npm run build` | N/A — Next.js app not yet scaffolded |
| `npm run test:e2e` | N/A — Playwright not yet installed or configured |
| `./scripts/delivery-audit.sh` | N/A — script not yet created |

Steps 1–3 (and Slices 1–5 per `INITIAL_BRIEF.md`) will establish:
- `orca.yaml` and `.worktreeinclude`
- Next.js 15 standalone scaffold on port `3101` with `package.json`, strict `tsconfig.json`, and linting
- Drizzle PostgreSQL schema, SQL migrations, `drizzle.config.ts`, `docker-compose.yml`, and `.env.example`
- Full verification pyramid (`typecheck`, `lint`, `test:unit`, `build`, `test:e2e`, `scripts/delivery-audit.sh`)
- `.github/workflows/ci.yml`

---

## 5. Environment Constraints & Verification Strategy

1. **No Local PostgreSQL or Container Runtime**: Neither `docker`/`docker compose` (nor alternatives `colima`, `podman`, `orbctl`) nor local PostgreSQL binaries (`psql`, `postgres`, `pg_ctl`, `initdb`) are installed on this host.
   - `docker compose up` and live multi-connection PostgreSQL 16 verification cannot run locally unless a container runtime or PostgreSQL 16 server is installed later.
   - **Recommended Mitigation**:
     - Still author complete, production-ready `docker-compose.yml` (`web + worker + postgres`), Drizzle ORM PostgreSQL schema, generated SQL migrations, and the `FOR UPDATE SKIP LOCKED` PostgreSQL adapter.
     - Verify schema compilation and SQL generation locally via `drizzle-kit` / static SQL checks and TypeScript strict checking.
     - Run full unit & concurrency suites locally against the session-isolated `memory` adapter (and optionally against an embedded Postgres engine such as PGlite if helpful for SQL execution tests, while noting that true multi-session `FOR UPDATE SKIP LOCKED` row-level locking semantics must still be validated against real PostgreSQL 16 in CI or Docker).
     - Configure a PostgreSQL 16 service container in `.github/workflows/ci.yml` so migrations, transactional queue claiming, and credit atomicity are verified against real PostgreSQL in CI.
2. **Node.js `v26.12.1` Runtime Compatibility**: The local Node version is ahead of typical Next.js 15 / React 19 LTS baselines (Node 20/22). Watch for peer dependency, SWC binary, or native addon issues during `npm install`, `vitest`, `tsx`, and `next build`.
3. **macOS Shell Portability (`bash 3.2.57` & BSD `grep 2.6.0-FreeBSD`)**: When authoring `scripts/delivery-audit.sh`, avoid bash 4+ constructs (associative arrays, `mapfile`, `globstar`) and GNU-only `grep -P` flags so the audit script runs identically on macOS and Linux CI runners.
4. **Playwright Browser Availability**: Because no cached Playwright Chromium binary is currently present in `ms-playwright`, budget for `npx playwright install chromium` (or Chrome channel fallback if offline) during Slice 4. Note `Google Chrome.app` is available locally.
5. **Media Tooling Ready**: `ffmpeg` (`9.0.2`), `cwebp` (`1.6.0`), and `sips` (`sips-316`) are all installed and ready for Slice 5 screenshot optimization and demo video generation in `portfolio-media/`.
6. **Git Remote Not Configured**: `git remote -v` is empty; keep all work local per `AGENTS.md` (no `git push` or deployment).
