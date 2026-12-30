// Framework-agnostic SignalFlow AI domain core barrel exports.
// Strictly zero imports from Next.js, React, src/app, src/components, src/lib, or PGlite.

export * from './shared/domain-types';
export * from './shared/pricing';
export * from './shared/sanitizer';
export * from './shared/clock';
export * from './shared/ids';
export * from './shared/errors';
export * from './shared/logger';
export * from './shared/ssrf';

export * from './storage/types';
export * from './storage/seed-data';
export * from './storage/factory';
export * from './storage/memory/mutex';
export * from './storage/memory/adapter';
export * from './storage/memory/session-store';
export * from './storage/postgres/schema';
export * from './storage/postgres/client';
export * from './storage/postgres/adapter';
export * from './storage/postgres/migrate';
export * from './storage/postgres/seed';

export * from './tenant/types';
export * from './tenant/rbac';
export * from './tenant/service';

export * from './credits/types';
export * from './credits/idempotency';
export * from './credits/rate-limit';
export * from './credits/service';

export * from './queue/types';
export * from './queue/backoff';
export * from './queue/engine';
export * from './queue/processor';

export * from './monitors/service';
export * from './analytics/service';

export * from './connectors/types';
export * from './connectors/registry';
export * from './connectors/demo-fixtures';
export * from './connectors/demo-connectors';
export * from './connectors/http-feed';

export * from './ai/schema';
export * from './ai/zero-key-engine';
export * from './ai/byok-client';
export {
  AiTriageService,
  TRIAGE_RESERVATION_TTL_MS,
  type AiTriageServiceOptions,
  type PreparedTriageStream,
  type StartTriageInput,
  type TriageRunOutcome,
} from './ai/service';

export * from './crm/types';
export * from './crm/state-machine';
export * from './crm/export';
export * from './crm/service';
