# Step 3 Recheck — Independent Verification of Acceptance Test Contract

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Repository**: `signalflow-ai`
- **Branch**: `zhoushenbin/signalflow-mvp`
- **Stage**: Step 3 Recheck — Test Contract Recheck Verifier (Zero-Context, Tier: Deep)
- **Target Contract**: `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`
- **Truth Sources Audited**: `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-review-tech-cov.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-review-sec-neg.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
- **Date**: `2026-12-30`

---

## 1. Executive Summary

All **21 review findings** (`TCOV-01`..`TCOV-07` and `TSEC-01`..`TSEC-14`) were independently verified directly against the normative text of `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (not solely against its Section 6 closure log). Every finding is **CLOSED**, zero contradictions remain between `03-test-contract.md` and `02-dev-plan.md`, and `03-test-contract.md` itself produces **zero** repository hygiene violations.

---

## 2. Independent Closure Verification Table (`TCOV-01`..`TCOV-07` & `TSEC-01`..`TSEC-14`)

| Finding ID | Severity | Status | Direct Verification Evidence in `03-test-contract.md` |
| :---: | :---: | :---: | --- |
| `TCOV-01` | `BLOCKER` | **CLOSED** | `TC-API-06` (Sec. 3.3) splits into 3 isolated `x-demo-session-id` sessions (Cap, MetricForge 30x `web_community` Balance Exhaustion via `?mode=enqueue_only`, and Rate-Limit), removes the non-existent balance-reset phrasing, and asserts `Retry-After`, `X-RateLimit-Limit: 2`, and `X-RateLimit-Remaining: 0`. |
| `TCOV-02` | `BLOCKER` | **CLOSED** | `TC-API-09` (Sec. 3.3) orders cleanly: (1) untriaged `approve-reply` -> `400`, (2) triaged unpromoted invalid `approve-reply` -> `400`, (3) `promote` twice -> `201` then `200` (`alreadyPromoted: true`), (4) valid `approve-reply` -> `200` + `GET /api/leads/<leadId>` snapshot sync verification. |
| `TCOV-03` | `MAJOR` | **CLOSED** | Sec. 1 (`Pre-Approved Platform Guards`), Sec. 2 (Gates 3 & 4), `TC-UNIT-01`, `TC-INT-01`, and `TC-INT-02` whitelist strictly the two local-only host guards (PGlite Node `v26.x` WASM fallback and unset `DATABASE_URL` for `pg-concurrency.test.ts`) and mandate unconditional hard-fail when `process.env.CI === 'true'` (or Node major `< 25` for PGlite). |
| `TCOV-04` | `MAJOR` | **CLOSED** | `TC-UNIT-17` (Sec. 3.1, mapped to Row 12 `tests/unit/api-route-handlers.test.ts` in Sec. 4) asserts all 5 Postgres-mode invariants: scrubbed `503` `/api/health`, `sf_pg_ctx` validation with zero `MemoryWorld` allocation and no `next/headers` import, Postgres `POST /api/session/reset` `403`/Owner gate, Postgres `POST /api/jobs/process` `403` gate, and `Cache-Control: private, no-store` across `/api/*` JSON responses. |
| `TCOV-05` | `MAJOR` | **CLOSED** | Added `TC-UNIT-18` (exhaustive `Owner`/`Analyst`/`Viewer` RBAC matrix in Row 5 `rbac-ssrf.test.ts`), `TC-UNIT-19` (Overview KPIs, Competitor Radar, monitor CRUD, disabled `allow_http_feed` manual-run `422 HTTP_FEED_DISABLED` with `0` credit deduction, all 5 demo connectors, `http_feed` RSS/Atom/JSON parsing, and `QueueProcessor` faults/`AbortSignal` in Rows 7 & 8), and extended `TC-API-07` to cover `PATCH` and `run` pre-flight. |
| `TCOV-06` | `MAJOR` | **CLOSED** | `TC-UI-01` & `TC-UI-12` verify all 6 pages cleanly in both Light & Dark themes and assert non-zero SVG bounds for `chart-signal-volume` and `chart-source-mix` plus Overview KPI/widget anchors; `TC-UNIT-11` guarantees `>= 1` untriaged signal per core source in `tenant_cloudpulse`; `TC-AUDIT-03` locks 18 exact ASCII PNG filenames (12 Desktop + 6 Mobile); `TC-AUDIT-04` locks `2880x1800` (`2x` DPR) & `ffprobe` validation; `TC-UI-05` requires deterministic network-listener idle-poll stop and `TC-UI-06` mandates `page.request.post(...?mode=enqueue_only)`. |
| `TCOV-07` | `MINOR` | **CLOSED** | Sec. 2 Gate 6 adds `PLAYWRIGHT_CHROME_CHANNEL=chrome` fallback and `webServer` settings (`PORT=3101`, `STORAGE_DRIVER=memory`, `reuseExistingServer: false`); Sec. 4 adds explicit Step 4.8 (Row 14) and Step 4.10 (Row 25) rows; `TC-UNIT-03` adds `commitReservation` UTC rollover; `TC-EVAL-06` adds `200 text/html`, `request.signal` abort, and `409 TRIAGE_IN_PROGRESS`; `TC-UI-01`/`TC-UI-08` add external link protocol guard; `TC-UI-09` locks `lead-notes-textarea`. |
| `TSEC-01` | `BLOCKER` | **CLOSED** | `TC-UNIT-05` adds 10-way `Promise.all` idempotency race + cross-tenant & cross-scope key reuse across all 4 idempotent endpoints (mirrored in `TC-API-05`); `TC-UNIT-06` & `TC-INT-02` add 10-way rate-limit burst (`3` allowed / `7` `429`); `TC-UNIT-10` & `TC-INT-02` add `Promise.all([retryJob, retryJob])` and `Promise.all([cancelJob, claimNextJob])`; `TC-INT-02` adds 20-way `monthly_credit_cap` race. |
| `TSEC-02` | `BLOCKER` | **CLOSED** | `TC-UNIT-08` explicitly covers `QueueProcessor`/`failJob` retryable attempt 1 backoff (stays `reserved`), attempt `3 === max_attempts` `dead_letter` + refund, and permanent error immediate refund; `TC-UNIT-09` verifies post-reclaim stalled Worker A calls (`extendLease`, `completeJob`, `failJob`) throw `STALE_LEASE_CONFLICT` (`409`) on both `queued` and `dead_letter` jobs without resurrection or double refund. |
| `TSEC-03` | `BLOCKER` | **CLOSED** | `TC-UNIT-07` runs the full IPv4/IPv6 CIDR blocklist (including NAT64 `64:ff9b::a9fe:a9fe` and `64:ff9b:1::a00:1`) through injected `dns.lookup(hostname, { all: true })`, plus multi-record DNS (`[public, NAT64]`), trailing-dot single-label hosts (`localhost./`, `postgres./`), octal/hex IPv4 literals, redirect scheme/port downgrades, and 4-hop limit; `TC-API-07` covers `PATCH` and `run` pre-flight. |
| `TSEC-04` | `BLOCKER` | **CLOSED** | `TC-API-11` removes the separate-sessions loophole and mandates enqueuing both `CloudPulse` and `MetricForge` inside the exact same session / shared `StorageAdapter`; `TC-UNIT-17` covers all Postgres-mode route security gates (`/api/jobs/process`, `/api/session/reset`, `/api/health` scrubbed `503`, tampered `sf_pg_ctx`). |
| `TSEC-05` | `BLOCKER` | **CLOSED** | Sec. 5 Rule 1 & `TC-EVAL-06` ban high-level `FetchFn` bypasses (requiring `SafeTransport` + DNS resolver underneath `safeFetch`) and ban `vi.mock`/`jest.mock` on `src/core/**` or `src/lib/**` in `api-route-handlers.test.ts`; `TC-UNIT-07` mandates a real `node:https` loopback TLS server test with ephemeral cert in `os.tmpdir()` verifying `createPinnedLookup` (`{ all: false }` and `{ all: true }`); dual-storage parameterization (`Memory` + `PGlite`) is locked across `credits-guardrails`, `queue-engine`, `monitors-analytics`, and `crm-export`; CI/Node `< 25` PGlite hard-fail is locked in Sec. 1 & `TC-UNIT-01`. |
| `TSEC-06` | `MAJOR` | **CLOSED** | `TC-UNIT-03` (4a) tests first-operation UTC rollover inside `refundReservation`, `commitReservation`, and `sweepExpiredReservations` before any `2027-01` `reserve`; `TC-UNIT-04` tests `commitReservation`-after-`refundReservation`, `Promise.all([commitReservation, refundReservation])`, and verifies zero free `ai_triages` persistence after refund in `ai-triage-byok.test.ts`. |
| `TSEC-07` | `MAJOR` | **CLOSED** | `TC-EVAL-06` (e)–(h) covers `request.signal` abort refund, double-fire (`request.signal` + `ReadableStream.cancel()`) producing strictly `1` refund row, post-commit `ReadableStream.cancel()` safe no-op, and Zero-Key mid-stream abort refund + immediate re-triageability. |
| `TSEC-08` | `MAJOR` | **CLOSED** | `TC-UNIT-15`, `TC-API-08`, and `TC-EVAL-06` test non-`sk-` custom key `"  custom-gw-tok+42(a)[b]  "` across responses, headers, SSE frames, captured `stdout`/`stderr`/`console` logs, `credit_ledger.metadata`, and `crm_audit_logs.metadata`; `TC-EVAL-06` adds `302` redirect (zero `Authorization` forward + refund), `200 text/html` rejection + refund, and semantic/placeholder rejection + refund; `TC-UI-11` adds `indexedDB.databases()`. |
| `TSEC-09` | `MAJOR` | **CLOSED** | `TC-UNIT-14` & `TC-API-10` add standalone `"\tcmd"` -> `"'\tcmd"`, standalone `"\rcmd"` -> `"'\ncmd"` (enforcing prefix matching before `\r -> \n` normalization or including `\n`), `"\n=1+1"`, `"  @SUM(A1)"` across all exported lead fields, and `GET /api/leads/export?format=xml` -> `400 VALIDATION_ERROR`. |
| `TSEC-10` | `MAJOR` | **CLOSED** | `TC-API-06` extends `422 PER_RUN_CAP_EXCEEDED`, `422 MONTHLY_CAP_EXCEEDED`, and `402 INSUFFICIENT_CREDITS` checks to `POST /api/jobs/[id]/retry` and `POST /api/signals/[id]/triage/stream` plus lowering `monthlyCreditCap` below `monthly_spent`; `TC-API-02` (d) verifies both partial-update cap directions and `0`, `-1`, and `2.5` inputs. |
| `TSEC-11` | `MAJOR` | **CLOSED** | `TC-API-03` tests cross-tenant `cancel`/`retry` on both actionable (`queued`/`dead_letter`) and non-actionable (`completed`) `MetricForge` jobs (`404`, no `409` oracle), `GET /api/jobs?monitorId=<metricforge_monitor_id>` -> `[]`, export isolation, `0`-credit cross-tenant `triage/stream`, and invalid `PATCH /api/session` -> `400`; `TC-UNIT-16` tests `resetSession` against mid-flight async connector promises and active SSE streams. |
| `TSEC-12` | `MINOR` | **CLOSED** | `TC-UNIT-18` (Row 5 `rbac-ssrf.test.ts`) verifies the full RBAC matrix; `TC-API-04` adds `Origin: null`, `Origin: http://127.0.0.1:3101.evil.example`, `Origin: https://127.0.0.1:3101`, and verifies `403` denials leave `X-RateLimit-Remaining` and `availableBalance` unchanged. |
| `TSEC-13` | `MINOR` | **CLOSED** | `TC-UNIT-16` explicitly asserts `http_feed` XXE safety (`<!DOCTYPE>` / external `<!ENTITY>`), linear-time HTML stripping (`'<' + 'a'.repeat(50_000)` completing in `< 100ms`), and mixed-case/padded dangerous URI scheme rejection (`JaVaScRiPt:`, `data:`, `vbscript:`, `file:`). |
| `TSEC-14` | `MINOR` | **CLOSED** | All synthetic `sk-` examples inside `03-test-contract.md` (`sk-test-a+b(c)[d]`, `sk-test-ui-9999`, `sk-test-api-7777`, `sk-test-eval-5555`) are strictly `< 20` alphanumeric/dash/underscore characters after `sk-`, producing zero matches under `delivery-audit.sh` Check #1. |

---

## 3. Consistency Check Against `02-dev-plan.md`

Verified with **zero contradictions** across all sections:
- **Enums, Pricing & Seed Baselines**: All 8 canonical domain enums, weighted integer credit costs, and `CloudPulse` (`250`) / `MetricForge` (`120`) seed baselines match `02-dev-plan.md` Section 2.3 verbatim.
- **25-Endpoint API & Error Codes**: All HTTP status codes (`400`, `402`, `403`, `404`, `409`, `413`, `422`, `429`, `502`, `503`), RBAC rules, pre-flight order, and headers match `02-dev-plan.md` Section 2.5 verbatim.
- **UI `data-testid` Registry**: Every `data-testid` referenced in `TC-UI-01`..`TC-UI-12` matches `02-dev-plan.md` Section 2.7 verbatim.
- **Security & Testing Boundaries**: Tightening unit-test HTTP transport injection strictly to `SafeTransport` underneath `safeFetch` (disallowing a `FetchFn` bypass) and evaluating CSV formula prefixes before `\r -> \n` normalization are strict strengthenings fully compatible with `02-dev-plan.md`.
- **Milestone Traceability**: Section 4 maps every step from `Step 4.1` through `Step 4.10` to concrete verification artifacts with zero orphan `TC-*` identifiers.

---

## 4. Read-Only Repository Hygiene Check (`docs/orca-runs/2026-12-30-signalflow-mvp/*.md`)

Executed the mandated read-only `grep -En` scan across all 11 markdown files in `docs/orca-runs/2026-12-30-signalflow-mvp/` (checking personal home-directory prefixes, 20+-character `sk-` tokens, and private-key PEM headers), plus an English-only / private-vocabulary check on `03-test-contract.md`:

- **`03-test-contract.md`**: **0 matches** on all hygiene checks (0 personal paths, 0 long `sk-` tokens, 0 PEM headers, 0 CJK characters, 0 private-business/marketplace terms).
- **Other files in `docs/orca-runs/2026-12-30-signalflow-mvp/`**: **2 regex-documentation matches** found (not real secrets or keys):
  1. `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md:530` — documents the `delivery-audit.sh` Check #1 private-key regex specification using literal wildcard syntax.
  2. `docs/orca-runs/2026-12-30-signalflow-mvp/02-plan-review.md:151` — documents the same Check #1 private-key regex specification.
- **Step 4.10 Implementation Note (Non-Blocking)**: Neither match is a secret leak or a defect in `03-test-contract.md`. When implementing `scripts/delivery-audit.sh` Check #1 in Step 4.10, match real PEM headers with a strict character class (`[A-Z0-9 ]*` rather than `.*`) between the start marker and `PRIVATE KEY` so Check #1 catches every genuine PEM private key without false-matching the literal wildcard regex documentation in `02-dev-plan.md:530` and `02-plan-review.md:151`.

---

VERDICT: CLEAN
