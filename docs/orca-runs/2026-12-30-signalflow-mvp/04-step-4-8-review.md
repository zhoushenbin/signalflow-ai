# Step 4.8B — Independent Code Review: Pages 4–6 UI (`/triage`, `/pipeline`, `/workspace`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.8B — Single-Step UI Pages 4–6 Diff Reviewer (Zero-Context Deep Audit)
- **Reviewed Files**:
  - `src/app/triage/page.tsx`
  - `src/components/triage/triage-view.tsx`
  - `src/app/pipeline/page.tsx`
  - `src/components/pipeline/pipeline-view.tsx`
  - `src/app/workspace/page.tsx`
  - `src/components/workspace/workspace-view.tsx`
- **Cross-Checked Against**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Section 2.7 & Step 4.8), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UI-08`..`12`), Step 4.6 API routes (`src/app/api/**`), `src/lib/client/*`, `src/components/ui/*`, and compiled Tailwind v4 stylesheet output.

---

## Audit Summary by Checklist Area

1. **API Payload Fidelity & Session Gating**: **Pass with 1 minor stale-guard omission** — Every REST and SSE call (`/api/signals`, `/api/signals/[id]/triage/stream`, `/api/signals/[id]/approve-reply`, `/api/signals/[id]/promote`, `/api/leads`, `/api/leads/[id]`, `/api/leads/export`, `/api/workspace/credits`, `/api/workspace/settings`, `/api/workspace/ledger`, `/api/session/reset`) matches Step 4.6 JSON/SSE schemas, status handling, and error envelopes verbatim. All 3 views gate initial fetches on `isReady` and guard fetches with `AbortController` + `sessionVersion`, and `TriageView` properly aborts active SSE streams on signal switch, workspace/role switch, demo reset, and unmount. One minor post-await `sessionVersion` check is missing in `pipeline-view.tsx` (Finding #4).
2. **BYOK Memory-Only & HITL Safety**: **Pass** — Zero `localStorage`, `sessionStorage`, `document.cookie`, or `indexedDB` usage across all 6 files; `byok-api-key-input` sets `type="password"`, `autoComplete="off"`, `spellCheck={false}`; editing `triage-draft-textarea` unconditionally resets `triage-human-confirm-checkbox` to `false`; `triage-approve-reply-btn` requires checked checkbox and sends `{ draftReply, humanConfirmed: true, deliveryChannel: 'manual_copy' }`; all external links pass through `safeExternalHref()` (`https:`/`http:` only) with `target="_blank" rel="noopener noreferrer"`; zero auto-posting controls exist.
3. **Locked `data-testid` Contract & Next.js 15 / Tailwind v4 Hygiene**: **Needs Revision (1 Major, 2 Minor)** — All 48 locked `data-testid` anchors (`/triage`: 17/17, `/pipeline`: 12/12, `/workspace`: 19/19) match Section 2.7 verbatim, `src/app/triage/page.tsx` properly awaits Next.js 15 `searchParams` without `useSearchParams()`, and tables scroll internally via `overflow-x-auto`. However, because `cn()` performs plain string concatenation without `tailwind-merge`, Tailwind v4 utility cascade order causes a **MAJOR** horizontal flex overflow on `triage-filter-source` (Finding #1) and silently overrides `max-w-2xl` on `lead-detail-dialog` and table select dimensions (Finding #3). Additionally, `TriageView` fails to clear `competitorFilter` when navigating client-side from `/triage?competitor=<name>` back to `/triage` (Finding #2).
4. **RBAC UI Alignment**: **Pass** — `Viewer` disables all mutating controls across `/triage`, `/pipeline`, and `/workspace` while keeping CSV/JSON exports (`pipeline-export-csv-btn`, `pipeline-export-json-btn`) and `workspace-reset-demo-btn` enabled; `Analyst` retains triage/pipeline actions while `/workspace` renders `settings-owner-only-notice` and disables all guardrail inputs, `settings-allow-http-feed-switch`, and `settings-save-btn`.

Static verification: `npm run typecheck` and `npm run lint` both exit `0`.

---

## Findings

### 1. [MAJOR] `src/components/triage/triage-view.tsx:822-834` — Tailwind v4 `w-full` beats `w-[152px]` on `triage-filter-source`, causing horizontal flex overflow past the card boundary
- **Root Cause**: `SelectTrigger` (`src/components/ui/select.tsx:24`) hardcodes `w-full`, and `cn()` (`src/lib/client/formatters.ts:10`) joins class strings without Tailwind conflict resolution. In the compiled Tailwind v4 stylesheet, `.w-full` is emitted after `.w-[152px]` at identical specificity, so `triage-filter-source` computes to `width: 100%; flex-shrink: 0;` inside `<div className="flex items-center justify-between gap-2">` alongside `<CardTitle>Signals ({signals.length})</CardTitle>`. Because `shrink-0` prevents flexbox shrinking, the trigger overflows ~65–90px past the right edge of the left-pane `Card`—overlapping into the right pane gutter on desktop (`1440x900`) and getting clipped on mobile (`390x844`).
- **Concrete Fix**: Wrap `<Select>` in a sized container `<div className="w-[152px] shrink-0">` and remove `w-[152px] shrink-0` from `SelectTrigger` (or apply Tailwind v4's important modifier `w-[152px]! shrink-0` on `SelectTrigger`).

### 2. [MINOR] `src/components/triage/triage-view.tsx:257-261` — Stale `competitorFilter` (and `initialSignalId`) persists across client-side query-param navigation
- **Root Cause**: The sync effect checks `if (initialCompetitor !== undefined)` before calling `setCompetitorFilter(initialCompetitor)`. When a user or Playwright test (`TC-UI-07` -> `TC-UI-08`) navigates from `/triage?competitor=TraceGrid` to `/triage` via `nav-link-triage` (`<Link href="/triage">`), Next.js App Router keeps `TriageView` mounted while updating `initialCompetitor` to `undefined`. The `!== undefined` guard skips resetting the filter, leaving the inbox filtered to `TraceGrid` even though the URL has no `competitor` query parameter. Similarly, `initialSignalAppliedRef` is never reset when `initialSignalId` changes, so client-side navigation to a new `/triage?signalId=<id>` while `TriageView` is mounted does not switch selection.
- **Concrete Fix**: Replace lines 257–261 with `setCompetitorFilter(initialCompetitor ?? '');` (clicking an in-page competitor chip does not change `initialCompetitor`, so local chip clicks remain unaffected). Add a matching `useEffect` on `[initialSignalId]` that resets `initialSignalAppliedRef.current = false` and updates `selectedId` when `initialSignalId` is defined.

### 3. [MINOR] `src/components/pipeline/pipeline-view.tsx:897-904` & `958-961` — Tailwind v4 cascade overrides `max-w-2xl` on `lead-detail-dialog` and `w-[132px]`/`h-7`/`px-2` on table stage `SelectTrigger`
- **Root Cause**: Because `cn()` does not deduplicate conflicting utilities, `DialogContent`'s base `max-w-lg` is emitted after `max-w-2xl` in Tailwind v4 CSS and silently clamps `lead-detail-dialog` (`pipeline-view.tsx:958-961`) to `32rem` (`512px`) instead of `42rem` (`672px`). For the same reason, `SelectTrigger`'s base `w-full`, `h-8`, and `px-3` override `w-[132px]`, `h-7`, and `px-2` on the table view select (`pipeline-view.tsx:897-904`).
- **Concrete Fix**: Use `className="max-w-2xl!"` on `DialogContent` (line 960), wrap the table `<Select>` in `<div className="w-[132px]">`, and apply `h-7! px-2!` (or rely on `size="sm"` consistently) where compact overrides are intended.

### 4. [MINOR] `src/components/pipeline/pipeline-view.tsx:410-418` & `453-456` — Blank deal value silently coerces to `0`, and missing post-await `sessionVersion` check after `loadLeadDetail`
- **Root Cause**: (a) `Number('')` evaluates to `0`, which passes `Number.isInteger(0)` and `>= 0`, so clearing the Estimated Deal Value input and clicking `Save Changes` silently overwrites `estimatedValueUsd` with `0` instead of reporting a validation error. (b) In `handleSaveDetail`, `loadLeadDetail` returns `undefined` (without throwing) when aborted by a workspace switch; line 454 does not re-check `if (capturedVersion !== sessionVersionRef.current) return;` after `await loadLeadDetail(res.lead.id)` before calling `setSaveMessage(...)` and `void refreshSession()`.
- **Concrete Fix**: Reject `editValueUsd.trim() === ''` before parsing `Number(editValueUsd)` (lines 410–418), and add `if (capturedVersion !== sessionVersionRef.current) return;` immediately after `await loadLeadDetail(res.lead.id)` (line 454).

---

VERDICT: REVISE

---

## Round 2 Recheck

- **Stage**: Step 4.8B Recheck — Zero-Context Verification of Round 1 Findings
- **Inspected Files**:
  - `src/components/triage/triage-view.tsx`
  - `src/components/pipeline/pipeline-view.tsx`
  - `src/components/ui/select.tsx`, `src/components/ui/dialog.tsx`, `src/components/ui/input.tsx`, `package.json` (Tailwind CSS `^4.3.5` verification)
- **Static Verification**: `npm run typecheck` (`tsc --noEmit`) and `npm run lint` (`eslint .`) both exited `0`.

### Finding Closure Matrix

1. **[MAJOR] Finding #1 — Closed**: `src/components/triage/triage-view.tsx:825-847` wraps the source `<Select>` in `<div className="w-[152px] shrink-0">` and removes conflicting width/shrink classes from `SelectTrigger` (`data-testid="triage-filter-source"`), eliminating the Tailwind v4 `w-full` cascade overflow. Search input (`triage-filter-search`, line 857) also applies `h-8!` consistently.
2. **[MINOR] Finding #2 — Closed**: `src/components/triage/triage-view.tsx:256-267` unconditionally resets `competitorFilter` via `setCompetitorFilter(initialCompetitor ?? '')` whenever `initialCompetitor` changes (clearing stale filters when navigating from `/triage?competitor=...` back to `/triage` while leaving local chip clicks unaffected), and adds a `[initialSignalId]` effect that resets `initialSignalAppliedRef.current = false` and updates `selectedId` when `initialSignalId !== undefined`.
3. **[MINOR] Finding #3 — Closed**: `src/components/pipeline/pipeline-view.tsx:967-970` applies Tailwind v4 `max-w-2xl!` on `DialogContent` (`data-testid="lead-detail-dialog"`) to override the base `max-w-lg`. The table stage `<Select>` (`pipeline-view.tsx:896-912`) is wrapped in `<div className="w-[132px]">` with `h-7! px-2! text-[11px]` on `SelectTrigger`, matching the Kanban card stage select (`pipeline-view.tsx:727-741`), and the priority filter select (`pipeline-view.tsx:609-628`) is cleanly wrapped in `<div className="w-full sm:w-[144px] shrink-0">`.
4. **[MINOR] Finding #4 — Closed**: `src/components/pipeline/pipeline-view.tsx:411-416` trims `editValueUsd` and rejects empty strings (`trimmedValue === ''`) with a validation error before calling `Number(trimmedValue)`, preventing silent coercion to `0`. Line 462 adds `if (capturedVersion !== sessionVersionRef.current) return;` immediately after `await loadLeadDetail(res.lead.id)` prior to updating `saveMessage` and calling `refreshSession()`.

### Regression Check
- All locked `data-testid` anchors on `/triage` (17/17) and `/pipeline` (12/12), HITL confirmation resets, BYOK memory-only discipline, RBAC gating, and SSE/fetch abort guards remain intact with zero regressions.

VERDICT: CLEAN
