# AGENTS.md — SignalFlow AI Engineering & Deliverable Standards

This repository (`signalflow-ai`) is an independent, public-facing B2B SaaS engineering portfolio and reusable multi-tenant AI foundation. All source code, documentation, tests, and commit history must meet client-deliverable audit quality.

---

## 1. Security, Cleanliness & Audit Red Lines (Mandatory)

All code in this repository must be cleanly auditable, self-hostable, and extensible by any third-party engineering team:

- **Zero Backdoors or Hidden Locks**: Never introduce any remote `kill-switch`, license time-lock, hardware binding, undocumented outbound telemetry, or obfuscated code.
- **Zero Hardcoded Secrets or Machine Paths**: Never commit API keys, tokens, cookies, database passwords, personal absolute filesystem paths (such as `/Users/...` or `/home/...`), or local proxy addresses (`127.0.0.1:7890`, etc.). Inject all runtime settings via environment variables and keep `.env.example` strictly secret-free.
- **Zero Private Business Data**: Never mix client proposals, pricing notes, chat logs, or third-party confidential/NDA details into this repository. All fixtures, demo tenants, and test cases must use synthetic English B2B data only.
- **Strict Clean-Delivery Verification**: Maintain `scripts/delivery-audit.sh` to automatically verify zero secret leaks, zero personal paths, zero forbidden patterns, and clean build hygiene before delivery.

---

## 2. Core Architecture & Reliability Boundaries

- **Framework-Agnostic Domain Core (`src/core/`)**: Keep tenant isolation, RBAC, credit ledger & guardrails, transactional job queue, pluggable connectors, AI streaming schemas, and CRM state machines strictly decoupled from Next.js (`src/app/`) so `src/core/` and `src/worker/` remain cleanly reusable across projects.
- **Transactional Integrity (No Redis)**: Use PostgreSQL (`Drizzle ORM`) with `FOR UPDATE SKIP LOCKED` transactional job claiming so job enqueue, credit reservation, and append-only ledger writes succeed or roll back atomically in a single DB transaction. Maintain full feature parity in the session-isolated `memory` adapter for zero-DB Live Demo mode.
- **Five Credit & Execution Guardrails**:
  1. Weighted credit cost table per signal source and AI action;
  2. Atomic transactional deduction/reservation with automatic refund on terminal failure (no negative balance drift under concurrency);
  3. Hard per-run and monthly credit caps;
  4. Strict idempotency and deduplication keys (`tenantId + source + externalId`);
  5. Rate limits, SSRF URL safety validation, bounded exponential backoff, and dead-letter transition.
- **BYOK & Human-in-the-Loop Safety**:
  - User-supplied OpenAI-compatible API keys (BYOK) may live in browser tab memory only—never persisted to disk/database and never written to server logs or error responses.
  - External reply drafts require explicit human review/confirmation; never implement autonomous unsolicited posting or CAPTCHA/anti-bot circumvention.

---

## 3. Code Quality, Testing & Delivery Conventions

- **English Only**: Code, comments, UI copy, `README.md`, tests, and Git commits must be clear, natural English.
- **Local Port**: Standardize local Next.js dev/start on port `3101`.
- **Verification Pyramid**: Every milestone must pass `npm run typecheck`, `npm run lint` (if configured), `npm run test:unit` (Vitest), `npm run build`, `npm run test:e2e` (Playwright 3-layer suite), and `./scripts/delivery-audit.sh`.
- **Git & Release Discipline**: Never auto-push to remote repositories (`git push`) and never auto-deploy to cloud hosts without explicit user instruction. Keep large binary captures (`artifacts/ui-shots/`, `portfolio-media/`) gitignored.
