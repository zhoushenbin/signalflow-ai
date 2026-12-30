# Step 6B — Strict End-User & Security Adversarial Final Acceptance Report (`adversarial`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 6B — Independent Zero-Context Adversarial Final Acceptance (`adversarial`)
- **Evaluated Commit**: `e57224763e73653130ba36b23137dfe6157a585a` (`e572247`)
- **Evidence & Truth Sources Audited**:
  - Governance & Deliverable Docs: `AGENTS.md`, `INITIAL_BRIEF.md`, `README.md`, `.env.example`, `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `.gitignore`, `next.config.ts`, `eslint.config.mjs`, `.github/workflows/ci.yml`, `scripts/delivery-audit.sh`, `portfolio-media/showcase-copy.md`
  - Pipeline Evidence Reports: `docs/orca-runs/2026-12-30-signalflow-mvp/05-triage.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/05-recheck.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/06-test-report.md`
  - Rendered Visual Captures Inspected (21 PNGs at high resolution):
    - `portfolio-media/card4-cover-light.png` (`2880x1800`)
    - `portfolio-media/card4-cover-dark.png` (`2880x1800`)
    - `portfolio-media/card4-architecture-qa.png` (`2880x1800`)
    - All 12 Desktop Light/Dark QA screenshots (`1440x900`) and all 6 Mobile Light/Dark QA screenshots (`390x844`) in `artifacts/ui-shots/signalflow-mvp/`
  - Direct Source Spot-Checks: `src/lib/client/formatters.ts`, `src/lib/client/byok-context.tsx`, `src/lib/api/http.ts`, `src/lib/api/session.ts`, `src/core/tenant/rbac.ts`, `src/core/shared/ssrf.ts`, `src/core/shared/sanitizer.ts`, `src/core/shared/logger.ts`, `src/core/ai/byok-client.ts`, `src/core/ai/service.ts`, `src/core/crm/service.ts`, `src/core/crm/export.ts`, `src/core/connectors/http-feed.ts`, `src/components/**`, and all 22 Route Handlers under `src/app/api/**`

---

## 1. Executive Adversarial Verdict

SignalFlow AI meets every engineering, visual UX, self-hosting handoff, and security/trust-boundary requirement defined in `AGENTS.md` and `INITIAL_BRIEF.md`. Zero blocking defects, zero visual breakages, zero raw enum leaks, zero BYOK persistence vectors, zero auto-post or anti-bot bypass paths, and zero repository-hygiene violations were uncovered.

- **Concrete Defects (`REJECT`-worthy)**: **0**
- **Subjective Polish & Handoff Trade-offs (`NEEDS_HUMAN_CHECK`)**: **5** (non-blocking observations documented in Section 6)

---

## 2. Adversarial Audit 1 — Visual Craft & Real-User UX Inspection

All 21 rendered screenshots (3 retina `2880x1800` portfolio covers, 12 desktop `1440x900` Light/Dark views across all 6 routes, and 6 mobile `390x844` Light/Dark views) were visually inspected alongside their backing React components (`src/components/**`, `src/app/globals.css`, `src/lib/client/formatters.ts`).

| Inspection Surface | Screenshots Inspected | Adversarial Checks Performed | Result |
| --- | --- | --- | :---: |
| **Overview (`/`)** | `portfolio-media/card4-cover-light.png`, `artifacts/ui-shots/signalflow-mvp/desktop-overview-light.png`, `desktop-overview-dark.png`, `mobile-overview-light.png`, `mobile-overview-dark.png` | 4 KPI cards (`12`, `3`, `$180,000`, `250`), `14-Day Signal Volume` AreaChart integer Y-axis (`0..4`) & date X-axis (`Dec 18..Dec 30`), `Source Mix` horizontal BarChart Y-axis labels (`GitHub Issues`, `Reddit`, `Hacker News`, `Product Hunt`, `Web Community`), segmented Queue Health bar (`Completed 3`, `Failed 1`, `Dead Letter 1`), `/triage?signalId=...` deep links (`FIX-20`) | **PASS** |
| **Monitors & Jobs (`/monitors`)** | `artifacts/ui-shots/signalflow-mvp/desktop-monitors-light.png`, `desktop-monitors-dark.png` | 5 monitor cards, weighted cost badges (`2 cr / run`, `3 cr / run`, `4 cr / run`), formatted source & job status chips (`Product Hunt`, `Hacker News`, `GitHub Issues`, `Web Community`, `Dead Letter`, `Failed`, `Completed`), numeric cancel refund copy (`FIX-09`), idle-stopping queue polling | **PASS** |
| **Competitor Radar (`/competitors`)** | `artifacts/ui-shots/signalflow-mvp/desktop-competitors-light.png`, `desktop-competitors-dark.png` | 3 competitor velocity cards (`AlertStack`, `LogVault`, `TraceGrid`), `Spike` badges, 7d velocity delta pills (`+1`, `+4`), switching-intent progress bars (`82/100`, `81/100`, `92/100`), grouped BarChart (`Last 7 Days`, `Prior 7 Days`, `Switching Signals`) with unclipped axes/legend, deep links to `/triage?competitor=...` | **PASS** |
| **AI Lead Triage (`/triage`)** | `portfolio-media/card4-cover-dark.png`, `artifacts/ui-shots/signalflow-mvp/desktop-triage-light.png`, `desktop-triage-dark.png`, `mobile-triage-light.png`, `mobile-triage-dark.png` | Split-pane inbox (`Signals (12)` + detail pane), source filter & search bar, intent score badges (`93`, `87`, `89`), `Decision` / `Urgent` cards, bulleted pain points, `Recommended Angle`, HITL warning banner & `Approved (Owner)` state, safe `Source Thread` external link | **PASS** |
| **CRM Pipeline (`/pipeline`)** | `artifacts/ui-shots/signalflow-mvp/desktop-pipeline-light.png`, `desktop-pipeline-dark.png`, `mobile-pipeline-light.png`, `mobile-pipeline-dark.png` | 5-stage Kanban (`New`, `Qualified`, `Contacted`, `Booked`, `Archived`) & Table switcher, stage value totals (`$24,000` .. `$72,000`), `Reply Approved` badges, state-machine-constrained stage dropdowns, `Inspect` dialog + audit log, `Export CSV` / `Export JSON` actions | **PASS** |
| **Credits & Workspace (`/workspace`)** | `portfolio-media/card4-architecture-qa.png`, `artifacts/ui-shots/signalflow-mvp/desktop-workspace-light.png`, `desktop-workspace-dark.png` | Credit gauge (`250`, `0 reserved`, `19 / 500 (4%)`), Weighted Credit Cost Table (all 6 sources + `AI Triage` + `AI Draft Reply` formatted cleanly), Owner-editable guardrails, memory-only BYOK form (`type="password"`), reconciled append-only ledger (`FIX-02`, `FIX-19`), RBAC matrix & Reset Demo | **PASS** |
| **Mobile Shell (`390x844`)** | `artifacts/ui-shots/signalflow-mvp/mobile-overview-*.png`, `mobile-triage-*.png`, `mobile-pipeline-*.png` | Zero horizontal overflow, clean 6-column fixed bottom navigation (`Home`, `Monitors`, `Radar`, `Triage`, `Pipeline`, `Admin`) with `min-h-[48px]` touch targets and `<main className="... pb-24 lg:pb-8">` scroll clearance, top header drawer button + `250 cr` pill + theme toggle | **PASS** |

### Specific Visual Hunt Findings
- **Zero Raw Lowercase Enum Leaks**: Verified across screenshots and `src/lib/client/formatters.ts` that all domain enums (`github_issues` -> `GitHub Issues`, `hacker_news` -> `Hacker News`, `product_hunt` -> `Product Hunt`, `web_community` -> `Web Community`, `http_feed` -> `HTTP Feed`, `dead_letter` -> `Dead Letter`, `ai_triage` -> `AI Triage`, `ai_draft_reply` -> `AI Draft Reply`, buying stages, priorities, and ledger types) render in formatted human English. Monospace code identifiers appear only in intentional technical captions (`Allow Custom HTTPS Feeds (http_feed)`, `Storage Driver: memory`, model IDs, and secondary `10px` RBAC permission sublabels underneath primary English titles).
- **Light & Dark Contrast Verification**: Independently verified foreground/background luminance ratios across `src/app/globals.css`: primary text (`17.85:1` Light / `16.67:1` Dark), secondary text (`7.58:1` Light / `7.12:1` Dark), chart axes (`4.76:1` Light / `7.12:1` Dark), and all soft-surface `--*-ink` tokens (`5.21:1` to `8.68:1` across Light and Dark badges, callouts, and active sidebar pills after `FIX-21`).
- **Zero Clipped Charts or Broken Axes**: All three Recharts surfaces (`14-Day Signal Volume`, `Source Mix`, and `Competitor Momentum Comparison`) render with integer Y-axes, generous category label widths (`width={96}` on `Source Mix`), and zero clipped tick labels in Light and Dark modes.

---

## 3. Adversarial Audit 2 — First-Impression Deliverable & Self-Hosting Audit

Evaluated `README.md`, `.env.example`, `docker-compose.yml`, `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`, `orca.yaml`, and `scripts/delivery-audit.sh` from the standpoint of a B2B SaaS engineering lead receiving this repository for self-hosting and extension:

1. **Documentation & Onboarding Accuracy (`README.md`)**:
   - Module tree, dual-mode architecture diagram, 8-row weighted credit table, 5 execution guardrails, 6 route summaries, 7 verification gates, and environment variable table match the live codebase 1-for-1.
   - Both evaluation paths (`npm ci && npm run build && npm run start` for Zero-DB Live Demo on port `3101`, and `cp .env.example .env && docker compose up --build` for Self-Hosted PostgreSQL 16 + Worker) are copy-pasteable and accurate.
2. **Environment & Container Hygiene (`.env.example`, `Dockerfile`, `docker-compose.yml`, `.dockerignore`)**:
   - `.env.example` is strictly secret-free and proxy-free, defaulting `ALLOW_DEMO_RESET=false` and `ALLOW_TEST_QUEUE_PROCESS=false` for safe production posture.
   - `.dockerignore` excludes `node_modules`, `.next`, `.git`, `.env`, `.env.*` (`!.env.example`), `*.pem`, `*.key`, `artifacts`, `portfolio-media`, and `docs/orca-runs`, preventing host binaries or local secrets from polluting Docker build layers.
   - `Dockerfile` uses `node:22-alpine` multi-stage builds (`deps`, `builder`, `web`, `worker`), drops privileges (`USER nextjs` / `USER node`), physically isolates `worker` from `src/app`/`src/components`/`src/lib`, disables Next.js telemetry, and runs `CMD ["node", "--import", "tsx", "src/worker/main.ts"]` directly (`FIX-17`) with `init: true` on `web` and `worker` in `docker-compose.yml` for clean PID 1 `SIGTERM` propagation.
   - `docker-compose.yml` provisions `postgres:16-alpine` (healthchecked, internal bridge network only without exposing `5432` to the host), one-shot idempotent `migrate` (`npm run db:migrate && npm run db:seed`), `web` (healthchecked against `/api/health`), and `worker` — **zero Redis / zero BullMQ**.
3. **Automated Clean-Delivery Enforcement (`scripts/delivery-audit.sh` & `.github/workflows/ci.yml`)**:
   - `scripts/delivery-audit.sh` is `bash 3.2`-compatible (`set -euo pipefail`) and enforces all 10 audit red lines (secrets, personal filesystem paths, local proxies, backdoors/auto-post/CAPTCHA bypass, `src/core` & `src/worker` decoupling + `pglite` ban in `src/`, Redis/BullMQ ban including `package-lock.json`, gitignored binary/env leaks, `.env.example` safety, BYOK Web Storage ban across `src/*`, and English-only / restricted-vocabulary checks).
   - `.github/workflows/ci.yml` gates `main` pushes and PRs across 3 jobs, including live `postgres:16-alpine` migrations, seeding, dual-storage unit parity, and multi-connection `pg.Pool` concurrency integration tests (`TC-INT-01..02`).

---

## 4. Adversarial Audit 3 — Security & Trust Boundary Spot-Check

| Trust Boundary | Code Evidence (`repo-relative`) | Adversarial Verification Summary | Verdict |
| --- | --- | --- | :---: |
| **BYOK Zero-Persistence & Secret Non-Leakage** | `src/lib/client/byok-context.tsx:39-89`, `src/components/workspace/workspace-view.tsx:785-805`, `src/core/ai/byok-client.ts:80-100,346-411,488-524`, `src/core/shared/sanitizer.ts:40-268`, `src/core/shared/logger.ts:59-84` | Keys live exclusively in React tab `useState` (`type="password"`, `autoComplete="off"`, zero Web Storage/cookies/IndexedDB). Server rejects control-char/`>512`-char keys and keys pasted into `x-byok-model` (`400`), never writes `x-byok-*` to DB/audit/ledger metadata, buffers multi-token SSE deltas to scrub split secrets (`FIX-05`), suppresses raw upstream HTTP error bodies (`FIX-06`), and scrubs raw/trimmed/URI-encoded/JSON-escaped/masked/URI-userinfo credentials across all errors and logs. | **PASS** |
| **HITL No-Auto-Post Enforcement** | `src/components/triage/triage-view.tsx:673-741,1284-1356`, `src/app/api/signals/[id]/approve-reply/route.ts:20-35`, `src/core/crm/service.ts:112-265`, `src/core/ai/service.ts:301-306` | Explicit UI warning (`"SignalFlow never auto-posts externally"`), mandatory review checkbox, automatic checkbox reset on any draft edit (`handleDraftChange`), approval reset on re-triage (`clearLeadReplyApprovalBySignalId`), server-enforced `humanConfirmed: true` + `deliveryChannel: 'manual_copy'` + banned-placeholder rejection. Zero outbound social-posting or anti-bot code exists. | **PASS** |
| **Server-Side RBAC `403`, CSRF & Multi-Tenant Isolation** | All 22 `src/app/api/**/route.ts` files, `src/core/tenant/rbac.ts:15-207`, `src/lib/api/http.ts:165-232`, `src/lib/api/session.ts:135-432` | Every API route enforces `assertPermission` before data access/mutation (`Viewer` read-only `403`; `Analyst` `403` on `/api/workspace/settings` and PG reset). Mutating routes enforce `assertSameOrigin` (`Origin` + `ALLOWED_ORIGINS` + `Sec-Fetch-Site` fallback) before rate-limit/credit checks. Browser demo cookies use first-wins parsing, random 32-hex rotation, and isolated `cookie:` namespace (`FIX-07`). Cross-tenant IDs return `404` without existence oracles. | **PASS** |
| **SSRF, Feed & Export Hardening** | `src/core/shared/ssrf.ts:136-1129`, `src/core/connectors/http-feed.ts:278-405`, `src/core/crm/export.ts:14-147`, `next.config.ts:3-21` | Strict HTTPS port `443`, FQDN-only (blocks `localhost`, single-label internal hosts, encoded IP literals), full IPv4/IPv6/NAT64/link-local blocklist, DNS-rebinding-proof `createPinnedLookup` in `node:https` (`Accept-Encoding: identity`, `256 KiB` BYOK / `1 MiB` feed byte caps, cross-origin auth-header stripping on redirects), XXE/ReDoS-safe linear feed parser, `safeExternalHref` UI link sanitizer, formula-safe RFC-4180 CSV exports, and `nosniff` + `DENY` + `strict-origin-when-cross-origin` headers. | **PASS** |
| **Zero Leftover Debug / Placeholder Copy** | Full `src/` scan + `src/core/ai/schema.ts:14-116` | Zero `console.log`/`console.debug`, zero `TODO`/`FIXME`/`HACK`/`Lorem ipsum` leftovers in source or UI copy; runtime schema actively rejects placeholder tokens in AI triage outputs and HITL reply approvals. | **PASS** |

---

## 5. Concrete Defects (Warranting `ACCEPTANCE: REJECT`)

**None (`0` Concrete Defects).**

---

## 6. Subjective Polish & Handoff Trade-offs (`NEEDS_HUMAN_CHECK` — Non-Blocking)

The following items are intentional MVP scope boundaries or minor visual/operational trade-offs that do **not** break functionality, usability, or locked contract invariants, noted for human owner awareness:

1. **`[NEEDS_HUMAN_CHECK]` Self-Hosted PostgreSQL Authentication Boundary (`src/lib/api/session.ts:313-372`, `src/lib/api/http.ts:127-156`)**:
   - Consistent with `INITIAL_BRIEF.md` Section 5 (*"Out of Scope: OAuth/SSO login flows"*), `STORAGE_DRIVER=postgres` uses an unsigned base64url `sf_pg_ctx` `HttpOnly` preference cookie (`activeTenantId`, `activeRole`) so evaluators can test multi-tenant and RBAC switching without a login gate, while `ALLOW_DEMO_RESET=false` and `ALLOW_TEST_QUEUE_PROCESS=false` disable test-only endpoints. Before exposing a `STORAGE_DRIVER=postgres` deployment to untrusted external tenants on the public internet, an adopting team should bind `resolveApiSession` to verified server-side auth sessions/JWTs and ensure its ingress proxy overwrites `X-Forwarded-Host` / `X-Forwarded-Proto`.
2. **`[NEEDS_HUMAN_CHECK]` Mobile Split-Pane Scroll Distance on `/triage` (`artifacts/ui-shots/signalflow-mvp/mobile-triage-light.png`, `src/components/triage/triage-view.tsx:822-980`)**:
   - At `390x844`, the 12-signal inbox card (`max-h-[680px]`) stacks above `triage-detail-pane` without auto-scrolling on signal tap. A compact mobile height cap (e.g., `max-h-[340px] lg:max-h-[680px]`) or smooth scroll-to-detail on mobile selection could reduce vertical scrolling in a future polish pass.
3. **`[NEEDS_HUMAN_CHECK]` 5-Column Desktop Kanban Account-Name Ellipsis (`artifacts/ui-shots/signalflow-mvp/desktop-pipeline-light.png`, `src/components/pipeline/pipeline-view.tsx:712-719`)**:
   - Fitting all 5 CRM stages side-by-side at `1440x900` gives each column ~`215px`, causing longer `author (community)` handles to truncate on the single header line next to the `$` deal value (e.g., `Veridian Cloud (e... $24,000`). Full names remain accessible in `Table` view, mobile cards, and the `Inspect` dialog.
4. **`[NEEDS_HUMAN_CHECK]` Secondary Bare-Surface Accent Contrast (`src/app/globals.css:12,16,45`, `src/components/shell/app-shell.tsx:582`)**:
   - While all soft-tinted badges/banners pass `>5.2:1` WCAG AA via `--*-ink` (`FIX-21`), solid `--accent-primary` (`#6366F1` on `#11151E` Dark surface = `4.09:1`, used on the active mobile bottom-nav tab and inline links) and `--status-success` (`#059669` on `#FFFFFF` Light surface = `3.77:1`, used on positive ledger deltas) sit slightly below strict `4.5:1` small-text AA while passing `3:1` UI-component/graphical contrast and remaining visually clear.
5. **`[NEEDS_HUMAN_CHECK]` Fixed `16:10` Portfolio Cover Fold & Docker Worker DevDependencies (`portfolio-media/card4-*.png`, `Dockerfile:25-36`, `README.md:116-123`)**:
   - The three `2880x1800` portfolio covers cleanly frame the primary `1440x900` `@2x` above-the-fold dashboards (cropping below-the-fold sections such as the bottom of the HITL textarea on `/triage` and the ledger table on `/workspace`). Separately, the Docker `worker` target reuses `deps` `node_modules` so `node --import tsx` runs out of the box without a separate build step (trading a larger worker image for simpler single-Dockerfile maintenance), and local `npm run start` prints Next.js 15's standard `output: 'standalone'` advisory while serving cleanly (Docker `web` runs `node server.js` directly).

---

ACCEPTANCE: PASS
