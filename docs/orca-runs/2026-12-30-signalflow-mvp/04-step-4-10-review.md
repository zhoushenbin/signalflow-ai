# Step 4.10B — Independent Read-Only Review (Delivery Audit, CI & Docs)

- **Run ID**: `2026-12-30-signalflow-mvp`
- **Stage**: Step 4.10B — Delivery Audit, CI & Docs Diff Reviewer (Deep Tier)
- **Reviewed Targets**:
  - `INITIAL_BRIEF.md` (`git diff`)
  - `scripts/delivery-audit.sh`
  - `.github/workflows/ci.yml`
  - `scripts/capture-portfolio-media.ts`
  - `README.md`
- **Truth Sources**: `AGENTS.md`, `docs/orca-runs/2026-12-30-signalflow-mvp/02-dev-plan.md` (Step 4.10), `docs/orca-runs/2026-12-30-signalflow-mvp/03-test-contract.md` (`TC-AUDIT-01`..`06`)

---

## Verification Evidence Summary

1. **`scripts/delivery-audit.sh` (`TC-AUDIT-01`, `TC-AUDIT-06`)**:
   - Executable bit confirmed (`-rwxr-xr-x`).
   - Syntax and runtime verified under macOS `GNU bash 3.2.57` and `BSD grep 2.6.0-FreeBSD`: `bash -n scripts/delivery-audit.sh` exits `0`; `bash scripts/delivery-audit.sh` passes all 10 checks (`10 passed, 0 failed`, exit `0`) with zero false positives across all 179 tracked/non-gitignored files.
   - Zero bash 4+ constructs (`declare -A`, `mapfile`, `globstar`) and zero `grep -P` calls.
   - Synthetic positive/negative probing verified genuine violation detection across Checks 1–10 (all 7 secret classes, concrete home paths without matching `/Users/...` ellipsis, local proxies, backdoor/eval/auto-post patterns with narrow UI-disclaimer exemption, static import/`require` decoupling + `pglite` ban, Redis/BullMQ across manifests/lockfile/`src/`, tracked/unignored artifact/env/key/doc-binary leaks, `.env.example` hygiene, BYOK Web Storage ban, and UTF-8 CJK + restricted vocabulary detection).
2. **`.github/workflows/ci.yml` (`TC-AUDIT-05`)**:
   - Valid YAML parsed cleanly with all 3 required jobs on `ubuntu-latest` and Node `22` LTS:
     - `quality-and-audit`: `npm ci`, `npm run typecheck`, `npm run lint`, `chmod +x scripts/delivery-audit.sh && ./scripts/delivery-audit.sh`.
     - `unit-and-postgres-integration`: `postgres:16-alpine` service with `pg_isready` healthcheck, `CI: "true"`, `STORAGE_DRIVER: postgres`, `DATABASE_URL`, `npm run db:migrate`, `npm run db:seed`, `npm run test:unit`, `npm run test:integration`. Confirmed `tests/unit/api-route-handlers.test.ts` resets `STORAGE_DRIVER='memory'` in `beforeEach` so unit tests do not break under job-level `STORAGE_DRIVER=postgres`.
     - `build-and-playwright`: `needs: [quality-and-audit]`, `CI: "true"`, `PORT: "3101"`, `STORAGE_DRIVER: memory`, `npx playwright install --with-deps chromium`, `npm run build`, `npm run test:e2e`, and failure report upload.
   - Zero syntax or contract defects identified.
3. **`scripts/capture-portfolio-media.ts` (`TC-AUDIT-03`, `TC-AUDIT-04`)**:
   - Passes `npm run typecheck` and `npm run lint` cleanly; zero hardcoded personal paths, secrets, or restricted vocabulary.
   - Empirical teardown test confirmed `spawn('npm', ['run', 'start'])` + `child.kill('SIGTERM')` in `finally` exits cleanly (`code=0`) with zero lingering listeners on the target port.
   - Exact 18 pure-ASCII PNGs confirmed in gitignored `artifacts/ui-shots/signalflow-mvp/` matching `TC-AUDIT-03` (`12` desktop at `1440x900`, `6` mobile at `390x844`; luminance sampling confirmed genuine Light ~245 vs Dark ~25 rendering on both desktop and mobile).
   - All 5 required deliverables confirmed in gitignored `portfolio-media/` matching `TC-AUDIT-04`: `card4-cover-light.png` (`2880x1800`), `card4-cover-dark.png` (`2880x1800`), `card4-architecture-qa.png` (`2880x1800`), `card4-demo-video.mp4` (`ffprobe`: `codec_name=h264`, `pix_fmt=yuv420p`, `1280x720`, `24 fps`, `27.17s`, `moov` at byte `36` before `mdat` at byte `8485` confirming `+faststart`), and `showcase-copy.md` (clean English, zero secrets/personal paths/restricted vocabulary).
4. **`README.md` & `INITIAL_BRIEF.md` (`TC-AUDIT-01`, `TC-AUDIT-02`)**:
   - `git diff INITIAL_BRIEF.md` is strictly the approved single-line neutral-wording scrub referencing `portfolio-media/showcase-copy.md`.
   - `README.md` accurately matches `package.json` scripts, port `3101`, `.env.example` variables, `src/core/shared/pricing.ts` credit table, `22` route handler files (`25` endpoints), 4-service `docker-compose.yml`, and seeded workspace baselines; zero CJK, personal paths, secrets, or restricted vocabulary.

---

## Findings

### 1. `[MINOR]` `scripts/delivery-audit.sh:127-129` — Check 5 decoupling regex misses dynamic `import(...)` calls
- **Root Cause**: `IMPORT_NEXT_REACT_RE` and `IMPORT_REL_ESCAPE_RE` match `(from|import)[[:space:]]*['"]`, and `REQUIRE_BAD_RE` matches only `require\(`. Consequently, dynamic imports such as `await import('next/headers')` or `await import('../lib/api/http')` inside `src/core/` or `src/worker/` are not matched by Check 5 (empirically verified via stdin probe; zero dynamic imports exist in `src/core/` or `src/worker/` today).
- **Concrete Fix**: Update `REQUIRE_BAD_RE` on line 129 to match both `require(` and dynamic `import(`:
  ```bash
  REQUIRE_BAD_RE='(require|import)\([[:space:]]*['"'"'"](next(/|['"'"'"])|react(-dom)?(/|['"'"'"])|@/(app|components|lib)(/|['"'"'"])|\.\./([^'"'"'"]*/)?(app|components|lib)(/|['"'"'"]))'
  ```

### 2. `[MINOR]` `scripts/delivery-audit.sh:251-253` — Check 9 BYOK Web Storage scan omits App Router `/workspace` and `/triage` page files
- **Root Cause**: The `case` filter on line 252 scans `src/lib/client/byok-context.tsx`, `src/components/workspace/*`, and `src/components/triage/*`, but omits `src/app/workspace/*`, `src/app/triage/*`, and `src/lib/client/api-client.ts` (which attaches BYOK request headers). Currently zero Web Storage or `document.cookie` references exist anywhere under `src/`.
- **Concrete Fix**: Expand the line 252 `case` pattern to:
  ```bash
  src/lib/client/byok-context.tsx|src/lib/client/api-client.ts|src/app/workspace/*|src/app/triage/*|src/components/workspace/*|src/components/triage/*)
  ```

### 3. `[MINOR]` `scripts/capture-portfolio-media.ts:38-86,597-645` — Server child-process teardown lacks process-group kill, signal traps, and early-exit detection
- **Root Cause**:
  1. `startServer()` spawns `npm run start` without `detached: true`, and `stopServer()` sends `child.kill('SIGTERM')` / `child.kill('SIGKILL')` only to the `npm` wrapper PID. Although normal `SIGTERM` exits cleanly without orphans, hitting the 5-second `SIGKILL` fallback kills only `npm` and can leave the grandchild `next-server` listening on port `3101`.
  2. `main()` registers no `SIGINT`/`SIGTERM` handlers, so an external `SIGTERM` to the capture script bypasses `finally` and can orphan the spawned server and Chromium process.
  3. `waitForServer()` polls `HEALTH_URL` for up to `60_000ms` without checking `serverProc.exitCode !== null`, causing a 60-second hang if `npm run start` fails immediately (for example, when `.next` is absent).
- **Concrete Fix**: Spawn the server in its own process group (`detached: true`, or spawn the local `next` binary directly) and signal `-child.pid` in `stopServer()`; pass `serverProc` into `waitForServer()` to fail fast on non-null `exitCode`; and attach one-shot `SIGINT`/`SIGTERM` cleanup handlers in `main()` that close the browser and stop `serverProc` before exiting.

### 4. `[MINOR]` `scripts/capture-portfolio-media.ts:449-453` — Unawaited `pendingWrites` before directory removal on screencast error path
- **Root Cause**: In `captureDemoVideoViaScreencast`, if `runDemoWalkthrough(page)` throws mid-capture, the `finally` block clears `pendingWrites = []` and calls `fs.rm(framesDir, { recursive: true, force: true })` without awaiting `Promise.allSettled(pendingWrites)` first, allowing in-flight `fs.writeFile` promises to race directory deletion and raise unhandled `ENOENT` rejections.
- **Concrete Fix**: In `finally`, call `await cdp.send('Page.stopScreencast').catch(() => {})` and `await Promise.allSettled(pendingWrites)` before `await context.close()` and `await fs.rm(framesDir, { recursive: true, force: true })`.

---

## Severity Tally
- **BLOCKER**: `0`
- **MAJOR**: `0`
- **MINOR**: `4`

All Step 4.10 acceptance criteria (`TC-AUDIT-01` through `TC-AUDIT-06`), clean-delivery checks, CI workflow jobs, QA screenshots, portfolio assets, and documentation accuracy pass without blocking or major defects.

VERDICT: CLEAN
