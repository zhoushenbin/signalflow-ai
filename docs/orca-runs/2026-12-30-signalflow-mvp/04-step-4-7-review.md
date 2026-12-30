# Step 4.7B — Independent Read-Only Code Review of Step 4.7

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.7B — Single-Step UI & Client Diff Reviewer
- **Scope Reviewed**: All 27 files created/modified in Step 4.7 (`src/app/{globals.css,layout.tsx,page.tsx,monitors/page.tsx,competitors/page.tsx}`, `src/lib/client/*`, `src/components/{ui,shell,overview,monitors,competitors}/*`, `tests/unit/byok-client-boundary.test.ts`), cross-checked against Step 4.6 Route Handlers, `src/core/{analytics,monitors,credits,tenant,storage}/*`, `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Section 2.7 & Step 4.7), and `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UI-01`..`07`, `TC-UI-12`).
- **Automated Verification Run**: `npm run typecheck`, `npm run lint`, and `npx vitest run tests/unit/byok-client-boundary.test.ts` all passed (`5/5` tests green).

---

## Audit Checklist Summary

| # | Audit Area | Status | Notes |
| :---: | --- | :---: | --- |
| 1 | **API Shape & Type Fidelity** | **Needs Fix** | All DTO shapes in `src/lib/client/api-client.ts` match Step 4.6 Route Handlers field-for-field (including `{ error: { code, message, details, requestId } }`), **but** views fire cookieless requests concurrently with `GET /api/session` on cold load and lack stale-response cancellation on tenant switches (Finding 1). |
| 2 | **BYOK Memory-Only & XSS Safety** | **Pass** | `src/lib/client/byok-context.tsx` uses strictly React `useState` with zero Web Storage/cookie/IndexedDB references; external links on `/` and `/monitors` enforce `https:`/`http:` via `safeExternalHref` with `target="_blank" rel="noopener noreferrer"`; zero `dangerouslySetInnerHTML` across all 27 files. |
| 3 | **Locked `data-testid` Contract & Responsive Safety** | **Needs Fix** | Every required `data-testid` for Shell, `/`, `/monitors`, and `/competitors` matches Section 2.7 verbatim; desktop vs. mobile `nav-link-*` / `mobile-nav-link-*` and control testids are strictly unique (no Playwright strict-locator collisions); mobile bottom nav targets use `min-h-[48px]` (`>= 44px`). **However**, compiled Tailwind v4 cascade conflicts without `tailwind-merge` prevent mobile header badges from hiding at `390px` and strip top padding from KPI/empty-state cards (Finding 2), and `overflow-x-hidden` breaks `position: sticky` on the top header (Finding 3). |
| 4 | **Recharts SSR & Smart Polling** | **Pass (with polling race under Finding 1)** | `ClientChartContainer` defers Recharts mounting until post-hydration with explicit positive height (`240px`/`280px`), preventing SSR `width(-1)` warnings; `/monitors` polling runs strictly while `queued`/`running` jobs exist, stops cleanly when idle, clears intervals on unmount, and disables `job-retry-btn-<id>` whenever `retriedByJobId` is non-null. |

---

## Findings

### 1. `[MAJOR]` Cold-Start Session Cookie Minting Race & Cross-Tenant Stale Fetch / Polling Overwrite
- **Locations**:
  - `src/components/overview/overview-view.tsx:86-110`
  - `src/components/monitors/monitors-view.tsx:128-171`
  - `src/components/competitors/competitors-view.tsx:54-76`
  - `src/lib/client/session-context.tsx:33-76`
- **Root Cause**:
  1. **Parallel Cookieless Minting**: On a fresh browser context with an empty cookie jar (every Playwright E2E test in `TC-UI-01`..`TC-UI-12`), `SessionProvider` calls `GET /api/session` while `OverviewView`, `MonitorsView`, and `CompetitorsView` simultaneously fire `GET /api/overview`, `GET /api/monitors` + `GET /api/jobs?limit=100`, or `GET /api/competitors` on initial mount without waiting for `session` to resolve. Each concurrent cookieless request enters `resolveApiSession` (`src/lib/api/session.ts:386-403`), allocates a distinct `MemoryWorld` session, and emits a competing `Set-Cookie: sf_demo_session=<hex>` header. This leaks 1–2 orphaned sessions into the 200-entry LRU store per cold load, and if `GET /api/session` completes first and a tenant switch, role switch, or `page.request.post('/api/monitors/<id>/run?mode=enqueue_only')` runs before a sibling initial GET returns, the late `Set-Cookie` silently overwrites `sf_demo_session` with a fresh unmodified `CloudPulse`/`Owner` world.
  2. **Stale Response Overwrite Across Tenant Switches**: None of the three views guard async responses with a monotonic sequence counter or `AbortController` tied to `sessionVersion`. In `src/components/monitors/monitors-view.tsx:148-165`, an in-flight `pollJobsOnly` request started under Tenant A can resolve after `switchTenant` to Tenant B and call `setJobs(jobsRes.jobs)` with Tenant A's job rows.
- **Concrete Fix**:
  - Gate each view's data-fetch `useEffect` on `if (!session) return;` (reading `session` from `useSession()`) so `GET /api/session` establishes a single session cookie before page endpoints are called.
  - Track a monotonic `requestSeqRef` (or `sessionVersionRef` + `AbortController`) in `OverviewView`, `MonitorsView` (covering both `fetchAll` and `pollJobsOnly`), and `CompetitorsView`, discarding any response whose captured version/sequence no longer matches the current active session.

### 2. `[MAJOR]` Compiled Tailwind v4 Utility Collisions Break Mobile Header Badge Hiding (`390x844`) & KPI Card Top Padding
- **Locations**:
  - `src/components/shell/app-shell.tsx:443-452` (interacting with `src/components/ui/badge.tsx:33`)
  - `src/components/overview/overview-view.tsx:190, 216, 242, 268` (interacting with `src/components/ui/card.tsx:59`)
  - `src/components/monitors/monitors-view.tsx:523, 696` (interacting with `src/components/ui/card.tsx:59` and `src/components/ui/tabs.tsx:15`)
  - `src/components/competitors/competitors-view.tsx:135` (interacting with `src/components/ui/card.tsx:59`)
- **Root Cause**:
  `cn()` (`src/lib/client/formatters.ts:10`) performs raw string concatenation without conflict resolution (`tailwind-merge`). When callers pass conflicting utilities to override defaults baked into UI primitives, both classes appear in the DOM and Tailwind v4's compiled stylesheet order determines the winner rather than class-string order. Verified directly against the built stylesheet (`.next/static/css/53afcd463b9c50b2.css`):
  1. `.inline-flex` (offset `13090`) overrides `.hidden` (offset `13046`). Because `Badge` always emits `inline-flex`, `<Badge className="hidden sm:inline-flex">` in `src/components/shell/app-shell.tsx:444-451` **never hides below `sm`**, leaving both the workspace badge and role badge visible inside the `390px` mobile header alongside the menu button, title, credit pill, and theme toggle.
  2. `.pt-0` (offset `25183`) overrides `.p-5` (`24194`), `.py-10` (`25089`), and `.py-12` (`25136`). Because `CardContent` always emits `p-5 pt-0`, all 4 KPI cards on `/` (`overview-view.tsx:190, 216, 242, 268`) and the empty-state cards on `/monitors` and `/competitors` compute `padding-top: 0px`, pushing content flush against the top card border.
  3. `.flex-wrap` (offset `16027`) overrides `.flex-nowrap` (`15997`), so `<TabsList className="... flex-nowrap sm:flex-wrap">` (`monitors-view.tsx:696`) still wraps on mobile instead of scrolling horizontally.
  4. Same pattern affects minor sizing/color overrides where base classes win: `SelectTrigger className="h-8 text-xs"` (`app-shell.tsx:305`, `.h-9` beats `.h-8`), `Badge variant="outline" className="... text-primary"` (`app-shell.tsx:444`, `.text-secondary` beats `.text-primary`), and compact `Button size="sm" className="h-7 px-2.5"` (`overview-view.tsx:624`, `monitors-view.tsx:816, 830`, `app-shell.tsx:457`, where `.h-8` beats `.h-7` and `.px-3` beats `.px-2.5`).
- **Concrete Fix**:
  - In `src/components/shell/app-shell.tsx:443-452`, wrap the two desktop-only header `<Badge>` components in `<div className="hidden sm:flex items-center gap-2">` and remove `hidden sm:inline-flex` from `<Badge>`.
  - In `src/components/overview/overview-view.tsx:190, 216, 242, 268` and empty-state cards (`monitors-view.tsx:523`, `competitors-view.tsx:135`), either pass explicit `pt-5` / `pt-12` / `pt-10` OR remove `pt-0` from `CardContent` (`src/components/ui/card.tsx:59`) and use `CardContent` with `pt-0` only when preceded by `CardHeader` (or via a `pt-0` modifier on header-bearing cards / `hasHeader` pattern).
  - In `src/components/ui/tabs.tsx:15`, remove the unconditional `flex-wrap` default so callers can control `flex-nowrap sm:flex-wrap` cleanly.
  - Avoid passing conflicting utility pairs to `Button`/`SelectTrigger`/`Badge` without `tailwind-merge` (e.g., add an explicit `xs` size variant to `Button` instead of overriding `size="sm"` with `h-7 px-2.5`).

### 3. `[MINOR]` `overflow-x-hidden` on Shell Ancestors Disables `position: sticky` on the Top Header
- **Locations**:
  - `src/app/globals.css:93`
  - `src/app/layout.tsx:46`
  - `src/components/shell/app-shell.tsx:177, 391`
- **Root Cause**:
  Setting `overflow-x: hidden` with `overflow-y: visible` forces `overflow-y` to compute to `auto` per the CSS Overflow specification, turning `html`/`body` and the outer `AppShell` wrapper into scroll containers and preventing `<header className="sticky top-0 z-20 ...">` from sticking to the viewport on scroll.
- **Concrete Fix**:
  Replace `overflow-x: hidden` / `overflow-x-hidden` on `html`, `body`, and the outer `AppShell` container (`src/components/shell/app-shell.tsx:177`) with `overflow-x: clip` / `overflow-x-clip`, preserving zero horizontal overflow (`scrollWidth <= innerWidth`) while keeping `position: sticky` functional.

### 4. `[MINOR]` Overview Queue-Health Links Pass `?status=<key>` That `/monitors` Ignores
- **Locations**:
  - `src/components/overview/overview-view.tsx:504`
  - `src/app/monitors/page.tsx:1-5`
  - `src/components/monitors/monitors-view.tsx:111`
- **Root Cause**:
  Each status tile in `queue-health-widget` navigates to `/monitors?status=${item.key}`, but `MonitorsPage` does not await `searchParams` and `MonitorsView` unconditionally initializes `statusFilter` to `'all'`, so clicking e.g. `Dead Letter` on Overview lands on `/monitors` with the `All` tab selected instead of `Dead Letter`.
- **Concrete Fix**:
  Convert `src/app/monitors/page.tsx` into an async Server Component that awaits `searchParams: Promise<{ status?: string }>`, validates `status` against `JOB_STATUSES`, and passes `initialStatus` to `<MonitorsView initialStatus={...} />` (never using bare `useSearchParams()`).

---

VERDICT: REVISE


---

## Round 2 Recheck

- **Stage**: Step 4.7B — Independent Zero-Context UI Diff Recheck
- **Files Inspected**: `src/lib/client/session-context.tsx`, `src/lib/client/api-client.ts`, `src/lib/client/formatters.ts`, `src/components/overview/overview-view.tsx`, `src/components/monitors/monitors-view.tsx`, `src/components/competitors/competitors-view.tsx`, `src/components/shell/app-shell.tsx`, `src/components/ui/{card,button,badge,select,tabs}.tsx`, `src/app/{layout.tsx,globals.css,monitors/page.tsx}`, plus compiled stylesheet `.next/static/css/ee4eecb04bf28f31.css`.
- **Automated Verification**: `npm run typecheck`, `npm run lint`, and `npx vitest run tests/unit/byok-client-boundary.test.ts` (`5/5` passed) all succeeded cleanly; zero personal absolute paths present.

### Finding Closure Matrix

| # | Severity | Status | Verification Evidence |
| :---: | :---: | :---: | --- |
| 1 | `MAJOR` | **Closed** | `SessionProvider` (`src/lib/client/session-context.tsx`) now exposes `isReady = session !== null` and guards initial load while keeping `sessionVersion` monotonic across tenant/role switches and demo resets. `OverviewView`, `MonitorsView`, and `CompetitorsView` all gate their initial data-fetch `useEffect` (and `/monitors` polling interval) on `if (!isReady) return`, eliminating cold-start parallel cookieless session minting. Each view pairs `AbortController` cleanup with monotonic sequence counters (`requestSeqRef` / `fetchSeqRef` / `pollSeqRef`) and `sessionVersionRef` checks across fetches, polling, and monitor/job mutations, preventing stale cross-tenant state overwrites. |
| 2 | `MAJOR` | **Closed** | Verified against both TSX sources and the compiled Tailwind v4 stylesheet (`.next/static/css/ee4eecb04bf28f31.css`): (a) desktop-only header badges in `src/components/shell/app-shell.tsx` are wrapped in `<div className="hidden sm:flex items-center gap-2">` with `<Badge variant="neutral">`, eliminating `.inline-flex` vs `.hidden` and `.text-secondary` vs `.text-primary` collisions; (b) `CardHeader` emits `data-slot="card-header"` and `CardContent` (`src/components/ui/card.tsx`) applies `[[data-slot=card-header]+&]:pt-0` (verified compiled selector `[data-slot=card-header]+.\[\[data-slot\=card-header\]\+\&\]\:pt-0{padding-top:0}`) plus `flush` mode for tables and empty states, restoring full `p-5` top padding on standalone KPI cards and `py-10`/`py-12` on empty-state cards; (c) `TabsList` (`src/components/ui/tabs.tsx`) no longer emits unconditional `flex-wrap`, allowing `flex-nowrap sm:flex-wrap` in `src/components/monitors/monitors-view.tsx` to work without collision; (d) `Button` (`size="xs"`), `SelectTrigger` (`size="sm"`), and `Badge` (`size="sm"`, `variant="neutral"`) replace conflicting class overrides cleanly across all callers. |
| 3 | `MINOR` | **Closed** | Replaced `overflow-x: hidden` / `overflow-x-hidden` with `overflow-x: clip` / `overflow-x-clip` across `src/app/globals.css`, `src/app/layout.tsx`, and `src/components/shell/app-shell.tsx` (outer shell wrapper and `<main>`); verified zero remaining `overflow-x-hidden` occurrences in `src/`. Top `<header className="sticky top-0 z-20 ...">` now retains sticky behavior without horizontal overflow. |
| 4 | `MINOR` | **Closed** | `src/app/monitors/page.tsx` is now an async Server Component that awaits `searchParams`, allowlist-validates `status` against `JOB_STATUSES` (defaulting safely to `'all'`), and passes `initialStatus` into `<MonitorsView initialStatus={initialStatus} />`, which initializes and syncs `statusFilter` accordingly without using bare `useSearchParams()`. |

### Regression Check

- All locked `data-testid` attributes across Shell, `/`, `/monitors`, and `/competitors` remain intact and unique.
- No new regressions introduced in RBAC gating, BYOK memory-only boundary, external link sanitization, Recharts SSR mounting, or smart job polling.

VERDICT: CLEAN
