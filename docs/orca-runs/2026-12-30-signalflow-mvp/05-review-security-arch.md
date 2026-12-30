# Step 5B — Holistic Adversarial Security & Architecture Deep Review (`security-arch`)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 5B — Deep Review (`security-arch`)
- **Branch Audited**: `zhoushenbin/signalflow-mvp` (`main..HEAD`)
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/01-context-and-spec.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md`

---

## Audit Coverage Summary

1. **Authz, Multi-Tenancy & CSRF/Session Security (All 25 Endpoints / 22 Route Files)**:
   - Verified server-side `assertPermission` enforcement (`Owner` / `Analyst` / `Viewer`), tenant-scoped `WHERE tenant_id = $tenantId` predicates across primary and fallback queries (zero `409`-vs-`404` cross-tenant status oracles on `/api/jobs/[id]/cancel` and `/api/jobs/[id]/retry`), `STORAGE_DRIVER=postgres` gates on `POST /api/session/reset` (`ALLOW_DEMO_RESET=true` + `Owner`) and `POST /api/jobs/process` (`ALLOW_TEST_QUEUE_PROCESS=true`), and `Cache-Control: private, no-store` headers.
   - Identified concrete session-fixation, cookie-shadowing, and Fetch-Metadata CSRF gaps in `src/lib/api/session.ts` and `src/lib/api/http.ts` (`SA-03`).
2. **BYOK Secret Zero-Leakage**:
   - Verified browser-tab-memory-only `ByokContext` (`useState`, zero Web Storage/cookies/IndexedDB), `type="password"` / `autoComplete="off"` / `spellCheck={false}` input attributes, `x-byok-model` secret rejection (`400`), `disallowQueryOrHash: true` + `redirect: 'error'` on `x-byok-base-url`, and zero `x-byok-*` persistence in `credit_ledger.metadata` or `crm_audit_logs.metadata`.
   - Identified two real secret-leakage vectors in `src/core/ai/byok-client.ts` and `src/core/shared/sanitizer.ts`: multi-token SSE `delta` chunk splitting (`SA-01`) and upstream partial-truncation / JSON-escaped error echoes written to `process.stderr` logs (`SA-02`).
3. **SSRF, Parsing & Export Injection**:
   - Verified HTTPS-only port `443` enforcement, single-label / trailing-dot / raw-IP rejection, IPv4 & IPv6/NAT64 CIDR blocklists, `agent: false` socket isolation, `Accept-Encoding: identity`, streaming byte caps (`1 MiB` / `256 KiB`), XXE declaration stripping, linear-time `O(n)` HTML tag stripping, `https:`/`http:` URI filtering in `http-feed.ts` and UI `safeExternalHref`, and RFC-4180 formula-injection neutralization before newline normalization in `export.ts`.
   - Identified a dual-stack IPv6-first lookup pinning defect in `createPinnedLookup` (breaking dual-stack HTTPS targets in IPv4-only Docker Compose networks) and a synchronous header-validation timer leak in `executeNodeHttpsTransport` (`SA-04`).
4. **Architecture Boundaries & Clean Delivery Red Lines**:
   - Verified zero Next.js/React/PGlite imports in `src/core/` and `src/worker/`, zero Redis/BullMQ dependencies, atomic `FOR UPDATE SKIP LOCKED` queue claiming with fencing predicates, and reconciled dual-storage parity.
   - Identified bypassable audit checks in `scripts/delivery-audit.sh`, missing dynamic `import()` decoupling checks, and PID 1 `SIGTERM` wrapper indirection in `Dockerfile` / `docker-compose.yml` (`SA-05`).

---

## Verified Findings

### `SA-01` — BYOK Secret Leakage Across Multi-Token SSE `delta` Chunk Boundaries
- **Severity**: `P1`
- **Location**: `src/core/ai/byok-client.ts:413-446` (emitted via `src/core/ai/service.ts:428-436`)
- **Attack / Exploit Scenario & Impact**:
  `streamByokTriage` runs `sanitizeText(deltaText, secrets)` independently on each individual OpenAI SSE `choices[0].delta.content` frame (`src/core/ai/byok-client.ts:418`) and immediately yields the chunk as a `reasoning` SSE `delta` event. Real OpenAI-compatible streaming gateways emit incremental BPE tokens (`2–5` characters per `data:` frame) rather than a single monolithic string. If an untrusted `http_feed` signal body uses prompt injection (or a misconfigured custom gateway echoes request headers/context) so the model outputs the user's `x-byok-api-key` split across consecutive token frames (for example, `["sk-te", "st-77", "77abcd"]` or `["custom-gw-", "tok+42(a)[b]"]`), neither literal `split/join` nor `OPENAI_KEY_REGEX` (`/sk-[A-Za-z0-9_-]{8,}/g`) matches any isolated token fragment. As a result, the full unredacted BYOK API key is streamed out across consecutive SSE `delta` frames, bypassing secret redaction.
- **Concrete Root-Cause Fix**:
  Maintain a sliding lookback holdback buffer in `streamByokTriage` (`src/core/ai/byok-client.ts:386-450`) instead of sanitizing and yielding each raw token in isolation:
  1. Compute `holdbackChars = Math.max(64, maxExpandedSecretVariantLength)` from `secrets`.
  2. Append each incoming `deltaText` to a `pendingReasoning` buffer, run `sanitizeText(pendingReasoning, secrets)` on the combined buffer, and yield only the safe prefix (`sanitized.slice(0, sanitized.length - holdbackChars)`) while retaining the trailing window (avoiding splits inside `[REDACTED]` or surrogate pairs) until additional tokens arrive or `[DONE]` / stream EOF flushes the final sanitized tail.
  3. Add a unit regression test in `tests/unit/ai-triage-byok.test.ts` streaming both `sk-` and non-`sk-` custom gateway keys split into 3-character SSE token deltas and asserting zero secret substrings in the concatenated `delta` events.

---

### `SA-02` — Upstream Partial-Truncation & JSON-Escaped Secret Echoes Leak into Server `stderr` Logs and SSE `error` Frames
- **Severity**: `P1`
- **Location**: `src/core/ai/byok-client.ts:328-343`, `src/core/shared/sanitizer.ts:3-56`, `src/core/ai/service.ts:539-557`
- **Attack / Exploit Scenario & Impact**:
  When an upstream BYOK endpoint returns an HTTP `4xx`/`5xx` response, `src/core/ai/byok-client.ts:331-339` reads `rawErrBody = await response.text()` and interpolates up to 300 characters of that raw body into `UpstreamError.message`. `AiTriageService` then logs `error` to `process.stderr` (`src/core/ai/service.ts:539-548`) and emits `scrubbedMessage` in the SSE `error` frame (`src/core/ai/service.ts:550-557`). Three redaction gaps combine here:
  1. **Partial-truncation echoes**: Standard OpenAI-compatible gateways return partially masked keys on `401` (such as `"Incorrect API key provided: sk-ab****7890"` where fewer than 8 characters precede `****`, or `"Invalid token: custom-g****a)[b]"` for non-`sk-` custom gateway keys). `sanitizer.ts` only matches complete untruncated `raw` / `trim` / `encodeURIComponent` literals and `sk-[A-Za-z0-9_-]{8,}`, so masked prefix/suffix echoes survive verbatim and are persisted to server `stderr` logs, violating `AGENTS.md` Section 2 (*"never written to server logs or error responses"*).
  2. **JSON-escaped custom secrets**: If a custom gateway key contains characters escaped inside JSON strings (`"`, `\`, or `\/`), `expandSecretVariants` (`src/core/shared/sanitizer.ts:8-36`) does not generate the JSON-string-escaped form, leaving the key unredacted inside raw JSON error bodies.
  3. **Embedded URI credentials in operational logs**: `sanitizer.ts` does not redact `scheme://user:password@host` URI userinfo, so unexpected `DATABASE_URL` driver/migration errors logged via `logger.error(..., { error })` (`src/lib/api/http.ts:87`, `src/core/storage/postgres/migrate.ts:43`, `src/core/storage/postgres/seed.ts:118`, `src/worker/main.ts:68`) can write database passwords to `stderr`.
- **Concrete Root-Cause Fix**:
  1. In `src/core/ai/byok-client.ts:328-343`, stop embedding raw upstream HTTP error bodies into `UpstreamError.message`. Drain/cancel the error body, optionally parse only an allowlisted non-secret JSON `error.code` or `error.type` identifier strictly matching `/^[A-Za-z0-9_.-]{1,64}$/` (and not matching any secret/prefix), and throw a deterministic message: ``BYOK upstream provider returned HTTP ${response.status}${safeCode ? ` (${safeCode})` : ''}.``
  2. In `src/core/shared/sanitizer.ts`:
     - Add `JSON.stringify(candidate).slice(1, -1)` to `expandSecretVariants`;
     - Add masked-credential regexes (`/\b(?:sk-|gsk_|AIza)[A-Za-z0-9_-]{1,}\*{2,}[A-Za-z0-9_-]*/g`) plus prefix/suffix masked-echo scrubbing for any supplied secret with trimmed length `>= 8` (redacting `<4+ char secret prefix><mask chars *|•|...><optional secret suffix>`);
     - Add URI userinfo credential redaction (`/\b([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi` -> `'$1[REDACTED]$3'`).

---

### `SA-03` — Demo Session Fixation, Duplicate-Cookie Shadowing & Missing `Sec-Fetch-Site` Fallback Guard
- **Severity**: `P1`
- **Location**: `src/lib/api/session.ts:141-169, 357-409` and `src/lib/api/http.ts:180-191`
- **Attack / Exploit Scenario & Impact**:
  Three session and CSRF boundary weaknesses exist in `src/lib/api/session.ts` and `src/lib/api/http.ts`:
  1. **Unminted `sf_demo_session` Cookie Adoption (`src/lib/api/session.ts:378-393`)**: Instead of requiring `sf_demo_session` to match the server's 32-hex format (`/^[0-9a-f]{32}$/`) and already exist in `MemorySessionStore` (`store.getSession(...)`), `resolveApiSession` validates `sf_demo_session` against `DEMO_SESSION_ID_REGEX` (`/^[A-Za-z0-9_-]{8,64}$/`) and calls `store.getOrCreateSession(cookieSessionId)` with `setCookieHeader: null`. Any attacker-planted cookie value is silently adopted as a live session without rotating to a server-minted ID.
  2. **Shared Header / Cookie Key Namespace (`src/lib/api/session.ts:359, 380`)**: `x-demo-session-id` header sessions and `sf_demo_session` browser cookie sessions use identical unprefixed keys in `MemorySessionStore`. If SignalFlow is hosted under a shared parent domain where a sibling subdomain plants `sf_demo_session=<fixed_id>; Domain=.example.com; Path=/` (or on a shared workstation), an attacker can observe and mutate the victim's live session state in real time using `x-demo-session-id: <fixed_id>`.
  3. **Last-Wins Duplicate Cookie Parsing (`src/lib/api/session.ts:141-169`)**: `parseCookieHeader` overwrites earlier keys via `cookies.set(key, decoded)` (`line 166`). Per RFC 6265 §5.4, browsers send more-specific host/path cookies *before* broader parent-domain tossed cookies (`Cookie: sf_demo_session=<legit>; sf_demo_session=<tossed>`), so last-wins parsing lets a tossed parent-domain cookie shadow a valid host-only `sf_demo_session` or `sf_pg_ctx` cookie.
  4. **Absent-`Origin` Cross-Site Browser Fallback (`src/lib/api/http.ts:183-187`)**: `assertSameOrigin` returns immediately when `Origin` is `null` (absent) without checking `Sec-Fetch-Site`. If a browser or intermediary strips `Origin` on a cross-site simple `POST` (such as empty-body `/api/session/reset` or `/api/signals/[id]/promote`) while sending `Sec-Fetch-Site: cross-site` or `same-site`, the request is not blocked.
- **Concrete Root-Cause Fix**:
  1. In `parseCookieHeader` (`src/lib/api/session.ts:166`), keep the first occurrence of each cookie name (`if (!cookies.has(key)) { cookies.set(key, decoded); }`).
  2. Namespace `x-demo-session-id` keys in `MemorySessionStore` separately from browser cookie keys (for example, `hdr:${headerSessionId}` vs 32-hex cookie keys), keeping `ctx.sessionId` mapped cleanly to the store key used by `updateApiSessionContext` and `resetApiSession`.
  3. Validate `sf_demo_session` against `MINTED_SESSION_COOKIE_REGEX = /^[0-9a-f]{32}$/` and look up existing sessions via `store.getSession(...)` only; if the cookie is missing, malformed, expired, or unknown to `MemorySessionStore`, mint a fresh `crypto.randomBytes(16).toString('hex')` session and emit `Set-Cookie` to overwrite the client cookie.
  4. In `assertSameOrigin` (`src/lib/api/http.ts:183-187`), when `Origin` is absent, inspect `request.headers.get('sec-fetch-site')` and throw `403 FORBIDDEN` if it is present and not `'same-origin'` or `'none'` (preserving full compatibility with headless API clients, Vitest, and Playwright `APIRequestContext`).

---

### `SA-04` — Dual-Stack IPv6-First Pinning Failure in IPv4-Only Docker Networks & Synchronous Header-Error Timer Leak
- **Severity**: `P2`
- **Location**: `src/core/shared/ssrf.ts:281-290, 468-520, 598-648, 923-934` and `src/core/ai/byok-client.ts:70-128`
- **Attack / Exploit Scenario & Impact**:
  1. **Dual-Stack `AAAA`-First Outbound Failure (`src/core/shared/ssrf.ts:281-290, 468-520`)**: `defaultDnsLookup` calls `dns.promises.lookup(hostname, { all: true, verbatim: true })`, which frequently returns an IPv6 `AAAA` record at `records[0]` ahead of IPv4 `A` records for dual-stack endpoints (`api.openai.com`, Cloudflare/Fastly feeds). Although `validateExternalUrl` already validates every record in `records` against `isBlockedIp`, it pins only `records[0]`, and `createPinnedLookup` returns only that single address even when Node 22's Happy Eyeballs (`autoSelectFamily`) queries `{ all: true }`. In default IPv4-only Docker Compose bridge networks (`docker-compose.yml`), valid BYOK and `http_feed` requests to dual-stack hosts returning `AAAA` first fail immediately with `ENETUNREACH` (`502 UPSTREAM_ERROR`).
  2. **Pre-Flight BYOK Control-Char Validation & Timer Leak (`src/core/ai/byok-client.ts:70-128`, `src/core/shared/ssrf.ts:598-648`)**: When `AiTriageService` is consumed directly via `src/core/` with a BYOK `apiKey` containing control characters (`\r`, `\n`, `\0`) or excessive length, `validateByokConfig` does not reject it with `400 VALIDATION_ERROR` pre-flight (causing an unnecessary credit reservation + refund cycle), and `https.request(...)` throws `ERR_INVALID_CHAR` synchronously inside `executeNodeHttpsTransport`'s `Promise` executor *after* `timeoutHandle = setTimeout(..., req.timeoutMs)` and `req.signal.addEventListener(...)` are registered, leaking the timer and abort listener without calling `cleanup()`.
- **Concrete Root-Cause Fix**:
  1. Allow `createPinnedLookup(pinnedAddress, pinnedFamily, resolvedAddresses?)` (retaining 100% compatibility with 2-argument callers) and `SafeTransportRequest.resolvedAddresses` to return the full deduplicated pre-validated `resolvedAddresses` list when `options.all === true` (and prefer an IPv4 record or `pinnedAddress` when `all` is false), enabling Happy Eyeballs fallback strictly across already-validated IPs with zero extra DNS lookups.
  2. In `validateByokConfig` (`src/core/ai/byok-client.ts:70-92`), reject `apiKey` values containing control characters (`/[\u0000-\u001F\u007F]/`) or exceeding `512` characters with `400 VALIDATION_ERROR` before opening any DB reservation.
  3. In `executeNodeHttpsTransport` (`src/core/shared/ssrf.ts:619-792`), wrap `https.request(...)` and `httpReq.write/end` in `try { ... } catch (err) { settled = true; cleanup(); reject(new UpstreamError('External HTTPS request failed.', { reason: err instanceof Error ? err.message : 'Request initialization failed.' })); }`.

---

### `SA-05` — `scripts/delivery-audit.sh` Blind Spots (Same-Line `tests/` Secret Masking, Dynamic `import()`, Proxy & Web-Storage Scope) and Docker Worker PID 1 `SIGTERM` Indirection
- **Severity**: `P2`
- **Location**: `scripts/delivery-audit.sh:53-55, 86-99, 130-156, 258-274`, `Dockerfile:35`, `docker-compose.yml:57-73`
- **Attack / Exploit Scenario & Impact**:
  1. **Same-Line Secret Masking in `tests/` (`scripts/delivery-audit.sh:53-55`)**: Check 1 suppresses synthetic fixtures in `tests/` by piping `grep -nE` line output through `grep -vE 'sk-(test|fake)-[A-Za-z0-9_-]+|test-placeholder'`. Because `grep -vE` discards the *entire line*, any real secret (`sk-proj-...`, `AKIA...`, `ghp_...`, or PEM private-key header blocks) appearing on the same line as `sk-test-...` or `test-placeholder` in `tests/` silently bypasses Check 1.
  2. **Dynamic `import()` Decoupling Blind Spot (`scripts/delivery-audit.sh:131-133`, `eslint.config.mjs:12-78`)**: Neither ESLint `no-restricted-imports` nor Check 5's static `(from|import)[[:space:]]*['"]` regex matches dynamic `import('next/headers')`, `import('react')`, or `import('@/lib/...')` expressions inside `src/core/` or `src/worker/`.
  3. **Case-Sensitive Proxy & Narrow Web-Storage Audit (`scripts/delivery-audit.sh:86-99, 258-274`)**: Check 3 is case-sensitive (missing lowercase `http_proxy=` / `https_proxy=` / `all_proxy=`, `localhost:7890`, `[::1]:7890`, and `tests/` / root configs), and Check 9 inspects only `src/lib/client/byok-context.tsx`, `src/components/workspace/*`, and `src/components/triage/*` rather than all `src/*` files.
  4. **Docker Worker PID 1 Signal Indirection (`Dockerfile:35`, `docker-compose.yml:57-73`)**: `Dockerfile` `worker` stage uses `CMD ["npm", "run", "worker"]` without `init: true` in `docker-compose.yml`, placing `npm` -> `/bin/sh -c` -> `tsx` CLI wrapper between container `SIGTERM` and `src/worker/main.ts`'s graceful shutdown handler (`process.once('SIGTERM', ...)`), risking `10s` stop timeouts and ungraceful `SIGKILL` mid-transaction on `docker compose down`.
- **Concrete Root-Cause Fix**:
  1. In `scripts/delivery-audit.sh`:
     - **Check 1**: Strip only synthetic placeholder tokens (`sed -E 's/sk-(test|fake)-[A-Za-z0-9_-]+//g; s/[A-Za-z0-9_-]*test-placeholder[A-Za-z0-9_-]*//g'`) from matched `tests/` lines and re-test against `SECRET_RE` so co-located real secrets still fail the audit;
     - **Check 3**: Use case-insensitive matching (`grep -inE`) covering `(127\.0\.0\.1|localhost|\[::1\]):(7890|7891|1080|8080|8118)` and `(http|https|all)_proxy=` across all non-audit repo config/source/test files;
     - **Check 5**: Extend banned-import matching in `src/core/*` and `src/worker/*` to catch dynamic `import([[:space:]]*['"]...)` calls for `next`, `react`, `react-dom`, `@/(app|components|lib)`, and relative `../` escapes;
     - **Check 9**: Widen `STORAGE_RE` (`localStorage|sessionStorage|document\.cookie|indexedDB`) to scan all `src/*` files.
  2. In `Dockerfile:35`, invoke Node directly as PID 1 (`CMD ["node", "--import", "tsx", "src/worker/main.ts"]`), and add `init: true` to the `web` and `worker` services in `docker-compose.yml`.

---

VERDICT: REVISE
