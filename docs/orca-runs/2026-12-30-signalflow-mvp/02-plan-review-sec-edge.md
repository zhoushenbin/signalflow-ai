# Step 2B — Adversarial Security, Concurrency & Edge-Case Plan Review (`sec-edge`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 2B — Independent Read-Only Adversarial Plan Review (`sec-edge`)
- **Target Plan**: `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`
- **Truth Sources**: `AGENTS.md`, `INITIAL_BRIEF.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/00-baseline.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`

---

## Executive Summary

An independent zero-context adversarial review of `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` across all five audit domains (credit accounting & concurrency, transactional queue & fencing, multi-tenant isolation & server-side RBAC across all 25 endpoints, BYOK zero-leakage & SSRF bypasses, and HITL/CSV/clean-delivery hygiene) identified **11 concrete defects and architectural loopholes**:
- **5 `[BLOCKER]` (`P0`)**: DNS-rebinding TOCTOU & port/IPv6/size SSRF bypasses (`SEC-01`), permanent orphaned `reserved_balance` & concurrent double-charge race on SSE AI triage (`SEC-02`), cross-tenant job execution/data leak on `POST /api/jobs/process` & IDOR state oracle (`SEC-03`), concurrent `Idempotency-Key` & double-click manual retry double-billing (`SEC-04`), and tracked repository clean-delivery hygiene gaps in `INITIAL_BRIEF.md`, `.gitignore`, and `scripts/delivery-audit.sh` (`SEC-05`).
- **5 `[MAJOR]` (`P1`)**: `Reset Demo` race against in-flight memory timers and SSE streams (`SEC-06`), cross-month refund underflow/cap bypass & multi-tenant batch sweeper deadlocks (`SEC-07`), unenforced/untoggleable `allow_http_feed` guardrail & stored XSS via ingested feed `signal.url` (`SEC-08`), BYOK secret leakage via unescaped regex metacharacters & unvalidated `x-byok-model` persistence (`SEC-09`), and rate-limiter rollback/TOCTOU bypass, session LRU eviction DoS & missing PostgreSQL startup seed (`SEC-10`).
- **1 `[MINOR]` (`P2`)**: CSV semicolon-locale delimiter splitting, additional formula prefixes, and HITL reply snapshot desynchronization (`SEC-11`).

---

## Detailed Adversarial Findings

### `SEC-01` `[BLOCKER]` — DNS Rebinding TOCTOU, Unrestricted Ports, Missing IPv6 Translation Prefixes & Unbounded BYOK Stream Size in SSRF Guard

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.6 (*Frozen Security & Safety Invariants — SSRF Defense (`src/core/shared/ssrf.ts`) & BYOK Zero-Leakage*)
  - Step 4.3 (`src/core/shared/ssrf.ts`)
  - Step 4.4 (`src/core/connectors/http-feed.ts`)
  - Step 4.5 (`src/core/ai/byok-client.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **DNS Rebinding TOCTOU**: `validateExternalUrl` resolves hostnames pre-flight via `dns.lookup(hostname, { all: true })`, and `safeFetch` / `byok-client.ts` then invokes global `fetch()`, which executes a **second** independent DNS lookup when opening the TCP socket. An attacker-controlled `TTL=0` DNS record returning a public IP on lookup #1 and `127.0.0.1`, `169.254.169.254`, or an internal Docker network IP (`172.18.0.x`) on lookup #2 completely bypasses the pre-flight check—and in BYOK mode issues an authenticated POST inside the internal network.
  2. **Unrestricted Ports**: Section 2.6 specifies `https:` scheme only but omits port restrictions, allowing external callers to use `POST /api/monitors` (`targetUrl: "https://host.example:5432"`) or `x-byok-base-url` as an outbound TCP/TLS port scanner against arbitrary non-443 ports.
  3. **Missing IPv6 Translation Ranges & Internal Single-Label Hostnames**: Section 2.6 lists `::ffff:0:0/96` and `64:ff9b::/96` but omits `::/96` (deprecated IPv4-compatible `::127.0.0.1`), `::ffff:0:0:0/96` (SIIT IPv4-translated), `64:ff9b:1::/48` (RFC 8215 local-use NAT64), `2002::/16` (6to4, which embeds IPv4 in bits 16..47 such as `2002:7f00:0001::` for `127.0.0.1` and `2002:a9fe:a9fe::` for `169.254.169.254`), `2001::/32` (Teredo), `100::/64`, `fec0::/10`, and single-label Docker Compose container names (`https://postgres/`, `https://web/`, `https://worker/`).
  4. **BYOK URL Smuggling & Unbounded Response/Decompression Bomb DoS**: `x-byok-base-url` does not reject query strings or fragments (so appending `/chat/completions` to `https://attacker.example/hook?x=` smuggles the path into a query param) and specifies **zero** response byte limit (unlike `http_feed`'s `1 MiB` limit), allowing a rogue BYOK server to stream gigabytes within `20_000ms` and OOM-crash the web server. Similarly, if `http_feed` enforces `1 MiB` via `Content-Length` rather than decompressed body chunks, a `10 KiB` gzip bomb decompresses to `1 GiB` in RAM.
- **Concrete Defense / Plan Fix**:
  - Eliminate DNS TOCTOU by performing IP validation inside the socket connection's custom `lookup` callback (e.g., `node:https` request with custom `lookup` or Undici `Agent({ connect: { lookup } })`) so only validated globally routable public IPs are ever dialed while preserving TLS SNI (`servername`).
  - Enforce `url.port === '' || url.port === '443'`, reject raw IP literals and single-label hostnames (require a valid multi-label FQDN), reject non-empty `url.search` / `url.hash` on `x-byok-base-url`, and add `::/96`, `::ffff:0:0:0/96`, `64:ff9b:1::/48`, `2002::/16`, `2001::/32`, `100::/64`, and `fec0::/10` to the IPv6 CIDR blocklist (plus explicit unit tests for `2002:7f00:0001::`, `fd00:ec2::254`, and `100.100.100.200`).
  - Enforce a `256 KiB` cumulative **decompressed** byte cap and `Content-Type` check (`text/event-stream` or `application/json`) on BYOK upstream streams, and enforce `http_feed`'s `1 MiB` cap on cumulative **decompressed** chunks read from the stream.

---

### `SEC-02` `[BLOCKER]` — Orphaned `reserved_balance` & Concurrent Double-Billing / Approval-Wipe Race on SSE AI Triage

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.4 Table #4 (`credit_reservations`) & Table #10 (`ai_triages`)
  - Section 2.5 Route #16 (`POST /api/signals/[id]/triage/stream`)
  - Step 4.3 (`src/core/credits/service.ts`), Step 4.5 (`src/core/ai/service.ts`), Step 4.6 (`src/app/api/signals/[id]/triage/stream/route.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **Permanent Orphaned `reserved_balance`**: Queue jobs have `lease_expires_at` and `reclaimExpiredLeases`, whereas `ai_triage` credit reservations (`reference_type = 'ai_triage'`, `reference_id = 'treq_<uuid>'`) have **no expiration timestamp and no stale-reservation sweeper**. If the `web` process crashes/restarts mid-SSE stream (`SIGTERM` / OOM / container restart), or if a client disconnect closes the `ReadableStream` without firing `request.signal` (Step 4.6 mentions hooking `request.signal` but omits `ReadableStream` `cancel()`), reserved credits remain permanently stuck in `status = 'reserved'`—forever leaking `reserved_balance`, permanently reducing `available_balance`, and permanently inflating `monthly_spent`.
  2. **Concurrent Same-Signal Re-Triage Double Billing & Approval Overwrite**: Because `reference_id` is a random `treq_<uuid>` per HTTP call, two concurrent `POST /api/signals/[id]/triage/stream` requests for the same `(tenantId, signalId)` both pass `UNIQUE (tenant_id, reference_type, reference_id)`, deduct `4` credits instead of `2`, and race on `ai_triages` (`UNIQUE (tenant_id, signal_id)`), allowing a slower stale stream to overwrite a newer triage or wipe out a concurrent human approval (`human_approved_at`).
- **Concrete Defense / Plan Fix**:
  - Add `expires_at` (`timestamptz`) to `credit_reservations` (`now + 60s` for `ai_triage`, well above the `20_000ms` BYOK timeout) and sweep expired `reserved` `ai_triage` rows (`WHERE reference_type = 'ai_triage' AND status = 'reserved' AND expires_at <= $now`) both in the worker poll loop and lazily before tenant credit checks, atomically refunding orphaned reservations via the `WHERE status = 'reserved'` CAS guard.
  - Wire **both** `ReadableStream.cancel()` and `request.signal` `abort` into a shared idempotent `settleOrRefundOnce()` finalizer that immediately aborts the upstream BYOK `AbortController` and refunds uncommitted credits.
  - Guard against concurrent triage on the same `(tenantId, signalId)` before reserving credits (returning `409 TRIAGE_IN_PROGRESS` if an active unexpired `ai_triage` reservation or in-flight lock already exists for that signal) and persist `ai_triages` via atomic `ON CONFLICT (tenant_id, signal_id) DO UPDATE` inside the reservation-commit transaction.

---

### `SEC-03` `[BLOCKER]` — Cross-Tenant Job Execution & Data Leak via `POST /api/jobs/process` + Cross-Tenant State Oracle on Job Cancel/Retry

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.5 Routes #11 (`POST /api/jobs/process`), #12 (`POST /api/jobs/[id]/retry`), #13 (`POST /api/jobs/[id]/cancel`)
  - Step 4.3 (`src/core/queue/engine.ts`), Step 4.4 (`src/core/queue/processor.ts`), Step 4.6 (`src/app/api/jobs/process/route.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **Cross-Tenant Queue Drain & Response Leak**: `reclaimExpiredLeases` and `claimNextJob` operate across the entire `job_queue` table without a `tenant_id` filter. When an `Analyst` in `tenant_cloudpulse` calls `POST /api/jobs/process` (either in `postgres` mode across all tenants, or in `memory` mode where a single `MemoryWorld` stores both `tenant_cloudpulse` and `tenant_metricforge`), the route claims/reclaims `tenant_metricforge` jobs and leaks cross-tenant job records/summaries if returned directly. Additionally, an unbounded `maxJobs` parameter permits synchronous event-loop starvation (DoS).
  2. **Cross-Tenant `409` vs `404` IDOR Oracle**: In `cancelJob` and `retryJob`, when `UPDATE job_queue ... WHERE id = $id AND tenant_id = $tenantId AND status = ...` affects `0` rows, a secondary `SELECT` by `id` without `AND tenant_id = $tenantId` returns `409 JOB_NOT_CANCELABLE` / `409 JOB_NOT_RETRYABLE` instead of `404 NOT_FOUND` for another tenant's job ID, leaking cross-tenant resource existence and job status.
- **Concrete Defense / Plan Fix**:
  - Pass mandatory `tenantId: ctx.tenantId` scoping into `POST /api/jobs/process` so API-triggered ticks only reclaim, claim, execute, and return jobs belonging to `ctx.tenantId`; bound `maxJobs` strictly with Zod (`z.number().int().min(1).max(10).default(5)`); and return `403 FORBIDDEN` on `POST /api/jobs/process` when `STORAGE_DRIVER=postgres` unless `ALLOW_TEST_QUEUE_PROCESS=true`.
  - Enforce `WHERE id = $id AND tenant_id = $tenantId` on every primary AND fallback read in `cancelJob`, `retryJob`, monitor update/run, signal triage/approve/promote, and lead read/update so cross-tenant IDs unconditionally return `404 NOT_FOUND`.

---

### `SEC-04` `[BLOCKER]` — Concurrent `Idempotency-Key` Double-Execution Race & Unprotected Double-Click Retry Billing

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.4 Table #7 (`job_queue`) & Table #8 (`idempotency_keys`)
  - Section 2.5 Routes #7 (`POST /api/monitors`), #9 (`POST /api/monitors/[id]/run`), #12 (`POST /api/jobs/[id]/retry`), #20 (`POST /api/leads`)
  - Step 4.3 (`src/core/credits/idempotency.ts`, `src/core/queue/engine.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **Concurrent `Idempotency-Key` Race & TTL Collision**: Under PostgreSQL `READ COMMITTED`, two concurrent requests carrying the same `(tenant_id, scope, key)` both read `0` existing rows before either commits. On routes that do not serialize on `credit_accounts FOR UPDATE` (`POST /api/monitors`, `POST /api/leads`)—or if `idempotency_keys` uses `ON CONFLICT DO UPDATE` (upsert) at the end of `enqueueMonitorRunJob`—both requests execute mutations or deduct credits twice. Moreover, expired rows (`expires_at <= now`) will cause permanent PK collisions (`23505`) if not pruned prior to insertion, and holding a DB lock open while `POST /api/monitors` performs network `dns.lookup` causes pool exhaustion.
  2. **Double-Click Duplicate Retry Billing (`POST /api/jobs/[id]/retry`)**: Because `retryJob` leaves the `failed` / `dead_letter` job in its terminal status without locking it (`FOR UPDATE`) or recording that it has already spawned a retry job, double-clicking `Retry` in `/monitors` (or two Analysts clicking Retry concurrently without an `Idempotency-Key`) passes `status IN ('failed','dead_letter')` twice, deducts credits twice, and enqueues duplicate jobs while leaving the dead-letter row permanently retryable in the UI.
- **Concrete Defense / Plan Fix**:
  - Implement atomic pre-execution idempotency claiming (after stateless Zod/RBAC/SSRF pre-checks): delete expired matching key (`WHERE tenant_id = $t AND scope = $s AND key = $k AND expires_at <= $now`), then run `INSERT INTO idempotency_keys ... VALUES (..., response_status = NULL) ON CONFLICT DO NOTHING RETURNING *`. If `0` rows returned, inspect the existing row: throw `409 IDEMPOTENCY_KEY_CONFLICT` on `request_hash` mismatch, `409 IDEMPOTENCY_IN_PROGRESS` if `response_status IS NULL`, or replay `200` + `X-Idempotency-Replayed: true`. Finalize `response_status` and `response_body` on commit, and delete the `in_progress` row on rollback/failure so transient `4xx`/`5xx` errors never poison the key.
  - Add nullable `retried_by_job_id` (`text`) to `job_queue`; inside `retryJob`, lock the target row (`FOR UPDATE` in PG / `AsyncMutex` in Memory), assert `status IN ('failed','dead_letter') AND retried_by_job_id IS NULL` (else `409 JOB_NOT_RETRYABLE`), set `retried_by_job_id = newJob.id` atomically with the new reservation and queued job, and disable `job-retry-btn-<id>` in `/monitors` once `retriedByJobId` is populated.

---

### `SEC-05` `[BLOCKER]` — Tracked Repository Hygiene Violation (`INITIAL_BRIEF.md`), `.gitignore` `.env.*` Gap & Incomplete `scripts/delivery-audit.sh` Rules

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - `AGENTS.md` Section 1 (*Zero Private Business Data*, *Zero Hardcoded Secrets*, *Strict Clean-Delivery Verification*)
  - `INITIAL_BRIEF.md` Section 4 (Slice 5, line 65)
  - `.gitignore` (lines 12–13)
  - Step 4.1 (`.gitignore` / infra files) & Step 4.10 (`scripts/delivery-audit.sh`, `scripts/capture-portfolio-media.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **Tracked Private/Marketplace Vocabulary Leak**: `INITIAL_BRIEF.md` (already tracked in Git at commit `50ca51f`, line 65) names a third-party freelance marketplace and card-specific copy draft filename, directly violating `AGENTS.md` Section 1 clean-delivery standards.
  2. **Modern Secret Prefix Blind Spot**: The secret pattern specification (`sk-[A-Za-z0-9]{20,}`) fails to detect modern project-scoped OpenAI keys (`sk-proj-...`) and Anthropic keys (`sk-ant-...`) because the second hyphen breaks `[A-Za-z0-9]{20,}` after only 3–4 characters.
  3. **`.gitignore` & Untracked File Audit Blind Spots**: `.gitignore` only ignores `.env` and `.env*.local`—meaning `.env.production`, `.env.docker`, or `.env.test` created during local/Docker testing would be staged by `git add .`. Furthermore, scanning only `git ls-files` in `scripts/delivery-audit.sh` misses newly created untracked files prior to `git add`, omits checks for freelance/client vocabulary and non-English CJK text, and omits checks against relative `../app|../components|../lib` imports in `src/core`/`src/worker` or accidental runtime imports of dev-only `@electric-sql/pglite` inside `src/`.
- **Concrete Defense / Plan Fix**:
  - Update `.gitignore` in Step 4.1 to ignore `.env.*` with `!.env.example` (plus `*.pem`, `*.key`), and scrub `INITIAL_BRIEF.md` line 65 (plus `scripts/capture-portfolio-media.ts` comments/filenames) to neutral product showcase naming with zero third-party freelance marketplace vocabulary.
  - Upgrade `scripts/delivery-audit.sh` in Step 4.10 to:
    1. Scan `git ls-files --cached --others --exclude-standard` so both tracked and newly created non-gitignored files are audited;
    2. Match hyphen/underscore-bearing token formats (`sk-[A-Za-z0-9_-]{20,}`, `gsk_[A-Za-z0-9_-]{20,}`, `github_pat_[A-Za-z0-9_]{20,}`, `gh[pousr]_[A-Za-z0-9]{20,}`, `AKIA[0-9A-Z]{16}`, `AIza[0-9A-Za-z_-]{35}`);
    3. Fail on third-party freelance/client-proposal vocabulary (case-insensitive) and non-English CJK characters across repository files;
    4. Ban both `@/`-aliased and relative `../` imports of `app`, `components`, or `lib` inside `src/core/**` and `src/worker/**`, and ban `@electric-sql/pglite` imports anywhere under `src/**`.

---

### `SEC-06` `[MAJOR]` — `Reset Demo` Race Against In-Flight `memory-worker` Timers, Connector Fetches & SSE Streams (`STORAGE_DRIVER=memory`)

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.5 Route #4 (`POST /api/session/reset`)
  - Step 4.2 (`src/core/storage/memory/session-store.ts`, `adapter.ts`)
  - Step 4.6 (`src/lib/api/memory-worker.ts`, `src/app/api/signals/[id]/triage/stream/route.ts`)
- **Attack / Failure Scenario & Impact**:
  - In `STORAGE_DRIVER=memory` mode, `POST /api/monitors/[id]/run` schedules a `250ms` `.unref()` timer (`memory-worker.ts`) and `QueueProcessor` awaits async connector execution outside `AsyncMutex`, while `POST /api/signals/[id]/triage/stream` holds an open async stream for up to `20s`. If a user clicks `Reset Demo` (`POST /api/session/reset`) while a timer, connector `safeFetch`, or SSE triage stream is in flight, the background callback wakes up after the reset and writes stale pre-reset signals, triage completions, or reservation settlements into the freshly re-seeded session—corrupting baseline credit balances (`250` / `120`) and ledger reconciliation. In addition, reusing a constant `workerId` across concurrent in-process drain ticks weakens `(worker_id, attempts)` fencing.
- **Concrete Defense / Plan Fix**:
  - Give each `SessionEntry` in `SessionStore` a monotonic `epoch` counter, a per-session `AbortController`, and a tracked timer handle (coalescing to at most 1 pending drain timer per session and generating a unique `workerId` per drain invocation).
  - On `POST /api/session/reset` (and on LRU/TTL eviction), clear scheduled timers, fire `sessionAbortController.abort()`, increment `epoch`, and swap in a fresh `MemoryWorld` instance (never mutating the old `MemoryWorld` in place), rejecting any late async commit/refund from a stale `epoch`.

---

### `SEC-07` `[MAJOR]` — Cross-Month Refund Underflow / Cap Bypass, Batch Sweeper Multi-Tenant Deadlocks (`40P01`) & Unbounded Heartbeat Renewal

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.4 Table #3 (`credit_accounts`)
  - Step 4.3 (`src/core/credits/service.ts`, `src/core/queue/engine.ts`)
  - Step 4.4 (`src/worker/runner.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **UTC Month-Rollover Refund Defect**: If a reservation created in `2026-12` fails or expires in `2027-01`, failing to run lazy UTC `YYYY-MM` rollover on `credit_accounts` *before* evaluating refund/commit (or failing to compute rolled-over `effectiveMonthlySpent = 0` on read endpoints `GET /api/workspace/credits` and `GET /api/overview` before the first write of the new month) either decrements `2027-01`'s `monthly_spent` (enabling a monthly-cap bypass) or violates `CHECK (monthly_spent >= 0)`, rolling back the refund transaction and trapping the failing job in an infinite crash loop.
  2. **PostgreSQL `40P01` Deadlock in Batch `reclaimExpiredLeases`**: Sweeping a batch of expired jobs across multiple tenants in one transaction locks multiple `credit_accounts` rows in arbitrary `lease_expires_at` order (`tenant_A -> tenant_B` vs `tenant_B -> tenant_A`), risking PostgreSQL `40P01` deadlocks or a single malformed row rolling back credit refunds for all other jobs in the batch.
  3. **Zombie Heartbeat Renewal**: If `runner.ts` renews `extendLease` unconditionally on an interval while a connector hangs—or fails to abort the job when `extendLease` returns `STALE_LEASE_CONFLICT`—a hung job holds `reserved_balance` forever or continues outbound fetches after another worker reclaims the job.
- **Concrete Defense / Plan Fix**:
  - Apply lazy UTC `YYYY-MM` rollover inside `reserve`, `commit`, and `refund` while holding `credit_accounts FOR UPDATE` (and compute `effectiveMonthlySpent` lazily on read queries); decrement `monthly_spent` strictly when `reservation.monthly_period === account.monthly_period` (post-rollover) using `GREATEST(0, monthly_spent - amount)`.
  - Process `reclaimExpiredLeases` as **one atomic transaction per expired job** (`LIMIT 1 FOR UPDATE SKIP LOCKED` inside a bounded loop up to `batchSize`) with fixed lock ordering (`job_queue -> credit_accounts`).
  - Enforce a hard per-job execution timeout (`JOB_MAX_RUNTIME_MS`, e.g., `30_000ms`) via `AbortController` in `runner.ts`, halt heartbeat renewals once exceeded, and call `jobAbortController.abort()` immediately if `extendLease` fails fencing or graceful shutdown grace expires.

---

### `SEC-08` `[MAJOR]` — Unenforced / Untoggleable `allow_http_feed` Guardrail & Stored XSS (`javascript:` URI) via Ingested Feed Signals

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.4 Table #2 (`tenant_settings.allow_http_feed`, default `false`) & Table #9 (`signals.url`)
  - Section 2.5 Routes #7 (`POST /api/monitors`), #8 (`PATCH /api/monitors/[id]`), #9 (`POST /api/monitors/[id]/run`), #24 (`PATCH /api/workspace/settings`)
  - Section 2.7 (`/workspace` UI & `data-testid` contract)
  - Step 4.4 (`src/core/connectors/http-feed.ts`), Steps 4.7–4.8 (`/overview`, `/triage`)
- **Attack / Failure Scenario & Impact**:
  1. **`allow_http_feed` Security/Contract Gap**: `tenant_settings.allow_http_feed` defaults to `false` in Table #2, yet `PATCH /api/workspace/settings` (Route #24) and `/workspace` UI omit `allowHttpFeed`, and Routes #7/#8/#9 do not specify checking `allow_http_feed`. If ignored, any anonymous public Live Demo visitor can create `http_feed` monitors to trigger repeated outbound server fetches; if enforced only inside `http_feed` at worker execution time, monitors reserve credits and fail with no way for `Owner` to toggle `allow_http_feed`. Also, `source === 'http_feed'` does not explicitly require non-null `targetUrl` at Zod validation time.
  2. **Stored XSS via `signals.url`**: Untrusted RSS/Atom/JSON feeds ingested by `http_feed` supply arbitrary `<link>`/`url` strings stored in `signals.url`. If an external feed item sets `url` to `javascript:alert(...)` or `data:text/html,...` and `/overview` or `/triage` renders `<a href={signal.url}>`, clicking the signal link executes Stored XSS in the evaluator's browser.
- **Concrete Defense / Plan Fix**:
  - Require non-empty valid HTTPS `targetUrl` whenever `source === 'http_feed'` (`400 VALIDATION_ERROR` if missing), enforce `tenant_settings.allow_http_feed === true` pre-flight on `POST /api/monitors`, `PATCH /api/monitors/[id]`, and `POST /api/monitors/[id]/run` (`403 FORBIDDEN` / `422 HTTP_FEED_DISABLED` before reserving credits), and expose `allowHttpFeed` (`Owner`-only boolean) in `PATCH /api/workspace/settings` and `/workspace`.
  - Validate every ingested `signal.url` via `new URL()` allowing strictly `https:` or `http:` protocols (rejecting `javascript:`, `data:`, and malformed URLs; capping feed ingestion to `50` items per run with linear-time plain-text tag stripping) and render external links strictly with `rel="noopener noreferrer" target="_blank"`.

---

### `SEC-09` `[MAJOR]` — BYOK Secret Leakage via Unescaped Regex Metacharacters, Non-`sk-` Tokens & Unvalidated `x-byok-model` Persistence

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.4 Table #10 (`ai_triages.model_id`) & Table #5 (`credit_ledger.metadata`)
  - Section 2.5 Route #16 (`POST /api/signals/[id]/triage/stream`)
  - Section 2.6 (*BYOK Zero-Leakage*), Step 4.1 (`logger.ts`), Step 4.5 (`sanitizer.ts`), Step 4.8 (`/workspace`)
- **Attack / Failure Scenario & Impact**:
  1. **Regex Metacharacter Crash & Non-`sk-` Token Leak**: `sanitizeText(msg, [byokKey])` only pattern-strips `Bearer <token>` and `sk-[A-Za-z0-9_-]{8,}`. If a custom BYOK key contains regex metacharacters (`+`, `*`, `?`, `(`, `[`, `\`) and is passed unescaped into `new RegExp()`, `sanitizeText` throws a `SyntaxError` during error handling; if `.trim()`ed/URL-encoded variants or nested `Error.cause` objects are serialized by `logger.ts`, or if non-`sk-` provider keys (`gsk_*`, custom tokens) appear outside `Bearer `, secrets leak to stdout or SSE error frames.
  2. **Secret Persistence via `x-byok-model`**: If a user mistakenly pastes an API key into the Model input (`x-byok-model`)—or an attacker tests header cross-contamination—persisting raw `x-byok-model` into `ai_triages.model_id` or copying `x-byok-*` headers into `credit_ledger.metadata` / `crm_audit_logs.metadata` writes the secret to PostgreSQL/Memory and exposes it to all roles via `GET /api/signals` and `GET /api/workspace/ledger`.
- **Concrete Defense / Plan Fix**:
  - Scrub both raw, `.trim()`ed, and `encodeURIComponent`-encoded `byokKey` substrings via literal `split/join` (or escaped regex) before applying broad token patterns (`sk-[A-Za-z0-9_-]{8,}`, `gsk_[A-Za-z0-9_-]{8,}`, `Bearer\s+\S+`), and recursively sanitize `Error.message`, `Error.stack`, and `Error.cause` in `logger.ts`.
  - Validate `x-byok-model` strictly against `/^[A-Za-z0-9._:/-]{1,64}$/` AND reject (`400 VALIDATION_ERROR`) if it equals `x-byok-api-key` or matches secret prefixes (`sk-`, `gsk_`, `Bearer`); forbid storing any `x-byok-*` header in `credit_ledger.metadata` or `crm_audit_logs.metadata`; and add `autoComplete="off"` on `byok-api-key-input`.

---

### `SEC-10` `[MAJOR]` — Rate-Limiter TOCTOU & Rollback Bypass, Session LRU Eviction DoS, Pre-Flight Guard Ordering & Missing Postgres Seed

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.4 Table #2 (`tenant_settings`) & Table #13 (`rate_limit_hits`)
  - Section 2.5 Routes #1–#4, #7–#9, #16, #20–#21b, #24
  - Step 4.1 (`docker-compose.yml`), Step 4.2 (`SessionStore`, `migrate.ts`), Step 4.3 (`rate-limit.ts`), Step 4.6 (`session.ts`, `http.ts`)
- **Attack / Failure Scenario & Impact**:
  1. **Rate-Limiter Concurrency & Rollback Bypass + `Viewer` Quota DoS**: Under PostgreSQL `READ COMMITTED`, checking `SELECT COUNT(*) FROM rate_limit_hits` without locking a per-tenant row lets concurrent bursts bypass `rate_limit_per_minute`. Worse, recording `rate_limit_hits` inside the same transaction that rolls back on `402 INSUFFICIENT_CREDITS` or `422 SSRF_BLOCKED` rolls back the hit itself—allowing unlimited SSRF/BYOK probing! Conversely, running rate limiting before RBAC (`403`) or tenant `404` checks allows a `Viewer` to intentionally exhaust the workspace's rate limit (`429` DoS against `Owner`/`Analyst`).
  2. **Session Fixation, `MAX_SESSIONS = 200` Cache Eviction DoS & Body/Int32 Overflow**: Echoing caller-supplied 8-char `x-demo-session-id` headers into `Set-Cookie` enables header-to-cookie session fixation, while 200 cookie-less bot requests allocate 200 full `MemoryWorld` clones and evict active browser evaluators. In addition, `http.ts` lacks an explicit JSON body byte cap (`await request.json()` OOM DoS), `Cache-Control: private, no-store` is missing on `/api/*` JSON responses (risking stale cached cross-tenant reads after `PATCH /api/session`), `GET /api/health` risks leaking raw `pg` connection error strings on `503`, partial `PATCH /api/workspace/settings` or `PATCH /api/leads/[id]` without `int4` `.max()` bounds / merged `perRun <= monthly` validation triggers PostgreSQL `500` (`22003`/`23514`) errors, `POST /api/leads` must strip client-supplied `tenantId`/`signalId`/`triageId`, `POST /api/session/reset` allows `Viewer` when `ALLOW_DEMO_RESET=true` in shared `postgres` mode, and `STORAGE_DRIVER=postgres` (`docker compose up`) defines `db:migrate` without an idempotent workspace seed step (leaving `tenant_cloudpulse` and `tenant_metricforge` absent on boot).
- **Concrete Defense / Plan Fix**:
  - Enforce strict pre-flight order on every mutating route: (1) `<= 64 KiB` streaming JSON body cap + `Origin` check on cookie-authenticated mutations + bounded Zod validation (`int4`-safe `.max()`, bounded arrays/strings, escaped `ILIKE` wildcards in `q`, stripped server-owned fields on `POST /api/leads`, and merged `nextPerRunCap <= nextMonthlyCap` check before `UPDATE`), (2) RBAC (`403`, including `Owner`-only on `POST /api/session/reset` whenever `STORAGE_DRIVER=postgres`), (3) Tenant-scoped resource lookup (`404`), (4) Idempotency check, (5) Rate-limit check+insert committed in its own short transaction locked under `tenant_settings FOR UPDATE`, (6) SSRF / Credit reserve + mutation.
  - Never echo `x-demo-session-id` into `Set-Cookie` (mint cookies exclusively from `crypto.randomBytes(16).toString('hex')`, and avoid allocating `MemoryWorld` on `/api/health` or malformed requests); set `Cache-Control: private, no-store` on all `/api/*` responses; scrub `GET /api/health` `503` errors; and run idempotent `seedIfEmpty()` inside `db:migrate` / container startup so `docker compose up` boots with both workspaces ready.

---

### `SEC-11` `[MINOR]` — CSV Semicolon-Locale Delimiter Splitting, Additional Formula Prefixes & HITL Reply Snapshot Desynchronization

- **Exact Section / File Reference in `02-dev-plan.md`**:
  - Section 2.5 Routes #17 (`POST /api/signals/[id]/approve-reply`), #18 (`POST /api/signals/[id]/promote`), #22 (`GET /api/leads/export`)
  - Section 2.6 (*RFC-4180 Formula-Safe CSV (`src/core/crm/export.ts`)*)
  - Step 4.5 (`src/core/crm/export.ts`, `src/core/crm/service.ts`), Step 4.8 (`src/components/triage/triage-view.tsx`)
- **Attack / Failure Scenario & Impact**:
  1. **CSV Locale & Prefix Edge Cases**: If double-quoting is applied conditionally rather than unconditionally to every CSV cell, a value like `Follow up;=CMD(...)` without a comma is left unquoted and splits into an executable formula column in semicolon-delimited Excel locales. Moreover, `/^[\s\u0000-\u001F]*[=+\-@\t\r]/` misses `|` (DDE/Calc pipe), `\u007F-\u009F` controls, and fullwidth equals/plus/minus/at code points (`\uFF1D\uFF0B\uFF0D\uFF20`), while `?format=json` export must also carry `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, and a slug-sanitized `Content-Disposition: attachment` header.
  2. **HITL Promotion Race & Stale Snapshot**: Concurrent `POST /api/signals/[id]/promote` requests will hit a `23505` unique violation unless `INSERT ... ON CONFLICT (tenant_id, signal_id) WHERE signal_id IS NOT NULL DO NOTHING` falls back to returning the existing lead (`200`, `alreadyPromoted: true`). Additionally, if a user promotes a signal first and approves/edits (or re-triages) the reply afterward, `crm_leads.approved_reply_snapshot` stays stale unless synchronized, and editing `triage-draft-textarea` after ticking `triage-human-confirm-checkbox` must reset the checkbox in `/triage` while validating `humanConfirmed: z.literal(true)` server-side.
- **Concrete Defense / Plan Fix**:
  - Unconditionally wrap every CSV header and data cell in RFC-4180 double quotes (`"..."` with `""` escaping), expand formula neutralization to `/^[\s\u0000-\u001F\u007F-\u009F]*[=+\-@|\t\r\uFF1D\uFF0B\uFF0D\uFF20]/`, sanitize `<tenantSlug>` in `Content-Disposition`, and emit `nosniff` + `attachment` + `no-store` headers on both CSV and JSON exports.
  - Handle concurrent `promoteSignal` collisions idempotently via `ON CONFLICT ... DO NOTHING`, enforce `humanConfirmed: z.literal(true)` and trimmed non-placeholder `draftReply` in `approveReply`, synchronize any linked tenant lead's `approved_reply_snapshot` / approval timestamps on reply approval or re-triage reset, and auto-uncheck `triage-human-confirm-checkbox` whenever draft text changes.

---

VERDICT: REVISE
