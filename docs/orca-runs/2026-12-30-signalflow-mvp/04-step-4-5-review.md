# Step 4.5B — Independent High-Risk Code Review (AI BYOK Triage & CRM Export)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.5B — Independent Read-Only Diff Review
- **Scope**: `src/core/ai/*`, `src/core/crm/*`, `tests/unit/ai-triage-byok.test.ts`, `tests/unit/crm-export.test.ts`
- **Verification Run**: `npm run typecheck`, `npm run lint`, `npm run test:unit` (all 10 test files / 86 tests pass, including both `memory` and `postgres` PGlite suites), plus static import and repo hygiene checks (zero `next`/`react`/`pglite` imports under `src/core/ai` and `src/core/crm`, zero personal paths, zero `FetchFn` bypass).

---

## Checklist Verification Summary

- **CRM Pipeline, HITL & Formula-Safe Export (`src/core/crm/*`, `tests/unit/crm-export.test.ts`)**: Passed all audited invariants. Exact 5-stage transition table rejects same-stage and invalid jumps (`400`); `approveReply` enforces `humanConfirmed === true`, `deliveryChannel: 'manual_copy'`, trimmed placeholder-free `draftReply`, untriaged signal rejection (`400`), linked `crm_leads` snapshot sync, and `crm_audit_logs` writes with zero external posting; `promoteSignal` uses race-safe `ON CONFLICT DO NOTHING` + fallback read (`alreadyPromoted: true`) with `Qualified` (`intentScore >= 75`) vs `New`; `createManualLead` enforces field allowlisting (`signalId: null`) and single-tx `Idempotency-Key`; `export.ts` evaluates `CSV_FORMULA_TRIGGER_REGEX` before `\r -> \n` normalization, unconditionally double-quotes every header and cell, joins with `\r\n`, and sanitizes filename slugs with `nosniff` + `no-store` headers on both CSV and JSON; `crm-export.test.ts` is parameterized across `memory` and `postgres` (`PGlite`).
- **AI Triage Schema, Transactions & Concurrency (`src/core/ai/schema.ts`, `src/core/ai/service.ts`)**: Passed schema/semantic invariants, `x-byok-model` validation, `safeFetch` pinning without `FetchFn` bypass, atomic reservation/commit/upsert verifying `commitResult.settled === true` before persisting `ai_triages`, linked lead approval clearing on re-triage, `409 TRIAGE_IN_PROGRESS` lock + expiry sweep, and idempotent `settleOrRefundOnce()`.
- **Defects Identified**: 2 `MAJOR` BYOK secret-scrubbing defects in `src/core/ai/byok-client.ts`, plus 3 `MINOR` concrete defects across `src/core/ai/byok-client.ts`, `src/core/ai/zero-key-engine.ts`, and `tests/unit/ai-triage-byok.test.ts`.

---

## Findings

### 1. [MAJOR] `src/core/ai/byok-client.ts:458-468` — Unscrubbed BYOK JSON triage result persisted to `ai_triages` and emitted in SSE `result` frame

- **Root Cause**:
  In `streamByokTriage`, incoming SSE/JSON chunks are scrubbed when yielded as `reasoning` deltas (`lines 335-338`, `413-416`, `435-438`), and `validated.humanReviewDraftReply` is scrubbed when yielded as the final `draft` delta (`line 464`), **but `accumulatedContent` stores raw unscrubbed text** (`lines 334`, `340`, `412`, `434`) and `streamByokTriage` returns the raw `validated` object (`line 467`). Downstream in `src/core/ai/service.ts:266-285` and `src/core/ai/service.ts:473-482`, `AiTriageService` persists `result.painPoints`, `result.recommendedAngle`, and `result.humanReviewDraftReply` directly into `ai_triages` via `tx.upsertAiTriage(...)` and emits `triage` + `result` verbatim in the SSE `result` event without secret scrubbing. If a malfunctioning or adversarial BYOK gateway echoes the caller's `Authorization` credential (either `sk-...` or a custom non-`sk-` gateway key such as `"  custom-gw-tok+42(a)[b]  "`) inside a 200 OK JSON triage payload, the raw API key is persisted to the database and emitted in the SSE `result` frame, violating `AGENTS.md` and `TC-UNIT-15` / `TC-EVAL-06`.
- **Concrete Fix**:
  1. Import `sanitizeValue` from `../shared/sanitizer` in `src/core/ai/byok-client.ts`.
  2. Immediately after `extractJsonObject(accumulatedContent)` (`line 458`), scrub the parsed structure before validation:
     ```ts
     const extracted = sanitizeValue(extractJsonObject(accumulatedContent), {
       secrets,
       maxDepth: 6,
     });
     const validated = parseAndValidateTriageResult(extracted);
     ```
     (Scrubbing the parsed JSON object catches both raw and JSON-escaped secret forms before schema/semantic validation, persistence to `ai_triages`, and emission in SSE `result`.)
  3. Add a unit test in `tests/unit/ai-triage-byok.test.ts` simulating a 200 OK BYOK SSE response whose `painPoints`, `recommendedAngle`, and `humanReviewDraftReply` echo both `sk-test-eval-5555` and `"  custom-gw-tok+42(a)[b]  "`, asserting neither key (raw, trimmed, or URI-encoded) appears in any SSE frame (`delta`/`result`) or in the persisted `ai_triages` record.

---

### 2. [MAJOR] `src/core/ai/byok-client.ts:313-314` — Pre-sanitization `.slice(0, 300)` allows partial BYOK secret leakage in HTTP error responses

- **Root Cause**:
  On non-2xx upstream BYOK responses, `streamByokTriage` truncates the raw error body **before** invoking `sanitizeText`:
  ```ts
  const rawErrBody = await response.text();
  snippet = sanitizeText(rawErrBody.slice(0, 300), secrets);
  ```
  If an upstream 401/500 error body exceeds 300 characters and places the caller's API key across index 300 (for example, `"  custom-gw-tok+42(a)[b]  "` starting at offset 288 and cut to `"custom-gw-to"`), `sanitizeText` cannot match the truncated literal secret (nor regex patterns such as `sk-[A-Za-z0-9_-]{8,}` when fewer than 8 suffix characters survive), leaking a prefix of the user's BYOK key into `UpstreamError.message`, the SSE `error` frame, and structured error logs. Because `response.text()` is already capped at `256 KiB` by `safeFetch`, sanitizing before slicing is safe and O(n).
- **Concrete Fix**:
  1. Replace `line 314` with:
     ```ts
     snippet = sanitizeText(rawErrBody, secrets).slice(0, 300);
     ```
  2. Add a regression test in `tests/unit/ai-triage-byok.test.ts` with a 401/500 body placing `"  custom-gw-tok+42(a)[b]  "` spanning offset 295 and verify no substring prefix of the key leaks into SSE frames or captured logs.

---

### 3. [MINOR] `src/core/ai/byok-client.ts:449-453` — Upstream SSE response stream is not canceled after `[DONE]`, leaking keep-alive sockets and `20_000ms` timeout timers

- **Root Cause**:
  When `mediaType === 'text/event-stream'` receives `data: [DONE]\n\n`, the loop sets `sawDone = true` and breaks, and the `finally` block calls `reader.releaseLock()` (`line 450`), but `response.cancel()` is never called on the happy path. In `executeNodeHttpsTransport` (`src/core/shared/ssrf.ts:675-777`), `cleanup()` (which clears the `20_000ms` `timeoutHandle` and destroys the underlying TLS socket) only executes on `res.on('end')`, stream error, or `ReadableStream.cancel()`. If an OpenAI-compatible gateway keeps the connection open after emitting `[DONE]`, the socket and un-`unref`ed timer remain active until remote FIN or timeout expiry.
- **Concrete Fix**:
  Immediately after the `try { ... } finally { reader.releaseLock(); }` block (`line 452`), add:
  ```ts
  if (sawDone) {
    await response.cancel().catch(() => {});
  }
  ```

---

### 4. [MINOR] `src/core/ai/zero-key-engine.ts:363-367` (and `391-394`) — Unsanitized `signal.community` and `tenant.industry` can break Zero-Key triage with banned placeholder failures

- **Root Cause**:
  `computeDeterministicTriage` sanitizes `competitors`, `keywords`, and `tenant.name` through `sanitizeExtractedTerm(...)` (which strips banned placeholder tokens like `TODO`, `TBD`, `{{`, `<company>`), but interpolates `signal.community` (`line 365`) and `tenant.industry` (`line 393`) raw into `painPoints`. For `http_feed` signals, `signal.community` originates from untrusted external RSS/Atom/JSON feed metadata; a feed title containing `TODO` or `{{name}}` will cause `parseAndValidateTriageResult` (`line 417`) to throw `ValidationError` and fail Zero-Key triage.
- **Concrete Fix**:
  Sanitize both inputs via `sanitizeExtractedTerm`:
  - Line 365: `const safeCommunity = sanitizeExtractedTerm(signal.community) || SOURCE_LABELS[signal.source];`
  - Line 393: `const safeIndustry = (sanitizeExtractedTerm(tenant.industry) || 'B2B software').toLowerCase();`

---

### 5. [MINOR] `tests/unit/ai-triage-byok.test.ts:766-875` — Missing BYOK mid-stream `AbortController.abort()` coverage (`TC-EVAL-06(e)`)

- **Root Cause**:
  `TC-EVAL-06` specifies both `(e) request.signal abort (AbortController.abort())` under the BYOK `SafeTransport` fault suite and `(h) Zero-Key mid-stream abort`. Currently `tests/unit/ai-triage-byok.test.ts` exercises mid-stream `AbortController.abort()`, double-fire `abort` + `cancel`, and post-commit `settleOrRefundOnce()` exclusively against Zero-Key mode (`lines 766-875`), without exercising a BYOK `SafeTransport` mid-stream abort verifying that `req.signal` receives the abort, credits are refunded atomically, zero `ai_triages` row is written, and the BYOK key is scrubbed from all emitted events and logs.
- **Concrete Fix**:
  Add a BYOK mid-stream abort case inside `tests/unit/ai-triage-byok.test.ts` using a `SafeTransport` whose `ReadableStream` yields an initial SSE delta and waits on `req.signal` abort, aborting via `AbortController.abort()` after the first `delta` event, and asserting `req.signal?.aborted === true`, `outcome.refunded === true`, `availableBalance` restored, zero `ai_triages` row, and zero secret leak for `CUSTOM_NON_SK_KEY`.

---

VERDICT: REVISE

---

## Round 2 Recheck

- **Stage**: Step 4.5B — Independent Zero-Context Recheck
- **Inspected Files**: `src/core/ai/byok-client.ts`, `src/core/ai/zero-key-engine.ts`, `src/core/ai/service.ts`, `src/core/shared/sanitizer.ts`, `tests/unit/ai-triage-byok.test.ts`
- **Verification Run**: `npm run typecheck`, `npm run lint`, `npm run test:unit` (all 10 test files / 87 tests pass), plus static hygiene check (zero personal paths, zero `next`/`react`/`pglite` imports in `src/core/ai`).

### Round 1 Finding Closure Status

| # | Severity | Status | Evidence |
|---|----------|--------|----------|
| 1 | MAJOR | **CLOSED** | `src/core/ai/byok-client.ts:6,462-466` now runs `sanitizeValue(extractJsonObject(accumulatedContent), { secrets, maxDepth: 6 })` before `parseAndValidateTriageResult(extracted)` across both SSE and JSON paths, scrubbing raw/trimmed/URI-encoded secrets prior to SSE `result` emission and `ai_triages` DB persistence. `tests/unit/ai-triage-byok.test.ts:606-667` verifies both `sk-` and non-`sk-` keys with `[REDACTED]` assertions on SSE events and persisted DB records. |
| 2 | MAJOR | **OPEN (Regression Test Defect)** | Production fix in `src/core/ai/byok-client.ts:314` (`snippet = sanitizeText(rawErrBody, secrets).slice(0, 300)`) is correct from root cause, **but** the regression test in `tests/unit/ai-triage-byok.test.ts:718-737,881-882,892-893` has a padding-offset mismatch that makes it tautological (see residual finding below). |
| 3 | MINOR | **CLOSED** | `src/core/ai/byok-client.ts:452-458` releases `reader.releaseLock()` in `finally` and cancels the upstream stream via `if (sawDone) { await response.cancel().catch(() => {}); }`. `tests/unit/ai-triage-byok.test.ts:487-545` exercises a keep-alive SSE stream after `[DONE]` and asserts `upstreamCanceledOnDone === true`. |
| 4 | MINOR | **CLOSED** | `src/core/ai/zero-key-engine.ts:363-367,372,400,438` sanitizes both `signal.community` and `tenant.industry` through `sanitizeExtractedTerm(...)` with placeholder-free fallbacks. `tests/unit/ai-triage-byok.test.ts:276-309` verifies an `http_feed` signal with `community: 'TODO {{untrusted-feed}} Feed'` succeeds with zero placeholder leakage. |
| 5 | MINOR | **CLOSED** | `tests/unit/ai-triage-byok.test.ts:895-982` adds full BYOK mid-stream `AbortController.abort()` coverage (`TC-EVAL-06(e)`), asserting `capturedUpstreamSignal?.aborted === true`, atomic credit refund, zero `ai_triages` persistence, and zero leakage of `CUSTOM_NON_SK_KEY` across events and logs. |

### Residual Finding

#### R2-1. [MINOR] `tests/unit/ai-triage-byok.test.ts:724,734,881-882,892-893` — Finding #2 boundary-slice regression test passes falsely even if the production fix is reverted

- **Root Cause**:
  In the two 300-character-boundary fault scenarios added for Finding #2:
  - Line 724 pads with `'A'.repeat(292)` before `CUSTOM_NON_SK_KEY.trim()` (`'custom-gw-tok+42(a)[b]'`), so only the first **8 characters** (`'custom-g'`) fall before index 300, whereas lines 881 and 892 assert `.not.toContain('custom-gw-to')` (**12 characters**).
  - Line 734 pads with `'B'.repeat(294)` before `SYNTHETIC_SK_KEY` (`'sk-test-eval-5555'`), so only the first **6 characters** (`'sk-tes'`) fall before index 300, whereas lines 882 and 893 assert `.not.toContain('sk-test-ev')` (**10 characters**).
  Because neither asserted prefix fits within `rawErrBody.slice(0, 300)`, reverting `src/core/ai/byok-client.ts:314` back to `sanitizeText(rawErrBody.slice(0, 300), secrets)` would still pass every assertion in `tests/unit/ai-triage-byok.test.ts`.
- **Concrete Fix**:
  In `tests/unit/ai-triage-byok.test.ts`:
  - Change line 724 from `'A'.repeat(292)` to `'A'.repeat(288)` so all 12 characters of `'custom-gw-to'` fall before offset 300 (while `'custom-gw-tok+42(a)[b]'` still spans offset 300).
  - Change line 734 from `'B'.repeat(294)` to `'B'.repeat(290)` so all 10 characters of `'sk-test-ev'` fall before offset 300 (still shorter than `OPENAI_KEY_REGEX`'s 11-character minimum `sk-[A-Za-z0-9_-]{8,}`, so pre-fix truncation genuinely leaks `'sk-test-ev'` and fails the assertion while the fixed code redacts it to `'[REDACTED]'` before slicing).

---

VERDICT: REVISE
