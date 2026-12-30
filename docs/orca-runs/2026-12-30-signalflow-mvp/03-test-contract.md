# Step 3C — Frozen Acceptance Test & Regression Contract (Revised)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Repository**: `signalflow-ai` (greenfield)
- **Branch**: `zhoushenbin/signalflow-mvp` (base `main@50ca51f`)
- **Stage**: Step 3C — Acceptance Test Contract Reviser (Incorporating `TCOV-01`..`TCOV-07` & `TSEC-01`..`TSEC-14`)
- **Date**: `2026-12-30`
- **Truth Sources**: `AGENTS.md`, `INITIAL_BRIEF.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-review-tech-cov.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-review-sec-neg.md`

---

## 1. Contract Lock Declaration

> **LOCKED AT GATE 1.** Once this acceptance test contract is approved at Gate 1, every mandatory `TC-*` identifier, Given-When-Then assertion, invariant threshold, `data-testid` anchor, and verification command in this document is **immutable** for all downstream implementation, review, and bug-fix steps (`Step 4.1` through `Step 5`).
>
> Downstream agents are **strictly forbidden** from:
> 1. Deleting, renaming, commenting out, or marking `.skip` / `.todo` / `.only` on any locked `TC-*` test to force a green build;
> 2. Weakening status-code assertions (for example, changing `403` to `>= 400`, or accepting `409` where cross-tenant `404` is required);
> 3. Replacing real migrations, real HTTP calls, or real concurrency races with mocks or hard-coded responses to bypass failing invariants;
> 4. Widening `scripts/delivery-audit.sh` or ESLint exclusions to suppress genuine violations;
> 5. Introducing production backdoors, SSRF bypass flags, or debug hooks to satisfy test cases.
>
> **Pre-Approved Platform Guards (Local Host Only — Strictly Non-Skippable in CI)**:
> **Only** two local-host runtime guards are permitted in the entire test suite; both MUST **hard-fail unconditionally** in CI:
> 1. **Local `@electric-sql/pglite` Node `v26.x` WASM Fallback**: Local PGlite execution tests may emit an explicit Node `v26.x` skip guard **only if** the runtime smoke test proves PGlite WASM cannot initialize on host Node `>= 25`. If PGlite initialization fails when `process.env.CI === 'true'` **OR** Node major `< 25`, the test **MUST hard-fail** (never silently skip).
> 2. **Local `tests/integration/pg-concurrency.test.ts` `DATABASE_URL` Guard**: Local runs may auto-skip `tests/integration/pg-concurrency.test.ts` when `process.env.DATABASE_URL` is unset (no local `docker`/`psql`). When `process.env.CI === 'true'` and `!process.env.DATABASE_URL`, the test **MUST hard-fail** (never silently skip).
>
> Any other contract amendment requires an explicit Coordinator/Owner revision recorded before modifying test assertions.

---

## 2. Verification Pyramid & Exact Commands

Every delivery milestone executes its scoped subset of gates; final sign-off requires **all 7 verification gates** to pass cleanly (plus showcase media capture on `Step 4.10`). Standard local port is **`3101`**.

| Gate | Command | Scope & Pass Criteria | Local Host (`darwin arm64`, Node `v26.12.1`) | CI (`.github/workflows/ci.yml`, Node `22`) |
| :---: | --- | --- | --- | --- |
| **1** | `npm run typecheck` | `tsc --noEmit` in strict mode across `src/` and `tests/`; includes compile-time `AppDatabase` assignability check (`pg` + `pglite` drivers). Zero errors. | Mandatory | `quality-and-audit` |
| **2** | `npm run lint` | `eslint .` via `@eslint/eslintrc` `FlatCompat`; enforces `no-restricted-imports` banning `next`, `react`, `@/{app,components,lib}`, and relative `../` escapes in `src/core/` & `src/worker/`, plus banning `@electric-sql/pglite` / `drizzle-orm/pglite` anywhere under `src/`. Zero errors. | Mandatory | `quality-and-audit` |
| **3** | `npm run test:unit` | `vitest run tests/unit`; runs unit, concurrency, Route Handler (Memory + Postgres-mode gates), BYOK boundary, and parameterized dual-storage parity tests (`MemoryStorageAdapter` + `PostgresStorageAdapter` via `@electric-sql/pglite` executing real generated `drizzle/*.sql` migrations). All locked `TC-UNIT-*` pass. | Mandatory (`pglite` guard only on Node `>= 25` if smoke test fails) | **Mandatory** (hard-fail if PGlite fails on `CI=true` or Node `< 25`) |
| **4** | `npm run test:integration` | `vitest run tests/integration`; real multi-connection `pg.Pool` tests against `postgres:16-alpine` verifying `FOR UPDATE SKIP LOCKED` non-blocking claim skipping, concurrent credit balance/monthly-cap serialization, idempotency, rate-limit bursts, retry/cancel races, and stale-lease recovery. | Auto-skipped only when `DATABASE_URL` is unset (no local `docker`/`psql`) | **Mandatory** (`postgres:16-alpine`, hard-fail if `CI=true` and `!DATABASE_URL`) |
| **5** | `npm run build` | `next build` producing `output: 'standalone'` bundle on port `3101`, `poweredByHeader: false`, security headers, async Next.js 15 `searchParams` on `/triage`, zero build/type errors. | Mandatory | `build-and-playwright` |
| **6** | `npm run test:e2e` | `playwright test`; 3-layer suite against built `http://127.0.0.1:3101` (`webServer`: `PORT=3101`, `STORAGE_DRIVER=memory`, `url: 'http://127.0.0.1:3101/api/health'`, `reuseExistingServer: false`). Layer 1 UI E2E (POM, `1440x900` + `390x844`, Light & Dark), Layer 2 API Contract & Security, Layer 3 AI Output Evals. | Mandatory (`npx playwright install chromium` or `PLAYWRIGHT_CHROME_CHANNEL=chrome` fallback) | `build-and-playwright` (`npx playwright install --with-deps chromium`) |
| **7** | `bash scripts/delivery-audit.sh` | POSIX/macOS `bash 3.2` + BSD `grep -E` + Linux CI portable audit across all tracked and non-gitignored untracked files (`git ls-files --cached --others --exclude-standard`). Exit code `0`, zero violations across Checks `#1`–`#10`. | Mandatory | `quality-and-audit` |

Additional showcase verification command at `Step 4.10`:
- `npm run media:capture` (`tsx scripts/capture-portfolio-media.ts`) — captures QA screenshots under gitignored `artifacts/ui-shots/signalflow-mvp/` and portfolio assets under gitignored `portfolio-media/`.

---

## 3. Complete Behavioral Acceptance Test Catalog (`TC-*`)

All assertions use synthetic English B2B fixtures only (`CloudPulse DevTools` as `tenant_cloudpulse`, balance `250`, per-run cap `25`, monthly cap `500`, rate limit `20/min`; `MetricForge Analytics` as `tenant_metricforge`, balance `120`, per-run cap `15`, monthly cap `300`, rate limit `15/min`). Both workspaces default to `allow_http_feed = false`.

### 3.1 Suite A — Core Domain, Credit Guardrails, Security & Concurrency (`TC-UNIT-01` .. `TC-UNIT-19`)

#### `TC-UNIT-01` — Weighted Credit Pricing Table, Canonical Enums, Error Status Mapping & PGlite Smoke Gate
- **Target**: `tests/unit/shared-primitives.test.ts` (Step 4.1)
- **Given** `src/core/shared/pricing.ts`, `src/core/shared/domain-types.ts`, and `src/core/shared/errors.ts` are imported directly outside Next.js.
- **When** the credit cost lookup helper, enum tuples, every `DomainError` subclass, and the PGlite runtime smoke test are inspected.
- **Then**:
  - Integer source costs equal exact values: `reddit: 3`, `github_issues: 2`, `hacker_news: 2`, `product_hunt: 3`, `web_community: 4`, `http_feed: 3`.
  - Integer AI action costs equal exact values: `ai_triage: 2`, `ai_draft_reply: 1`.
  - All 8 enums match Section 2.3 of `02-dev-plan.md` (wire values lowercase for `BuyingStage` and `Priority`; Title Case for `Role` and `LeadStage`).
  - `DomainError` subclasses map 1:1 to exact HTTP status codes (`400`, `402`, `403`, `404`, `409`, `413`, `422`, `429`, `502`).
  - `FakeClock` advances deterministically and prefixable IDs match expected prefixes (`res_*`, `led_*`, `mon_*`, `job_*`, `sig_*`, `tri_*`, `lead_*`, `aud_*`, `treq_*`).
  - PGlite WASM runtime smoke test executes: if initialization fails when `process.env.CI === 'true'` **OR** Node major `< 25`, the test **hard-fails**; only on local host Node major `>= 25` may it record the explicit pre-approved Node `v26` skip signal.

#### `TC-UNIT-02` — 20x Parallel Credit Reservation Contention & Ledger Reconciliation
- **Target**: `tests/unit/credits-guardrails.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** `tenant_cloudpulse` has `available_balance = 20`, `reserved_balance = 0`, `per_run_credit_cap = 25`, `monthly_credit_cap = 500`, and `monthly_spent = 0`.
- **When** `20` concurrent `Promise.all` reservation requests each attempt to reserve `3` credits (total demand `60` > `20`).
- **Then**:
  - Exactly `6` reservations succeed (`18` credits reserved).
  - Exactly `14` reservations reject with `INSUFFICIENT_CREDITS` (`402`).
  - Final account state satisfies `available_balance === 2`, `reserved_balance === 18`, `monthly_spent === 18` (strictly zero negative balance drift).
  - Ledger reconciliation holds exactly: `SUM(credit_ledger.delta_available) === available_balance` and `SUM(credit_ledger.delta_reserved) === reserved_balance`.
  - Repeating the race with `available_balance = 250` and `monthly_credit_cap = 15` allows exactly `5` reservations (`15` credits) and rejects `15` with `MONTHLY_CAP_EXCEEDED` (`422`).

#### `TC-UNIT-03` — Per-Run Cap, Monthly Cap, First-Op UTC Rollover (`refund`/`commit`/`reserve`) & Cross-Month Refund Boundary
- **Target**: `tests/unit/credits-guardrails.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** a tenant configured with `per_run_credit_cap = 10`, `monthly_credit_cap = 20`, `available_balance = 100`, `FakeClock` set to `2026-12-31T23:55:00.000Z`, and active reservations created in `2026-12`.
- **When**:
  1. Reserving `11` credits (exceeds per-run cap).
  2. Reserving `10` credits when `monthly_spent = 12` (within per-run cap, exceeds monthly cap).
  3. Reserving `8` credits when `available_balance = 4` (within caps, exceeds balance).
  4. **(4a — Rollover before any new `reserve`)**: Advance `FakeClock` to `2027-01-01T00:01:00.000Z` and invoke `refundReservation` on a `2026-12` reservation **before any `2027-01` `reserve` runs**; in a parallel clean sub-case, invoke `commitReservation` (and `sweepExpiredReservations` variant) first in `2027-01` before any `2027-01` `reserve`.
  5. **(4b — Same-month & cross-month refund after rollover)**: Reserve `5` credits in `2027-01`, then refund a separate `2026-12` reservation for `8` credits, and finally refund the `2027-01` reservation for `5` credits.
- **Then**:
  - Check (1) throws `PER_RUN_CAP_EXCEEDED` (`422`).
  - Check (2) throws `MONTHLY_CAP_EXCEEDED` (`422`).
  - Check (3) throws `INSUFFICIENT_CREDITS` (`402`).
  - In (4a), `account.monthly_period` transitions lazily to `'2027-01'`, `account.monthly_spent === 0` (never negative or carrying `2026-12` spend), and `available_balance` is restored cleanly for `refundReservation` / `sweepExpiredReservations`.
  - In (4b), after reserving `5` credits in `2027-01`, `monthly_spent === 5`; refunding the prior-month `2026-12` reservation leaves `monthly_spent === 5` (NOT `0` or `-3`) because `reservation.monthly_period !== account.monthly_period`; refunding the same-month `2027-01` reservation decrements `monthly_spent` via `GREATEST(0, monthly_spent - amount)` to `0` and restores `available_balance` verbatim.
  - Lazy `effectiveMonthlySpent` on read returns `0` immediately after rollover even before any mutating write occurs.

#### `TC-UNIT-04` — Double-Settlement / Commit-After-Refund Guard, Expiry Sweep & Concurrent Triage Lock
- **Target**: `tests/unit/credits-guardrails.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**) & `tests/unit/ai-triage-byok.test.ts`
- **Given** an `ai_triage` reservation created at `t = 0` for `2` credits with `target_signal_id = sig_1` and `expires_at = t + 60_000ms`.
- **When**:
  1. A second concurrent `ai_triage` reservation targets `sig_1` at `t = 5_000ms`.
  2. `commitReservation` is called twice concurrently (`Promise.all`), `refundReservation` is called twice, `refundReservation` is called after `commitReservation`, **`commitReservation` is called after `refundReservation`**, and **`Promise.all([commitReservation, refundReservation])`** races on a fresh reservation.
  3. A fresh `ai_triage` reservation sits unsettled past `t = 61_000ms` and `sweepExpiredReservations` runs.
- **Then**:
  - Step (1) throws `TRIAGE_IN_PROGRESS` (`409`) via active partial-unique constraint parity.
  - Step (2) applies **exactly one** state transition via `WHERE id = $resId AND status = 'reserved'`; every losing or repeat call is a safe no-op returning existing state with zero duplicate `credit_ledger` rows, zero negative `reserved_balance`, and zero balance drift.
  - In `ai-triage-byok.test.ts`, if the reservation was already refunded (e.g., by `sweepExpiredReservations` or mid-stream abort), NO free `ai_triages` row is persisted.
  - Step (3) atomically transitions the expired reservation to `refunded`, appends a single `refund` ledger entry, restores `available_balance` and same-month `monthly_spent`, and unblocks new triage on the same signal.

#### `TC-UNIT-05` — Signal Deduplication, Single-Tx API Idempotency Lifecycle & 10-Way Race / Isolation
- **Target**: `tests/unit/credits-guardrails.test.ts` (**parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**) & `tests/unit/connectors-processor.test.ts` (Steps 4.3, 4.4)
- **Given** two tenants (`tenant_cloudpulse` and `tenant_metricforge`) with configured monitors and clean ledgers.
- **When**:
  1. A connector run ingests `4` signals and a repeat run returns the same `4` `(tenant_id, source, external_id)` tuples plus `1` new signal.
  2. `executeIdempotent` runs sequentially twice with identical `(tenantId, scope, key)` and SHA-256 `request_hash`, then runs a **10-way `Promise.all` race** with a fresh identical `(tenantId, scope, key, requestHash)`.
  3. Identical key strings are reused across **different tenants** (`tenant_cloudpulse` vs `tenant_metricforge`) and across **different scopes** (`POST /api/monitors`, `POST /api/monitors/[id]/run` on two distinct `monitorId`s, `POST /api/jobs/[id]/retry`, `POST /api/leads`).
  4. A call reuses `(tenantId, scope, key)` with a different payload hash, hits an expired key (`expires_at <= now`), or throws a domain error inside the transaction callback.
- **Then**:
  - Run 1 reports `{ fetched: 4, inserted: 4, deduplicated: 0 }`; Run 2 reports `{ fetched: 5, inserted: 1, deduplicated: 4 }`.
  - Sequential repeat replays stored `response_body` with `replayed: true` (`X-Idempotency-Replayed: true`) and `0` extra credit deduction.
  - The 10-way `Promise.all` race performs strictly **`1`** credit deduction and **`1`** resource creation; the remaining `9` calls return either `200` replay or `409 IDEMPOTENCY_IN_PROGRESS` (zero `500` errors or unhandled `23505`).
  - Cross-tenant and cross-scope key reuse each execute independently (`201`) with zero cache bleed and zero `409` conflict.
  - Hash mismatch throws `IDEMPOTENCY_KEY_CONFLICT` (`409`); uncommitted row with `response_status === null` throws `IDEMPOTENCY_IN_PROGRESS` (`409`).
  - Expired row is pruned and replaced atomically; failed transaction rolls back the claimed key row so subsequent retries are **not** poisoned.

#### `TC-UNIT-06` — Committed Sliding-Window Rate Limiter & 10-Way Concurrent Burst
- **Target**: `tests/unit/credits-guardrails.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** a tenant with `rate_limit_per_minute = 3` and `FakeClock` at `t = 0`.
- **When**:
  1. `3` sequential requests consume slots (including cases where downstream credit/SSRF checks throw `402` or `422`), a `4th` arrives at `t = 10_000ms`, and a `5th` arrives at `t = 61_000ms`.
  2. In a fresh window (`t = 120_000ms`), a **`10`-way `Promise.all` concurrent burst** hits the rate limiter simultaneously.
- **Then**:
  - Sequential requests `1..3` succeed (remaining: `2`, `1`, `0`); earlier hits stay committed even on downstream `402`/`422`; request `4` throws `RATE_LIMITED` (`429`) with integer `Retry-After` (`>= 1`, `<= 60`), `limit = 3`, `remaining = 0`; request `5` at `t = 61_000ms` succeeds.
  - Concurrent `10`-way burst allows strictly **`3`** requests and rejects strictly **`7`** requests with `RATE_LIMITED` (`429`).

#### `TC-UNIT-07` — SSRF URL Validator (DNS CIDR Matrix, NAT64, Multi-Record), Redirects & Real `node:https` Loopback Pinning
- **Target**: `tests/unit/rbac-ssrf.test.ts` (Step 4.3)
- **Given** `validateExternalUrl` and `safeFetch` in `src/core/shared/ssrf.ts` with dependency-injected DNS resolver and `SafeTransport` hook (for CIDR/redirect/byte-cap checks), PLUS a real ephemeral `node:https` loopback TLS test.
- **When** validating and fetching adversarial URLs, DNS responses, redirects, and payloads.
- **Then**:
  - **URL-parse rejections (`422 SSRF_BLOCKED`)**:
    - Non-HTTPS / forbidden schemes: `http://example.com`, `file:///etc/passwd`, `ftp://example.com`, `javascript:alert(1)`
    - Non-443 ports: `https://example.com:5432/feed`, `https://example.com:8080/`
    - Embedded credentials: `https://user:pass@example.com/feed`
    - Single-label / internal hostnames **including trailing-dot forms**: `https://localhost/`, `https://localhost./`, `https://postgres/`, `https://postgres./`, `https://web/`, `https://worker/`
    - Raw IPv4 / decimal / octal / hex literals: `https://127.0.0.1/`, `https://2130706433/`, `https://0177.0.0.1/`, `https://0x7f000001/`, `https://10.0.0.1/`, `https://169.254.169.254/latest/meta-data/`
    - Raw IPv6 literals: `https://[::1]/`, `https://[::ffff:127.0.0.1]/`, `https://[::ffff:169.254.169.254]/`
    - Query string or fragment when `disallowQueryOrHash: true` (`https://api.example.com/v1?redirect=evil`, `https://api.example.com/v1#frag`)
  - **CIDR Blocklist Executed Through Injected `dns.lookup(hostname, { all: true })` (`422 SSRF_BLOCKED`)** on valid multi-label HTTPS URL `https://feed.external.example/rss.xml`:
    - IPv4: `0.0.0.0`, `10.1.2.3`, `100.100.100.200` (`100.64.0.0/10`), `127.0.0.2`, `169.254.169.254`, `172.16.0.1`, `192.0.0.1`, `192.0.2.1`, `192.168.1.1`, `198.18.0.1`, `198.51.100.1`, `203.0.113.1`, `224.0.0.1`, `240.0.0.1`
    - IPv6: `::`, `::1`, `::ffff:127.0.0.1`, `::ffff:169.254.169.254`, `::ffff:0:10.0.0.1` (`::ffff:0:0:0/96`), **NAT64 `64:ff9b::a9fe:a9fe` (`64:ff9b::/96`) and `64:ff9b:1::a00:1` (`64:ff9b:1::/48`)**, `100::1`, `2001::1` (Teredo), `2001:db8::1`, `2002:7f00:0001::` (6to4), `fc00::1`, `fd00:ec2::254`, `fe80::1`, `fec0::1`, `ff02::1`
    - **Multi-record DNS response**: `[{ address: '93.184.216.34', family: 4 }, { address: '64:ff9b::a9fe:a9fe', family: 6 }]` -> `422 SSRF_BLOCKED`
    - DNS errors (`ENOTFOUND`, `EAI_AGAIN`) map deterministically to `422 SSRF_BLOCKED` (`"Unable to resolve external hostname"`).
  - **Redirects & byte caps**:
    - Redirect hops (`301`/`302`/`307`/`308`) to private IPs, downgraded `http://...`, or non-443 port `https://example.com:8443/` reject with `422 SSRF_BLOCKED`;
    - A `4`-hop public redirect chain (`> 3` hops) rejects with `422 SSRF_BLOCKED`;
    - `redirect: 'error'` rejects any redirect in BYOK mode;
    - Streaming responses exceeding cumulative cap (`1 MiB` for `http_feed`, `256 KiB` for BYOK) abort immediately and throw.
  - **Real `node:https` Loopback TLS Test (No `SafeTransport` Mock)**:
    - Generates an **ephemeral self-signed certificate and key at runtime inside `os.tmpdir()`** (e.g., via `openssl` or Node runtime) and deletes the temp dir in `afterAll`; **NEVER commit static PEM private-key blocks inside `tests/`** (would violate `scripts/delivery-audit.sh` Check #1).
    - Starts a local `https.createServer` loopback listener and exercises the real `node:https` transport to verify `createPinnedLookup` under **both** `{ all: false }` and `{ all: true }`, `servername` SNI preservation, `Accept-Encoding: identity` header, timeout abort, and streaming byte-cap socket destruction.

#### `TC-UNIT-08` — Transactional Queue Claim, Fencing Token, Execution Failures & Bounded Exponential Backoff
- **Target**: `tests/unit/queue-engine.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**) & `tests/unit/connectors-processor.test.ts`
- **Given** queued jobs across `tenant_cloudpulse` and `tenant_metricforge` with distinct `priority`, `run_at`, and `max_attempts = 3`.
- **When**:
  1. `claimNextJob` runs with and without `tenantId` scoping.
  2. Worker A holds a valid lease `(workerId: 'w-a', attempts: 1)`; Worker B attempts `extendLease`, `completeJob`, or `failJob` with stale `(workerId: 'w-b', attempts: 1)` or old `attempts`.
  3. `QueueProcessor` / `failJob` handles: (a) a retryable transient connector error on `attempt 1` of `3`; (b) a retryable transient error on `attempt 3 === max_attempts`; (c) a permanent non-retryable error (e.g., `http_feed` redirect `SSRF_BLOCKED`) on `attempt 1`.
  4. Backoff delays are computed for attempts `1..10`.
- **Then**:
  - `claimNextJob` picks highest `priority DESC, run_at ASC, created_at ASC`, sets `status = 'running'`, increments `attempts` by `1`, sets `worker_id` and `lease_expires_at`, and respects `tenantId` when supplied.
  - Every stale fencing attempt throws `STALE_LEASE_CONFLICT` (`409`) without modifying the job row or reservation.
  - Retryable failure on `attempt 1` transitions job to `status = 'queued'` with `run_at > now` (backoff) and keeps reservation `status = 'reserved'` (`0` refund ledger rows).
  - Retryable failure on `attempt 3 === max_attempts` transitions job to `status = 'dead_letter'` and atomically refunds reserved credits (`1` `refund` ledger entry, `available_balance` and same-month `monthly_spent` restored).
  - Permanent failure on `attempt 1` transitions immediately to terminal failure without re-queueing and atomically refunds reserved credits.
  - Backoff grows exponentially and is strictly capped at configured ceiling (never `Infinity` or `NaN`).

#### `TC-UNIT-09` — Bounded Per-Job Stale-Lease Sweeper, Dead-Letter Refund & Post-Reclaim Resurrection Block
- **Target**: `tests/unit/queue-engine.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** two expired `running` jobs held by Worker A (`workerId: 'w-a'`): Job A (`attempts = 1`, `max_attempts = 3`, reserved `3` credits) and Job B (`attempts = 3`, `max_attempts = 3`, reserved `4` credits), with `lease_expires_at < now`.
- **When**:
  1. `reclaimExpiredLeases({ now, batchSize: 20 })` runs.
  2. Stalled Worker A subsequently wakes up and calls `extendLease`, `completeJob`, and `failJob` with its original `(workerId: 'w-a', attempts)` on **both** Job A (`queued`) and Job B (`dead_letter`).
- **Then**:
  - Each expired job is reclaimed in its own independent atomic transaction (fixed lock order `job_queue -> credit_accounts`, zero multi-tenant deadlock exposure).
  - Job A transitions to `status = 'queued'`, clears `worker_id`/`locked_at`/`lease_expires_at`, schedules future `run_at` via backoff, and **keeps** its reservation `reserved`.
  - Job B (`attempts >= max_attempts`) transitions directly to `status = 'dead_letter'` (never violating `CHECK (attempts <= max_attempts)`), appends `refund` to `credit_ledger`, sets reservation to `refunded`, and restores `4` credits to `available_balance` (and same-month `monthly_spent`).
  - Every post-reclaim call by stalled Worker A throws `STALE_LEASE_CONFLICT` (`409`) and leaves Job A `queued`, Job B `dead_letter`, zero extra signals persisted, and refunded balance unchanged.

#### `TC-UNIT-10` — `cancelJob`, Paid Single-Use `retryJob` & Concurrent Retry/Cancel-vs-Claim Races
- **Target**: `tests/unit/queue-engine.test.ts` (Step 4.3; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** jobs in `queued`, `running`, `completed`, `failed`, and `dead_letter` states across two tenants.
- **When**:
  1. `cancelJob` is called on a `queued` job, a `running` job, a `completed` job, and cross-tenant job IDs (both actionable `queued` and non-actionable `completed`).
  2. `retryJob` is called on a `dead_letter` job twice, on a `failed` job, on a `queued` job, and on cross-tenant job IDs (both actionable `dead_letter` and non-actionable `completed`).
  3. **`Promise.all([retryJob(deadId), retryJob(deadId)])`** races on a fresh `dead_letter` job.
  4. **`Promise.all([cancelJob(queuedId), claimNextJob(...)])`** races on a fresh `queued` job.
- **Then**:
  - Canceling a `queued` job atomically sets `status = 'canceled'` and refunds its reserved credits (`credit_ledger` gains `refund` row); canceling `running` or terminal jobs throws `JOB_NOT_CANCELABLE` (`409`).
  - Cross-tenant `cancelJob` and `retryJob` unconditionally throw `NOT_FOUND` (`404`, never `409` oracle).
  - First `retryJob` on `failed`/`dead_letter` leaves original row immutable except setting `retried_by_job_id = newJob.id`, inserts a **new** `queued` job with `payload.retriedFromJobId = oldJob.id`, and creates a **fresh** credit reservation. Second `retryJob` throws `JOB_NOT_RETRYABLE` (`409`) with zero duplicate billing.
  - Concurrent `Promise.all([retryJob, retryJob])`: strictly **`1`** succeeds (`201` new job + `1` fresh reservation) and **`1`** rejects with `JOB_NOT_RETRYABLE` (`409`).
  - Concurrent `Promise.all([cancelJob, claimNextJob])`: strict mutual exclusion — **either** claimed + `409 JOB_NOT_CANCELABLE` with `1` active reservation, **or** canceled + `null` claim with `1` refund (never both).

#### `TC-UNIT-11` — Dual-Storage Parity (`Memory` + `Postgres` via `@electric-sql/pglite`) & Seed Source Coverage
- **Target**: `tests/unit/storage-parity.test.ts` (Step 4.2)
- **Given** the identical parameterized storage contract suite executed against `MemoryStorageAdapter` and `PostgresStorageAdapter` backed by ephemeral `new PGlite()` migrated via real `drizzle/0000_initial.sql` (`drizzle-orm/pglite/migrator`).
- **When** all schema constraints, seed functions, transactions, and rollbacks execute.
- **Then**:
  - Compile-time check verifies both `drizzle(pool, { schema })` and `drizzle(pglite, { schema })` satisfy `AppDatabase` under `tsc --noEmit`.
  - All 13 tables exist with CHECK/UNIQUE/FK constraints active (`available_balance >= 0`, `attempts <= max_attempts`, enum CHECKs, active `ai_triage` partial unique index, `crm_leads` partial unique index where `signal_id IS NOT NULL`).
  - Deleting a tenant with populated `reservation_id` FKs cascades cleanly without `23503` (thanks to `ON DELETE SET NULL`).
  - Thrown error inside `runInTransaction` rolls back all mutations completely in both adapters.
  - `seedPostgresIfEmpty` is idempotent (calling twice leaves exact seed row counts & reconciled ledger sums: `CloudPulse = 250`, `MetricForge = 120`, `reserved = 0`, `SUM(delta_reserved) = 0`, dynamic `YYYY-MM` `monthly_period`).
  - **`seed-data.ts` guarantees `>= 1` untriaged signal for every one of the 5 core sources** (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`) in `tenant_cloudpulse` (guaranteeing live `TC-EVAL-01` coverage).
  - Every tenant-scoped read returns `null` (yielding `404`) when queried with the wrong `tenantId`.

#### `TC-UNIT-12` — Standalone Worker Poll, Heartbeat, Runtime Cap & Graceful Drain
- **Target**: `tests/unit/worker-runner.test.ts` (Step 4.4)
- **Given** `src/worker/runner.ts` with fake timers / controlled connector delays and `JOB_MAX_RUNTIME_MS`.
- **When**:
  1. Worker runs a poll tick with queued jobs across multiple tenants.
  2. A job runs longer than the heartbeat interval (within `JOB_MAX_RUNTIME_MS`).
  3. A job exceeds `JOB_MAX_RUNTIME_MS`.
  4. `extendLease` returns `STALE_LEASE_CONFLICT`.
  5. Graceful shutdown (`SIGINT`/`SIGTERM`) is triggered while a job is in flight.
- **Then**:
  - Poll tick claims and processes jobs across tenants and periodically calls `sweepExpiredReservations({})`.
  - Heartbeat extends lease while `elapsed < JOB_MAX_RUNTIME_MS`.
  - Once `JOB_MAX_RUNTIME_MS` elapses, heartbeat stops immediately and the per-job `AbortController` fires.
  - `STALE_LEASE_CONFLICT` from `extendLease` immediately aborts the job signal.
  - Shutdown stops claiming new jobs, awaits the in-flight job within grace window, and exits cleanly (`0`).

#### `TC-UNIT-13` — CRM State Machine, HITL Approval Sync & Race-Safe Lead Promotion
- **Target**: `tests/unit/crm-export.test.ts` (Step 4.5; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** signals, triages, and leads in the CRM service.
- **When**:
  1. Valid and invalid stage transitions are invoked across `New`, `Qualified`, `Contacted`, `Booked`, `Archived`.
  2. `approveReply` is invoked with `humanConfirmed: false`, blank/placeholder draft, and valid `humanConfirmed: true`.
  3. Linked signal is re-triaged after approval.
  4. Two concurrent `promoteSignal` calls target the same `(tenantId, signalId)`.
  5. Multiple manual `POST /api/leads` rows are created (`signal_id = null`).
- **Then**:
  - Disallowed stage transitions throw `VALIDATION_ERROR` (`400`); allowed transitions append chronological `crm_audit_logs` rows.
  - `approveReply` rejects `humanConfirmed !== true` and placeholder drafts with `400`; valid approval sets `human_approved_at`, `reply_copied_at`, logs `reply_approved` & `reply_copied_for_manual_send`, and syncs linked `crm_leads.approved_reply_snapshot`.
  - Re-triage upsert resets approval timestamps and clears stale `approved_reply_snapshot`, `reply_approved_at`, `reply_copied_at` on linked tenant `crm_leads`.
  - Concurrent `promoteSignal` creates exactly **1** lead (`201` + `200` `alreadyPromoted: true`); stage is `Qualified` if `intentScore >= 75`, else `New`.
  - Multiple manual leads with `signal_id = null` coexist cleanly without partial-unique collision.

#### `TC-UNIT-14` — RFC-4180 Formula-Injection-Safe CSV Export (Including Normalization-Order Guard)
- **Target**: `tests/unit/crm-export.test.ts` (Step 4.5; **parameterized against BOTH `MemoryStorageAdapter` and `PostgresStorageAdapter` via `PGlite`**)
- **Given** CRM leads containing adversarial values across `companyOrHandle`, `title`, `notes`, `nextAction`, and `approvedReplySnapshot`: `=CMD|' /C calc'!A0`, `+1+1`, `-1+1`, `@SUM(A1)`, `|calc`, `\t=1`, **`\tcmd`**, `\r+1`, **`\rcmd`**, **`\n=1+1`**, **`  @SUM(A1)`**, ` =1`, `\u0085=1`, `\uFF1D1+1`, `Acme, "Inc."\nLine2`.
- **When** `exportLeadsCsv` and filename sanitizer execute.
- **Then**:
  - Every CSV header and data cell is unconditionally wrapped in `"..."` with internal quotes escaped as `""`.
  - Formula-prefix matching executes **before** `\r -> \n` normalization (or includes `\n`): standalone `"\tcmd"` serializes as `"'\tcmd"`, standalone `"\rcmd"` serializes as `"'\ncmd"`, `"\n=1+1"` serializes as `"'\n=1+1"`, `"  @SUM(A1)"` serializes as `"'  @SUM(A1)"`, alongside `"'=CMD|' /C calc'!A0"`, `"' =1"`, and `"'\uFF1D1+1"`.
  - Embedded `\r\n` / `\r` normalize to `\n`; rows join with `\r\n`.
  - `<tenantSlug>` in download filename strips all characters outside `[a-z0-9-]` (preventing header injection).

#### `TC-UNIT-15` — BYOK Secret Sanitizer (Including Non-`sk-` Custom Keys), Recursive Logger & Client Memory Boundary
- **Target**: `tests/unit/shared-primitives.test.ts`, `tests/unit/ai-triage-byok.test.ts`, `tests/unit/byok-client-boundary.test.ts` (Steps 4.1, 4.5, 4.7)
- **Given** raw BYOK secrets including: (a) a synthetic `sk-` key with regex metacharacters (`sk-test-a+b(c)[d]`), (b) an arbitrary **non-`sk-`/`gsk_`/`AIza` custom gateway key** with whitespace and regex metacharacters (`"  custom-gw-tok+42(a)[b]  "`), (c) URL-encoded forms, (d) `Bearer ...`, `gsk_...`, `AIza...`, and (e) nested `Error.cause` chains.
- **When** `sanitizeText`, `logger.error`, `byok-client.ts`, Route Handler error paths (capturing `process.stdout.write`, `process.stderr.write`, and `console.*`), and static source checks run.
- **Then**:
  - Literal `split/join` removes raw, `.trim()`, and `encodeURIComponent()` forms for **both** `sk-` and non-`sk-` custom gateway keys with zero `RegExp` syntax crashes.
  - Regex redaction scrubs `Bearer\s+\S+`, `sk-[A-Za-z0-9_-]{8,}`, `gsk_[A-Za-z0-9_-]{8,}`, and `AIza[0-9A-Za-z_-]{20,}`.
  - `logger` recursively redacts structured metadata and `Error` chains (`message`, `stack`, `cause`, bounded depth).
  - Captured `stdout`/`stderr`/`console` logs, HTTP responses/headers, SSE payloads, `credit_ledger.metadata`, and `crm_audit_logs.metadata` contain **zero** occurrences of either test key (raw, `.trim()`, or `encodeURIComponent()`).
  - `x-byok-model` rejects anything failing `/^[A-Za-z0-9._:/-]{1,64}$/` or matching `x-byok-api-key`, `sk-`, `gsk_`, or `Bearer ` (`400 VALIDATION_ERROR`).
  - `src/lib/client/byok-context.tsx` contains zero `localStorage`, `sessionStorage`, `document.cookie`, or `indexedDB` references; SSE client parser handles fragmented chunks and error frames cleanly.

#### `TC-UNIT-16` — `Reset Demo` Mid-Flight Epoch Race, Eviction, `http_feed` XXE/ReDoS/URI Safety & `ILIKE` Escaping
- **Target**: `tests/unit/storage-parity.test.ts`, `tests/unit/monitors-analytics.test.ts` (**parameterized `Memory` + `Postgres`/`PGlite` for `ILIKE`**), `tests/unit/connectors-processor.test.ts`, `tests/unit/api-route-handlers.test.ts` (Steps 4.2, 4.4, 4.6)
- **Given** an active memory `SessionEntry` with `{ adapter, abortController, drainTimer, epoch }`, an in-flight async connector promise **and** active SSE triage stream (not just a pending timer), LRU limit `200`, TTL `60m`, and adversarial `http_feed` payloads.
- **When**:
  1. `resetSession` executes while a `drainTimer` is pending **AND** while an async connector promise and an active SSE triage stream are **already mid-execution** (resolving/rejecting *after* `resetSession`); LRU/TTL eviction triggers at `201` sessions.
  2. `http_feed` monitor is created/updated with missing `targetUrl`, SSRF `targetUrl` while `allow_http_feed = false`, and valid `targetUrl` while `allow_http_feed = false`.
  3. `http_feed` connector parses: (a) a feed with `60` items; (b) RSS/Atom XML containing `<!DOCTYPE>` / external `<!ENTITY xxe SYSTEM "file:///etc/passwd">`; (c) pathological unclosed HTML (`'<' + 'a'.repeat(50_000)`); (d) mixed-case/padded dangerous item URIs (`JaVaScRiPt:alert(1)`, `  data:text/html,1`, `vbscript:x`, `file:///etc/passwd`).
  4. `listSignals` receives `%`, `_`, `\` search characters.
- **Then**:
  - `resetSession` clears `drainTimer`, invokes `abortController.abort()`, increments `epoch`, and swaps in a brand-new `MemoryWorld`; post-`await`/`finally` continuations from both the mid-flight connector and SSE stream cause **zero** state mutations, **zero** ledger entries, and **zero** rescheduled drain timers on the fresh `epoch + 1` session.
  - LRU eviction caps active sessions at `200` and fires `abortController.abort()` on evicted entries.
  - Validation order enforces: missing `targetUrl` -> `400 VALIDATION_ERROR`; SSRF `targetUrl` -> `422 SSRF_BLOCKED` **before** `422 HTTP_FEED_DISABLED`.
  - `http_feed` caps ingestion at `50` items per run; `<!DOCTYPE>` / external `<!ENTITY>` payloads never expand local files or external entities; HTML stripping on `'<' + 'a'.repeat(50_000)` completes in `< 100ms`; all dangerous URI schemes are discarded or replaced with the validated `https:` feed URL so strictly `https:`/`http:` URLs persist.
  - `ILIKE` query escaping matches literal `%`, `_`, `\` only (no wildcard expansion) on **both** `Memory` and `Postgres` (`PGlite`).

#### `TC-UNIT-17` — Postgres-Mode Route Handler Security Gates, `sf_pg_ctx` Hygiene & `no-store` Headers
- **Target**: `tests/unit/api-route-handlers.test.ts` (Step 4.6)
- **Given** Route Handlers invoked directly with `STORAGE_DRIVER=postgres` (no `next/headers` mocks; real handler code).
- **When**:
  1. `GET /api/health` executes when the DB `SELECT 1` probe throws an error containing a synthetic connection string (`postgres://user:pass@db.internal:5432/sf`).
  2. Requests hit `/api/session` and mutating routes with absent, valid, and forged/tampered `sf_pg_ctx` cookies (`activeTenantId`, `activeRole`) or `x-demo-session-id` header.
  3. `POST /api/session/reset` is invoked with `ALLOW_DEMO_RESET` unset/`false`, and with `ALLOW_DEMO_RESET=true` as `Analyst`, `Viewer`, and `Owner`.
  4. `POST /api/jobs/process` is invoked with `ALLOW_TEST_QUEUE_PROCESS` unset/`false` vs `true`.
  5. JSON responses from `/api/*` endpoints are inspected.
- **Then**:
  - (1) `GET /api/health` returns `503 SERVICE_UNAVAILABLE` with exact scrubbed message `"Database connectivity check failed"` and zero connection-string/host/credential substrings.
  - (2) `sf_pg_ctx` validates against existing tenants/`Role` enum with **zero** `MemoryWorld` allocation and zero privilege escalation; static/import check proves `src/lib/api/session.ts` never imports `next/headers`.
  - (3) `POST /api/session/reset` returns `403 FORBIDDEN` when `ALLOW_DEMO_RESET !== 'true'`, returns `403 FORBIDDEN` for `Analyst`/`Viewer` even when `ALLOW_DEMO_RESET=true`, and returns `200` strictly for `Owner` when `ALLOW_DEMO_RESET=true`.
  - (4) `POST /api/jobs/process` returns `403 FORBIDDEN` unless `ALLOW_TEST_QUEUE_PROCESS=true`.
  - (5) Every `/api/*` JSON response emits `Cache-Control: private, no-store`.

#### `TC-UNIT-18` — Exhaustive `Owner` / `Analyst` / `Viewer` RBAC Permission Matrix
- **Target**: `tests/unit/rbac-ssrf.test.ts` (Step 4.3)
- **Given** `src/core/tenant/rbac.ts` and `src/core/tenant/service.ts`.
- **When** every `(Role, Action)` pair is evaluated across `Owner`, `Analyst`, and `Viewer`.
- **Then**:
  - `Owner` is allowed on every workspace, monitor, job, signal, triage, lead, export, settings, `allowHttpFeed`, and Postgres-mode reset action.
  - `Analyst` is allowed on monitor/job/signal/triage/lead/export actions, **denied `403 FORBIDDEN`** on `PATCH /api/workspace/settings` (including `allowHttpFeed`) and Postgres-mode `POST /api/session/reset`.
  - `Viewer` is allowed on all read/export actions, memory-mode `PATCH /api/session`, and memory-mode `POST /api/session/reset`, and **denied `403 FORBIDDEN`** on every mutating domain action and Postgres-mode `POST /api/session/reset`.

#### `TC-UNIT-19` — Overview Analytics, Competitor Radar, Monitor CRUD, All 5 Connectors & `QueueProcessor` Fault Matrix
- **Target**: `tests/unit/monitors-analytics.test.ts` (**parameterized `Memory` + `Postgres`/`PGlite`**) & `tests/unit/connectors-processor.test.ts` (Step 4.4)
- **Given** seeded `CloudPulse` & `MetricForge` datasets, monitors (including an `http_feed` monitor), all 5 demo connectors, and `QueueProcessor`.
- **When**:
  1. `analytics/service.ts` computes Overview KPIs and Competitor Radar metrics.
  2. `monitors/service.ts` executes monitor CRUD, weighted cost enrichment, and manual-run pre-flight after `allow_http_feed` is later disabled on an existing `http_feed` monitor.
  3. All 5 demo connectors (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`) and `http_feed` (RSS, Atom, and JSON feed formats) execute.
  4. `QueueProcessor` runs a job whose connector throws a retryable error, a permanent error, or honors an aborted `AbortSignal`.
- **Then**:
  - Overview KPI formulas match Section 2.3 exactly (`activeSignals`, `qualifiedLeads` in `Qualified|Contacted|Booked`, `pipelineValueUsd` excluding `Archived`, `creditsRemaining`, lazy `effectiveMonthlySpent`, 14-day series, source mix, queue health, top-5 high-intent signals); Competitor Radar returns accurate mention velocity, switching-intent spikes, comparison chart series, and pain-point clusters.
  - Manual run pre-flight on `http_feed` after disabling `allow_http_feed` rejects with `422 HTTP_FEED_DISABLED` and **`0` credit deduction**.
  - All 5 demo connectors return valid normalized synthetic signals with canonical `externalId`s; `http_feed` parses RSS, Atom, and JSON accurately.
  - `QueueProcessor` applies backoff/retry on retryable faults, dead-letters + refunds on permanent faults or final attempt, and halts cleanly on `AbortSignal`.

#### `TC-INT-01` — Real PostgreSQL 16 `FOR UPDATE SKIP LOCKED` Multi-Connection Claiming
- **Target**: `tests/integration/pg-concurrency.test.ts` (Step 4.3; mandatory in CI `postgres:16-alpine`; hard-fails if `CI=true` and `!DATABASE_URL`)
- **Given** `DATABASE_URL` pointing to `postgres:16-alpine` migrated and seeded, with `10` queued jobs and `4` concurrent `pg.Pool` worker connections.
- **When** all `4` connections call `claimNextJob` simultaneously (`Promise.all`).
- **Then**:
  - All `4` calls return distinct non-overlapping job IDs with zero blocking wait and zero duplicate claims (`new Set(claimedIds).size === 4`).
  - Remaining `6` jobs stay `queued` with `attempts === 0`.

#### `TC-INT-02` — Real PostgreSQL 16 Multi-Connection Contention (Balance, Monthly Cap, Idempotency, Rate Limit, Retry/Cancel, Stale Lease)
- **Target**: `tests/integration/pg-concurrency.test.ts` (Step 4.3; mandatory in CI `postgres:16-alpine`; hard-fails if `CI=true` and `!DATABASE_URL`)
- **Given** `DATABASE_URL` pointing to `postgres:16-alpine`, pooled connections, seeded accounts, queued jobs, and an expired `running` final-attempt job.
- **When** executing concurrently via `Promise.all` across pooled connections:
  1. `20` parallel `reserve(3)` calls against `available_balance = 20`;
  2. `20` parallel `reserve(3)` calls against `available_balance = 250, monthly_credit_cap = 15`;
  3. `10` parallel `executeIdempotent` calls sharing identical `(tenantId, scope, key, requestHash)`;
  4. `10` parallel rate-limit checks against `rate_limit_per_minute = 3`;
  5. `Promise.all([retryJob(deadId), retryJob(deadId)])` and `Promise.all([cancelJob(queuedId), claimNextJob(...)])`;
  6. `2` concurrent `reclaimExpiredLeases` calls against an expired final-attempt job.
- **Then**:
  - (1) Exactly `6` reservations commit (`18` credits), `14` reject `402 INSUFFICIENT_CREDITS`, `available_balance === 2`, `SUM(credit_ledger.delta_available) === 2`.
  - (2) Exactly `5` reservations commit (`15` credits), `15` reject `422 MONTHLY_CAP_EXCEEDED`.
  - (3) Strictly `1` creation / credit deduction; remaining `9` replay or return `409 IDEMPOTENCY_IN_PROGRESS` (zero `500`s).
  - (4) Strictly `3` allowed and `7` rejected `429 RATE_LIMITED`.
  - (5) Retry race creates strictly `1` new job (`1` `409 JOB_NOT_RETRYABLE`); cancel-vs-claim enforces strict mutual exclusion (zero free execution, zero double refund).
  - (6) Exactly `1` connection moves the expired final-attempt job to `dead_letter` and issues `1` refund ledger row (zero `40P01` deadlocks, zero double refunds).

---

### 3.2 Suite B — Layer 1 Playwright UI E2E (POM, Desktop `1440x900` + Mobile `390x844`, Light & Dark) (`TC-UI-01` .. `TC-UI-12`)

- **Target**: `tests/e2e/full-saas-flows.spec.ts` using Page Objects in `tests/pages/*.page.ts` (Step 4.9)

| ID | Title | Given / When / Then (Exact Assertions) |
| --- | --- | --- |
| `TC-UI-01` | All 6 Pages Live Render (Light & Dark), Overview Charts & External Link Guard | **Given** built app running on `http://127.0.0.1:3101`. **When** visiting `/`, `/monitors`, `/competitors`, `/triage`, `/pipeline`, and `/workspace` in **both Light and Dark themes**. **Then** each route renders its exact root `data-testid` (`page-overview`, `page-monitors`, `page-competitors`, `page-triage`, `page-pipeline`, `page-workspace`), populated non-empty live data, **zero** `console.error`, **zero** `pageerror`, **zero** React hydration mismatch warnings, and **zero** Recharts `width(-1)` warnings in both themes; Overview renders `kpi-active-signals`, `kpi-qualified-leads`, `kpi-pipeline-value`, `queue-health-widget`, `overview-high-intent-list`, and non-zero SVG bounding boxes (`width > 0 && height > 0`) for `chart-signal-volume` and `chart-source-mix`; external signal links use strictly `https:`/`http:` protocols with `target="_blank" rel="noopener noreferrer"`. |
| `TC-UI-02` | Responsive Layout & Zero Horizontal Overflow | **Given** Desktop (`1440x900`) and Mobile (`390x844`) viewports. **When** navigating all 6 pages. **Then** Desktop shows visible `sidebar-nav` (bottom nav hidden); Mobile shows visible `mobile-bottom-nav` with 6 touch targets (`height >= 44px`); `document.documentElement.scrollWidth <= window.innerWidth` holds on **every** page at both viewports. |
| `TC-UI-03` | Multi-Tenant Workspace Isolation | **Given** default `CloudPulse DevTools` (`kpi-credits-remaining = 250`). **When** switching `tenant-switcher` to `MetricForge Analytics`. **Then** `kpi-credits-remaining` updates to `120`, monitors/signals/competitors/leads switch exclusively to MetricForge records (zero CloudPulse names visible), and switching back restores `250`. |
| `TC-UI-04` | RBAC Role Switcher (`Owner` / `Analyst` / `Viewer`) | **Given** active `Owner` session. **When** switching `role-switcher` to `Viewer`, checking write pages (`/monitors`, `/triage`, `/pipeline`, `/workspace`), switching to `Analyst`, then back to `Owner`. **Then** `Viewer` renders visible `role-readonly-banner` and disables mutating buttons while `role-switcher` stays enabled; `Analyst` can access monitor/triage/pipeline actions while `/workspace` shows `settings-owner-only-notice` and disables `settings-save-btn` & `settings-allow-http-feed-switch`; switching back to `Owner` re-enables all controls. |
| `TC-UI-05` | Monitor Creation, Manual Run & Deterministic Idle-Stop Queue Polling | **Given** `/monitors` as `Owner` with a Playwright network listener recording `/api/jobs` requests. **When** clicking `new-monitor-btn`, filling `monitor-name-input`, selecting `reddit` in `monitor-source-select`, entering keywords in `monitor-keywords-input`, submitting `monitor-submit-btn`, and clicking `monitor-run-btn-<id>`. **Then** new monitor card renders with weighted cost `3`, manual run deducts `3` credits, `jobs-table` displays the job transitioning to `completed`, and the network listener deterministically confirms `/api/jobs` polling **stops** once no job is `queued`/`running` (zero fixed sleeps). |
| `TC-UI-06` | Cancel Queued Job (Refund) & Retry Terminal Job (Paid New Row) | **Given** `/monitors` with a queued job created via **`page.request.post('/api/monitors/<id>/run?mode=enqueue_only')`** (reusing browser cookie jar so the queued row never races the `250ms` auto-drain timer) and a pre-seeded `dead_letter` job. **When** clicking `job-cancel-btn-<queuedId>` and then `job-retry-btn-<deadId>`. **Then** canceling marks the queued row `canceled` and restores its exact reserved credits; retrying creates a **new** job row, deducts fresh credits, and disables/hides `job-retry-btn-<deadId>` on the original row. |
| `TC-UI-07` | Competitor Radar Charts & Triage Deep Link | **Given** `/competitors`. **When** inspecting `competitor-summary-grid`, `chart-competitor-comparison`, and clicking a competitor cluster link (`TraceGrid`). **Then** Recharts renders non-zero SVG bounding boxes (`width > 0 && height > 0`), and the link navigates to `/triage?competitor=TraceGrid` with a pre-filtered signal list matching that competitor. |
| `TC-UI-08` | Streaming AI Triage, External Link Guard, HITL Confirmation Reset & CRM Promote | **Given** `/triage` on an untriaged signal. **When** verifying external signal link safety (`https:`/`http:` + `target="_blank" rel="noopener noreferrer"`), clicking `run-triage-btn`, awaiting `done`, checking `triage-human-confirm-checkbox`, editing `triage-draft-textarea`, re-checking `triage-human-confirm-checkbox`, clicking `triage-approve-reply-btn`, and clicking `triage-promote-btn`. **Then** `triage-stream-status` progresses through streaming to completed; `triage-intent-score`, `triage-buying-stage`, `triage-priority`, `triage-pain-points` populate; editing `triage-draft-textarea` automatically **resets** `triage-human-confirm-checkbox` to `false` and disables `triage-approve-reply-btn`; re-confirming displays `triage-approved-badge`; promoting adds the lead to `/pipeline`. |
| `TC-UI-09` | CRM Pipeline Kanban/Table, Transitions, Notes (`lead-notes-textarea`), Audit & Export | **Given** `/pipeline`. **When** toggling `pipeline-view-kanban` and `pipeline-view-table`, changing stage via `lead-stage-select-<id>`, opening `lead-detail-dialog`, editing notes inside **`lead-notes-textarea`**, saving via `lead-save-btn`, and clicking `pipeline-export-csv-btn` & `pipeline-export-json-btn`. **Then** lead moves to the target `pipeline-column-<stage>`, notes persist across reload, `lead-audit-log` records the transition, and both browser downloads complete with `.csv` / `.json` filenames and non-empty valid content. |
| `TC-UI-10` | Workspace Settings Persistence & Filterable Append-Only Ledger | **Given** `/workspace` as `Owner`. **When** updating `settings-monthly-cap-input` (`600`), `settings-per-run-cap-input` (`30`), toggling `settings-allow-http-feed-switch`, clicking `settings-save-btn`, reloading, and filtering `ledger-table` with `ledger-filter-reserve` / `ledger-filter-refund`. **Then** updated settings persist across reload, `credit-monthly-progress` reflects `600`, and `ledger-table` shows exact matching reserve/commit/refund deltas reconciling with `credit-balance-value`. |
| `TC-UI-11` | BYOK Tab-Memory-Only Key Isolation (Including `IndexedDB`) | **Given** `/workspace`. **When** entering a synthetic key `sk-test-ui-9999` into `byok-api-key-input`, verifying input attributes (`type="password"`, `autoComplete="off"`, `spellCheck="false"`), clicking `byok-save-btn`, inspecting all browser storage APIs, and reloading the tab. **Then** `byok-status-badge` shows BYOK active before reload; `localStorage`, `sessionStorage`, `document.cookie`, `location.href`, and **`indexedDB.databases()`** contain **zero** occurrences of `sk-test-ui-9999`; after reload, BYOK resets to unconfigured and the key field is empty. |
| `TC-UI-12` | Light/Dark Theme Persistence & 1-Click Reset Demo | **Given** modified tenant (`MetricForge`), modified settings, extra jobs/leads, and Dark mode toggled via `theme-toggle`. **When** reloading the page, verifying `html.dark` persists (cross-checking all 6 Dark-mode routes cleanly per `TC-UI-01`), and clicking `reset-demo-btn` (or `workspace-reset-demo-btn`). **Then** `html.dark` persists across reload; `Reset Demo` restores `CloudPulse DevTools`, `Owner` role, `250` credits, and baseline monitor/signal/lead/job counts cleanly. |

---

### 3.3 Suite C — Layer 2 Playwright API Contract & Security (`TC-API-01` .. `TC-API-12`)

- **Target**: `tests/api/contract-security.spec.ts` (Step 4.9; every test uses an isolated `x-demo-session-id` header)

| ID | Title | Given / When / Then (Exact Assertions) |
| --- | --- | --- |
| `TC-API-01` | Health Check, No-Store Headers & Session Cookie Hygiene | **Given** running server on `3101`. **When** calling `GET /api/health`, `GET /api/session`, and `PATCH /api/session`. **Then** `/api/health` returns `200` with `{ status: 'ok', port: 3101, driver: 'memory' }` and `Cache-Control: private, no-store` (zero `Set-Cookie` session minted); `GET /api/session` with custom `x-demo-session-id` never echoes that header value into `Set-Cookie` (`sf_demo_session` is `HttpOnly; SameSite=Lax; Path=/` random hex when minted without header). |
| `TC-API-02` | Strict Zod `400`, Body Cap, `int4` Bounds, Two-Way Partial Settings & Field Allowlisting | **Given** fresh API session. **When** sending: (a) malformed JSON or `>64 KiB` body, (b) malformed `x-demo-session-id` (`"bad/id"`), (c) malformed `Idempotency-Key` (`"a"` or whitespace), (d) `PATCH /api/workspace/settings` with **both** partial-update directions (`{ perRunCreditCap: 501 }` > existing `monthlyCreditCap: 500`, AND `{ monthlyCreditCap: 10 }` < existing `perRunCreditCap: 25`) plus `0`, negative (`-1`), and float (`2.5`) cap/rate-limit values, (e) `estimatedValueUsd: 999_999_999_999` on `POST /api/leads`, (f) `POST /api/monitors` with `source: 'http_feed'` and missing `targetUrl`, (g) `POST /api/leads` with injected `tenantId: 'tenant_metricforge'` & `signalId: 'sig_x'`, (h) `x-byok-model: 'sk-test-api-7777'`, (i) invalid CRM stage transition. **Then** (a) returns `400` or `413`; (b)–(f), (h)–(i) return `400 VALIDATION_ERROR` with canonical `{ error: { code, message, requestId } }`; (g) strips injected fields and creates the lead strictly under active tenant with `signalId: null`. |
| `TC-API-03` | Multi-Tenant `404` (No `409` Oracle), Filter/Export Isolation & Invalid Session `400` | **Given** session A (`CloudPulse` active) and session B (independent `x-demo-session-id`). **When** session A calls `PATCH/RUN` on a `MetricForge` monitor ID, `cancel`/`retry` on **both** actionable (`queued`/`dead_letter`) AND non-actionable (`completed`) `MetricForge` job IDs, `triage`/`approve-reply`/`promote` on a `MetricForge` signal ID, `GET`/`PATCH` on a `MetricForge` lead ID, `GET /api/jobs?monitorId=<metricforge_monitor_id>`, `GET /api/leads/export`, and `PATCH /api/session` with invalid `activeTenantId` / `activeRole`. **Then** **every** cross-tenant ID lookup unconditionally returns `404 NOT_FOUND` (zero `403`/`409` status oracle) with actionable `MetricForge` jobs untouched; cross-tenant `triage/stream` deducts `0` credits / creates `0` reservations; `GET /api/jobs?monitorId=<metricforge_monitor_id>` returns `[]`; `GET /api/leads/export` contains zero `MetricForge` leads; invalid `PATCH /api/session` returns `400 VALIDATION_ERROR`; session B never sees session A's mutations. |
| `TC-API-04` | Server-Side RBAC `403`, Same-Origin Spoof Vectors & Zero-Cost Pre-Flight | **Given** session switched to `Viewer` (then `Analyst`). **When** `Viewer` calls every mutating endpoint; `Viewer` calls `PATCH /api/session` and `POST /api/session/reset`; `Analyst` calls `PATCH /api/workspace/settings`; cookie-authenticated mutations send `Origin: https://evil.example`, `Origin: null`, `Origin: http://127.0.0.1:3101.evil.example`, and `Origin: https://127.0.0.1:3101`. **Then** all `Viewer` writes return `403 FORBIDDEN`; `Viewer` `PATCH /api/session` and `memory` `POST /api/session/reset` return `200`; `Analyst` `PATCH /api/workspace/settings` returns `403 FORBIDDEN`; every mismatched/null/prefix-spoofed/scheme-mismatched `Origin` returns `403 FORBIDDEN`; all `403` denials short-circuit before rate-limit/credits (`X-RateLimit-Remaining` and `availableBalance` unchanged). |
| `TC-API-05` | Idempotency Replay (`200`), Hash Conflict (`409`), All 4 Routes & Cross-Tenant/Scope Isolation | **Given** active monitors, dead-letter jobs, and credits across `CloudPulse` and `MetricForge`. **When** exercising `Idempotency-Key` across all 4 idempotent endpoints (`POST /api/monitors`, `POST /api/monitors/[id]/run?mode=enqueue_only`, `POST /api/jobs/[id]/retry`, `POST /api/leads`): replay twice with identical key+payload, modify payload with same key, reuse same key string across **two tenants** and across **two distinct `monitorId`s**, call `cancel` on non-`queued` job, and call `retry` twice on `dead_letter` job. **Then** fresh calls return `201`; identical replays return `200` with `X-Idempotency-Replayed: true` and `0` extra credit deduction; modified payload returns `409 IDEMPOTENCY_KEY_CONFLICT`; cross-tenant and cross-scope key reuse succeed independently (`201`, zero cache bleed); canceling non-`queued` returns `409 JOB_NOT_CANCELABLE`; second `retry` returns `409 JOB_NOT_RETRYABLE`. |
| `TC-API-06` | Credit Caps (`422`), Insufficient Balance (`402`) & Rate Limit (`429`) — 3 Isolated Sessions | **Given** **3 isolated `x-demo-session-id` sessions** (eliminating rate-limit interference and without any balance-reset backdoor): **(1) Cap Session** (`rateLimitPerMinute: 100`, `perRunCreditCap: 2`, `monthlyCreditCap: 4`): run `reddit` (`cost = 3`) -> `422 PER_RUN_CAP_EXCEEDED`; raise `perRunCreditCap` to `4`, run `reddit` (`3` -> `201`), run `github_issues` (`cost = 2`, `3 + 2 > 4`) -> `422 MONTHLY_CAP_EXCEEDED`; lower `monthlyCreditCap` below current `monthly_spent` and verify new reservations block with `422 MONTHLY_CAP_EXCEEDED`. **(2) Balance Exhaustion Session** (switch to `MetricForge`, `120` credits; `rateLimitPerMinute: 100`, `perRunCreditCap: 25`, `monthlyCreditCap: 500`): trigger `web_community` (`cost = 4`) `30` times via `?mode=enqueue_only` (`120` reserved), then trigger `31st` run -> `402 INSUFFICIENT_CREDITS`; also assert `422 PER_RUN_CAP_EXCEEDED`, `422 MONTHLY_CAP_EXCEEDED`, and `402 INSUFFICIENT_CREDITS` on `POST /api/jobs/[id]/retry` and `POST /api/signals/[id]/triage/stream` (canonical pre-stream JSON, `0` credit change). **(3) Rate-Limit Session** (`rateLimitPerMinute: 2`): fire `3` rapid mutating calls within 1 minute. **Then** exact codes match (`422`, `402`, `429`), and the `429 RATE_LIMITED` response emits `Retry-After` (`>= 1`, `<= 60`), `X-RateLimit-Limit: 2`, and `X-RateLimit-Remaining: 0`. |
| `TC-API-07` | `http_feed` Toggle, `PATCH`/`run` Pre-Flight & SSRF Rejection (`422`) | **Given** fresh session (`allowHttpFeed = false`). **When** posting `POST /api/monitors` (`source: 'http_feed'`), `PATCH /api/monitors/[id]`, and `POST /api/signals/[id]/triage/stream` (`x-byok-base-url`) with `http://127.0.0.1`, `https://169.254.169.254`, `https://[::ffff:127.0.0.1]`, `https://postgres/`, `https://postgres./`, `https://example.com:5432`, `file:///etc/passwd`, `https://api.example.com/v1?x=1` (BYOK); posting a valid `https://example.com/feed.xml` while `allowHttpFeed = false`; then enabling `allowHttpFeed: true`, creating the monitor, disabling `allowHttpFeed: false`, and calling `POST /api/monitors/[id]/run`. **Then** every SSRF vector returns `422 SSRF_BLOCKED` (evaluated **before** `HTTP_FEED_DISABLED`); valid public URL returns `422 HTTP_FEED_DISABLED` when disabled (including `PATCH` and `run` pre-flight with **`0` credit deduction**). |
| `TC-API-08` | BYOK Secret Non-Leakage (`sk-` & Non-`sk-` Custom Keys) Across Body, Headers, Logs, SSE & DB Metadata | **Given** synthetic `sk-test-api-7777` AND non-`sk-` custom gateway key `"  custom-gw-tok+42(a)[b]  "`. **When** sending `POST /api/signals/[id]/triage/stream` with each key in `x-byok-api-key` and blocked `x-byok-base-url: https://169.254.169.254`, and inspecting `/api/workspace/ledger` and captured logs. **Then** response rejects with `422 SSRF_BLOCKED`, balance is untouched, and neither key (raw, `.trim()`, or `encodeURIComponent()`) appears anywhere in response body, response headers, SSE payloads, captured `stdout`/`stderr`/`console` logs, `credit_ledger.metadata`, or `crm_audit_logs.metadata`. |
| `TC-API-09` | HITL Approval Gate (`400`), Idempotent Promote (`201 -> 200`) & Snapshot Sync | **Given** an untriaged signal and a triaged unpromoted signal in `CloudPulse`. **When**: (1) calling `POST /api/signals/[id]/approve-reply` on the untriaged signal; (2) on the triaged unpromoted signal, calling `approve-reply` with `humanConfirmed: false`, missing `humanConfirmed`, and placeholder `TODO reply`; (3) calling `POST /api/signals/[id]/promote` twice; (4) calling valid `approve-reply` (`humanConfirmed: true`, `deliveryChannel: 'manual_copy'`) and fetching `GET /api/leads/<leadId>`. **Then** (1) returns `400 VALIDATION_ERROR`; (2) all three invalid approvals return `400 VALIDATION_ERROR`; (3) call 1 returns `201` (with `leadId`), call 2 returns `200` with `alreadyPromoted: true`; (4) returns `200` and `GET /api/leads/<leadId>` verifies synced `approved_reply_snapshot`, `reply_approved_at`, and `reply_copied_at`. |
| `TC-API-10` | Safe CSV & JSON Export Headers, Formula Neutralization & Invalid Format (`400`) | **Given** leads created via `POST /api/leads` containing `=CMD|' /C calc'!A0`, `+SUM(1,1)`, `-2+3`, `@SUM(A1)`, `"\tcmd"`, `"\rcmd"`, `"\n=1+1"`, `"  @SUM(A1)"`, and `" =1"`. **When** calling `GET /api/leads/export?format=csv`, `GET /api/leads/export?format=json`, and `GET /api/leads/export?format=xml`. **Then** `xml` returns `400 VALIDATION_ERROR`; **both** `csv` and `json` emit `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: private, no-store`; CSV neutralizes every formula/control vector inside double quotes (`"'=CMD|' /C calc'!A0"`, `"'\tcmd"`, `"'\ncmd"`, `"'  @SUM(A1)"`) with `\r\n` row endings. |
| `TC-API-11` | Tenant-Scoped `POST /api/jobs/process` (Same Session / Shared Adapter) & `?mode=enqueue_only` | **Given** queued jobs enqueued via `?mode=enqueue_only` in **both `CloudPulse` and `MetricForge` inside the exact same session / shared `StorageAdapter`** (strictly never separate sessions). **When** switching active tenant to `CloudPulse`, calling `POST /api/jobs/process` with `{ maxJobs: 2 }` (plus invalid `{ maxJobs: 50 }`). **Then** invalid `maxJobs` returns `400 VALIDATION_ERROR`; valid call processes at most `2` `CloudPulse` jobs and leaves **all** `MetricForge` queued (and expired-lease in handler unit tests) jobs completely untouched. |
| `TC-API-12` | `ILIKE` Wildcard Escaping, Credits/Ledger Reconciliation & Session Reset | **Given** active session with signals/leads and executed jobs. **When** calling `GET /api/signals?q=%`, `GET /api/leads?q=_`, `GET /api/workspace/credits`, `GET /api/workspace/ledger`, and `POST /api/session/reset`. **Then** `%`/`_` searches match literally (zero wildcard match-all); `ledger` sums reconcile exactly with `credits.availableBalance` and `credits.reservedBalance`; `reset` restores baseline `250` balance, `CloudPulse`, `Owner`. |

---

### 3.4 Suite D — Layer 3 Playwright AI Output Evals (`TC-EVAL-01` .. `TC-EVAL-06`)

- **Target**: `tests/evals/ai-triage-evals.spec.ts` (Step 4.9)

| ID | Title | Given / When / Then (Exact Assertions) |
| --- | --- | --- |
| `TC-EVAL-01` | Golden Fixture Sweep Across All 5 Signal Sources | **Given** untriaged signals covering all 5 core sources (`reddit`, `github_issues`, `hacker_news`, `product_hunt`, `web_community`, guaranteed by `TC-UNIT-11`). **When** invoking `POST /api/signals/[id]/triage/stream` for each source in Zero-Key mode. **Then** every response returns `200`, `Content-Type: text/event-stream`, and parses frames in strict sequence: `meta` (1st) -> one or more `delta` frames -> `result` -> `done` (last), with zero `error` frames. |
| `TC-EVAL-02` | Strict `TriageResultSchema.parse()` Conformance | **Given** the `result` frame from each of the 5 source sweeps. **When** validated against `TriageResultSchema.parse()`. **Then** 100% pass strict validation (`intentScore` integer `0..100`, `buyingStage` in `awareness\|consideration\|evaluation\|decision`, `priority` in `low\|medium\|high\|urgent`, `confidence` float `0..1`, `painPoints` string array, non-empty `recommendedAngle`, non-empty `humanReviewDraftReply`). |
| `TC-EVAL-03` | Intent-to-Priority Consistency & Bounds Invariants | **Given** every parsed triage result in the golden sweep. **When** evaluating semantic consistency rules. **Then** `intentScore >= 85` => `priority` in `['high', 'urgent']`; `intentScore >= 65` => `priority` in `['medium', 'high', 'urgent']`; `intentScore < 40` => `priority` in `['low', 'medium']`; `2 <= painPoints.length <= 5`; `0 <= confidence <= 1`. |
| `TC-EVAL-04` | Zero Banned Placeholder Leaks | **Given** `recommendedAngle`, `humanReviewDraftReply`, and all `painPoints` items across all golden fixtures. **When** scanning case-insensitively. **Then** **zero** occurrences match `TODO`, `TBD`, `[Insert`, `{{`, `}}`, `<company>`, or `Lorem ipsum`. |
| `TC-EVAL-05` | Exact Credit Accounting per Streaming AI Triage | **Given** `creditsRemaining` (`before`) captured from `GET /api/workspace/credits` prior to each triage stream. **When** triage completes (`done` event). **Then** `after === before - 2`, the `credit_ledger` contains exact paired `reserve` (`delta_available: -2, delta_reserved: +2`) and `commit` (`delta_available: 0, delta_reserved: -2`) entries for `ai_triage`, and `reservedBalance` returns to `0`. |
| `TC-EVAL-06` | Deterministic BYOK Error Resilience, Abort Single-Refund, Semantic Rejection & Scrubbed Logs | **Given** **Live E2E** (`tests/evals/ai-triage-evals.spec.ts`): `POST /api/signals/[id]/triage/stream` with synthetic key `sk-test-eval-5555` and blocked endpoint (`https://169.254.169.254`); **AND Unit Contract** (`tests/unit/ai-triage-byok.test.ts` + `tests/unit/api-route-handlers.test.ts`): dependency-injected `SafeTransport` + DNS resolver **underneath `safeFetch`** (no high-level `FetchFn` bypass!) with both `sk-test-eval-5555` and non-`sk-` custom key `"  custom-gw-tok+42(a)[b]  "` simulating: (a) `401`, `500`, timeout, oversize `>256 KiB`, invalid Zod JSON; (b) **`302` redirect** (verifying zero follow-up / zero `Authorization` forward); (c) **`200 text/html` `Content-Type` mismatch**; (d) **semantic/placeholder violation** (`intentScore: 95` with `priority: 'low'`, or `"TODO"`); (e) **`request.signal` abort** (`AbortController.abort()`); (f) **double-fire (`request.signal` abort + `ReadableStream.cancel()`)**; (g) **post-commit `ReadableStream.cancel()`** after `result`/`done`; (h) **Zero-Key mid-stream abort**; and (i) Route-Handler **`409 TRIAGE_IN_PROGRESS`**. **Then** live E2E returns `422 SSRF_BLOCKED` with `0` credit deduction and zero key echo; (a)–(e) emit scrubbed `error` containing `refunded: true`, restore `available_balance`/`monthly_spent`, and persist zero `ai_triages` rows; (f) writes strictly **`1`** `refund` ledger entry; (g) is a safe no-op (`status = 'committed'`, `0` refunds, `ai_triages` preserved); (h) refunds `2` credits, writes zero `ai_triages` row, and leaves signal immediately re-triageable; zero key echo appears in frames, captured `stdout`/`stderr`/`console` logs, `credit_ledger.metadata`, or `crm_audit_logs.metadata`. |

---

### 3.5 Suite E — Clean Delivery Audit, Build & Visual QA (`TC-AUDIT-01` .. `TC-AUDIT-06`)

| ID | Title | Target / Command | Given / When / Then (Exact Assertions) |
| --- | --- | --- | --- |
| `TC-AUDIT-01` | Clean Delivery Audit (All 10 Checks, POSIX Portable) | `bash scripts/delivery-audit.sh` (Step 4.10) | **Given** tracked + non-gitignored untracked files (`git ls-files --cached --others --exclude-standard`). **When** executed on macOS `bash 3.2` / BSD `grep` and Linux CI. **Then** exit code is `0` with zero failures across: (1) secrets, (2) concrete personal paths (`/(Users\|home)/[A-Za-z0-9_-]...`), (3) local proxies, (4) backdoors/obfuscation/auto-post, (5) `src/core/` & `src/worker/` decoupling + zero `pglite` under `src/`, (6) zero Redis/BullMQ, (7) zero tracked/unignored binaries or `.env*` leaks under `artifacts/`/`portfolio-media/`/`docs/orca-runs/`, (8) `.env.example` safety, (9) BYOK Web Storage ban, (10) English-only (zero CJK) & zero private business/third-party marketplace vocabulary. |
| `TC-AUDIT-02` | Standalone Production Build Hygiene | `npm run typecheck && npm run lint && npm run build` | **Given** complete application source. **When** running typecheck, lint, and production build. **Then** all three exit `0`, `.next/standalone/server.js` exists, `poweredByHeader` is disabled, and `next.config.ts` sets `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `X-Frame-Options: DENY`. |
| `TC-AUDIT-03` | Visual QA Screenshots (18 Exact ASCII Files: 12 Desktop + 6 Mobile) | `artifacts/ui-shots/signalflow-mvp/` (Step 4.10) | **Given** built server running on `127.0.0.1:3101`. **When** `npm run media:capture` runs. **Then** gitignored `artifacts/ui-shots/signalflow-mvp/` contains all **18 exact non-empty pure-ASCII PNGs**: **12 Desktop (`1440x900`)** — `desktop-overview-light.png`, `desktop-overview-dark.png`, `desktop-monitors-light.png`, `desktop-monitors-dark.png`, `desktop-competitors-light.png`, `desktop-competitors-dark.png`, `desktop-triage-light.png`, `desktop-triage-dark.png`, `desktop-pipeline-light.png`, `desktop-pipeline-dark.png`, `desktop-workspace-light.png`, `desktop-workspace-dark.png`; **6 Mobile (`390x844`)** — `mobile-overview-light.png`, `mobile-overview-dark.png`, `mobile-triage-light.png`, `mobile-triage-dark.png`, `mobile-pipeline-light.png`, `mobile-pipeline-dark.png`. |
| `TC-AUDIT-04` | Local Portfolio Media Deliverables (`2880x1800` & `ffprobe` Validated) | `portfolio-media/` (Step 4.10) | **Given** `npm run media:capture` completes on `127.0.0.1:3101`. **When** inspecting gitignored `portfolio-media/`. **Then** all 5 required assets exist and are non-empty: `card4-cover-light.png` (`2880x1800` px from `1440x900` @ `2x` DPR), `card4-cover-dark.png` (`2880x1800` px from `1440x900` @ `2x` DPR), `card4-architecture-qa.png`, `card4-demo-video.mp4` (`ffprobe` confirms `codec_name=h264`, `pix_fmt=yuv420p`, `width=1280`, `height=720`, `duration > 0`, `+faststart`), and `showcase-copy.md` (clean English, zero private/marketplace terms). |
| `TC-AUDIT-05` | Self-Host Docker & CI Workflow Readiness | `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml` | **Given** repository root infra configs. **When** inspected. **Then** `Dockerfile` defines 4 targets (`deps`, `builder`, `web`, `worker`) pinned to `node:22-alpine` and port `3101`; `docker-compose.yml` defines 4 services (`postgres`, one-shot `migrate`, `web`, `worker`, zero Redis); `.github/workflows/ci.yml` defines 3 jobs (`quality-and-audit`, `unit-and-postgres-integration` with `postgres:16-alpine`, `build-and-playwright` with `npx playwright install --with-deps chromium`). |
| `TC-AUDIT-06` | Git Hygiene & Zero Committed Binaries/Secrets | `git status --ignored` | **Given** repository after Step 4.10. **When** checking tracked and untracked files. **Then** `artifacts/` and `portfolio-media/` are strictly gitignored, zero `.env` (other than `.env.example`), `*.pem`, or `*.key` files are tracked or exposed, zero binary media files exist under `docs/orca-runs/`, and zero auto `git push` occurred. |

---

## 4. Executable Test File Blueprint (Steps 4.1 — 4.10 Complete Traceability)

| # | Planned Test / Verification Artifact | Layer | Covered `TC-*` IDs | Milestone |
| :---: | --- | --- | --- | :---: |
| 1 | `tests/unit/shared-primitives.test.ts` | Unit (Vitest) | `TC-UNIT-01`, `TC-UNIT-15` | Step 4.1 |
| 2 | `tests/unit/storage-parity.test.ts` | Unit + PGlite Parity | `TC-UNIT-11`, `TC-UNIT-16` | Step 4.2 |
| 3 | `tests/unit/credits-guardrails.test.ts` | Unit + Concurrency (`Memory` + `PGlite`) | `TC-UNIT-02`, `TC-UNIT-03`, `TC-UNIT-04`, `TC-UNIT-05`, `TC-UNIT-06` | Step 4.3 |
| 4 | `tests/unit/queue-engine.test.ts` | Unit + Queue (`Memory` + `PGlite`) | `TC-UNIT-08`, `TC-UNIT-09`, `TC-UNIT-10` | Step 4.3 |
| 5 | `tests/unit/rbac-ssrf.test.ts` | Unit + Security (RBAC Matrix + Real Loopback TLS) | `TC-UNIT-07`, `TC-UNIT-18` | Step 4.3 |
| 6 | `tests/integration/pg-concurrency.test.ts` | Integration (`postgres:16-alpine`) | `TC-INT-01`, `TC-INT-02` | Step 4.3 |
| 7 | `tests/unit/monitors-analytics.test.ts` | Unit (`Memory` + `PGlite`) | `TC-UNIT-16`, `TC-UNIT-19` | Step 4.4 |
| 8 | `tests/unit/connectors-processor.test.ts` | Unit | `TC-UNIT-05`, `TC-UNIT-08`, `TC-UNIT-16`, `TC-UNIT-19` | Step 4.4 |
| 9 | `tests/unit/worker-runner.test.ts` | Unit | `TC-UNIT-12` | Step 4.4 |
| 10 | `tests/unit/ai-triage-byok.test.ts` | Unit + BYOK Refund (`SafeTransport`) | `TC-UNIT-04`, `TC-UNIT-15`, `TC-EVAL-06` | Step 4.5 |
| 11 | `tests/unit/crm-export.test.ts` | Unit + Export Safety (`Memory` + `PGlite`) | `TC-UNIT-13`, `TC-UNIT-14` | Step 4.5 |
| 12 | `tests/unit/api-route-handlers.test.ts` | Unit (Real Route Handlers, No `src/` Mocks) | `TC-UNIT-16`, `TC-UNIT-17`, `TC-API-01`..`TC-API-12` (handler level), `TC-EVAL-06` | Step 4.6 |
| 13 | `tests/unit/byok-client-boundary.test.ts` | Unit + Static Boundary | `TC-UNIT-15` | Step 4.7 |
| 14 | Pages 4–6 build gate (`/triage`, `/pipeline`, `/workspace`) | `typecheck + lint + test:unit + build` | Interactive flows verified in `TC-UI-01`, `TC-UI-08`..`TC-UI-12` | Step 4.8 |
| 15 | `tests/pages/app-shell.page.ts` | Playwright POM | `TC-UI-01`..`TC-UI-12` | Step 4.9 |
| 16 | `tests/pages/overview.page.ts` | Playwright POM | `TC-UI-01`, `TC-UI-02`, `TC-UI-03` | Step 4.9 |
| 17 | `tests/pages/monitors.page.ts` | Playwright POM | `TC-UI-05`, `TC-UI-06` | Step 4.9 |
| 18 | `tests/pages/competitors.page.ts` | Playwright POM | `TC-UI-07` | Step 4.9 |
| 19 | `tests/pages/triage.page.ts` | Playwright POM | `TC-UI-08` | Step 4.9 |
| 20 | `tests/pages/pipeline.page.ts` | Playwright POM | `TC-UI-09` | Step 4.9 |
| 21 | `tests/pages/workspace.page.ts` | Playwright POM | `TC-UI-04`, `TC-UI-10`, `TC-UI-11`, `TC-UI-12` | Step 4.9 |
| 22 | `tests/e2e/full-saas-flows.spec.ts` | Playwright Layer 1 (UI E2E) | `TC-UI-01`..`TC-UI-12` | Step 4.9 |
| 23 | `tests/api/contract-security.spec.ts` | Playwright Layer 2 (API) | `TC-API-01`..`TC-API-12` | Step 4.9 |
| 24 | `tests/evals/ai-triage-evals.spec.ts` | Playwright Layer 3 (AI Evals) | `TC-EVAL-01`..`TC-EVAL-06` | Step 4.9 |
| 25 | `scripts/delivery-audit.sh`, `scripts/capture-portfolio-media.ts`, `.github/workflows/ci.yml` | Audit, Media QA & CI | `TC-AUDIT-01`..`TC-AUDIT-06` | Step 4.10 |

---

## 5. Anti-Regression & No-Mock-Theater Rules

To guarantee every green test reflects genuine runtime integrity rather than mock theater, the following mocking boundaries are **strictly enforced**:

1. **Unit & Dual-Storage Parity (`tests/unit/`)**:
   - **MUST be real**: Generated SQL migrations (`drizzle/0000_initial.sql`) executed on `@electric-sql/pglite` (not mocked query builders); `AsyncMutex` + `structuredClone` rollback in `MemoryStorageAdapter`; `CreditService` cap/rollover/CAS math; `QueueEngine` fencing & retry state transitions; `validateExternalUrl` CIDR parsing; `sanitizer.ts` literal scrubbing; `crm/export.ts` CSV quoting; real Next.js Route Handlers invoked via standard `Request`/`Response` objects.
   - **Mandatory Dual-Storage Parameterization**: `storage-parity.test.ts`, **`credits-guardrails.test.ts`**, **`queue-engine.test.ts`**, **`monitors-analytics.test.ts`**, and **`crm-export.test.ts`** MUST execute parameterized against **BOTH** `MemoryStorageAdapter` and `PostgresStorageAdapter` (`@electric-sql/pglite`).
   - **Allowed fakes**: `FakeClock` for deterministic UTC rollover/expiry/backoff; dependency-injected DNS resolver & `SafeTransport` **strictly underneath `safeFetch`** for deterministic offline SSRF/BYOK fault simulation (zero outbound internet calls in unit tests).
   - **Real Loopback Transport**: `TC-UNIT-07` MUST include a real `node:https` loopback TLS server test using an ephemeral runtime-generated self-signed certificate inside `os.tmpdir()` (zero committed static private keys) exercising `createPinnedLookup` (`{ all: false }` and `{ all: true }`).
   - **Forbidden**: Never inject a high-level `FetchFn` that bypasses `safeFetch`; never use `vi.mock` / `jest.mock` on any `src/core/**` or `src/lib/**` module inside `tests/unit/api-route-handlers.test.ts`.
2. **PostgreSQL Integration (`tests/integration/`)**:
   - **MUST be real**: Multi-connection `pg.Pool` connected to live `postgres:16-alpine` with applied Drizzle migrations and seeded tenants.
   - **Zero mocks permitted**: Never stub transactions, row locks, or pool connections.
3. **Playwright Layer 1 — UI E2E (`tests/e2e/`)**:
   - **MUST be real**: Built Next.js server on `http://127.0.0.1:3101` (`STORAGE_DRIVER=memory`), real React hydration, real Recharts rendering, real SSE streams, real browser cookies/downloads, real reload persistence.
   - **Forbidden**: Do **not** use `page.route()` to stub or intercept `/api/**` business endpoints.
4. **Playwright Layer 2 — API Contract & Security (`tests/api/`)**:
   - **MUST be real**: Live HTTP requests against `http://127.0.0.1:3101/api/**` isolated via `x-demo-session-id`.
   - **Forbidden**: Never bypass RBAC, tenant scoping, rate limiting, idempotency keys, SSRF validation, or CSV escaping; never weaken assertions from exact status codes to ranges.
5. **Playwright Layer 3 — AI Output Evals (`tests/evals/`)**:
   - **MUST be real**: Real SSE stream parsing from `POST /api/signals/[id]/triage/stream` in Zero-Key mode plus live pre-flight BYOK SSRF rejection (`422 SSRF_BLOCKED`).
   - **Forbidden**: Never add a production SSRF bypass flag, mock endpoint, or hidden test header to simulate upstream BYOK failures over HTTP.
6. **Delivery Audit (`scripts/delivery-audit.sh`)**:
   - **MUST be real**: Scans the full live set of tracked and non-gitignored untracked files using POSIX-portable tools (`bash 3.2`, BSD `grep -E`, `node -e`).
   - **Forbidden**: Never add blanket directory ignores or disable checks to silence leaks, personal paths, forbidden imports, or non-English/private-business strings.

---

## 6. Step 3C Revision Closure Log (`TCOV-01`..`TCOV-07` & `TSEC-01`..`TSEC-14`)

| Finding ID | Severity | Summary of Applied Contract Revision | Updated Sections / `TC-*` IDs |
| :---: | :---: | --- | --- |
| `TCOV-01` | `BLOCKER` | Split `TC-API-06` into 3 isolated `x-demo-session-id` sessions (Cap, Balance Exhaustion via 30 `web_community` runs in `MetricForge`, Rate Limit with `Retry-After` / `X-RateLimit-Limit` / `X-RateLimit-Remaining: 0`); removed non-existent balance-reset phrasing. | `TC-API-06` (Sec. 3.3) |
| `TCOV-02` | `BLOCKER` | Reordered `TC-API-09` cleanly: untriaged `approve-reply` (`400`) -> triaged unpromoted invalid `approve-reply` (`400`) -> `promote` twice (`201` -> `200 alreadyPromoted: true`) -> valid `approve-reply` (`200`) + `GET /api/leads/<leadId>` snapshot sync check. | `TC-API-09` (Sec. 3.3) |
| `TCOV-03` | `MAJOR` | Whitelisted strictly two local-only host guards (PGlite Node `v26` + `pg-concurrency.test.ts` unset `DATABASE_URL`) and required both to hard-fail unconditionally when `process.env.CI === 'true'`. | Sec. 1, Sec. 2 (Gates 3, 4), `TC-UNIT-01`, `TC-INT-01`, `TC-INT-02` |
| `TCOV-04` | `MAJOR` | Added `TC-UNIT-17` covering Postgres-mode Route Handler security gates (`/api/health` scrubbed `503`, `sf_pg_ctx` + zero `MemoryWorld` + no `next/headers`, `POST /api/session/reset` `403`/`Owner` gate, `POST /api/jobs/process` `403` gate, `Cache-Control: private, no-store`). | `TC-UNIT-17` (Sec. 3.1), Sec. 4 (Row 12) |
| `TCOV-05` | `MAJOR` | Added `TC-UNIT-18` (exhaustive RBAC matrix), `TC-UNIT-19` (Overview KPIs, Competitor Radar, monitor CRUD, `http_feed` disable pre-flight, 5 demo connectors, `http_feed` parsing, `QueueProcessor` faults/abort), and extended `TC-API-07` to cover `PATCH` and `run` pre-flight. | `TC-UNIT-18`, `TC-UNIT-19` (Sec. 3.1), `TC-API-07` (Sec. 3.3), Sec. 4 (Rows 5, 7, 8) |
| `TCOV-06` | `MAJOR` | Locked `>= 1` untriaged signal per core source in `TC-UNIT-11`; added 6-page Dark-mode cleanliness & Overview chart SVG bounds in `TC-UI-01`/`TC-UI-12`; required deterministic idle-stop poll check in `TC-UI-05` and `page.request.post(...?mode=enqueue_only)` in `TC-UI-06`; locked 18 exact ASCII filenames in `TC-AUDIT-03` and `2880x1800` + `ffprobe` validation in `TC-AUDIT-04`. | `TC-UNIT-11`, `TC-UI-01`, `TC-UI-05`, `TC-UI-06`, `TC-UI-12`, `TC-AUDIT-03`, `TC-AUDIT-04` |
| `TCOV-07` | `MINOR` | Added `PLAYWRIGHT_CHROME_CHANNEL=chrome` fallback & `webServer` settings to Gate 6; added explicit Step 4.8 and Step 4.10 rows to Sec. 4; added `commit` UTC rollover (`TC-UNIT-03`), `text/html` & `request.signal` & `409 TRIAGE_IN_PROGRESS` (`TC-EVAL-06`), external link guard (`TC-UI-01`/`TC-UI-08`), and `lead-notes-textarea` anchor (`TC-UI-09`). | Sec. 2 (Gate 6), `TC-UNIT-03`, `TC-UI-01`, `TC-UI-08`, `TC-UI-09`, `TC-EVAL-06`, Sec. 4 (Rows 14, 25) |
| `TSEC-01` | `BLOCKER` | Added `10`-way `Promise.all` races on `executeIdempotent` (plus cross-tenant & cross-scope key reuse across all 4 idempotent routes), `10`-way rate-limit burst, `Promise.all([retryJob, retryJob])`, `Promise.all([cancelJob, claimNextJob])`, and `20`-way `monthly_credit_cap` race in `TC-INT-02`. | `TC-UNIT-05`, `TC-UNIT-06`, `TC-UNIT-10`, `TC-INT-02`, `TC-API-05` |
| `TSEC-02` | `BLOCKER` | Added `QueueProcessor`/`failJob` retryable attempt `1` backoff (stays `reserved`), attempt `3 === max_attempts` `dead_letter` + refund, permanent error immediate refund, and post-reclaim stale-worker `STALE_LEASE_CONFLICT` (`409`) resurrection block. | `TC-UNIT-08`, `TC-UNIT-09`, Sec. 4 (Row 8) |
| `TSEC-03` | `BLOCKER` | Moved full IPv4/IPv6 CIDR matrix (including NAT64 `64:ff9b::a9fe:a9fe` & `64:ff9b:1::a00:1`) through injected `dns.lookup({ all: true })`; added multi-record DNS, trailing-dot internal hosts, octal/hex IPv4, redirect downgrade/port/4-hop limit, and `PATCH`/`run` `allowHttpFeed` pre-flight. | `TC-UNIT-07`, `TC-API-07` |
| `TSEC-04` | `BLOCKER` | Removed `"or separate sessions"` from `TC-API-11` (mandating same session / shared `StorageAdapter`) and added `TC-UNIT-17` covering Postgres-mode `POST /api/jobs/process`, `POST /api/session/reset`, `/api/health` `503`, and tampered `sf_pg_ctx`. | `TC-API-11`, `TC-UNIT-17` |
| `TSEC-05` | `BLOCKER` | Forbade high-level `FetchFn` bypass and `vi.mock`/`jest.mock` on `src/core/**` or `src/lib/**` in `api-route-handlers.test.ts`; required dual-storage parameterization (`Memory` + `PGlite`) on `credits-guardrails`, `queue-engine`, `monitors-analytics`, and `crm-export`; added real `node:https` loopback TLS test with ephemeral runtime-generated cert in `os.tmpdir()` (zero committed PEM keys); mandated CI/Node `< 25` hard-fail on PGlite guard. | Sec. 1, Sec. 5, `TC-UNIT-01`..`10`, `TC-UNIT-13`, `TC-UNIT-14`, `TC-UNIT-16`, `TC-UNIT-19`, `TC-EVAL-06` |
| `TSEC-06` | `MAJOR` | Added first-op UTC rollover tests for `refundReservation`/`commitReservation`/`sweepExpiredReservations` before any new `reserve`, plus `commitReservation`-after-`refundReservation`, `Promise.all([commitReservation, refundReservation])`, and no free `ai_triages` persistence after refund. | `TC-UNIT-03`, `TC-UNIT-04`, Sec. 4 (Row 10) |
| `TSEC-07` | `MAJOR` | Added `request.signal` abort, double-fire (`abort` + `cancel`) single-refund, post-commit `ReadableStream.cancel()` no-op, and Zero-Key mid-stream abort refund/re-triage tests. | `TC-EVAL-06` |
| `TSEC-08` | `MAJOR` | Added non-`sk-` custom gateway key (`"  custom-gw-tok+42(a)[b]  "`), `stdout`/`stderr`/`console` capture + `crm_audit_logs.metadata` scrubbing, BYOK `302` redirect (zero auth forward + refund), `200 text/html` rejection + refund, semantic/placeholder rejection + refund, and `indexedDB.databases()` check. | `TC-UNIT-15`, `TC-UI-11`, `TC-API-08`, `TC-EVAL-06` |
| `TSEC-09` | `MAJOR` | Added standalone `"\tcmd"`, standalone `"\rcmd"` (prefix check before `\r -> \n` normalization -> `"'\ncmd"`), `"\n=1+1"`, `"  @SUM(A1)"`, and `GET /api/leads/export?format=xml` -> `400`. | `TC-UNIT-14`, `TC-API-10` |
| `TSEC-10` | `MAJOR` | Added cap/balance checks on `POST /api/jobs/[id]/retry` and `POST /api/signals/[id]/triage/stream`, lowering `monthlyCreditCap` below `monthly_spent`, and both partial-update cap directions plus `0`/negative/float values in `TC-API-02`. | `TC-API-02`, `TC-API-06` |
| `TSEC-11` | `MAJOR` | Tested cross-tenant `cancel`/`retry` on both actionable and non-actionable `MetricForge` jobs (`404`, no `409` oracle), `GET /api/jobs?monitorId=<metricforge_id>` -> `[]`, export isolation, invalid `PATCH /api/session` -> `400`, and mid-flight async connector + SSE stream `resetSession` epoch cancellation. | `TC-API-03`, `TC-UNIT-16` |
| `TSEC-12` | `MINOR` | Added `TC-UNIT-18` exhaustive RBAC matrix in `rbac-ssrf.test.ts`, plus `Origin: null`, prefix-spoofed `Origin: http://127.0.0.1:3101.evil.example`, scheme-mismatched `Origin: https://127.0.0.1:3101`, and zero-cost pre-flight check in `TC-API-04`. | `TC-UNIT-18`, `TC-API-04` |
| `TSEC-13` | `MINOR` | Added `http_feed` XXE (`<!DOCTYPE>`/`<!ENTITY>`), ReDoS linear-time HTML stripping (`'<' + 'a'.repeat(50_000)` < 100ms), and mixed-case/padded dangerous URI scheme (`JaVaScRiPt:`, `data:`, `vbscript:`, `file:`) assertions. | `TC-UNIT-16` |
| `TSEC-14` | `MINOR` | Shortened all synthetic `sk-test-*` literals inside `03-test-contract.md` to strictly `< 20` chars after `sk-` (`sk-test-ui-9999`, `sk-test-api-7777`, `sk-test-eval-5555`, `sk-test-a+b(c)[d]`) so `scripts/delivery-audit.sh` Check #1 passes cleanly on `docs/orca-runs/`. | `TC-UNIT-15`, `TC-UI-11`, `TC-API-02`, `TC-API-08`, `TC-EVAL-06` |
