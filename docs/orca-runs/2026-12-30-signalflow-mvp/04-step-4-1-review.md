# Step 4.1B — Independent Code Review Report (Step 4.1)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.1B — Independent Single-Step Diff Review
- **Scope**: Step 4.1 (Foundation, Next.js 15 / Tailwind v4 Scaffold, Shared Primitives & Infra Configs)
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Sections 2.1, 2.2, 2.3, Step 4.1), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-UNIT-01`, `TC-UNIT-15`)

---

## Verification Executed (Read-Only)

- Inspected `git status --short`, `git diff .gitignore`, and all created configuration, Docker, source, and test files.
- Verified `package.json` dependency pins, installed versions in `node_modules`, and confirmed zero Redis/BullMQ packages across `package.json` and `package-lock.json`.
- Confirmed `npm run typecheck`, `npm run lint`, and `npm run test:unit` (9/9 passing, including `@electric-sql/pglite@0.3.16` WASM smoke check on local runtime) exit `0`.
- Probed `eslint.config.mjs` `no-restricted-imports` rules directly via `eslint --stdin --stdin-filename` across 21 import/re-export test vectors (`next`, `next/*`, `react`, `react-dom/*`, `@/app`, `@/components`, `@/lib`, relative escapes, and `@electric-sql/pglite` / `drizzle-orm/pglite` under `src/**`).

---

## Audit Summary by Checklist Area

1. **Plan & Contract Conformance**: All Step 4.1 target files are present; all pinned dependencies (`next@15.5.31`, `react@19.3.1`, `react-is@19.3.1`, `recharts@3.11.3`, `zod@3.25.76`, `drizzle-orm@0.45.4`, `typescript@5.9.3`, `eslint@9.39.5`, `@electric-sql/pglite@0.3.16` in `devDependencies` only, zero Redis/BullMQ) and all 14 `package.json` scripts match Section 2.1; port `3101` is consistently configured across `package.json`, `Dockerfile`, `docker-compose.yml`, `.env.example`, and `orca.yaml`.
2. **ESLint & Boundary Guards**: `eslint.config.mjs` properly wires `FlatCompat`, bans `next`/`react`/`react-dom`/`@/app`/`@/components`/`@/lib` and 1–3 level relative escapes inside `src/core/**` and `src/worker/**`, and bans `@electric-sql/pglite` and `drizzle-orm/pglite` everywhere under `src/**`. One minor gap exists for bare directory escapes at depth >= 4 (Finding 4).
3. **Shared Primitives Correctness**: `domain-types.ts`, `pricing.ts`, `errors.ts`, `clock.ts`, `ids.ts`, and `logger.ts` match the frozen contract cleanly. `sanitizer.ts` correctly uses literal `split/join` for raw, `.trim()`, and `encodeURIComponent()` forms plus `Bearer`/`sk-`/`gsk_`/`AIza` regexes, with one minor edge case for whitespace-only secrets (Finding 2).
4. **Docker & Infra Hygiene**: `Dockerfile` defines all 4 targets (`deps`, `builder`, `web`, `worker`), creates `public/` in `builder` before `npm run build` so `web` never crashes on a missing `public/` directory, and retains `node_modules` (including `tsx`), `tsconfig.json`, `src/core/`, `src/worker/`, and `drizzle/` in `worker`. `docker-compose.yml` defines the 4 required services (`postgres`, one-shot `migrate`, `web`, `worker`) with zero Redis. However, the repository is missing a `.dockerignore` file, causing `COPY . .` in `builder` to overwrite the Alpine `node_modules` from `deps` and leak local workspace files into the build context (Finding 1).
5. **Test Quality**: `tests/unit/shared-primitives.test.ts` performs genuine behavioral assertions with no mock theater and enforces CI / Node < 25 hard-fail on PGlite init failure, with one minor try/catch scoping issue around `expect(...)` (Finding 3).

---

## Findings

### Finding 1 — [MAJOR] Missing `.dockerignore` overwrites Alpine `node_modules` in `builder` and leaks local workspace files
- **Location**: `Dockerfile:8-9` (missing `.dockerignore` at repository root)
- **Root Cause**: The `builder` stage copies Linux Alpine dependencies via `COPY --from=deps /app/node_modules ./node_modules` and immediately executes `COPY . .` with no `.dockerignore` file in the repository root. When `docker build` or `docker compose up --build` runs from a developer checkout that already has `node_modules/` (for example, macOS or Windows host native bindings for `@tailwindcss/oxide`, `@next/swc`, or `lightningcss`) or `.next/`, `COPY . .` overwrites `/app/node_modules` with incompatible host binaries and breaks `npm run build` inside the container. It also copies local `.env` / `.env.local` files (if present), `.git/`, `.next/`, `artifacts/`, and `portfolio-media/` into the Docker build context and `builder` image layer.
- **Concrete Fix**: Add a root `.dockerignore` file excluding `node_modules`, `.next`, `out`, `dist`, `build`, `.git`, `.env`, `.env.*`, `!.env.example`, `*.pem`, `*.key`, `artifacts`, `portfolio-media`, `coverage`, `playwright-report`, `test-results`, `*.log`, and `.DS_Store`.

### Finding 2 — [MINOR] Whitespace-only secrets corrupt text in `sanitizeText`
- **Location**: `src/core/shared/sanitizer.ts:10-29`
- **Root Cause**: `expandSecretVariants` checks `if (!raw) continue;`, computes `const trimmed = raw.trim();`, and iterates over `[raw, trimmed]`, checking `candidate.length === 0` per item. If a caller passes a whitespace-only string (such as `" "` or `"   "`, e.g. from a blank BYOK header), `trimmed` is skipped while `raw` and `encodeURIComponent(raw)` (`"%20"`) are still added to `variants`. Calling `sanitizeText("Request failed", [" "])` then replaces every space in the string with `"[REDACTED]"`.
- **Concrete Fix**: Check `trimmed.length === 0` before adding any variants for that entry (`const trimmed = raw.trim(); if (trimmed.length === 0) { continue; }`), and add a regression case in `tests/unit/shared-primitives.test.ts` confirming whitespace-only secrets leave output unaltered.

### Finding 3 — [MINOR] PGlite smoke test places `expect(...)` inside the Node `>= 25` skip `try/catch`
- **Location**: `tests/unit/shared-primitives.test.ts:173-184`
- **Root Cause**: `expect(result.rows[0]?.ok).toBe(1)` sits inside the `try` block whose `catch` handler invokes `ctx.skip(...)` on local Node `>= 25`. If PGlite WASM initializes successfully on a local Node `>= 25` host but returns an unexpected query result, the Vitest `AssertionError` is caught and converted into a skip instead of failing the test.
- **Concrete Fix**: Capture `let okValue: number | undefined;` inside the `try` block (wrapping only module import, `new mod.PGlite()`, and `pglite.query(...)`), return after `ctx.skip(...)` in `catch`, and assert `expect(okValue).toBe(1)` outside the `try/catch`.

### Finding 4 — [MINOR] ESLint relative-escape patterns miss bare directory imports at depth `>= 4`
- **Location**: `eslint.config.mjs:40-62`
- **Root Cause**: The relative-escape pattern group in `restrictedFrameworkAndLayerImports` includes `'**/app/**'`, `'**/components/**'`, `'**/lib/**'` (which require a trailing segment) and explicit 1–3 level bare paths (`../app` through `../../../lib`), so bare barrel imports from depth 4+ (such as `import x from '../../../../app'` inside a deeply nested module under `src/core/`) bypass `no-restricted-imports`.
- **Concrete Fix**: Add `'../**/app'`, `'../**/components'`, and `'../**/lib'` to the relative-escape pattern group in `eslint.config.mjs` (which matches any parent-directory depth without matching same-directory `./app` imports).

---

VERDICT: REVISE


---

## Round 2 Recheck

- **Scope**: Re-verified all 4 Round 1 findings (1 MAJOR, 3 MINOR) against `.dockerignore`, `src/core/shared/sanitizer.ts`, `tests/unit/shared-primitives.test.ts`, `eslint.config.mjs`, and `Dockerfile`.
- **Verification Executed**:
  - `npm run typecheck` — PASS (exit `0`).
  - `npm run lint` — PASS (exit `0`).
  - `npm run test:unit` — PASS (`10/10` tests passing, including the new whitespace-only secret test and PGlite WASM smoke gate).
  - Direct `eslint --stdin --stdin-filename src/core/a/b/c/test.ts` probes confirmed `../../../../app`, `../../../../../components`, `../../../../lib`, `../../../../app/page`, `../app`, `@electric-sql/pglite`, and `next/server` are all blocked while `./app` and `./local-helper` remain allowed.

### Resolution Status

1. **Finding 1 [MAJOR] — Resolved**: Root `.dockerignore` now excludes `node_modules`, `.next`, `out`, `dist`, `build`, `*.tsbuildinfo`, `.git`, `docs/orca-runs`, `.env`, `.env.*` (with `!.env.example`), `*.pem`, `*.key`, `coverage`, `playwright-report`, `test-results`, `artifacts`, `portfolio-media`, `.DS_Store`, and `*.log` without excluding any inputs needed by `Dockerfile`.
2. **Finding 2 [MINOR] — Resolved**: `expandSecretVariants` in `src/core/shared/sanitizer.ts` now skips entries when `raw.trim().length === 0` before emitting raw or URI-encoded variants, backed by the new whitespace-only secret regression test in `tests/unit/shared-primitives.test.ts`.
3. **Finding 3 [MINOR] — Resolved**: The PGlite smoke test in `tests/unit/shared-primitives.test.ts` now limits the Node `>= 25` skip `try/catch` to dynamic import, instantiation, and `waitReady` (closing any partial instance on error), while running `pglite.query('SELECT 1 AS ok')` and `expect(result.rows[0]?.ok).toBe(1)` outside the skip handler with a `finally` cleanup block.
4. **Finding 4 [MINOR] — Resolved**: `eslint.config.mjs` now includes `'../**/app'`, `'../**/components'`, and `'../**/lib'`, closing bare relative directory escapes at depth `>= 4` without false positives on same-directory `./app` imports.

VERDICT: CLEAN
