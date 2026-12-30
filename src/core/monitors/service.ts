import {
  executeIdempotent,
  validateIdempotencyKey,
} from '../credits/idempotency';
import { SystemClock, type Clock } from '../shared/clock';
import {
  SIGNAL_SOURCES,
  type JobStatus,
  type Role,
  type SignalSource,
} from '../shared/domain-types';
import {
  NotFoundError,
  UnprocessableEntityError,
  ValidationError,
} from '../shared/errors';
import { createId } from '../shared/ids';
import { getSourceCreditCost } from '../shared/pricing';
import { validateExternalUrl, type DnsLookupFn } from '../shared/ssrf';
import type {
  AiTriageRecord,
  JobRecord,
  ListSignalsFilter,
  MonitorRecord,
  SignalRecord,
  StorageAdapter,
} from '../storage/types';
import { assertPermission } from '../tenant/rbac';

export const MIN_CADENCE_MINUTES = 5;
export const MAX_CADENCE_MINUTES = 10_080; // 7 days
export const DEFAULT_CADENCE_MINUTES = 60;
export const MAX_MONITOR_NAME_LENGTH = 120;
export const MAX_MONITOR_LIST_ITEMS = 20;
export const MAX_MONITOR_TERM_LENGTH = 80;
export const MAX_TARGET_URL_LENGTH = 2_048;

export interface MonitorLastJobSummary {
  id: string;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  resultSummary: Record<string, unknown> | null;
  retriedByJobId: string | null;
  createdAt: Date;
  completedAt: Date | null;
}

export interface EnrichedMonitor extends MonitorRecord {
  creditCost: number;
  lastJob: MonitorLastJobSummary | null;
}

export interface EnrichedSignal extends SignalRecord {
  triage: AiTriageRecord | null;
  promotedLeadId: string | null;
}

export interface CreateMonitorServiceInput {
  name: string;
  source: SignalSource;
  keywords: string[];
  competitors?: string[];
  targetUrl?: string | null;
  isActive?: boolean;
  cadenceMinutes?: number;
}

export interface CreateMonitorIdempotentInput extends CreateMonitorServiceInput {
  idempotencyKey?: string;
  idempotencyScope?: string;
  requestPayload?: unknown;
}

export interface CreateMonitorIdempotentResult {
  monitor: EnrichedMonitor;
  status: number;
  replayed: boolean;
}

export interface UpdateMonitorServiceInput {
  name?: string;
  keywords?: string[];
  competitors?: string[];
  targetUrl?: string | null;
  isActive?: boolean;
  cadenceMinutes?: number;
}

export interface MonitorManualRunPrecheckResult {
  monitor: EnrichedMonitor;
  creditCost: number;
}

export interface MonitorServiceOptions {
  storage: StorageAdapter;
  clock?: Clock;
  dnsLookup?: DnsLookupFn;
}

function normalizeStringList(
  values: string[] | undefined,
  field: string,
  requiredNonEmpty: boolean,
): string[] {
  const raw = values ?? [];
  if (!Array.isArray(raw)) {
    throw new ValidationError(`${field} must be an array of strings.`, { field });
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new ValidationError(`${field} items must be strings.`, { field });
    }
    const trimmed = item.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.length > MAX_MONITOR_TERM_LENGTH) {
      throw new ValidationError(
        `${field} entries must be at most ${MAX_MONITOR_TERM_LENGTH} characters.`,
        { field },
      );
    }
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  if (out.length > MAX_MONITOR_LIST_ITEMS) {
    throw new ValidationError(
      `${field} supports at most ${MAX_MONITOR_LIST_ITEMS} entries.`,
      { field },
    );
  }
  if (requiredNonEmpty && out.length === 0) {
    throw new ValidationError(`${field} must contain at least one non-empty term.`, {
      field,
    });
  }
  return out;
}

function validateCadenceMinutes(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_CADENCE_MINUTES;
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_CADENCE_MINUTES ||
    value > MAX_CADENCE_MINUTES
  ) {
    throw new ValidationError(
      `cadenceMinutes must be an integer between ${MIN_CADENCE_MINUTES} and ${MAX_CADENCE_MINUTES}.`,
      { field: 'cadenceMinutes' },
    );
  }
  return value;
}

function normalizeTargetUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new ValidationError('targetUrl must be a string or null.', {
      field: 'targetUrl',
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > MAX_TARGET_URL_LENGTH) {
    throw new ValidationError(
      `targetUrl must be at most ${MAX_TARGET_URL_LENGTH} characters.`,
      { field: 'targetUrl' },
    );
  }
  return trimmed;
}

function toLastJobSummary(job: JobRecord | undefined): MonitorLastJobSummary | null {
  if (!job) {
    return null;
  }
  return {
    id: job.id,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    lastError: job.lastError,
    resultSummary: job.resultSummary,
    retriedByJobId: job.retriedByJobId,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
  };
}

function buildLatestJobMap(jobs: JobRecord[]): Map<string, JobRecord> {
  const latest = new Map<string, JobRecord>();
  for (const job of jobs) {
    if (!job.monitorId) {
      continue;
    }
    const existing = latest.get(job.monitorId);
    if (
      !existing ||
      job.createdAt.getTime() > existing.createdAt.getTime() ||
      (job.createdAt.getTime() === existing.createdAt.getTime() &&
        job.id.localeCompare(existing.id) > 0)
    ) {
      latest.set(job.monitorId, job);
    }
  }
  return latest;
}

function rehydrateDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function rehydrateNullableDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  return rehydrateDate(value);
}

function rehydrateEnrichedMonitor(raw: EnrichedMonitor): EnrichedMonitor {
  return {
    ...raw,
    lastRunAt: rehydrateNullableDate(raw.lastRunAt as unknown as Date | string | null),
    createdAt: rehydrateDate(raw.createdAt as unknown as Date | string),
    updatedAt: rehydrateDate(raw.updatedAt as unknown as Date | string),
    lastJob: raw.lastJob
      ? {
          ...raw.lastJob,
          createdAt: rehydrateDate(raw.lastJob.createdAt as unknown as Date | string),
          completedAt: rehydrateNullableDate(
            raw.lastJob.completedAt as unknown as Date | string | null,
          ),
        }
      : null,
  };
}

function validateAndNormalizeCreateInput(input: CreateMonitorServiceInput): {
  name: string;
  source: SignalSource;
  keywords: string[];
  competitors: string[];
  cadenceMinutes: number;
  targetUrl: string | null;
  isActive: boolean;
} {
  if (!SIGNAL_SOURCES.includes(input.source)) {
    throw new ValidationError('Invalid monitor source.', {
      field: 'source',
      source: input.source,
    });
  }

  const trimmedName = typeof input.name === 'string' ? input.name.trim() : '';
  if (trimmedName.length === 0 || trimmedName.length > MAX_MONITOR_NAME_LENGTH) {
    throw new ValidationError(
      `Monitor name must be between 1 and ${MAX_MONITOR_NAME_LENGTH} characters.`,
      { field: 'name' },
    );
  }

  return {
    name: trimmedName,
    source: input.source,
    keywords: normalizeStringList(input.keywords, 'keywords', true),
    competitors: normalizeStringList(input.competitors, 'competitors', false),
    cadenceMinutes: validateCadenceMinutes(input.cadenceMinutes),
    targetUrl: normalizeTargetUrl(input.targetUrl),
    isActive: input.isActive ?? true,
  };
}

export class MonitorService {
  private readonly storage: StorageAdapter;
  private readonly clock: Clock;
  private readonly dnsLookup?: DnsLookupFn;

  constructor(options: MonitorServiceOptions) {
    this.storage = options.storage;
    this.clock = options.clock ?? new SystemClock();
    this.dnsLookup = options.dnsLookup;
  }

  /**
   * Enforces the canonical `http_feed` validation order across create, update,
   * and manual-run pre-flight:
   *   1. Require non-empty `targetUrl` whenever effective `source === 'http_feed'` (400 VALIDATION_ERROR)
   *   2. Run `validateExternalUrl(targetUrl)` FIRST whenever `targetUrl` is supplied (422 SSRF_BLOCKED)
   *   3. Enforce `tenant_settings.allowHttpFeed === true` (422 HTTP_FEED_DISABLED)
   */
  private async validateHttpFeedAndTargetUrl(params: {
    tenantId: string;
    effectiveSource: SignalSource;
    effectiveTargetUrl: string | null;
    targetUrlSupplied: boolean;
  }): Promise<void> {
    const { tenantId, effectiveSource, effectiveTargetUrl, targetUrlSupplied } =
      params;

    if (effectiveSource === 'http_feed' && !effectiveTargetUrl) {
      throw new ValidationError(
        'targetUrl is required when monitor source is http_feed.',
        { field: 'targetUrl', source: 'http_feed' },
      );
    }

    if (targetUrlSupplied && effectiveTargetUrl) {
      await validateExternalUrl(effectiveTargetUrl, {
        dnsLookup: this.dnsLookup,
      });
    }

    if (effectiveSource === 'http_feed') {
      const settings = await this.storage.getTenantSettings(tenantId);
      if (!settings) {
        throw new NotFoundError('Workspace settings not found.', { tenantId });
      }
      if (!settings.allowHttpFeed) {
        throw new UnprocessableEntityError(
          'HTTP_FEED_DISABLED',
          'Live HTTP feed monitors are disabled in workspace settings.',
          { tenantId, source: 'http_feed' },
        );
      }
    }
  }

  async listMonitors(
    tenantId: string,
    filter: { isActive?: boolean; source?: SignalSource } = {},
  ): Promise<EnrichedMonitor[]> {
    const [monitors, latestJobs] = await Promise.all([
      this.storage.listMonitors(tenantId, filter),
      this.storage.listLatestJobPerMonitor(tenantId),
    ]);

    const latestJobByMonitorId = buildLatestJobMap(latestJobs);
    return monitors.map((monitor) => ({
      ...monitor,
      creditCost: getSourceCreditCost(monitor.source),
      lastJob: toLastJobSummary(latestJobByMonitorId.get(monitor.id)),
    }));
  }

  async getMonitorById(
    tenantId: string,
    monitorId: string,
  ): Promise<EnrichedMonitor> {
    const [monitor, jobs] = await Promise.all([
      this.storage.getMonitorById(tenantId, monitorId),
      this.storage.listJobs(tenantId, { monitorId, limit: 10 }),
    ]);

    if (!monitor) {
      throw new NotFoundError('Monitor not found.', { monitorId });
    }

    const latestJobByMonitorId = buildLatestJobMap(jobs);
    return {
      ...monitor,
      creditCost: getSourceCreditCost(monitor.source),
      lastJob: toLastJobSummary(latestJobByMonitorId.get(monitor.id)),
    };
  }

  async createMonitor(
    tenantId: string,
    actorRole: Role,
    input: CreateMonitorServiceInput,
  ): Promise<EnrichedMonitor> {
    const result = await this.createMonitorIdempotent(
      tenantId,
      actorRole,
      input,
    );
    return result.monitor;
  }

  /**
   * Atomically creates a monitor and its audit log entry inside a single
   * database transaction, with optional single-tx `Idempotency-Key` support.
   * All stateless validation and outbound SSRF checks execute strictly BEFORE
   * entering the transaction.
   */
  async createMonitorIdempotent(
    tenantId: string,
    actorRole: Role,
    input: CreateMonitorIdempotentInput,
  ): Promise<CreateMonitorIdempotentResult> {
    assertPermission(actorRole, 'monitors:create');

    if (input.idempotencyKey !== undefined) {
      validateIdempotencyKey(input.idempotencyKey);
    }

    const normalized = validateAndNormalizeCreateInput(input);

    await this.validateHttpFeedAndTargetUrl({
      tenantId,
      effectiveSource: normalized.source,
      effectiveTargetUrl: normalized.targetUrl,
      targetUrlSupplied: normalized.targetUrl !== null,
    });

    const executeCreateTx = async (
      tx: Parameters<Parameters<StorageAdapter['runInTransaction']>[0]>[0],
    ): Promise<{ status: number; body: EnrichedMonitor; resourceId: string }> => {
      if (normalized.source === 'http_feed') {
        const settings = await tx.getTenantSettings(tenantId);
        if (!settings) {
          throw new NotFoundError('Workspace settings not found.', { tenantId });
        }
        if (!settings.allowHttpFeed) {
          throw new UnprocessableEntityError(
            'HTTP_FEED_DISABLED',
            'Live HTTP feed monitors are disabled in workspace settings.',
            { tenantId, source: 'http_feed' },
          );
        }
      }

      const now = this.clock.now();
      const monitor = await tx.createMonitor({
        id: createId('mon'),
        tenantId,
        name: normalized.name,
        source: normalized.source,
        keywords: normalized.keywords,
        competitors: normalized.competitors,
        targetUrl: normalized.targetUrl,
        isActive: normalized.isActive,
        cadenceMinutes: normalized.cadenceMinutes,
        lastRunAt: null,
        createdAt: now,
        updatedAt: now,
      });

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'monitor',
        entityId: monitor.id,
        action: 'monitor_created',
        fromState: null,
        toState: monitor.isActive ? 'active' : 'paused',
        metadata: {
          source: monitor.source,
          keywordCount: monitor.keywords.length,
          competitorCount: monitor.competitors.length,
        },
        createdAt: now,
      });

      const enriched: EnrichedMonitor = {
        ...monitor,
        creditCost: getSourceCreditCost(monitor.source),
        lastJob: null,
      };

      return {
        status: 201,
        resourceId: monitor.id,
        body: enriched,
      };
    };

    if (input.idempotencyKey !== undefined) {
      const idempotent = await executeIdempotent<EnrichedMonitor>({
        storage: this.storage,
        tenantId,
        scope: input.idempotencyScope ?? 'monitors:create',
        key: input.idempotencyKey,
        requestPayload: input.requestPayload ?? normalized,
        clock: this.clock,
        execute: executeCreateTx,
      });

      return {
        monitor: idempotent.replayed
          ? rehydrateEnrichedMonitor(idempotent.body)
          : idempotent.body,
        status: idempotent.status,
        replayed: idempotent.replayed,
      };
    }

    const result = await this.storage.runInTransaction(executeCreateTx);
    return {
      monitor: result.body,
      status: result.status,
      replayed: false,
    };
  }

  async updateMonitor(
    tenantId: string,
    actorRole: Role,
    monitorId: string,
    input: UpdateMonitorServiceInput,
  ): Promise<EnrichedMonitor> {
    assertPermission(actorRole, 'monitors:update');

    const existingPrecheck = await this.storage.getMonitorById(
      tenantId,
      monitorId,
    );
    if (!existingPrecheck) {
      throw new NotFoundError('Monitor not found.', { monitorId });
    }

    const patchFields: {
      name?: string;
      keywords?: string[];
      competitors?: string[];
      targetUrl?: string | null;
      isActive?: boolean;
      cadenceMinutes?: number;
    } = {};

    if (input.name !== undefined) {
      const trimmedName = typeof input.name === 'string' ? input.name.trim() : '';
      if (trimmedName.length === 0 || trimmedName.length > MAX_MONITOR_NAME_LENGTH) {
        throw new ValidationError(
          `Monitor name must be between 1 and ${MAX_MONITOR_NAME_LENGTH} characters.`,
          { field: 'name' },
        );
      }
      patchFields.name = trimmedName;
    }

    if (input.keywords !== undefined) {
      patchFields.keywords = normalizeStringList(
        input.keywords,
        'keywords',
        true,
      );
    }

    if (input.competitors !== undefined) {
      patchFields.competitors = normalizeStringList(
        input.competitors,
        'competitors',
        false,
      );
    }

    if (input.cadenceMinutes !== undefined) {
      patchFields.cadenceMinutes = validateCadenceMinutes(input.cadenceMinutes);
    }

    if (input.isActive !== undefined) {
      patchFields.isActive = Boolean(input.isActive);
    }

    const targetUrlSupplied = input.targetUrl !== undefined;
    const normalizedInputUrl = targetUrlSupplied
      ? normalizeTargetUrl(input.targetUrl)
      : undefined;
    const effectiveTargetUrl = targetUrlSupplied
      ? normalizedInputUrl ?? null
      : existingPrecheck.targetUrl;

    await this.validateHttpFeedAndTargetUrl({
      tenantId,
      effectiveSource: existingPrecheck.source,
      effectiveTargetUrl,
      targetUrlSupplied: targetUrlSupplied && normalizedInputUrl !== null,
    });

    if (targetUrlSupplied) {
      patchFields.targetUrl = normalizedInputUrl ?? null;
    }

    return this.storage.runInTransaction(async (tx) => {
      const existing = await tx.getMonitorById(tenantId, monitorId);
      if (!existing) {
        throw new NotFoundError('Monitor not found.', { monitorId });
      }

      if (existing.source === 'http_feed') {
        const settings = await tx.getTenantSettings(tenantId);
        if (!settings) {
          throw new NotFoundError('Workspace settings not found.', { tenantId });
        }
        if (!settings.allowHttpFeed) {
          throw new UnprocessableEntityError(
            'HTTP_FEED_DISABLED',
            'Live HTTP feed monitors are disabled in workspace settings.',
            { tenantId, source: 'http_feed' },
          );
        }
      }

      const updatedAt = this.clock.now();
      const updated = await tx.updateMonitor(tenantId, monitorId, {
        ...patchFields,
        updatedAt,
      });
      if (!updated) {
        throw new NotFoundError('Monitor not found.', { monitorId });
      }

      const jobs = await tx.listJobs(tenantId, { monitorId, limit: 10 });
      const latestJobByMonitorId = buildLatestJobMap(jobs);

      await tx.appendAuditLog({
        id: createId('aud'),
        tenantId,
        actorRole,
        entityType: 'monitor',
        entityId: updated.id,
        action: 'monitor_updated',
        fromState: existing.isActive ? 'active' : 'paused',
        toState: updated.isActive ? 'active' : 'paused',
        metadata: {
          source: updated.source,
          updatedFields: Object.keys(patchFields),
        },
        createdAt: updatedAt,
      });

      return {
        ...updated,
        creditCost: getSourceCreditCost(updated.source),
        lastJob: toLastJobSummary(latestJobByMonitorId.get(updated.id)),
      };
    });
  }

  /**
   * Validates monitor existence, SSRF policy, and `allow_http_feed` setting
   * BEFORE reserving credits or enqueuing a manual run job.
   */
  async getMonitorForManualRun(
    tenantId: string,
    actorRole: Role,
    monitorId: string,
  ): Promise<MonitorManualRunPrecheckResult> {
    assertPermission(actorRole, 'monitors:run');

    const monitor = await this.storage.getMonitorById(tenantId, monitorId);
    if (!monitor) {
      throw new NotFoundError('Monitor not found.', { monitorId });
    }

    await this.validateHttpFeedAndTargetUrl({
      tenantId,
      effectiveSource: monitor.source,
      effectiveTargetUrl: monitor.targetUrl,
      targetUrlSupplied: monitor.targetUrl !== null && monitor.targetUrl.length > 0,
    });

    const jobs = await this.storage.listJobs(tenantId, { monitorId, limit: 10 });
    const latestJobByMonitorId = buildLatestJobMap(jobs);
    const creditCost = getSourceCreditCost(monitor.source);

    return {
      monitor: {
        ...monitor,
        creditCost,
        lastJob: toLastJobSummary(latestJobByMonitorId.get(monitor.id)),
      },
      creditCost,
    };
  }

  /**
   * Enriched signal inbox query joining AI triage records and promoted CRM
   * lead IDs. Delegates `filter.q` directly to `storage.listSignals` so
   * PostgreSQL applies `escapeLikePattern` with `ESCAPE '\'` and Memory
   * applies literal substring matching with zero double-escaping.
   */
  async listSignals(
    tenantId: string,
    filter: ListSignalsFilter = {},
  ): Promise<EnrichedSignal[]> {
    const signals = await this.storage.listSignals(tenantId, filter);
    if (signals.length === 0) {
      return [];
    }

    const signalIds = signals.map((s) => s.id);
    const [triages, leads] = await Promise.all([
      this.storage.listAiTriages(tenantId, { signalIds }),
      this.storage.listLeads(tenantId, { signalIds }),
    ]);

    const triageBySignalId = new Map<string, AiTriageRecord>();
    for (const triage of triages) {
      triageBySignalId.set(triage.signalId, triage);
    }

    const promotedLeadIdBySignalId = new Map<string, string>();
    for (const lead of leads) {
      if (lead.signalId) {
        promotedLeadIdBySignalId.set(lead.signalId, lead.id);
      }
    }

    return signals.map((signal) => ({
      ...signal,
      triage: triageBySignalId.get(signal.id) ?? null,
      promotedLeadId: promotedLeadIdBySignalId.get(signal.id) ?? null,
    }));
  }
}
