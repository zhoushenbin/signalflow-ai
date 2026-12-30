# Step 3B — Independent Review of Acceptance Test Contract (`tech-cov`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Repository**: `signalflow-ai`
- **Branch**: `zhoushenbin/signalflow-mvp`
- **Stage**: Step 3B — Technical Coverage & Anti-Regression Reviewer (`tech-cov`, Tier: Deep)
- **Target Contract**: `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`
- **Truth Sources Audited**: `AGENTS.md`, `INITIAL_BRIEF.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
- **Date**: `2026-12-30`

---

## Summary of Audit

`03-test-contract.md` aligns cleanly with `02-dev-plan.md` on core domain enums, weighted integer credit costs, `data-testid` naming, `scripts/delivery-audit.sh` Checks `#1`–`#10`, and no-mock-theater guardrails. However, the audit identified **2 `[BLOCKER]`**, **4 `[MAJOR]`**, and **1 `[MINOR]`** concrete contract contradictions, execution infeasibilities, and verification gaps that must be resolved before Gate 1 lock.

---

## Findings

### `TCOV-01` `[BLOCKER]` — `TC-API-06` Has a Self-Contradictory Execution Sequence & References a Non-Existent Balance-Reset API
- **Exact Section / `TC-*` Reference**: Section 3.3, `TC-API-06` (`Credit Caps (422), Insufficient Balance (402) & Rate Limit (429)`) vs `02-dev-plan.md` Section 2.5 & Step 4.6 (Canonical 7-Step Mutating-Route Pre-Flight Order).
- **Drift / Gap Root Cause**:
  1. `TC-API-06` configures `rateLimitPerMinute: 2` at the start of the test, then expects the same flow to trigger `422 PER_RUN_CAP_EXCEEDED`, raise the per-run cap and exhaust `monthlyCreditCap: 4` (`422 MONTHLY_CAP_EXCEEDED`), exhaust credits (`402 INSUFFICIENT_CREDITS`), and fire 3 rapid requests (`429 RATE_LIMITED`). Per `02-dev-plan.md` Step 4.6, Step 5 (committed sliding-window rate limit) executes **before** Step 7 (credit cap/balance checks) and stays committed even on downstream `422`/`402`. Setting `rateLimitPerMinute: 2` up front causes the 3rd request to hit `429` before `MONTHLY_CAP_EXCEEDED` and `INSUFFICIENT_CREDITS` can ever be reached.
  2. `TC-API-06` instructs `"resetting balance low (or exhausting balance)"`, but none of the 25 locked API routes expose an endpoint to lower `available_balance` (introducing one would violate `AGENTS.md` anti-backdoor rules). Exhausting `MetricForge`'s `120` seeded credits via `web_community` (`4` credits/run) takes `30` runs (`31st` -> `402`), which is impossible under `rateLimitPerMinute: 2`.
  3. `TC-API-06` checks `Retry-After` and `X-RateLimit-Remaining: 0`, omitting `X-RateLimit-Limit` required by `02-dev-plan.md` Section 2.5.
- **Concrete Contract Fix**: Split `TC-API-06` into three isolated sub-cases using distinct `x-demo-session-id` headers and remove the non-existent balance-reset phrasing:
  1. **Cap Session** (`rateLimitPerMinute: 100`, `perRunCreditCap: 2`, `monthlyCreditCap: 4`): trigger `reddit` (`cost = 3`) -> `422 PER_RUN_CAP_EXCEEDED`; raise `perRunCreditCap` to `4`, run `reddit` (`3` credits -> `201`), run `github_issues` (`cost = 2`, `3 + 2 > 4`) -> `422 MONTHLY_CAP_EXCEEDED`.
  2. **Balance Exhaustion Session** (switch to `MetricForge`, `120` credits; `rateLimitPerMinute: 100`, `perRunCreditCap: 25`, `monthlyCreditCap: 500`): trigger a `web_community` (`cost = 4`) monitor `30` times with `?mode=enqueue_only` (`120` credits reserved), then trigger a `31st` run -> `402 INSUFFICIENT_CREDITS`.
  3. **Rate-Limit Session** (`rateLimitPerMinute: 2`): issue `3` rapid mutating calls within 1 minute -> `3rd` returns `429 RATE_LIMITED` with `Retry-After` (`>= 1`), `X-RateLimit-Limit: 2`, and `X-RateLimit-Remaining: 0`.

### `TCOV-02` `[BLOCKER]` — `TC-API-09` Contains an Impossible Ordering Contradiction Between `approve-reply` and `promote`
- **Exact Section / `TC-*` Reference**: Section 3.3, `TC-API-09` (`HITL Approval Gate (400) & Idempotent Promote (201 -> 200)`) vs `02-dev-plan.md` Section 2.5 (Routes #17, #18 & `400 Bad Request` list) and `T-20`.
- **Drift / Gap Root Cause**:
  1. `TC-API-09` calls `POST /api/signals/[id]/approve-reply` with valid `humanConfirmed: true` **before** calling `POST /api/signals/[id]/promote`, yet asserts both that valid approval `"sets approved_reply_snapshot on linked lead"` and that `"promote returns 201 first, then 200 with alreadyPromoted: true"`. If `promote` returns `201` afterward, no linked lead exists when `approve-reply` executes; if a linked lead already existed, the first `promote` call would return `200` (`alreadyPromoted: true`), not `201`.
  2. `TC-API-09` omits verifying `POST /api/signals/[id]/approve-reply` on an **untriaged** signal returning `400 VALIDATION_ERROR` (explicitly required by `02-dev-plan.md` Section 2.5).
- **Concrete Contract Fix**: Reorder `TC-API-09` into a valid deterministic sequence:
  1. Call `POST /api/signals/[id]/approve-reply` on an untriaged signal -> `400 VALIDATION_ERROR`.
  2. On a triaged unpromoted signal, call `approve-reply` with `humanConfirmed: false`, missing `humanConfirmed`, and placeholder `TODO reply` -> `400 VALIDATION_ERROR`.
  3. Call `POST /api/signals/[id]/promote` twice -> call 1 returns `201` (with `leadId`), call 2 returns `200` with `alreadyPromoted: true`.
  4. Call valid `POST /api/signals/[id]/approve-reply` (`humanConfirmed: true`, `deliveryChannel: 'manual_copy'`) -> `200`, then `GET /api/leads/<leadId>` verifies synced `approved_reply_snapshot`, `reply_approved_at`, and `reply_copied_at`.

### `TCOV-03` `[MAJOR]` — Section 1 Contract Lock Contradicts Section 2 Gate 4 (`DATABASE_URL` Skip) & Lacks CI Non-Skip Guards
- **Exact Section / `TC-*` Reference**: Section 1 (`Contract Lock Declaration` -> `Only Exception`) vs Section 2 Gate 4 (`npm run test:integration`) and `00-baseline.md` Section 5.
- **Drift / Gap Root Cause**:
  1. Section 1 bans `.skip` on all locked `TC-*` tests and names the local `@electric-sql/pglite` Node `v26.x` guard as the **only** exception. However, Section 2 Gate 4 requires `tests/integration/pg-concurrency.test.ts` (`TC-INT-01`, `TC-INT-02`) to auto-skip locally when `DATABASE_URL` is unset (host has no `docker` or `psql`).
  2. Neither Section 1 nor Gate 3/Gate 4 mandates a hard failure if `process.env.CI === 'true'` and either `DATABASE_URL` is missing or PGlite attempts to skip on CI Node `22`, leaving CI vulnerable to silent green skips.
- **Concrete Contract Fix**: Update Section 1 (`Pre-Approved Platform Guards`) to explicitly whitelist both local-only host guards while forbidding both in CI:
  1. Local `@electric-sql/pglite` Node `v26` WASM fallback (MUST hard-fail if `process.env.CI === 'true'`).
  2. Local `tests/integration/pg-concurrency.test.ts` skip-when-`DATABASE_URL`-unset guard (MUST hard-fail if `process.env.CI === 'true'` and `!process.env.DATABASE_URL`).

### `TCOV-04` `[MAJOR]` — Postgres-Mode Route Handler Contracts (`T-06`, `T-10`, `T-18`) Are Missing from All `TC-*` Cases
- **Exact Section / `TC-*` Reference**: Section 3.1, Section 3.3 (`TC-API-01`, `TC-API-04`, `TC-API-11`), and Section 4 Row 12 (`tests/unit/api-route-handlers.test.ts`) vs `02-dev-plan.md` Section 2.5 (Routes #1, #2, #4, #11), Step 4.6, `T-06`, `T-10`, `T-18`.
- **Drift / Gap Root Cause**: Because live Playwright E2E runs with `STORAGE_DRIVER=memory`, all `STORAGE_DRIVER=postgres` Route Handler security and session gates must be locked at the handler-test layer (`tests/unit/api-route-handlers.test.ts`). None of the following frozen `02-dev-plan.md` invariants appear in any `TC-*` case:
  1. `GET /api/health` in `postgres` mode executing `SELECT 1` and returning scrubbed `503 SERVICE_UNAVAILABLE` (`"Database connectivity check failed"`) when unreachable (`T-18`, plus `503` missing from all tests).
  2. `STORAGE_DRIVER=postgres` session resolution using validated HttpOnly `sf_pg_ctx` cookie + bounded preference map for `x-demo-session-id` with **zero** `MemoryWorld` allocation, and verifying `src/lib/api/session.ts` never imports `next/headers` (`T-10`).
  3. `POST /api/session/reset` in `postgres` mode returning `403 FORBIDDEN` when `ALLOW_DEMO_RESET !== 'true'` or when role is `Analyst`/`Viewer`, and succeeding only for `Owner` when `ALLOW_DEMO_RESET=true` (`T-18`).
  4. `POST /api/jobs/process` in `postgres` mode returning `403 FORBIDDEN` unless `ALLOW_TEST_QUEUE_PROCESS=true` (`T-06`).
  5. `Cache-Control: private, no-store` asserted across `/api/*` JSON endpoints (currently checked only on `/api/health` in `TC-API-01`).
- **Concrete Contract Fix**: Add a locked `TC-UNIT-17` mapped to `tests/unit/api-route-handlers.test.ts` (Step 4.6) asserting all five invariants above (Postgres `/api/health` `503` scrubbing, `sf_pg_ctx` + zero `MemoryWorld` allocation + no `next/headers`, Postgres `POST /api/session/reset` `403`/Owner gate, Postgres `POST /api/jobs/process` `403` gate, and `Cache-Control: private, no-store` across JSON API responses).

### `TCOV-05` `[MAJOR]` — Unverified Core Modules in `TC-UNIT-*`: RBAC Matrix (Step 4.3), Analytics/Monitors Services & Connectors/Processor (Step 4.4)
- **Exact Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-07`, `TC-UNIT-16`), Section 3.3 (`TC-API-07`), and Section 4 Rows 5, 7, 8 vs `02-dev-plan.md` Steps 4.3 & 4.4, Section 2.3, `T-09`, `T-16`.
- **Drift / Gap Root Cause**: Three mandatory Step 4.3/4.4 unit suites in Section 4 lack locked behavioral assertions in Section 3.1:
  1. `tests/unit/rbac-ssrf.test.ts` (Row 5, Step 4.3) is mapped only to `TC-UNIT-07`, which covers SSRF exclusively and has **zero** assertions for the `Owner`/`Analyst`/`Viewer` permission matrix in `src/core/tenant/rbac.ts` and `src/core/tenant/service.ts`.
  2. `tests/unit/monitors-analytics.test.ts` (Row 7, Step 4.4) is mapped only to `TC-UNIT-16`, which contains **zero** assertions for `src/core/analytics/service.ts` (Overview KPI formulas: `activeSignals`, `qualifiedLeads` in `Qualified|Contacted|Booked`, `pipelineValueUsd` excluding `Archived`, `creditsRemaining`, 14-day series, source mix, queue health, top-5 high-intent signals; Competitor Radar mention velocity, switching-intent spikes, comparison series, pain-point clusters) or monitor CRUD + weighted cost enrichment. Additionally, neither `TC-UNIT-16` nor `TC-API-07` verifies `PATCH /api/monitors/[id]` SSRF/toggle order or `POST /api/monitors/[id]/run` returning `422 HTTP_FEED_DISABLED` **before** reserving credits when `allow_http_feed` is later disabled (`T-16`).
  3. `tests/unit/connectors-processor.test.ts` (Row 8, Step 4.4) lacks locked assertions for all 5 demo connectors (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`), `http_feed` RSS/Atom/JSON parsing, `QueueProcessor` retryable vs permanent fault dead-letter refund, and per-job `AbortSignal` cancellation.
- **Concrete Contract Fix**:
  1. Add locked `TC-UNIT-18` (mapped to `tests/unit/rbac-ssrf.test.ts`, Step 4.3) verifying the complete `Owner`/`Analyst`/`Viewer` permission matrix across all domain actions.
  2. Add locked `TC-UNIT-19` (mapped to `tests/unit/monitors-analytics.test.ts` and `tests/unit/connectors-processor.test.ts`, Step 4.4) verifying Overview KPI formulas & Competitor Radar aggregations, monitor CRUD, `http_feed` manual-run `422 HTTP_FEED_DISABLED` pre-flight (zero credit deduction), all 5 demo connectors + `http_feed` RSS/Atom/JSON parsing, and `QueueProcessor` retryable/permanent fault refund + `AbortSignal` cancellation.
  3. Extend `TC-API-07` to also cover `PATCH /api/monitors/[id]` and `POST /api/monitors/[id]/run` after `Owner` disables `allowHttpFeed`.

### `TCOV-06` `[MAJOR]` — 6-Page UI, Dark-Mode, Chart Bounds, Seed Coupling (`TC-EVAL-01`) & Deterministic Visual Capture (`TC-AUDIT-03`/`04`) Gaps
- **Exact Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-11`), Section 3.2 (`TC-UI-01`, `TC-UI-05`, `TC-UI-06`, `TC-UI-12`), Section 3.4 (`TC-EVAL-01`), Section 3.5 (`TC-AUDIT-03`, `TC-AUDIT-04`) vs `02-dev-plan.md` Sections 2.3, 2.7, Steps 4.2, 4.9, 4.10.
- **Drift / Gap Root Cause**:
  1. **Dark-Mode 6-Page Coverage & Overview Charts**: `TC-UI-01` checks all 6 pages only in default Light mode, and `TC-UI-12` checks Dark mode persistence on a single page; neither verifies all 6 views render cleanly with zero console/page/hydration/Recharts errors in **Dark** mode. Likewise, Recharts non-zero SVG bounding boxes (`width > 0 && height > 0`) are asserted only on `/competitors` (`TC-UI-07`), omitting Overview's `chart-signal-volume` and `chart-source-mix` (and core Overview anchors `kpi-active-signals`, `kpi-qualified-leads`, `kpi-pipeline-value`, `queue-health-widget`, `overview-high-intent-list`).
  2. **Cross-Step Seed Guarantee for `TC-EVAL-01`**: `TC-EVAL-01` requires untriaged signals covering all 5 core sources (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`), but `TC-UNIT-11` (Step 4.2) does not lock that `seed-data.ts` leaves `>= 1` untriaged signal per source across all 5 core sources in `tenant_cloudpulse`.
  3. **Underspecified Visual QA Capture Manifest**: `TC-AUDIT-03` says `"plus key Mobile (390x844) views"` without enumerating exact mobile pages or deterministic ASCII filenames. `TC-AUDIT-04` lists `card4-cover-light.png (1440x900, 2x)` without clarifying `2880x1800` output pixel dimensions or `ffprobe` validation for `card4-demo-video.mp4` (`h264`, `yuv420p`, `1280x720`, duration `> 0`, available via installed `ffmpeg 9.0.2`).
  4. **Playwright Determinism**: `TC-UI-06` should explicitly require `page.request.post('/api/monitors/<id>/run?mode=enqueue_only')` (reusing the browser context cookie jar) so the queued row never races the `250ms` auto-drain timer; `TC-UI-05` should specify deterministic network-listener verification that `/api/jobs` polling stops once idle (zero fixed sleeps).
- **Concrete Contract Fix**:
  1. Extend `TC-UI-01` (or `TC-UI-12`) to verify all 6 pages render cleanly with zero console/page/hydration/Recharts errors in both Light and Dark themes, and assert `width > 0 && height > 0` on `chart-signal-volume` and `chart-source-mix` SVG elements alongside Overview KPI/widget `data-testid`s.
  2. Lock in `TC-UNIT-11` that `seed-data.ts` seeds `>= 1` untriaged signal for each of the 5 core sources in `tenant_cloudpulse`.
  3. Lock exact deterministic ASCII filenames in `TC-AUDIT-03` (all 6 Desktop `1440x900` Light+Dark PNGs = 12 files, plus explicit Mobile `390x844` Light+Dark PNG list) and add `2880x1800` (`1440x900` @ `2x` DPR) + `ffprobe` checks in `TC-AUDIT-04`.
  4. Specify `page.request.post(...?mode=enqueue_only)` in `TC-UI-06` and deterministic Playwright network-event idle-poll assertion in `TC-UI-05`.

### `TCOV-07` `[MINOR]` — Host Browser Fallback, Complete Step 4.1..4.10 Traceability & Precision Edge-Case Alignment
- **Exact Section / `TC-*` Reference**: Section 2 Gate 6, Section 3.1 (`TC-UNIT-03`), Section 3.2 (`TC-UI-01`, `TC-UI-08`, `TC-UI-09`), Section 3.4 (`TC-EVAL-06`), Section 4 vs `00-baseline.md`, `02-dev-plan.md` Steps 4.1–4.10, `T-04`, `T-05`, `T-15`, `T-16`.
- **Drift / Gap Root Cause**:
  1. Section 2 Gate 6 omits the `PLAYWRIGHT_CHROME_CHANNEL=chrome` fallback option documented in `00-baseline.md` & `02-dev-plan.md` Step 4.9 (useful on the host where `ms-playwright` has no pre-cached Chromium while `Google Chrome.app` is installed) and omits `webServer` startup contract (`PORT=3101`, `STORAGE_DRIVER=memory`, `reuseExistingServer: false`).
  2. Section 4's blueprint covers Steps 4.1–4.7 and 4.9 but omits explicit milestone gate rows for **Step 4.8** (`typecheck + lint + test:unit + build`, UI covered in Step 4.9) and **Step 4.10** (`scripts/delivery-audit.sh`, `scripts/capture-portfolio-media.ts`, `.github/workflows/ci.yml`, `TC-AUDIT-01`..`TC-AUDIT-06`).
  3. Four specific `T-*` edge cases from `02-dev-plan.md` are omitted from their corresponding `TC-*` assertions:
     - BYOK upstream unexpected `Content-Type` rejection (e.g., `text/html`) with atomic credit refund (`T-04`, belongs in `TC-EVAL-06`);
     - `request.signal` abort (in addition to `ReadableStream.cancel()`) and Route-Handler `409 TRIAGE_IN_PROGRESS` (`T-05`, belongs in `TC-EVAL-06` / `api-route-handlers.test.ts`);
     - Lazy UTC month rollover inside `commit` (`T-15`, belongs in `TC-UNIT-03`);
     - External signal link protocol guard (`https:`/`http:` only with `target="_blank" rel="noopener noreferrer"` on `/` and `/triage`, `T-16`) and explicit `lead-notes-textarea` anchor in `TC-UI-09`.
- **Concrete Contract Fix**: Add the `PLAYWRIGHT_CHROME_CHANNEL=chrome` fallback and `webServer` settings to Gate 6; add Step 4.8 and Step 4.10 rows to Section 4 so every milestone Step 4.1–4.10 has explicit mapped verification artifacts; add the four one-line edge-case assertions into `TC-UNIT-03`, `TC-EVAL-06`, `TC-UI-01`/`TC-UI-08`, and `TC-UI-09`.

---

VERDICT: REVISE
