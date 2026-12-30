# Step 3B — Independent Security & Negative Edge-Case Review of Acceptance Test Contract (`sec-neg`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 3B — Independent Test Contract Review (`sec-neg`)
- **Target Contract**: `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`

---

## Audit Findings (`TSEC-01` .. `TSEC-14`)

### `TSEC-01` `[BLOCKER]` — Sequential-Only `Idempotency-Key`, Double-Click `retryJob`, Cancel-vs-Claim, and Rate-Limit Burst Tests Miss Real TOCTOU Concurrency Bugs
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-05`, `TC-UNIT-06`, `TC-UNIT-10`, `TC-INT-02`) & Section 3.3 (`TC-API-05`)
- **Missed Bug / Attack Scenario**:
  1. `TC-UNIT-05`, `TC-UNIT-10`, and `TC-API-05` execute `executeIdempotent` and `retryJob` sequentially ("twice"), and `TC-UNIT-06` executes rate-limit requests sequentially (`1..5`). An implementation that reads `idempotency_keys`, checks `job.retried_by_job_id === null`, or counts `rate_limit_hits` *before* acquiring `FOR UPDATE` / atomic `INSERT ... ON CONFLICT DO NOTHING` passes every sequential assertion while failing under concurrent `Promise.all` bursts: concurrent double-clicks on Retry double-bill credits and enqueue two jobs; concurrent identical `Idempotency-Key` requests double-deduct credits or crash with unhandled `23505` (`500`); concurrent `cancelJob` vs `claimNextJob` allows a job to execute for free after its reservation is refunded; and concurrent bursts bypass `rate_limit_per_minute` under PostgreSQL `READ COMMITTED`.
  2. `TC-INT-02` only tests `20` parallel `reserve` balance calls and `reclaimExpiredLeases` on `pg.Pool`, omitting parallel `monthly_credit_cap`, `Idempotency-Key`, `retryJob`, `cancelJob`-vs-`claimNextJob`, and rate-limit burst serialization on real PostgreSQL connections.
  3. `TC-API-05` tests `Idempotency-Key` only on `POST /api/monitors/[id]/run`, omitting the other three idempotent endpoints (`POST /api/monitors`, `POST /api/jobs/[id]/retry`, `POST /api/leads`) and omitting cross-tenant / cross-scope `Idempotency-Key` cache-bleed isolation (Tenant B sending the same key string as Tenant A must never receive Tenant A's cached `response_body` or a `409`).
- **Concrete Test Addition or Assertion Fix**:
  - In `TC-UNIT-05`, add a `10`-way `Promise.all` race with identical `(tenantId, scope, key, requestHash)` asserting exactly `1` credit deduction and `1` resource creation (remaining calls returning `200` replay or `409 IDEMPOTENCY_IN_PROGRESS`, zero `500`s), plus cross-tenant key reuse isolation (`Tenant A` vs `Tenant B` with identical key both return `201` independently) and scope isolation across `POST /api/monitors`, `POST /api/monitors/[id]/run` (two distinct `monitorId`s), `POST /api/jobs/[id]/retry`, and `POST /api/leads` (also reflected in `TC-API-05`).
  - In `TC-UNIT-06` and `TC-INT-02`, add a `10`-way `Promise.all` burst against `rate_limit_per_minute = 3` asserting exactly `3` allowed and `7` rejected with `429 RATE_LIMITED`.
  - In `TC-UNIT-10` and `TC-INT-02`, add `Promise.all([retryJob(deadId), retryJob(deadId)])` (asserting exactly `1` `201` new job + `1` fresh reservation and `1` `409 JOB_NOT_RETRYABLE`) and `Promise.all([cancelJob(queuedId), claimNextJob(...)])` (asserting strict mutual exclusion: either claimed + `409 JOB_NOT_CANCELABLE` with `1` active reservation, or canceled + `null` claim with `1` refund—never both), plus a `20`-way parallel `monthly_credit_cap` race in `TC-INT-02`.

---

### `TSEC-02` `[BLOCKER]` — Missing Execution-Failure Backoff & `max_attempts` Dead-Letter Refund Coverage in `QueueProcessor` / `failJob`, Plus Post-Reclaim Stale-Worker Resurrection
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-08`, `TC-UNIT-09`, `TC-UNIT-16`)
- **Missed Bug / Attack Scenario**:
  1. `TC-UNIT-09` tests `reclaimExpiredLeases` (stalled lease expiry) only. **Zero `TC-*` test cases in `03-test-contract.md` verify normal connector execution failures handled by `QueueProcessor` and `QueueEngine.failJob`!** If `failJob` fails to refund reserved credits when a job exhausts `attempts === max_attempts`, fails to refund immediately on a permanent non-retryable error (such as an `http_feed` redirect hitting `SSRF_BLOCKED` on attempt `1`), or prematurely refunds credits on retryable attempt `1 < max_attempts` (allowing retries `2..3` to execute for free), all locked `TC-*` tests still pass.
  2. `TC-UNIT-08` only tests stale fencing while the job row is still `status = 'running'` under another `workerId`. If Worker A stalls on final attempt (`attempts = 3, max_attempts = 3`), `reclaimExpiredLeases` transitions the job to `dead_letter` and refunds `res_1`, and stalled Worker A wakes up calling `completeJob(jobId, { workerId: 'w-a', attempts: 3 })` or `failJob(...)`, a fencing `WHERE` clause missing `AND status = 'running'` (when `worker_id` was not cleared or matched) will resurrect `dead_letter` to `completed` for free or trigger a double-refund attempt.
- **Concrete Test Addition or Assertion Fix**:
  - Add explicit execution-failure assertions to `TC-UNIT-08` / `TC-UNIT-09` (covering `tests/unit/queue-engine.test.ts` and `tests/unit/connectors-processor.test.ts`):
    1. Transient connector failure on `attempt 1` of `3` transitions job to `status = 'queued'` with future `run_at > now` via bounded exponential backoff and keeps reservation `status = 'reserved'` (`0` refund rows);
    2. Transient connector failure on `attempt 3` of `3` (`attempts === max_attempts`) transitions job to `status = 'dead_letter'` and atomically refunds reserved credits (`1` `refund` ledger entry, `available_balance` and same-month `monthly_spent` restored);
    3. Permanent non-retryable connector failure (e.g., `http_feed` redirect `SSRF_BLOCKED` on `attempt 1`) transitions immediately to terminal failure without re-queueing and atomically refunds reserved credits.
  - Extend `TC-UNIT-08` / `TC-UNIT-09` so that **after** `reclaimExpiredLeases` moves Worker A's expired job to `queued` (attempt `1`) or `dead_letter` + refund (attempt `3`), stalled Worker A calling `extendLease`, `completeJob`, or `failJob` with its original `(workerId: 'w-a', attempts)` throws `STALE_LEASE_CONFLICT` (`409`) and leaves `dead_letter` status, signals, and refunded balance completely unchanged.

---

### `TSEC-03` `[BLOCKER]` — SSRF CIDR Blocklist Dead-Code Blind Spot & Missing NAT64, Multi-Record DNS, and Trailing-Dot Hostname Vectors
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-07`) & Section 3.3 (`TC-API-07`)
- **Missed Bug / Attack Scenario**:
  1. Per `02-dev-plan.md` Section 2.6, `validateExternalUrl` rejects **all** raw IP literals at URL-parse time before CIDR checks run. Because `TC-UNIT-07` passes `172.16.0.1`, `192.168.1.1`, `100.100.100.200`, `[2002:7f00:0001::]`, `[fc00::1]`, `[fd00:ec2::254]`, and `[fe80::1]` only as **raw URL literals** (and only tests `10.1.2.3` and `::ffff:169.254.169.254` via DNS resolution), the vast majority of the IPv4/IPv6 CIDR blocklists are never executed by `TC-UNIT-07`—allowing broken CIDR math to pass while an attacker bypasses SSRF via a public FQDN `A`/`AAAA` record!
  2. **NAT64 (`64:ff9b::/96` and `64:ff9b:1::/48`, e.g., `64:ff9b::a9fe:a9fe` / `64:ff9b::169.254.169.254` and `64:ff9b:1::a00:1`) is completely absent** from `TC-UNIT-07` and `TC-API-07`.
  3. Multi-record DNS answers (`dns.lookup(host, { all: true })` returning `[publicIp, blockedNat64OrPrivateIp]`), trailing-dot single-label internal hostnames (`https://postgres./`, `https://localhost./` which bypass naive `hostname.includes('.')` checks), octal/hex IPv4 hostnames (`https://0177.0.0.1/`, `https://0x7f000001/`), redirect hops downgrading scheme/port (`http://...`, `https://example.com:8443/`) or exceeding the 3-hop limit (`4th` hop), and `PATCH /api/monitors/[id]` + `POST /api/monitors/[id]/run` SSRF/toggle re-validation are also omitted.
- **Concrete Test Addition or Assertion Fix**:
  - Update `TC-UNIT-07` to test every blocked IPv4 and IPv6 CIDR range **through the injected `dns.lookup(hostname, { all: true })` resolver** on a valid multi-label HTTPS URL (`https://feed.external.example/rss.xml`), asserting `422 SSRF_BLOCKED` for: `0.0.0.0`, `10.1.2.3`, `100.100.100.200` (`100.64.0.0/10`), `127.0.0.2`, `169.254.169.254`, `172.16.0.1`, `192.168.1.1`, `198.18.0.1`, `224.0.0.1`, `240.0.0.1`, `::`, `::1`, `::ffff:127.0.0.1`, `::ffff:169.254.169.254`, `::ffff:0:10.0.0.1` (`::ffff:0:0:0/96`), **NAT64 `64:ff9b::a9fe:a9fe` (`64:ff9b::/96`) and `64:ff9b:1::a00:1` (`64:ff9b:1::/48`)**, `100::1`, `2001::1` (Teredo), `2001:db8::1`, `2002:7f00:0001::` (6to4), `fc00::1`, `fd00:ec2::254`, `fe80::1`, `fec0::1`, `ff02::1`, AND a **multi-record DNS response** `[{ address: '93.184.216.34', family: 4 }, { address: '64:ff9b::a9fe:a9fe', family: 6 }]`.
  - Add URL-parse rejections for trailing-dot single-label internal hosts (`https://postgres./`, `https://localhost./`), octal/hex IPv4 literals (`https://0177.0.0.1/`, `https://0x7f000001/`), redirect hops targeting `http://` or non-443 port `https://example.com:8443/`, and a 4-hop public redirect chain (`> 3` hops -> `422 SSRF_BLOCKED`).
  - Extend `TC-API-07` to also verify SSRF-before-`HTTP_FEED_DISABLED` and toggle re-checks on `PATCH /api/monitors/[id]` and `POST /api/monitors/[id]/run` (e.g., after `Owner` disables `allowHttpFeed` on an already-created `http_feed` monitor).

---

### `TSEC-04` `[BLOCKER]` — Cross-Tenant `POST /api/jobs/process` Separate-Session Loophole & Missing `STORAGE_DRIVER=postgres` Route Security Gates
- **Section / `TC-*` Reference**: Section 3.3 (`TC-API-11`, `TC-API-04`, `TC-API-01`) & Section 4 (Row #12 `tests/unit/api-route-handlers.test.ts`)
- **Missed Bug / Attack Scenario**:
  1. `TC-API-11` specifies: *"Given queued jobs enqueued via `?mode=enqueue_only` in both `CloudPulse` and `MetricForge` (same session or separate sessions)."* In `STORAGE_DRIVER=memory`, separate sessions have completely separate `MemoryWorld` instances. If the test uses separate sessions, `TC-API-11` **passes even when `POST /api/jobs/process` completely omits `tenantId: ctx.tenantId` and drains all tenants in the shared database!**
  2. Zero `TC-*` cases in `03-test-contract.md` verify the `STORAGE_DRIVER=postgres` route security gates mandated by `02-dev-plan.md` Section 2.5:
     - `POST /api/jobs/process` returning `403 FORBIDDEN` in `postgres` mode unless `ALLOW_TEST_QUEUE_PROCESS=true`;
     - `POST /api/session/reset` returning `403 FORBIDDEN` in `postgres` mode when `ALLOW_DEMO_RESET !== 'true'` AND returning `403 FORBIDDEN` for `Analyst` and `Viewer` even when `ALLOW_DEMO_RESET=true`;
     - `GET /api/health` in `postgres` mode returning `503 SERVICE_UNAVAILABLE` with exact scrubbed message `"Database connectivity check failed"` (never leaking `DATABASE_URL` credentials/host) when `SELECT 1` fails;
     - `sf_pg_ctx` cookie tampering in `postgres` mode (forged `activeTenantId` / `activeRole` safely validated without allocating a `MemoryWorld` or escalating privileges).
- **Concrete Test Addition or Assertion Fix**:
  - In `TC-API-11`, delete `"or separate sessions"` and mandate enqueueing `MetricForge` jobs (plus an expired `MetricForge` running lease in handler unit tests) and `CloudPulse` jobs within the **exact same session / shared `StorageAdapter`**, switching active tenant to `CloudPulse`, calling `POST /api/jobs/process`, and asserting zero `MetricForge` queued or expired-lease jobs are touched.
  - Add a dedicated `TC-UNIT-17` (or explicit `STORAGE_DRIVER=postgres` assertions in `tests/unit/api-route-handlers.test.ts`) verifying: (a) `POST /api/jobs/process` -> `403 FORBIDDEN` when `STORAGE_DRIVER=postgres` and `ALLOW_TEST_QUEUE_PROCESS` is unset/`false`; (b) `POST /api/session/reset` -> `403 FORBIDDEN` when `STORAGE_DRIVER=postgres` and `ALLOW_DEMO_RESET` is unset/`false`, AND `403 FORBIDDEN` for `Analyst`/`Viewer` when `ALLOW_DEMO_RESET=true` (`200` only for `Owner`); (c) `GET /api/health` on simulated `SELECT 1` failure -> `503` with scrubbed message and zero connection-string substrings; and (d) tampered `sf_pg_ctx` cookie values never allocate `MemoryWorld` or escalate role.

---

### `TSEC-05` `[BLOCKER]` — No-Mock-Theater Vulnerabilities: `FetchFn` Bypassing `safeFetch`, Unverified `node:https` `lookup({ all: true })` Contract, Memory-Only Guardrail Execution, and Unchecked CI PGlite Guard
- **Section / `TC-*` Reference**: Section 1, Section 3.1 (`TC-UNIT-01`..`TC-UNIT-11`, `TC-UNIT-13`, `TC-UNIT-16`), Section 3.4 (`TC-EVAL-06`), & Section 5
- **Missed Bug / Attack Scenario**:
  1. `TC-EVAL-06` and Section 5 Rule 1 allow injecting a high-level `FetchFn` into `byok-client.ts`. Mocking `FetchFn` bypasses `safeFetch` entirely (skipping `validateExternalUrl` with `disallowQueryOrHash: true`, `redirect: 'error'`, `Accept-Encoding: identity`, `20_000ms` timeout, and `256 KiB` cumulative byte cap) and allows a production bug where `byok-client.ts` calls unpinned `globalThis.fetch` (DNS-rebinding TOCTOU) to pass undetected.
  2. Mocking `SafeTransport` for all tests in `TC-UNIT-07` never exercises `node:https.request` or Node 20/22/26's socket `lookup(hostname, options, callback)` contract, where Node passes `{ all: true }` and requires `callback(null, [{ address, family }])` rather than `(null, address, family)`—a notorious real-world crash (`ERR_INVALID_IP_ADDRESS`) masked 100% by transport mocks.
  3. Only `TC-UNIT-11` (`storage-parity.test.ts`) is required to run against `PostgresStorageAdapter` (`@electric-sql/pglite`). Running `TC-UNIT-02`..`10`, `TC-UNIT-13`, and `TC-UNIT-16` (`ILIKE` escaping) solely against `MemoryStorageAdapter` allows SQL defects in `PostgresStorageAdapter` (`GREATEST(0, monthly_spent - amount)`, `sweepExpiredReservations`, `executeIdempotent`, `cancelJob`, `retryJob`, `ILIKE ... ESCAPE`, `promoteSignal`, `approveReply`, and re-triage lead-snapshot reset) to pass all unit and Playwright gates (and even CI `TC-INT-01`/`02`, which only invoke 3 methods).
  4. Section 1's PGlite Node-26 skip guard does not require hard-failing when `process.env.CI === 'true'` or Node major `< 25` (risking silent `try/catch` auto-skip in CI), and Section 5 Rule 1 does not prohibit `vi.mock()` on `src/core/**` or `src/lib/**` inside `tests/unit/api-route-handlers.test.ts`.
- **Concrete Test Addition or Assertion Fix**:
  - In Section 5 Rule 1 and `TC-EVAL-06`, **forbid** injecting a `FetchFn` that replaces `safeFetch`; require `byok-client.ts` and `http-feed.ts` tests to inject `SafeTransport` + DNS resolver *underneath* `safeFetch`.
  - In `TC-UNIT-07`, add at least one real `node:https` loopback TLS server test (`https.createServer` with test-only CA trust) exercising the real `node:https` transport, verifying `createPinnedLookup` under both `{ all: false }` and `{ all: true }`, `Accept-Encoding: identity`, timeout abort, and streaming byte-cap socket destruction without mocking `SafeTransport`.
  - Require `credits-guardrails.test.ts`, `queue-engine.test.ts`, `monitors-analytics.test.ts` (`ILIKE` wildcard escaping), and `crm-export.test.ts` (`promoteSignal`, `approveReply`, re-triage lead snapshot clearing) to execute parameterized against both `MemoryStorageAdapter` and `PostgresStorageAdapter` (`PGlite`), and mandate in Section 1 & `TC-UNIT-01` that PGlite initialization failure **unconditionally fails the test** when `process.env.CI === 'true'` or Node major `< 25`.
  - In Section 5 Rule 1, explicitly ban `vi.mock` / `jest.mock` on any `src/core/**` or `src/lib/**` module inside `tests/unit/api-route-handlers.test.ts`.

---

### `TSEC-06` `[MAJOR]` — UTC Month Rollover Tested Only After `reserve()` (Masking Broken Lazy Rollover in `refund`/`commit`) & Missing `commitReservation`-After-`refundReservation` Guard
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-03`, `TC-UNIT-04`)
- **Missed Bug / Attack Scenario**:
  1. In `TC-UNIT-03` step (4), after advancing `FakeClock` from `2026-12-31T23:55:00.000Z` to `2027-01-01T00:05:00.000Z`, the scenario calls `reserve(5)` **first** and refunds the `2026-12` reservation **second**. Because `reserve(5)` already transitions `account.monthly_period` to `'2027-01'`, `TC-UNIT-03` never tests `refundReservation`, `sweepExpiredReservations`, or `commitReservation` executing as the **first** operation in the new UTC month—masking missing lazy-rollover logic inside `refund` and `commit` (`02-dev-plan.md` Step 4.3).
  2. `TC-UNIT-04` step (2) tests `refundReservation` after `commitReservation`, **but omits the reverse (`commitReservation` called after `refundReservation`, or concurrent `Promise.all([commitReservation, refundReservation])`)**. When `sweepExpiredReservations` or stream abort refunds an `ai_triage` reservation and a late stream callback invokes `commitReservation`, missing CAS verification causes negative `reserved_balance` drift or allows `AiTriageService` to persist a free `ai_triages` row after credits were refunded.
- **Concrete Test Addition or Assertion Fix**:
  - Update `TC-UNIT-03` step (4) to test two distinct rollover sequences: (4a) advance `FakeClock` to `2027-01-01T00:01:00.000Z` and invoke `refundReservation` (and in a parallel sub-case, `commitReservation`) on a `2026-12` reservation **before any `2027-01` `reserve` runs**, asserting `account.monthly_period === '2027-01'`, `account.monthly_spent === 0`, and `available_balance` restored; then (4b) reserve `5` credits in `2027-01` (`monthly_spent === 5`) and refund another `2026-12` reservation, asserting `monthly_spent` remains `5`.
  - Update `TC-UNIT-04` step (2) to also invoke `commitReservation` **after** `refundReservation` and `Promise.all([commitReservation, refundReservation])`, asserting zero negative `reserved_balance`, zero duplicate ledger rows, and asserting in `ai-triage-byok.test.ts` that if the reservation was already refunded (e.g., by expiry sweep or abort), `ai_triages` is **not** persisted for free.

---

### `TSEC-07` `[MAJOR]` — Incomplete SSE Mid-Stream Abort Refund Coverage (`request.signal` Abort, Zero-Key Abort, and Post-Commit Stream Close Safety)
- **Section / `TC-*` Reference**: Section 3.4 (`TC-EVAL-06`) & Section 3.1 (`TC-UNIT-04`)
- **Missed Bug / Attack Scenario**:
  - `02-dev-plan.md` Step 4.6 (`HR-07`) mandates wiring `ReadableStream.cancel()`, `request.signal` `abort`, and session `AbortSignal` into a single idempotent `settleOrRefundOnce()`. `TC-EVAL-06` only tests `ReadableStream.cancel()` in BYOK mode.
  - If `request.signal` abort is unwired, client disconnect while awaiting upstream BYOK response headers leaks the upstream socket and leaves credits locked until 60s expiry. Conversely, when a browser closes/cancels the SSE `ReadableStream` *after* receiving `result`/`done` (normal post-commit close), an unguarded `cancel()` handler can erroneously refund an already-committed triage, or firing *both* `request.signal` abort and `ReadableStream.cancel()` can double-fire cleanup. Zero-Key SSE mid-stream abort is also untested.
- **Concrete Test Addition or Assertion Fix**:
  - Expand `TC-EVAL-06` (`tests/unit/api-route-handlers.test.ts` & `tests/unit/ai-triage-byok.test.ts`) to assert:
    1. Aborting `request.signal` (`AbortController.abort()`) while upstream BYOK response is stalled immediately aborts the upstream request and atomically refunds the `2` reserved credits;
    2. Triggering **both** `request.signal` abort and `ReadableStream.cancel()` on the same in-flight stream writes strictly `1` `refund` ledger entry;
    3. Invoking `ReadableStream.cancel()` **after** `result`/`done` commit is a safe no-op (`status = 'committed'`, `0` refund ledger rows, persisted `ai_triages` row preserved);
    4. Aborting a **Zero-Key** triage stream mid-flight refunds the `2` credits, writes zero `ai_triages` row, and leaves the signal immediately re-triageable without `409 TRIAGE_IN_PROGRESS`.

---

### `TSEC-08` `[MAJOR]` — BYOK Sanitizer & Upstream Hardening Blind Spots: Non-`sk-` Custom Keys, Unchecked Server Logs (`stdout`/`stderr`), `302` Redirect Auth Leak, `Content-Type` Spoofing & Semantic Invariant Refunds
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-15`), Section 3.2 (`TC-UI-11`), Section 3.3 (`TC-API-08`), & Section 3.4 (`TC-EVAL-06`)
- **Missed Bug / Attack Scenario**:
  1. Every BYOK secret-scrubbing test (`TC-UNIT-15`, `TC-API-08`, `TC-EVAL-06`) uses a `sk-test-*` key matching the static `sk-[A-Za-z0-9_-]{8,}` fallback regex. If `byok-client.ts` or Route Handlers forget to pass the runtime `[xByokApiKey]` array into `sanitizeText(msg, secrets)`, all `sk-test-*` tests still pass while custom OpenAI-compatible gateway keys (vLLM/LiteLLM/Azure/custom tokens without `sk-`/`gsk_`/`AIza` prefixes) leak verbatim in `502` responses, SSE `error` frames, and server logs!
  2. Neither `TC-API-08` nor `TC-EVAL-06` captures `process.stdout.write` / `process.stderr.write` / `console.*` during Route Handler error execution to prove server logs are genuinely scrubbed (`AGENTS.md` Section 2), nor checks `crm_audit_logs.metadata` alongside `credit_ledger.metadata`.
  3. `TC-EVAL-06` omits BYOK upstream `302` redirect (must abort via `redirect: 'error'` without forwarding `Authorization` header to redirect `Location`, and refund credits), unexpected `200 OK` with `Content-Type: text/html` (must reject and refund), and BYOK LLM JSON failing semantic intent-to-priority consistency (`intentScore: 95` with `priority: 'low'`) or banned-placeholder checks (`"TODO"` -> must reject and refund, never persist). `TC-UI-11` also omits checking `IndexedDB`.
- **Concrete Test Addition or Assertion Fix**:
  - In `TC-UNIT-15`, `TC-API-08`, and `TC-EVAL-06`, test an arbitrary non-`sk-`/`gsk_`/`AIza` custom key containing whitespace and regex metacharacters (e.g., `"  custom-gw-tok+42(a)[b]  "`), asserting zero raw, `.trim()`, or `encodeURIComponent()` substrings appear in HTTP responses/headers, SSE frames, captured `stdout`/`stderr`/`console` logs, `credit_ledger.metadata`, or `crm_audit_logs.metadata`.
  - In `TC-EVAL-06`, add `SafeTransport` fault cases for `302` redirect (verifying zero follow-up request / zero `Authorization` leak + `2`-credit refund), `200 text/html` `Content-Type` mismatch (rejected + refunded), and BYOK payload violating intent-to-priority invariants or banned placeholders (rejected + refunded, zero `ai_triages` row persisted).
  - In `TC-UI-11`, add `indexedDB.databases()` verification alongside `localStorage`, `sessionStorage`, `document.cookie`, and `location.href`.

---

### `TSEC-09` `[MAJOR]` — CSV Formula Injection Normalization-Order Bug Trap on Standalone Leading `\r` and `\t`
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-14`) & Section 3.3 (`TC-API-10`)
- **Missed Bug / Attack Scenario**:
  - `02-dev-plan.md` Section 2.6 states: *"Normalize `\r\n`/`\r` inside cells to `\n`; prefix `'` whenever `/^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/` matches"*. If `\r` is normalized to `\n` **before** evaluating that regex, any cell starting with standalone `\r` without a trailing `=`/`+` (e.g., `"\rcmd"` or `"\r123"`) becomes `"\ncmd"` and **bypasses formula neutralization completely** because `\n` is absent from `[=+\-@|\t\r...]`.
  - Because `TC-UNIT-14` only tests `"\r+1"` and `"\t=1"` (both containing `+` or `=`), it fails to detect broken standalone `\r` and `\t` handling! `TC-API-10` also omits testing `@`, `\t`, `\r`, leading space `" =1"`, and invalid `?format=xml` (`400 VALIDATION_ERROR`) at the HTTP layer.
- **Concrete Test Addition or Assertion Fix**:
  - Add standalone `"\tcmd"` (must serialize as `"'\tcmd"`) and standalone `"\rcmd"` (must check formula prefix before `\r -> \n` normalization or include `\n`, serializing as `"'\ncmd"`), plus `"\n=1+1"` and `"  @SUM(A1)"` across `companyOrHandle`, `title`, `notes`, `nextAction`, and `approvedReplySnapshot` in `TC-UNIT-14` and `TC-API-10`.
  - In `TC-API-10`, also assert `GET /api/leads/export?format=xml` returns `400 VALIDATION_ERROR`.

---

### `TSEC-10` `[MAJOR]` — Missing Cap/Balance Guardrail Checks on `jobs/[id]/retry` & `signals/[id]/triage/stream`, Plus Lowered Monthly-Cap & Two-Way Partial Settings Validation
- **Section / `TC-*` Reference**: Section 3.3 (`TC-API-06`, `TC-API-02`)
- **Missed Bug / Attack Scenario**:
  - `TC-API-06` exercises `422 PER_RUN_CAP_EXCEEDED`, `422 MONTHLY_CAP_EXCEEDED`, and `402 INSUFFICIENT_CREDITS` solely on `POST /api/monitors/[id]/run`. If `POST /api/jobs/[id]/retry` or `POST /api/signals/[id]/triage/stream` bypasses cap checks or mishandles pre-stream `402`/`422` JSON responses, `TC-API-06` still passes.
  - Lowering `monthlyCreditCap` via `PATCH /api/workspace/settings` below already-consumed `monthly_spent` (e.g., `monthly_spent = 12`, Owner lowers `monthlyCreditCap = 10`) and attempting a new reservation is untested, and `TC-API-02` (d) does not explicitly require testing both partial-update directions (`{ perRunCreditCap }` > existing `monthlyCreditCap` AND `{ monthlyCreditCap }` < existing `perRunCreditCap`) plus `0`/negative/non-integer settings values.
- **Concrete Test Addition or Assertion Fix**:
  - Extend `TC-API-06` to verify `422 PER_RUN_CAP_EXCEEDED`, `422 MONTHLY_CAP_EXCEEDED`, and `402 INSUFFICIENT_CREDITS` across `POST /api/jobs/[id]/retry` and `POST /api/signals/[id]/triage/stream` (confirming `triage/stream` returns canonical JSON `402`/`422` with `0` credit change before opening SSE), plus verifying that lowering `monthlyCreditCap` below current `monthly_spent` blocks subsequent reservations with `422 MONTHLY_CAP_EXCEEDED`.
  - In `TC-API-02` (d), explicitly assert `400 VALIDATION_ERROR` for both `{ perRunCreditCap: 501 }` (against existing `monthlyCreditCap: 500`) and `{ monthlyCreditCap: 10 }` (against existing `perRunCreditCap: 25`), as well as `0`, negative (`-1`), and float (`2.5`) cap/rate-limit inputs.

---

### `TSEC-11` `[MAJOR]` — Cross-Tenant `409`-vs-`404` Status-Oracle Leak, Cross-Tenant Filter/Export Leakage, and `Reset Demo` Mid-Flight Continuation Race
- **Section / `TC-*` Reference**: Section 3.3 (`TC-API-03`) & Section 3.1 (`TC-UNIT-10`, `TC-UNIT-16`)
- **Missed Bug / Attack Scenario**:
  1. In `TC-API-03`, testing cross-tenant `cancel` or `retry` against only one `MetricForge` job state misses either a `409`-before-`404` status-oracle leak (when the cross-tenant job is `completed`) or silent cross-tenant mutation (when the cross-tenant job is `queued` or `dead_letter`). `TC-API-03` also omits `GET /api/jobs?monitorId=<metricforge_monitor_id>`, `GET /api/leads/export` tenant isolation, zero-reservation verification on cross-tenant `triage/stream`, and `PATCH /api/session` with forged `activeTenantId` / `activeRole`.
  2. In `TC-UNIT-16`, `resetSession` is checked when a `drainTimer` is pending, but if a connector job or SSE triage stream is **already mid-execution** (`drainTimer` already fired, awaiting async I/O) when `POST /api/session/reset` runs, post-`await` or `finally` continuations that fail to check `entry.epoch === capturedEpoch` / `abortSignal.aborted` can schedule new timers or write onto the fresh session.
- **Concrete Test Addition or Assertion Fix**:
  - Strengthen `TC-API-03` to test cross-tenant `cancel` and `retry` on **both** actionable (`queued` / `dead_letter`) and non-actionable (`completed`) `MetricForge` jobs (all returning `404 NOT_FOUND` while confirming in `MetricForge` that the actionable jobs were untouched), assert `0` credit/reservation change on cross-tenant `triage/stream`, assert `GET /api/jobs?monitorId=<metricforge_monitor_id>` returns `[]`, assert `GET /api/leads/export` contains zero `MetricForge` leads, and assert `PATCH /api/session` with invalid `activeTenantId` or `activeRole` returns `400 VALIDATION_ERROR`.
  - Strengthen `TC-UNIT-16` to invoke `resetSession` while an async connector promise AND an active SSE triage stream are **mid-execution** and resolve/reject *after* `resetSession`, asserting zero state mutations, zero ledger entries, and zero rescheduled drain timers on the swapped `epoch + 1` session.

---

### `TSEC-12` `[MINOR]` — Missing Unit-Level RBAC Matrix in `rbac-ssrf.test.ts`, Same-Origin `Origin: null` / Prefix-Spoof Vectors, and Pre-Flight `403` Zero-Cost Check
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-07`), Section 3.3 (`TC-API-04`), & Section 4 (Row #5)
- **Missed Bug / Attack Scenario**:
  - Section 4 Row #5 maps `tests/unit/rbac-ssrf.test.ts` solely to `TC-UNIT-07`, which tests SSRF only and has **zero RBAC assertions**, leaving `src/core/tenant/rbac.ts` without a locked unit test at Step 4.3.
  - `TC-API-04` tests `Origin: https://evil.example` only, missing `Origin: null` (sandboxed-iframe CSRF) and prefix-spoofed `Origin: http://127.0.0.1:3101.evil.example` / scheme-mismatched `Origin: https://127.0.0.1:3101` (which bypass substring/startsWith Host checks), and does not assert that `403` denials short-circuit before recording rate-limit hits or credit reservations.
- **Concrete Test Addition or Assertion Fix**:
  - Add exhaustive `Role x Permission` matrix assertions (`Owner`, `Analyst`, `Viewer`, including Postgres-mode `session:reset` `Owner`-only gate) to `TC-UNIT-07` (or `TC-UNIT-07B`) in `tests/unit/rbac-ssrf.test.ts`.
  - Extend `TC-API-04` to assert `403 FORBIDDEN` for `Origin: null`, `Origin: http://127.0.0.1:3101.evil.example`, and `Origin: https://127.0.0.1:3101`, and verify `X-RateLimit-Remaining` and `availableBalance` remain unchanged after `403` responses.

---

### `TSEC-13` `[MINOR]` — `http_feed` XXE Payload, ReDoS Linear-Time HTML Stripping, and Mixed-Case Dangerous URI Schemes Not Explicitly Tested
- **Section / `TC-*` Reference**: Section 3.1 (`TC-UNIT-16`)
- **Missed Bug / Attack Scenario**:
  - `02-dev-plan.md` Step 4.4 mandates XXE-safe RSS/Atom parsing, linear-time non-backtracking HTML tag stripping, and `https:`/`http:` item URL sanitization. `TC-UNIT-16` does not test `<!DOCTYPE ... <!ENTITY xxe SYSTEM "file:///etc/passwd">>` XML entity injection, pathological unclosed HTML (`'<' + 'a'.repeat(50_000)`) that stalls backtracking regexes, or mixed-case/whitespace-padded dangerous URIs (`JaVaScRiPt:alert(1)`, `  data:text/html,1`, `vbscript:x`, `file:///etc/passwd`).
- **Concrete Test Addition or Assertion Fix**:
  - Extend `TC-UNIT-16` (`tests/unit/connectors-processor.test.ts`) to assert: (a) RSS/Atom XML with `<!DOCTYPE>` / external `<!ENTITY>` never expands local files or external entities; (b) stripping HTML on `'<' + 'a'.repeat(50_000)` completes in `< 100ms`; and (c) mixed-case/padded `JaVaScRiPt:`, `data:`, `vbscript:`, and `file:` item URLs are discarded or replaced with the validated `https:` feed URL.

---

### `TSEC-14` `[MINOR]` — Synthetic `sk-test-*` Literals in `03-test-contract.md` Exceed 20 Trailing Characters Outside `tests/`, Colliding with `scripts/delivery-audit.sh` Check #1
- **Section / `TC-*` Reference**: Section 3.2 (`TC-UI-11`), Section 3.3 (`TC-API-08`), & Section 3.5 (`TC-AUDIT-01`)
- **Missed Bug / Attack Scenario**:
  - `02-dev-plan.md` Step 4.10 Check #1 scans all tracked and non-gitignored files (`git ls-files --cached --others --exclude-standard`, which includes `docs/orca-runs/**`) for `sk-[A-Za-z0-9_-]{20,}`, exempting `sk-test-` fixtures **strictly inside `tests/`**.
  - `03-test-contract.md` `TC-UI-11` and `TC-API-08` contain `sk-test-*` strings with `24` and `21` characters after `sk-` directly inside `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`, which will cause `bash scripts/delivery-audit.sh` (`TC-AUDIT-01`) to fail at Step 4.10 (or tempt an implementer to weaken Check #1 exclusions).
- **Concrete Test Addition or Assertion Fix**:
  - Shorten synthetic key examples written inside `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UI-11`, `TC-API-08`, `TC-EVAL-06`) to `< 20` characters after `sk-` (e.g., `sk-test-ui-9999`, `sk-test-api-7777`, `sk-test-eval-5555`), keeping `>= 20`-char secret fixtures strictly inside `tests/**/*.ts` so `scripts/delivery-audit.sh` Check #1 remains strict outside `tests/`.

VERDICT: REVISE
