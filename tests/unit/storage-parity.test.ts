import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { FakeClock, formatUtcMonthPeriod } from '@/core/shared/clock';
import type { SignalSource } from '@/core/shared/domain-types';
import { createId } from '@/core/shared/ids';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import {
  DEFAULT_MAX_SESSIONS,
  DEFAULT_SESSION_TTL_MS,
  MemorySessionStore,
  getGlobalMemorySessionStore,
  resetGlobalMemorySessionStoreForTests,
} from '@/core/storage/memory/session-store';
import { PostgresStorageAdapter } from '@/core/storage/postgres/adapter';
import type { AppDatabase } from '@/core/storage/postgres/client';
import * as schema from '@/core/storage/postgres/schema';
import {
  resetPostgresDemoData,
  seedPostgresIfEmpty,
} from '@/core/storage/postgres/seed';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';
import {
  StorageConstraintError,
  isStorageConstraintError,
  type StorageAdapter,
} from '@/core/storage/types';

const CORE_FIVE_SOURCES: readonly SignalSource[] = [
  'reddit',
  'github_issues',
  'hacker_news',
  'product_hunt',
  'web_community',
];

const EXPECTED_13_TABLES = [
  'ai_triages',
  'credit_accounts',
  'credit_ledger',
  'credit_reservations',
  'crm_audit_logs',
  'crm_leads',
  'idempotency_keys',
  'job_queue',
  'monitors',
  'rate_limit_hits',
  'signals',
  'tenant_settings',
  'tenants',
] as const;

const MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'drizzle');

/**
 * Compile-time assignability assertion verified by `tsc --noEmit`:
 * both `drizzle(pool, { schema })` and `drizzle(pglite, { schema })`
 * MUST satisfy `AppDatabase`.
 */
function _assertAppDatabaseAssignability(pool: Pool, pglite: PGlite): void {
  const fromNodePg: AppDatabase = drizzleNodePg(pool, { schema });
  const fromPglite: AppDatabase = drizzlePglite(pglite, { schema });
  void fromNodePg;
  void fromPglite;
}
void _assertAppDatabaseAssignability;

async function createPgliteHarness(clock: FakeClock): Promise<{
  pglite: PGlite;
  db: AppDatabase;
  adapter: PostgresStorageAdapter;
  close: () => Promise<void>;
} | null> {
  const nodeMajor = Number(process.versions.node.split('.')[0] ?? '0');
  const isCi = process.env.CI === 'true';

  let pglite: PGlite | null = null;
  try {
    pglite = new PGlite();
    await pglite.waitReady;
  } catch (error) {
    if (pglite) {
      await pglite.close().catch(() => {});
    }
    if (isCi || nodeMajor < 25) {
      throw error;
    }
    return null;
  }

  const db = drizzlePglite(pglite, { schema });
  await migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER });
  await seedPostgresIfEmpty(db, clock);
  const adapter = new PostgresStorageAdapter(db);
  return {
    pglite,
    db,
    adapter,
    close: async () => {
      await pglite!.close();
    },
  };
}

async function createStorageFixture(
  driver: 'memory' | 'postgres',
  clock: FakeClock,
): Promise<{
  adapter: StorageAdapter;
  close: () => Promise<void>;
} | null> {
  if (driver === 'memory') {
    return {
      adapter: new MemoryStorageAdapter({ clock }),
      close: async () => {},
    };
  }

  const pgHarness = await createPgliteHarness(clock);
  if (!pgHarness) {
    return null;
  }
  return {
    adapter: pgHarness.adapter,
    close: pgHarness.close,
  };
}

describe.each(['memory', 'postgres'] as const)(
  'TC-UNIT-11 Dual-Storage Parity Contract (%s)',
  (driver) => {
    it('enforces exact seed baselines, reconciled ledgers, and >=1 untriaged signal per core source', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        expect(adapter.driver).toBe(driver);
        expect(await adapter.checkHealth()).toBe(true);

        const tenants = await adapter.listTenants();
        expect(tenants.map((t) => t.id)).toEqual([
          DEFAULT_TENANT_ID,
          METRICFORGE_TENANT_ID,
        ]);

        // --- CloudPulse DevTools ---
        const cpSettings = await adapter.getTenantSettings(DEFAULT_TENANT_ID);
        expect(cpSettings).toMatchObject({
          perRunCreditCap: 25,
          monthlyCreditCap: 500,
          rateLimitPerMinute: 20,
          lowBalanceThresholdPct: 20,
          allowHttpFeed: false,
        });

        const cpAccount = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        expect(cpAccount).toMatchObject({
          availableBalance: 250,
          reservedBalance: 0,
          monthlyPeriod: formatUtcMonthPeriod(clock.now()),
        });

        const cpSummary = await adapter.getCreditLedgerSummary(DEFAULT_TENANT_ID);
        expect(cpSummary.sumDeltaAvailable).toBe(250);
        expect(cpSummary.sumDeltaReserved).toBe(0);
        expect(cpAccount?.monthlySpent).toBe(cpSummary.totalCommitted);

        const cpMonitors = await adapter.listMonitors(DEFAULT_TENANT_ID);
        expect(cpMonitors).toHaveLength(5);

        const cpJobs = await adapter.listJobs(DEFAULT_TENANT_ID);
        expect(cpJobs).toHaveLength(5);
        expect(cpJobs.filter((j) => j.status === 'completed')).toHaveLength(3);
        expect(cpJobs.filter((j) => j.status === 'failed')).toHaveLength(1);
        expect(cpJobs.filter((j) => j.status === 'dead_letter')).toHaveLength(1);

        const cpSignals = await adapter.listSignals(DEFAULT_TENANT_ID);
        expect(cpSignals).toHaveLength(12);

        const cpTriages = await adapter.listAiTriages(DEFAULT_TENANT_ID);
        expect(cpTriages).toHaveLength(5);

        const cpUntriaged = await adapter.listSignals(DEFAULT_TENANT_ID, {
          triageStatus: 'untriaged',
        });
        expect(cpUntriaged).toHaveLength(7);
        for (const source of CORE_FIVE_SOURCES) {
          const untriagedForSource = cpUntriaged.filter((s) => s.source === source);
          expect(untriagedForSource.length).toBeGreaterThanOrEqual(1);
        }

        const cpLeads = await adapter.listLeads(DEFAULT_TENANT_ID);
        expect(cpLeads).toHaveLength(5);
        expect(new Set(cpLeads.map((l) => l.stage))).toEqual(
          new Set(['New', 'Qualified', 'Contacted', 'Booked', 'Archived']),
        );

        // --- MetricForge Analytics ---
        const mfSettings = await adapter.getTenantSettings(METRICFORGE_TENANT_ID);
        expect(mfSettings).toMatchObject({
          perRunCreditCap: 15,
          monthlyCreditCap: 300,
          rateLimitPerMinute: 15,
          lowBalanceThresholdPct: 20,
          allowHttpFeed: false,
        });

        const mfAccount = await adapter.getCreditAccount(METRICFORGE_TENANT_ID);
        expect(mfAccount).toMatchObject({
          availableBalance: 120,
          reservedBalance: 0,
          monthlyPeriod: formatUtcMonthPeriod(clock.now()),
        });

        const mfSummary = await adapter.getCreditLedgerSummary(METRICFORGE_TENANT_ID);
        expect(mfSummary.sumDeltaAvailable).toBe(120);
        expect(mfSummary.sumDeltaReserved).toBe(0);
        expect(mfAccount?.monthlySpent).toBe(mfSummary.totalCommitted);

        expect(await adapter.listMonitors(METRICFORGE_TENANT_ID)).toHaveLength(4);
        const mfJobs = await adapter.listJobs(METRICFORGE_TENANT_ID);
        expect(mfJobs).toHaveLength(4);
        expect(mfJobs.filter((j) => j.status === 'completed')).toHaveLength(2);
        expect(mfJobs.filter((j) => j.status === 'failed')).toHaveLength(1);
        expect(mfJobs.filter((j) => j.status === 'dead_letter')).toHaveLength(1);
        expect(await adapter.listSignals(METRICFORGE_TENANT_ID)).toHaveLength(9);
        expect(await adapter.listAiTriages(METRICFORGE_TENANT_ID)).toHaveLength(3);
        expect(await adapter.listLeads(METRICFORGE_TENANT_ID)).toHaveLength(4);
      } finally {
        await fixture.close();
      }
    });

    it('enforces CHECK constraints identically (balance >= 0, caps, attempts <= maxAttempts, enums)', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const now = clock.now();

        // available_balance >= 0
        await expect(
          adapter.updateCreditAccount(DEFAULT_TENANT_ID, {
            availableBalance: -1,
            reservedBalance: 0,
            monthlySpent: 0,
            monthlyPeriod: '2026-12',
            updatedAt: now,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            isStorageConstraintError(err) && err.kind === 'check' && err.pgCode === '23514',
        );

        // monthly_credit_cap >= per_run_credit_cap
        await expect(
          adapter.updateTenantSettings(DEFAULT_TENANT_ID, {
            perRunCreditCap: 100,
            monthlyCreditCap: 50,
            updatedByRole: 'Owner',
            updatedAt: now,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            isStorageConstraintError(err) && err.kind === 'check' && err.pgCode === '23514',
        );

        // attempts <= max_attempts
        await expect(
          adapter.createJob({
            id: createId('job'),
            tenantId: DEFAULT_TENANT_ID,
            jobType: 'monitor_run',
            status: 'queued',
            creditCost: 3,
            attempts: 4,
            maxAttempts: 3,
            runAt: now,
            createdAt: now,
            updatedAt: now,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            isStorageConstraintError(err) && err.kind === 'check' && err.pgCode === '23514',
        );

        // reservation amount > 0
        await expect(
          adapter.createCreditReservation({
            id: createId('res'),
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'ai_triage',
            amount: 0,
            status: 'reserved',
            monthlyPeriod: '2026-12',
            referenceType: 'ai_triage',
            referenceId: createId('treq'),
            createdAt: now,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            isStorageConstraintError(err) && err.kind === 'check' && err.pgCode === '23514',
        );

        // invalid enum value on lead stage
        await expect(
          adapter.createLead({
            id: createId('lead'),
            tenantId: DEFAULT_TENANT_ID,
            companyOrHandle: 'Invalid Co',
            title: 'Invalid stage test',
            source: 'manual',
            stage: 'BogusStage' as never,
            estimatedValueUsd: 1000,
            notes: '',
            createdAt: now,
            updatedAt: now,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            isStorageConstraintError(err) && err.kind === 'check' && err.pgCode === '23514',
        );
      } finally {
        await fixture.close();
      }
    });

    it('enforces active ai_triage partial unique index, signal dedup, manual null-signal leads, and idempotent promotion', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const now = clock.now();

        // 1. Active ai_triage partial unique index
        const firstResId = createId('res');
        await adapter.createCreditReservation({
          id: firstResId,
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          status: 'reserved',
          monthlyPeriod: '2026-12',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_06',
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
        });

        await expect(
          adapter.createCreditReservation({
            id: createId('res'),
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'ai_triage',
            amount: 2,
            status: 'reserved',
            monthlyPeriod: '2026-12',
            referenceType: 'ai_triage',
            referenceId: createId('treq'),
            targetSignalId: 'sig_cp_06',
            expiresAt: new Date(now.getTime() + 60_000),
            createdAt: now,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            isStorageConstraintError(err) &&
            err.kind === 'unique' &&
            err.pgCode === '23505',
        );

        // Once settled, a new active triage reservation for the same signal succeeds
        const settled = await adapter.settleCreditReservationIfReserved(
          DEFAULT_TENANT_ID,
          firstResId,
          'refunded',
          now,
        );
        expect(settled?.status).toBe('refunded');

        const secondRes = await adapter.createCreditReservation({
          id: createId('res'),
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          status: 'reserved',
          monthlyPeriod: '2026-12',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_06',
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
        });
        expect(secondRes.status).toBe('reserved');

        // 2. Signal deduplication ON CONFLICT (tenant_id, source, external_id) DO NOTHING
        const batchResult = await adapter.insertSignals(DEFAULT_TENANT_ID, [
          {
            id: createId('sig'),
            tenantId: DEFAULT_TENANT_ID,
            source: 'reddit',
            externalId: 'reddit-cp-001', // duplicate of seeded sig_cp_01
            url: 'https://www.reddit.com/r/devops/comments/cp001/dup/',
            author: 'u/dup',
            community: 'r/devops',
            title: 'Duplicate signal',
            body: 'Duplicate body',
            matchedKeywords: ['opentelemetry'],
            competitorMentions: ['TraceGrid'],
            publishedAt: now,
            ingestedAt: now,
          },
          {
            id: createId('sig'),
            tenantId: DEFAULT_TENANT_ID,
            source: 'reddit',
            externalId: 'reddit-cp-new-999',
            url: 'https://www.reddit.com/r/devops/comments/cp999/new/',
            author: 'u/fresh_buyer',
            community: 'r/devops',
            title: 'Fresh unique signal',
            body: 'Evaluating alternatives to TraceGrid this week.',
            matchedKeywords: ['opentelemetry'],
            competitorMentions: ['TraceGrid'],
            publishedAt: now,
            ingestedAt: now,
          },
        ]);
        expect(batchResult.insertedCount).toBe(1);
        expect(batchResult.deduplicatedCount).toBe(1);

        // 3. Multiple manual CRM leads with signal_id = null coexist cleanly
        const manualA = await adapter.createLead({
          id: createId('lead'),
          tenantId: DEFAULT_TENANT_ID,
          signalId: null,
          triageId: null,
          companyOrHandle: 'Manual Prospect Alpha',
          title: 'Outbound enterprise pilot',
          source: 'manual',
          stage: 'New',
          estimatedValueUsd: 30000,
          notes: 'Created manually',
          createdAt: now,
          updatedAt: now,
        });
        const manualB = await adapter.createLead({
          id: createId('lead'),
          tenantId: DEFAULT_TENANT_ID,
          signalId: null,
          triageId: null,
          companyOrHandle: 'Manual Prospect Beta',
          title: 'Second outbound enterprise pilot',
          source: 'manual',
          stage: 'Qualified',
          estimatedValueUsd: 45000,
          notes: 'Created manually too',
          createdAt: now,
          updatedAt: now,
        });
        expect(manualA.signalId).toBeNull();
        expect(manualB.signalId).toBeNull();

        // 4. Race-safe idempotent promoteSignalToLead
        const firstPromo = await adapter.promoteSignalToLead({
          id: createId('lead'),
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          triageId: null,
          companyOrHandle: 'u/sre_director_fintech',
          title: 'AlertStack displacement',
          source: 'reddit',
          stage: 'New',
          estimatedValueUsd: 40000,
          notes: 'Promoted from triage inbox',
          createdAt: now,
          updatedAt: now,
        });
        expect(firstPromo.created).toBe(true);

        const secondPromo = await adapter.promoteSignalToLead({
          id: createId('lead'),
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          triageId: null,
          companyOrHandle: 'u/sre_director_fintech',
          title: 'Duplicate promotion attempt',
          source: 'reddit',
          stage: 'Qualified',
          estimatedValueUsd: 99000,
          notes: 'Should return original lead',
          createdAt: now,
          updatedAt: now,
        });
        expect(secondPromo.created).toBe(false);
        expect(secondPromo.lead.id).toBe(firstPromo.lead.id);

        // 5. upsertAiTriage updates existing row on (tenant_id, signal_id) conflict and resets approval timestamps
        const updatedTriage = await adapter.upsertAiTriage({
          id: createId('tri'),
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_01',
          intentScore: 95,
          buyingStage: 'decision',
          priority: 'urgent',
          confidence: 0.96,
          painPoints: ['Updated pain point A', 'Updated pain point B'],
          recommendedAngle: 'Updated executive migration plan',
          humanReviewDraftReply: 'Updated draft reply for human review.',
          modelMode: 'zero_key',
          modelId: 'signalflow-zero-key-v1',
          creditCost: 2,
          reservationId: null,
          createdAt: now,
          updatedAt: now,
        });
        expect(updatedTriage.intentScore).toBe(95);
        expect(updatedTriage.humanApprovedAt).toBeNull();
        expect(updatedTriage.replyCopiedAt).toBeNull();
      } finally {
        await fixture.close();
      }
    });

    it('rolls back all mutations atomically when runInTransaction throws', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const now = clock.now();
        const beforeAccount = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        const beforeMonitorCount = (await adapter.listMonitors(DEFAULT_TENANT_ID)).length;
        const beforeLedgerCount = (await adapter.listCreditLedger(DEFAULT_TENANT_ID)).length;

        await expect(
          adapter.runInTransaction(async (tx) => {
            await tx.updateCreditAccount(DEFAULT_TENANT_ID, {
              availableBalance: 200,
              reservedBalance: 50,
              monthlySpent: 69,
              monthlyPeriod: '2026-12',
              updatedAt: now,
            });
            await tx.createMonitor({
              id: createId('mon'),
              tenantId: DEFAULT_TENANT_ID,
              name: 'Rolled Back Monitor',
              source: 'reddit',
              keywords: ['rollback'],
              competitors: ['TraceGrid'],
              createdAt: now,
              updatedAt: now,
            });
            await tx.appendCreditLedgerEntry({
              id: createId('led'),
              tenantId: DEFAULT_TENANT_ID,
              entryType: 'reserve',
              deltaAvailable: -50,
              deltaReserved: 50,
              availableAfter: 200,
              reservedAfter: 50,
              actionType: 'reddit',
              actorRole: 'Owner',
              reason: 'Should roll back',
              createdAt: now,
            });
            throw new Error('Simulated transaction failure');
          }),
        ).rejects.toThrow('Simulated transaction failure');

        const afterAccount = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        expect(afterAccount?.availableBalance).toBe(beforeAccount?.availableBalance);
        expect(afterAccount?.reservedBalance).toBe(beforeAccount?.reservedBalance);
        expect(await adapter.listMonitors(DEFAULT_TENANT_ID)).toHaveLength(
          beforeMonitorCount,
        );
        expect(await adapter.listCreditLedger(DEFAULT_TENANT_ID)).toHaveLength(
          beforeLedgerCount,
        );
      } finally {
        await fixture.close();
      }
    });

    it('cascades tenant deletion cleanly with populated reservation_id and target_signal_id FKs (no 23503)', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;

        // Seeded CloudPulse has populated reservation_id FKs in credit_ledger, job_queue, ai_triages
        // AND populated target_signal_id FKs in credit_reservations.
        const deleted = await adapter.deleteTenant(DEFAULT_TENANT_ID);
        expect(deleted).toBe(true);

        expect(await adapter.getTenantById(DEFAULT_TENANT_ID)).toBeNull();
        expect(await adapter.getTenantSettings(DEFAULT_TENANT_ID)).toBeNull();
        expect(await adapter.getCreditAccount(DEFAULT_TENANT_ID)).toBeNull();
        expect(await adapter.listMonitors(DEFAULT_TENANT_ID)).toHaveLength(0);
        expect(await adapter.listJobs(DEFAULT_TENANT_ID)).toHaveLength(0);
        expect(await adapter.listSignals(DEFAULT_TENANT_ID)).toHaveLength(0);
        expect(await adapter.listAiTriages(DEFAULT_TENANT_ID)).toHaveLength(0);
        expect(await adapter.listLeads(DEFAULT_TENANT_ID)).toHaveLength(0);
        expect(await adapter.listCreditLedger(DEFAULT_TENANT_ID)).toHaveLength(0);

        // Other tenant remains untouched
        expect(await adapter.getTenantById(METRICFORGE_TENANT_ID)).not.toBeNull();
        expect((await adapter.getCreditAccount(METRICFORGE_TENANT_ID))?.availableBalance).toBe(
          120,
        );
      } finally {
        await fixture.close();
      }
    });

    it('enforces strict cross-tenant isolation and literal ILIKE wildcard escaping (%, _, \\)', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const now = clock.now();

        // Cross-tenant lookups return null
        expect(await adapter.getMonitorById(METRICFORGE_TENANT_ID, 'mon_cp_reddit')).toBeNull();
        expect(await adapter.getJobById(METRICFORGE_TENANT_ID, 'job_cp_01')).toBeNull();
        expect(await adapter.getSignalById(METRICFORGE_TENANT_ID, 'sig_cp_01')).toBeNull();
        expect(
          await adapter.getAiTriageBySignalId(METRICFORGE_TENANT_ID, 'sig_cp_01'),
        ).toBeNull();
        expect(await adapter.getLeadById(METRICFORGE_TENANT_ID, 'lead_cp_01')).toBeNull();
        expect(
          await adapter.getCreditReservation(METRICFORGE_TENANT_ID, 'res_cp_job1'),
        ).toBeNull();

        // ILIKE wildcard escaping parity (TC-UNIT-16)
        await adapter.insertSignals(DEFAULT_TENANT_ID, [
          {
            id: 'sig_cp_literal_wild',
            tenantId: DEFAULT_TENANT_ID,
            source: 'web_community',
            externalId: 'wild-literal-1',
            url: 'https://community.example.com/threads/literal-wild',
            author: 'ops_user',
            community: 'Ops Forum',
            title: 'Cut 77% log_volume from C:\\telemetry\\agent',
            body: 'Literal percent, underscore, and backslash test.',
            matchedKeywords: ['log_volume'],
            competitorMentions: ['LogVault'],
            publishedAt: now,
            ingestedAt: now,
          },
          {
            id: 'sig_cp_decoy_wild',
            tenantId: DEFAULT_TENANT_ID,
            source: 'web_community',
            externalId: 'wild-decoy-2',
            url: 'https://community.example.com/threads/decoy-wild',
            author: 'ops_user_2',
            community: 'Ops Forum',
            title: 'Cut 770 logXvolume from C:XtelemetryXagent',
            body: 'Should NOT match escaped wildcards.',
            matchedKeywords: ['logXvolume'],
            competitorMentions: ['LogVault'],
            publishedAt: now,
            ingestedAt: now,
          },
        ]);

        const pctMatches = await adapter.listSignals(DEFAULT_TENANT_ID, { q: '77%' });
        expect(pctMatches.map((s) => s.id)).toEqual(['sig_cp_literal_wild']);

        const underscoreMatches = await adapter.listSignals(DEFAULT_TENANT_ID, {
          q: 'log_volume',
        });
        expect(underscoreMatches.map((s) => s.id)).toEqual(['sig_cp_literal_wild']);

        const backslashMatches = await adapter.listSignals(DEFAULT_TENANT_ID, {
          q: 'C:\\telemetry',
        });
        expect(backslashMatches.map((s) => s.id)).toEqual(['sig_cp_literal_wild']);
      } finally {
        await fixture.close();
      }
    });

    it('supports priority-ordered tenant-scoped job claims, fencing, idempotency, rate limits, and reservation sweeps identically', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const t0 = clock.now();

        // Queue claim ordering & fencing
        await adapter.createJob({
          id: 'job_prio_low',
          tenantId: DEFAULT_TENANT_ID,
          jobType: 'monitor_run',
          status: 'queued',
          priority: 1,
          creditCost: 2,
          runAt: t0,
          createdAt: t0,
          updatedAt: t0,
        });
        await adapter.createJob({
          id: 'job_prio_high',
          tenantId: DEFAULT_TENANT_ID,
          jobType: 'monitor_run',
          status: 'queued',
          priority: 20,
          creditCost: 3,
          runAt: t0,
          createdAt: t0,
          updatedAt: t0,
        });

        const mfClaim = await adapter.claimNextQueuedJobRow({
          workerId: 'w-1',
          now: t0,
          leaseExpiresAt: new Date(t0.getTime() + 30_000),
          tenantId: METRICFORGE_TENANT_ID,
        });
        expect(mfClaim).toBeNull();

        const claimed = await adapter.claimNextQueuedJobRow({
          workerId: 'w-1',
          now: t0,
          leaseExpiresAt: new Date(t0.getTime() + 30_000),
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(claimed?.id).toBe('job_prio_high');
        expect(claimed?.attempts).toBe(1);
        expect(claimed?.status).toBe('running');

        // Stale worker fence rejected
        const staleUpdate = await adapter.updateJobWithFence({
          tenantId: DEFAULT_TENANT_ID,
          jobId: 'job_prio_high',
          workerId: 'w-stale',
          expectedAttempts: 1,
          patch: { status: 'completed', updatedAt: t0 },
        });
        expect(staleUpdate).toBeNull();

        // Idempotency claim -> finalize -> conflict/replay -> expired overwrite
        const idemClaim1 = await adapter.tryClaimIdempotencyKey({
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors',
          key: 'idem-001',
          requestHash: 'hash_abc',
          createdAt: t0,
          expiresAt: new Date(t0.getTime() + 60_000),
        });
        expect(idemClaim1.claimed).toBe(true);

        const idemClaim2 = await adapter.tryClaimIdempotencyKey({
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors',
          key: 'idem-001',
          requestHash: 'hash_abc',
          createdAt: t0,
          expiresAt: new Date(t0.getTime() + 60_000),
        });
        expect(idemClaim2.claimed).toBe(false);
        if (!idemClaim2.claimed) {
          expect(idemClaim2.existing.responseStatus).toBeNull();
        }

        await adapter.finalizeIdempotencyKey({
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors',
          key: 'idem-001',
          responseStatus: 201,
          responseBody: { id: 'mon_new' },
          resourceId: 'mon_new',
        });

        const expiredAt = new Date(t0.getTime() + 61_000);
        const idemClaimAfterExpiry = await adapter.tryClaimIdempotencyKey({
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors',
          key: 'idem-001',
          requestHash: 'hash_new',
          createdAt: expiredAt,
          expiresAt: new Date(expiredAt.getTime() + 60_000),
        });
        expect(idemClaimAfterExpiry.claimed).toBe(true);

        // Rate limit sliding window
        const r1 = await adapter.recordRateLimitHitAndCount({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'api:mutation',
          now: t0,
          windowMs: 60_000,
          limit: 2,
        });
        const r2 = await adapter.recordRateLimitHitAndCount({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'api:mutation',
          now: new Date(t0.getTime() + 1_000),
          windowMs: 60_000,
          limit: 2,
        });
        const r3 = await adapter.recordRateLimitHitAndCount({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'api:mutation',
          now: new Date(t0.getTime() + 2_000),
          windowMs: 60_000,
          limit: 2,
        });
        expect(r1.allowed).toBe(true);
        expect(r2.allowed).toBe(true);
        expect(r3.allowed).toBe(false);
        expect(r3.retryAfterSeconds).toBeGreaterThanOrEqual(1);

        // Expired reservation sweep restores balance and frees partial unique triage lock
        const expResId = createId('res');
        await adapter.runInTransaction(async (tx) => {
          const acc = (await tx.lockCreditAccount(DEFAULT_TENANT_ID))!;
          await tx.updateCreditAccount(DEFAULT_TENANT_ID, {
            availableBalance: acc.availableBalance - 2,
            reservedBalance: acc.reservedBalance + 2,
            monthlySpent: acc.monthlySpent + 2,
            monthlyPeriod: acc.monthlyPeriod,
            updatedAt: t0,
          });
          await tx.createCreditReservation({
            id: expResId,
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'ai_triage',
            amount: 2,
            status: 'reserved',
            monthlyPeriod: acc.monthlyPeriod,
            referenceType: 'ai_triage',
            referenceId: createId('treq'),
            targetSignalId: 'sig_cp_07',
            expiresAt: new Date(t0.getTime() + 60_000),
            createdAt: t0,
          });
          await tx.appendCreditLedgerEntry({
            id: createId('led'),
            tenantId: DEFAULT_TENANT_ID,
            reservationId: expResId,
            entryType: 'reserve',
            deltaAvailable: -2,
            deltaReserved: 2,
            availableAfter: acc.availableBalance - 2,
            reservedAfter: acc.reservedBalance + 2,
            actionType: 'ai_triage',
            actorRole: 'Owner',
            reason: 'Test triage reservation',
            createdAt: t0,
          });
        });

        const sweepResult = await adapter.sweepExpiredReservations({
          now: new Date(t0.getTime() + 61_000),
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(sweepResult.refundedCount).toBe(1);
        expect(sweepResult.totalCreditsRefunded).toBe(2);
        const restoredAcc = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        expect(restoredAcc?.availableBalance).toBe(250);
        expect(restoredAcc?.reservedBalance).toBe(0);
      } finally {
        await fixture.close();
      }
    });

    it('guarantees top-level atomicity for concurrent claims, rate limits, cross-tenant sweeps, and findActiveTriageReservation parity', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const t0 = clock.now();

        // Locking primitives live strictly on TransactionalUnitOfWork, never on top-level StorageAdapter
        expect('lockCreditAccount' in adapter).toBe(false);
        expect('lockTenantSettings' in adapter).toBe(false);
        expect('lockJobRow' in adapter).toBe(false);
        expect('findAndLockNextExpiredJob' in adapter).toBe(false);

        // 1. Concurrent top-level claimNextQueuedJobRow across 5 queued jobs and 8 workers
        for (let i = 0; i < 5; i += 1) {
          await adapter.createJob({
            id: `job_conc_${i}`,
            tenantId: DEFAULT_TENANT_ID,
            jobType: 'monitor_run',
            status: 'queued',
            priority: 10,
            creditCost: 2,
            runAt: t0,
            createdAt: new Date(t0.getTime() + i),
            updatedAt: t0,
          });
        }

        const claims = await Promise.all(
          Array.from({ length: 8 }, (_, idx) =>
            adapter.claimNextQueuedJobRow({
              workerId: `worker-${idx}`,
              now: t0,
              leaseExpiresAt: new Date(t0.getTime() + 30_000),
              tenantId: DEFAULT_TENANT_ID,
            }),
          ),
        );
        const claimedJobs = claims.filter((job) => job !== null);
        expect(claimedJobs).toHaveLength(5);
        expect(new Set(claimedJobs.map((job) => job.id)).size).toBe(5);

        // 2. Concurrent top-level recordRateLimitHitAndCount (10 calls against limit 3)
        const rlResults = await Promise.all(
          Array.from({ length: 10 }, () =>
            adapter.recordRateLimitHitAndCount({
              tenantId: DEFAULT_TENANT_ID,
              bucket: 'concurrent:burst',
              now: t0,
              windowMs: 60_000,
              limit: 3,
            }),
          ),
        );
        expect(rlResults.filter((r) => r.allowed)).toHaveLength(3);
        expect(rlResults.filter((r) => !r.allowed)).toHaveLength(7);

        // 3. findActiveTriageReservation parity + cross-tenant sweepExpiredReservations({ now })
        const cpExpResId = createId('res');
        const mfExpResId = createId('res');
        await adapter.runInTransaction(async (tx) => {
          const cpAcc = (await tx.lockCreditAccount(DEFAULT_TENANT_ID))!;
          await tx.updateCreditAccount(DEFAULT_TENANT_ID, {
            availableBalance: cpAcc.availableBalance - 2,
            reservedBalance: cpAcc.reservedBalance + 2,
            monthlySpent: cpAcc.monthlySpent + 2,
            monthlyPeriod: cpAcc.monthlyPeriod,
            updatedAt: t0,
          });
          await tx.createCreditReservation({
            id: cpExpResId,
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'ai_triage',
            amount: 2,
            status: 'reserved',
            monthlyPeriod: cpAcc.monthlyPeriod,
            referenceType: 'ai_triage',
            referenceId: createId('treq'),
            targetSignalId: 'sig_cp_08',
            expiresAt: new Date(t0.getTime() + 60_000),
            createdAt: t0,
          });
          await tx.appendCreditLedgerEntry({
            id: createId('led'),
            tenantId: DEFAULT_TENANT_ID,
            reservationId: cpExpResId,
            entryType: 'reserve',
            deltaAvailable: -2,
            deltaReserved: 2,
            availableAfter: cpAcc.availableBalance - 2,
            reservedAfter: cpAcc.reservedBalance + 2,
            actionType: 'ai_triage',
            actorRole: 'Owner',
            reason: 'Cross-tenant sweep test CP',
            createdAt: t0,
          });

          const mfAcc = (await tx.lockCreditAccount(METRICFORGE_TENANT_ID))!;
          await tx.updateCreditAccount(METRICFORGE_TENANT_ID, {
            availableBalance: mfAcc.availableBalance - 2,
            reservedBalance: mfAcc.reservedBalance + 2,
            monthlySpent: mfAcc.monthlySpent + 2,
            monthlyPeriod: mfAcc.monthlyPeriod,
            updatedAt: t0,
          });
          await tx.createCreditReservation({
            id: mfExpResId,
            tenantId: METRICFORGE_TENANT_ID,
            actionType: 'ai_triage',
            amount: 2,
            status: 'reserved',
            monthlyPeriod: mfAcc.monthlyPeriod,
            referenceType: 'ai_triage',
            referenceId: createId('treq'),
            targetSignalId: 'sig_mf_04',
            expiresAt: new Date(t0.getTime() + 60_000),
            createdAt: t0,
          });
          await tx.appendCreditLedgerEntry({
            id: createId('led'),
            tenantId: METRICFORGE_TENANT_ID,
            reservationId: mfExpResId,
            entryType: 'reserve',
            deltaAvailable: -2,
            deltaReserved: 2,
            availableAfter: mfAcc.availableBalance - 2,
            reservedAfter: mfAcc.reservedBalance + 2,
            actionType: 'ai_triage',
            actorRole: 'Owner',
            reason: 'Cross-tenant sweep test MF',
            createdAt: t0,
          });
        });

        // Active reservation visible before expiry, isolated by tenant, invisible past expiry
        const activeAtT10 = await adapter.findActiveTriageReservation(
          DEFAULT_TENANT_ID,
          'sig_cp_08',
          new Date(t0.getTime() + 10_000),
        );
        expect(activeAtT10?.id).toBe(cpExpResId);

        const wrongTenantActive = await adapter.findActiveTriageReservation(
          METRICFORGE_TENANT_ID,
          'sig_cp_08',
          new Date(t0.getTime() + 10_000),
        );
        expect(wrongTenantActive).toBeNull();

        const pastExpiryCheck = await adapter.findActiveTriageReservation(
          DEFAULT_TENANT_ID,
          'sig_cp_08',
          new Date(t0.getTime() + 60_001),
        );
        expect(pastExpiryCheck).toBeNull();

        // Cross-tenant sweep (omitting tenantId) refunds both tenants cleanly
        const crossTenantSweep = await adapter.sweepExpiredReservations({
          now: new Date(t0.getTime() + 61_000),
        });
        expect(crossTenantSweep.refundedCount).toBe(2);
        expect(crossTenantSweep.totalCreditsRefunded).toBe(4);
        expect(new Set(crossTenantSweep.refundedReservationIds)).toEqual(
          new Set([cpExpResId, mfExpResId]),
        );

        expect((await adapter.getCreditAccount(DEFAULT_TENANT_ID))?.availableBalance).toBe(
          250,
        );
        expect(
          (await adapter.getCreditAccount(METRICFORGE_TENANT_ID))?.availableBalance,
        ).toBe(120);
        expect(
          (await adapter.getCreditLedgerSummary(DEFAULT_TENANT_ID)).sumDeltaAvailable,
        ).toBe(250);
        expect(
          (await adapter.getCreditLedgerSummary(METRICFORGE_TENANT_ID)).sumDeltaAvailable,
        ).toBe(120);
      } finally {
        await fixture.close();
      }
    });

    it('FIX-16 regression: maintains parity for listLatestJobPerMonitor and listLeads({ signalIds })', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const tNew = new Date(clock.now().getTime() + 10_000);
        const newerJobA = createId('job');
        const newerJobB = createId('job');

        await adapter.createJob({
          id: newerJobA,
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          jobType: 'monitor_run',
          status: 'completed',
          creditCost: 3,
          runAt: tNew,
          completedAt: tNew,
          createdAt: tNew,
          updatedAt: tNew,
        });
        await adapter.createJob({
          id: newerJobB,
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_hn',
          jobType: 'monitor_run',
          status: 'queued',
          creditCost: 2,
          runAt: tNew,
          createdAt: tNew,
          updatedAt: tNew,
        });

        const latestJobs = await adapter.listLatestJobPerMonitor(DEFAULT_TENANT_ID);
        const byMonitor = new Map(latestJobs.map((j) => [j.monitorId, j.id]));
        expect(byMonitor.get('mon_cp_reddit')).toBe(newerJobA);
        expect(byMonitor.get('mon_cp_hn')).toBe(newerJobB);
        // Strictly one job per distinct monitorId
        expect(latestJobs.length).toBe(byMonitor.size);

        // listLeads scoped by signalIds returns only matching leads
        const allLeads = await adapter.listLeads(DEFAULT_TENANT_ID);
        const signalLinked = allLeads.filter((l) => l.signalId !== null);
        expect(signalLinked.length).toBeGreaterThanOrEqual(2);
        const targetSignalIds = [signalLinked[0]!.signalId!];
        const scopedLeads = await adapter.listLeads(DEFAULT_TENANT_ID, {
          signalIds: targetSignalIds,
        });
        expect(scopedLeads).toHaveLength(1);
        expect(scopedLeads[0]?.id).toBe(signalLinked[0]?.id);
        expect(
          await adapter.listLeads(DEFAULT_TENANT_ID, { signalIds: [] }),
        ).toEqual([]);
      } finally {
        await fixture.close();
      }
    });
  },
);

describe('TC-UNIT-11 PostgreSQL Migrations & Seed Idempotency (PGlite)', () => {
  it('migrates all 13 tables via real drizzle/ SQL files and runs idempotent seed & reset', async (ctx) => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const harness = await createPgliteHarness(clock);
    if (!harness) {
      ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
      return;
    }

    try {
      const { pglite, db, adapter } = harness;

      // Verify all 13 tables exist in public schema
      const tableQuery = await pglite.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
      );
      const tableNames = tableQuery.rows.map((r) => r.table_name);
      for (const expectedTable of EXPECTED_13_TABLES) {
        expect(tableNames).toContain(expectedTable);
      }

      // FIX-16: Verify incremental migration indexes exist in pg_indexes
      const indexQuery = await pglite.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
      );
      const indexNames = indexQuery.rows.map((r) => r.indexname);
      expect(indexNames).toContain('credit_reservations_expired_sweep_idx');
      expect(indexNames).toContain('job_queue_tenant_monitor_created_idx');

      // Calling seedPostgresIfEmpty again is strictly idempotent
      const secondSeed = await seedPostgresIfEmpty(db, clock);
      expect(secondSeed.seeded).toBe(false);
      expect((await adapter.listTenants()).length).toBe(2);
      expect((await adapter.getCreditAccount(DEFAULT_TENANT_ID))?.availableBalance).toBe(
        250,
      );

      // Mutate state, then verify resetPostgresDemoData restores exact clean baseline
      await adapter.updateCreditAccount(DEFAULT_TENANT_ID, {
        availableBalance: 99,
        reservedBalance: 0,
        monthlySpent: 150,
        monthlyPeriod: '2026-12',
        updatedAt: clock.now(),
      });
      const resetResult = await resetPostgresDemoData(db, clock);
      expect(resetResult.seeded).toBe(true);
      expect((await adapter.getCreditAccount(DEFAULT_TENANT_ID))?.availableBalance).toBe(
        250,
      );
      const summary = await adapter.getCreditLedgerSummary(DEFAULT_TENANT_ID);
      expect(summary.sumDeltaAvailable).toBe(250);
      expect(summary.sumDeltaReserved).toBe(0);
    } finally {
      await harness.close();
    }
  });
});

describe('TC-UNIT-11 & TC-UNIT-16 MemorySessionStore LRU, TTL, Abort & Reset World Swap', () => {
  it('anchors global singleton on Symbol.for("signalflow.sessionStore")', () => {
    resetGlobalMemorySessionStoreForTests();
    const storeA = getGlobalMemorySessionStore();
    const storeB = getGlobalMemorySessionStore();
    expect(storeA).toBe(storeB);
    const sym = Symbol.for('signalflow.sessionStore');
    expect((globalThis as Record<symbol, unknown>)[sym]).toBe(storeA);
    resetGlobalMemorySessionStoreForTests();
  });

  it('enforces bounded LRU eviction at MAX_SESSIONS=200 and aborts evicted session timers/controllers', () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const store = new MemorySessionStore({
      maxSessions: DEFAULT_MAX_SESSIONS,
      sessionTtlMs: DEFAULT_SESSION_TTL_MS,
      clock,
    });

    const firstEntry = store.getOrCreateSession('sess_000');
    let timerFired = false;
    const timer = setTimeout(() => {
      timerFired = true;
    }, 60_000);
    store.setDrainTimer('sess_000', firstEntry.epoch, timer);

    const secondEntry = store.getOrCreateSession('sess_001');
    for (let i = 2; i < DEFAULT_MAX_SESSIONS; i += 1) {
      store.getOrCreateSession(`sess_${String(i).padStart(3, '0')}`);
    }
    expect(store.getSessionCount()).toBe(DEFAULT_MAX_SESSIONS);

    // Touch sess_000 so sess_001 becomes the LRU victim
    store.getSession('sess_000');

    // Creating the 201st session evicts sess_001 (LRU) and fires its abortController
    store.getOrCreateSession('sess_200');
    expect(store.getSessionCount()).toBe(DEFAULT_MAX_SESSIONS);
    expect(store.hasSession('sess_000')).toBe(true);
    expect(store.hasSession('sess_001')).toBe(false);
    expect(secondEntry.abortController.signal.aborted).toBe(true);
    expect(firstEntry.abortController.signal.aborted).toBe(false);

    // Verify TTL expiry evicts idle sessions and clears timers
    clock.advanceMs(DEFAULT_SESSION_TTL_MS + 1_000);
    expect(store.getSessionCount()).toBe(0);
    expect(firstEntry.abortController.signal.aborted).toBe(true);
    expect(firstEntry.drainTimer).toBeNull();
    expect(timerFired).toBe(false);
  });

  it('aborts in-flight work, increments epoch, and swaps in a fresh MemoryWorld on resetSession', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const store = new MemorySessionStore({ clock });

    const entryV1 = store.getOrCreateSession('sess_reset_demo');
    const oldAdapter = entryV1.adapter;
    const oldSignal = entryV1.abortController.signal;
    expect(entryV1.epoch).toBe(1);

    let oldTimerExecuted = false;
    const oldTimer = setTimeout(() => {
      oldTimerExecuted = true;
    }, 60_000);
    expect(store.setDrainTimer('sess_reset_demo', 1, oldTimer)).toBe(true);

    // Mutate V1 adapter and switch active tenant/role
    store.updateSessionContext('sess_reset_demo', {
      activeTenantId: METRICFORGE_TENANT_ID,
      activeRole: 'Viewer',
    });
    await oldAdapter.updateCreditAccount(DEFAULT_TENANT_ID, {
      availableBalance: 42,
      reservedBalance: 0,
      monthlySpent: 208,
      monthlyPeriod: '2026-12',
      updatedAt: clock.now(),
    });

    // Reset session while V1 work is logically in flight
    const entryV2 = store.resetSession('sess_reset_demo');
    expect(oldSignal.aborted).toBe(true);
    expect(entryV1.drainTimer).toBeNull();
    expect(oldTimerExecuted).toBe(false);
    expect(entryV2.epoch).toBe(2);
    expect(entryV2.activeTenantId).toBe(DEFAULT_TENANT_ID);
    expect(entryV2.activeRole).toBe('Owner');
    expect(entryV2.abortController.signal.aborted).toBe(false);
    expect(entryV2.adapter).not.toBe(oldAdapter);

    // Stale epoch cannot attach a drain timer to V2
    const staleTimer = setTimeout(() => {}, 60_000);
    expect(store.setDrainTimer('sess_reset_demo', 1, staleTimer)).toBe(false);
    expect(entryV2.drainTimer).toBeNull();

    // Post-reset mutations against the old adapter do NOT leak into the fresh V2 world
    await oldAdapter.updateCreditAccount(DEFAULT_TENANT_ID, {
      availableBalance: 1,
      reservedBalance: 0,
      monthlySpent: 249,
      monthlyPeriod: '2026-12',
      updatedAt: clock.now(),
    });

    const v2Account = await entryV2.adapter.getCreditAccount(DEFAULT_TENANT_ID);
    expect(v2Account?.availableBalance).toBe(250);
    expect(v2Account?.reservedBalance).toBe(0);

    // Confirm StorageConstraintError instance check works
    const sampleErr = new StorageConstraintError({
      kind: 'unique',
      pgCode: '23505',
      constraintName: 'sample',
      message: 'dup',
    });
    expect(isStorageConstraintError(sampleErr)).toBe(true);
  });

  it('prevents dirty reads from concurrent non-transactional readers during suspended failing MemoryStorageAdapter transactions', async () => {
    const clock = new FakeClock('2026-12-30T12:00:00.000Z');
    const adapter = new MemoryStorageAdapter({ clock });
    const now = clock.now();

    let markMutated!: () => void;
    const mutatedReady = new Promise<void>((resolve) => {
      markMutated = resolve;
    });
    let releaseTx!: () => void;
    const proceedTx = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });

    const failingTx = adapter.runInTransaction(async (tx) => {
      await tx.updateCreditAccount(DEFAULT_TENANT_ID, {
        availableBalance: 1,
        reservedBalance: 249,
        monthlySpent: 268,
        monthlyPeriod: '2026-12',
        updatedAt: now,
      });
      await tx.createMonitor({
        id: 'mon_uncommitted_dirty',
        tenantId: DEFAULT_TENANT_ID,
        name: 'Should Never Be Visible',
        source: 'reddit',
        keywords: ['dirty'],
        competitors: ['TraceGrid'],
        createdAt: now,
        updatedAt: now,
      });
      // Inside the transaction, the staged write IS visible to tx itself
      const inTxAcc = await tx.getCreditAccount(DEFAULT_TENANT_ID);
      expect(inTxAcc?.availableBalance).toBe(1);

      markMutated();
      await proceedTx;
      throw new Error('Abort after suspension');
    });

    await mutatedReady;

    // Concurrent external readers MUST see only committed state (READ COMMITTED)
    const concurrentAccount = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
    expect(concurrentAccount?.availableBalance).toBe(250);
    expect(concurrentAccount?.reservedBalance).toBe(0);
    expect(await adapter.getMonitorById(DEFAULT_TENANT_ID, 'mon_uncommitted_dirty')).toBeNull();

    releaseTx();
    await expect(failingTx).rejects.toThrow('Abort after suspension');

    // After rollback, committed state remains untouched
    const postRollbackAccount = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
    expect(postRollbackAccount?.availableBalance).toBe(250);
    expect(await adapter.getMonitorById(DEFAULT_TENANT_ID, 'mon_uncommitted_dirty')).toBeNull();

    // Verify committed transaction swaps atomically on completion
    await adapter.runInTransaction(async (tx) => {
      await tx.updateCreditAccount(DEFAULT_TENANT_ID, {
        availableBalance: 240,
        reservedBalance: 10,
        monthlySpent: 29,
        monthlyPeriod: '2026-12',
        updatedAt: now,
      });
    });
    const postCommitAccount = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
    expect(postCommitAccount?.availableBalance).toBe(240);
    expect(postCommitAccount?.reservedBalance).toBe(10);
  });
});
