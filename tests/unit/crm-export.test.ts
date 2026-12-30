import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { AiTriageService } from '@/core/ai/service';
import { RateLimiter } from '@/core/credits/rate-limit';
import { CreditService } from '@/core/credits/service';
import {
  buildExportFilename,
  buildExportHeaders,
  exportLeadsCsv,
  sanitizeExportFilenameSlug,
  serializeCsvCell,
} from '@/core/crm/export';
import { CrmService } from '@/core/crm/service';
import {
  ALLOWED_LEAD_STAGE_TRANSITIONS,
  assertValidLeadStageTransition,
  canTransitionLeadStage,
} from '@/core/crm/state-machine';
import { FakeClock } from '@/core/shared/clock';
import { LEAD_STAGES, type LeadStage } from '@/core/shared/domain-types';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '@/core/shared/errors';
import { createLogger } from '@/core/shared/logger';
import { MemoryStorageAdapter } from '@/core/storage/memory/adapter';
import { PostgresStorageAdapter } from '@/core/storage/postgres/adapter';
import * as schema from '@/core/storage/postgres/schema';
import { seedPostgresIfEmpty } from '@/core/storage/postgres/seed';
import {
  DEFAULT_TENANT_ID,
  METRICFORGE_TENANT_ID,
} from '@/core/storage/seed-data';
import type { StorageAdapter } from '@/core/storage/types';

const MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'drizzle');

async function createDualStorageFixture(
  driver: 'memory' | 'postgres',
  clock: FakeClock,
): Promise<{ adapter: StorageAdapter; close: () => Promise<void> } | null> {
  if (driver === 'memory') {
    return {
      adapter: new MemoryStorageAdapter({ clock }),
      close: async () => {},
    };
  }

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
  return {
    adapter: new PostgresStorageAdapter(db),
    close: async () => {
      await pglite!.close();
    },
  };
}

describe('CRM Stage State Machine (Pure Rules)', () => {
  it('enforces exact allowed transitions and rejects same-stage or invalid jumps with 400 VALIDATION_ERROR', () => {
    for (const from of LEAD_STAGES) {
      const allowed = new Set<LeadStage>(ALLOWED_LEAD_STAGE_TRANSITIONS[from]);
      for (const to of LEAD_STAGES) {
        if (allowed.has(to)) {
          expect(canTransitionLeadStage(from, to)).toBe(true);
          expect(() => assertValidLeadStageTransition(from, to)).not.toThrow();
        } else {
          expect(canTransitionLeadStage(from, to)).toBe(false);
          try {
            assertValidLeadStageTransition(from, to);
            expect.unreachable(`Expected transition ${from} -> ${to} to fail`);
          } catch (error) {
            expect(error).toBeInstanceOf(ValidationError);
            expect((error as ValidationError).statusCode).toBe(400);
            expect((error as ValidationError).code).toBe('VALIDATION_ERROR');
          }
        }
      }
    }
  });
});

describe.each(['memory', 'postgres'] as const)(
  'CRM Pipeline, HITL Approval & Safe Export Contract (%s)',
  (driver) => {
    it('TC-UNIT-13: enforces stage transitions, RBAC, cross-tenant 404, HITL approval sync, re-triage snapshot clearing, concurrent promoteSignal & manual leads', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const crmService = new CrmService(adapter, clock);
        const creditService = new CreditService(adapter, clock);
        const rateLimiter = new RateLimiter(adapter, clock);
        const aiService = new AiTriageService({
          storage: adapter,
          creditService,
          rateLimiter,
          clock,
          zeroKeyChunkDelayMs: 0,
          logger: createLogger({ component: 'test-crm', sink: () => {} }),
        });

        // 1. RBAC: Viewer blocked (403) on all CRM mutations
        await expect(
          crmService.createManualLead(DEFAULT_TENANT_ID, 'Viewer', {
            companyOrHandle: 'Acme Corp',
            title: 'Viewer blocked lead',
          }),
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

        await expect(
          crmService.updateLead(DEFAULT_TENANT_ID, 'lead_cp_01', 'Viewer', {
            stage: 'Qualified',
          }),
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

        await expect(
          crmService.approveReply(DEFAULT_TENANT_ID, 'sig_cp_03', 'Viewer', {
            draftReply: 'Valid helpful reply text for manual sending.',
            humanConfirmed: true,
          }),
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

        await expect(
          crmService.promoteSignal(DEFAULT_TENANT_ID, 'sig_cp_06', 'Viewer'),
        ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

        // 2. Stage transitions + immutable audit logs + cross-tenant 404
        // lead_cp_01 starts in 'New'
        await expect(
          crmService.updateLead(DEFAULT_TENANT_ID, 'lead_cp_01', 'Analyst', {
            stage: 'Booked', // invalid jump New -> Booked
          }),
        ).rejects.toBeInstanceOf(ValidationError);

        await expect(
          crmService.updateLead(DEFAULT_TENANT_ID, 'lead_cp_01', 'Analyst', {
            stage: 'New', // same-stage disallowed
          }),
        ).rejects.toBeInstanceOf(ValidationError);

        // Valid chain: New -> Qualified -> Contacted -> Booked -> Archived -> Qualified
        const q = await crmService.updateLead(
          DEFAULT_TENANT_ID,
          'lead_cp_01',
          'Analyst',
          {
            stage: 'Qualified',
            notes: 'Qualified after technical discovery review.',
            estimatedValueUsd: 32_000,
            nextAction: 'Send architecture diagram',
          },
        );
        expect(q.stage).toBe('Qualified');
        expect(q.estimatedValueUsd).toBe(32_000);

        const c = await crmService.updateLead(
          DEFAULT_TENANT_ID,
          'lead_cp_01',
          'Analyst',
          { stage: 'Contacted' },
        );
        expect(c.stage).toBe('Contacted');

        const b = await crmService.updateLead(
          DEFAULT_TENANT_ID,
          'lead_cp_01',
          'Owner',
          { stage: 'Booked' },
        );
        expect(b.stage).toBe('Booked');

        const a = await crmService.updateLead(
          DEFAULT_TENANT_ID,
          'lead_cp_01',
          'Owner',
          { stage: 'Archived' },
        );
        expect(a.stage).toBe('Archived');

        const rq = await crmService.updateLead(
          DEFAULT_TENANT_ID,
          'lead_cp_01',
          'Owner',
          { stage: 'Qualified' },
        );
        expect(rq.stage).toBe('Qualified');

        const detail = await crmService.getLeadDetail(
          DEFAULT_TENANT_ID,
          'lead_cp_01',
          'Viewer',
        );
        expect(detail.lead.stage).toBe('Qualified');
        expect(detail.auditLogs.length).toBeGreaterThanOrEqual(5);
        expect(
          detail.auditLogs.some(
            (log) =>
              log.action === 'stage_changed' &&
              log.fromState === 'New' &&
              log.toState === 'Qualified',
          ),
        ).toBe(true);

        // Cross-tenant lead lookup & update return 404
        await expect(
          crmService.getLeadDetail(METRICFORGE_TENANT_ID, 'lead_cp_01', 'Owner'),
        ).rejects.toBeInstanceOf(NotFoundError);
        await expect(
          crmService.updateLead(METRICFORGE_TENANT_ID, 'lead_cp_01', 'Owner', {
            notes: 'Cross-tenant tamper attempt',
          }),
        ).rejects.toBeInstanceOf(NotFoundError);

        // 3. HITL approveReply validation gates
        // Untriaged signal (sig_cp_06) -> 400 VALIDATION_ERROR
        await expect(
          crmService.approveReply(DEFAULT_TENANT_ID, 'sig_cp_06', 'Owner', {
            draftReply: 'Thanks for sharing your SRE rotation challenges.',
            humanConfirmed: true,
          }),
        ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

        // Cross-tenant signal -> 404 NOT_FOUND
        await expect(
          crmService.approveReply(METRICFORGE_TENANT_ID, 'sig_cp_03', 'Owner', {
            draftReply: 'Cross-tenant approval attempt text.',
            humanConfirmed: true,
          }),
        ).rejects.toBeInstanceOf(NotFoundError);

        // humanConfirmed: false -> 400
        await expect(
          crmService.approveReply(DEFAULT_TENANT_ID, 'sig_cp_03', 'Analyst', {
            draftReply: 'Thoughtful reply text awaiting confirmation.',
            humanConfirmed: false,
          }),
        ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

        // Blank / whitespace draft -> 400
        await expect(
          crmService.approveReply(DEFAULT_TENANT_ID, 'sig_cp_03', 'Analyst', {
            draftReply: '   \n\t  ',
            humanConfirmed: true,
          }),
        ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

        // Banned placeholders -> 400
        for (const badDraft of [
          'TODO: customize this reply before sending',
          'We will share pricing TBD next week',
          'Hello [Insert customer name], happy to help',
          'Welcome {{company}} to our benchmark',
          'Hi <company>, we can lower your observability bill',
          'Lorem ipsum dolor sit amet observability reply',
        ]) {
          await expect(
            crmService.approveReply(DEFAULT_TENANT_ID, 'sig_cp_03', 'Analyst', {
              draftReply: badDraft,
              humanConfirmed: true,
            }),
          ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
        }

        // Valid HITL approval on sig_cp_03 (linked to lead_cp_02)
        const approvedDraft =
          'Forty-seven pages from one DNS outage is rough. Happy to share how trace-topology grouping collapses downstream alert storms with SOC2 audit exports.';
        const approval = await crmService.approveReply(
          DEFAULT_TENANT_ID,
          'sig_cp_03',
          'Analyst',
          {
            draftReply: `  ${approvedDraft}  `,
            humanConfirmed: true,
            deliveryChannel: 'manual_copy',
          },
        );

        expect(approval.deliveryChannel).toBe('manual_copy');
        expect(approval.triage.editedDraftReply).toBe(approvedDraft);
        expect(approval.triage.humanApprovedAt).toBeInstanceOf(Date);
        expect(approval.triage.humanApprovedByRole).toBe('Analyst');
        expect(approval.triage.replyCopiedAt).toBeInstanceOf(Date);
        expect(approval.linkedLead?.id).toBe('lead_cp_02');
        expect(approval.linkedLead?.approvedReplySnapshot).toBe(approvedDraft);
        expect(approval.linkedLead?.replyApprovedAt).toBeInstanceOf(Date);
        expect(approval.linkedLead?.replyCopiedAt).toBeInstanceOf(Date);

        // Verify persisted lead & audit logs (`reply_approved` & `reply_copied_for_manual_send`)
        const syncedLead = await adapter.getLeadById(
          DEFAULT_TENANT_ID,
          'lead_cp_02',
        );
        expect(syncedLead?.approvedReplySnapshot).toBe(approvedDraft);
        expect(syncedLead?.replyApprovedAt).not.toBeNull();
        expect(syncedLead?.replyCopiedAt).not.toBeNull();

        const triageAuditLogs = await adapter.listAuditLogs(DEFAULT_TENANT_ID, {
          entityType: 'triage',
          entityId: approval.triage.id,
        });
        expect(triageAuditLogs.map((l) => l.action)).toEqual(
          expect.arrayContaining([
            'reply_approved',
            'reply_copied_for_manual_send',
          ]),
        );

        // 4. Re-triage sig_cp_03 clears human approval on ai_triages AND clears stale snapshot on lead_cp_02
        clock.advanceMs(5_000);
        const prepared = await aiService.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_03',
          actorRole: 'Owner',
        });
        const runOutcome = await prepared.run(() => {});
        expect(runOutcome.ok).toBe(true);
        expect(runOutcome.triage?.humanApprovedAt).toBeNull();
        expect(runOutcome.triage?.humanApprovedByRole).toBeNull();
        expect(runOutcome.triage?.replyCopiedAt).toBeNull();

        const clearedLead = await adapter.getLeadById(
          DEFAULT_TENANT_ID,
          'lead_cp_02',
        );
        expect(clearedLead?.approvedReplySnapshot).toBeNull();
        expect(clearedLead?.replyApprovedAt).toBeNull();
        expect(clearedLead?.replyCopiedAt).toBeNull();

        // 5. Concurrent promoteSignal race safety
        // First triage sig_cp_06 (high intent >= 75 -> Qualified), keep sig_cp_07 untriaged (-> New)
        const prepHigh = await aiService.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
        });
        const highOutcome = await prepHigh.run(() => {});
        expect(highOutcome.ok).toBe(true);
        expect(highOutcome.result!.intentScore).toBeGreaterThanOrEqual(75);

        const [promoA, promoB] = await Promise.all([
          crmService.promoteSignal(DEFAULT_TENANT_ID, 'sig_cp_06', 'Analyst'),
          crmService.promoteSignal(DEFAULT_TENANT_ID, 'sig_cp_06', 'Analyst'),
        ]);
        expect(promoA.lead.id).toBe(promoB.lead.id);
        expect(promoA.lead.stage).toBe('Qualified');
        const createdFlags = [promoA.alreadyPromoted, promoB.alreadyPromoted].sort();
        expect(createdFlags).toEqual([false, true]);

        // Untriaged signal promotes to 'New'
        const untriagedPromo = await crmService.promoteSignal(
          DEFAULT_TENANT_ID,
          'sig_cp_07',
          'Analyst',
        );
        expect(untriagedPromo.alreadyPromoted).toBe(false);
        expect(untriagedPromo.lead.stage).toBe('New');

        // 6. Multiple manual leads with signal_id = null + single-tx Idempotency-Key
        const manual1 = await crmService.createManualLead(
          DEFAULT_TENANT_ID,
          'Analyst',
          {
            companyOrHandle: 'Orbit Labs',
            title: 'Inbound enterprise OTel migration inquiry',
            estimatedValueUsd: 60_000,
            notes: 'Met at KubeCon booth.',
            nextAction: 'Schedule SE technical walkthrough',
            idempotencyKey: 'lead-idem-key-001',
          },
        );
        expect(manual1.status).toBe(201);
        expect(manual1.replayed).toBe(false);
        expect(manual1.lead.signalId).toBeNull();
        expect(manual1.lead.triageId).toBeNull();

        // Exact replay -> 200 replayed: true, same lead ID
        const manual1Replay = await crmService.createManualLead(
          DEFAULT_TENANT_ID,
          'Analyst',
          {
            companyOrHandle: 'Orbit Labs',
            title: 'Inbound enterprise OTel migration inquiry',
            estimatedValueUsd: 60_000,
            notes: 'Met at KubeCon booth.',
            nextAction: 'Schedule SE technical walkthrough',
            idempotencyKey: 'lead-idem-key-001',
          },
        );
        expect(manual1Replay.status).toBe(200);
        expect(manual1Replay.replayed).toBe(true);
        expect(manual1Replay.lead.id).toBe(manual1.lead.id);
        expect(manual1Replay.lead.createdAt).toBeInstanceOf(Date);

        // Same key with modified payload -> 409 IDEMPOTENCY_KEY_CONFLICT
        await expect(
          crmService.createManualLead(DEFAULT_TENANT_ID, 'Analyst', {
            companyOrHandle: 'Orbit Labs',
            title: 'Different payload title',
            idempotencyKey: 'lead-idem-key-001',
          }),
        ).rejects.toMatchObject({
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_CONFLICT',
        });

        // Second manual lead with signal_id = null coexists cleanly
        const manual2 = await crmService.createManualLead(
          DEFAULT_TENANT_ID,
          'Owner',
          {
            companyOrHandle: 'Vertex Cloud',
            title: 'Second manual pipeline entry',
            estimatedValueUsd: 45_000,
          },
        );
        expect(manual2.lead.id).not.toBe(manual1.lead.id);
        expect(manual2.lead.signalId).toBeNull();

        // int4 overflow guard (> 100_000_000) -> 400
        await expect(
          crmService.createManualLead(DEFAULT_TENANT_ID, 'Owner', {
            companyOrHandle: 'Overflow Inc',
            title: 'Excessive deal value',
            estimatedValueUsd: 999_999_999,
          }),
        ).rejects.toBeInstanceOf(ValidationError);

        // Unused imports check sanity
        expect(ConflictError).toBeDefined();
        expect(ForbiddenError).toBeDefined();
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-14: RFC-4180 formula-injection-safe CSV export neutralizes all control/formula vectors in correct normalization order & sanitizes export headers', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const crmService = new CrmService(adapter, clock);

        // Direct cell serialization verification for every single TSEC-09 / TC-UNIT-14 vector
        expect(serializeCsvCell("=CMD|' /C calc'!A0")).toBe(
          `"'=CMD|' /C calc'!A0"`,
        );
        expect(serializeCsvCell('=1+1')).toBe(`"'=1+1"`);
        expect(serializeCsvCell('+1+1')).toBe(`"'+1+1"`);
        expect(serializeCsvCell('+cmd')).toBe(`"'+cmd"`);
        expect(serializeCsvCell('-1+1')).toBe(`"'-1+1"`);
        expect(serializeCsvCell(' -2+3')).toBe(`"' -2+3"`);
        expect(serializeCsvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
        expect(serializeCsvCell('|calc')).toBe(`"'|calc"`);
        expect(serializeCsvCell('\t=1')).toBe(`"'\t=1"`);
        expect(serializeCsvCell('\tcmd')).toBe(`"'\tcmd"`);
        expect(serializeCsvCell('\r+1')).toBe(`"'\n+1"`);
        // CRITICAL normalization order: standalone "\rcmd" MUST be caught BEFORE \r -> \n
        expect(serializeCsvCell('\rcmd')).toBe(`"'\ncmd"`);
        expect(serializeCsvCell('\n=1+1')).toBe(`"'\n=1+1"`);
        expect(serializeCsvCell('  @SUM(A1)')).toBe(`"'  @SUM(A1)"`);
        expect(serializeCsvCell(' =1')).toBe(`"' =1"`);
        expect(serializeCsvCell('\u0085=1')).toBe(`"'\u0085=1"`);
        expect(serializeCsvCell('\uFF1D1+1')).toBe(`"'\uFF1D1+1"`);
        expect(serializeCsvCell('Acme, "Inc."\r\nLine2')).toBe(
          `"Acme, ""Inc.""\nLine2"`,
        );

        // Create persisted leads with adversarial values across all 5 string fields
        const adv1 = await crmService.createManualLead(DEFAULT_TENANT_ID, 'Owner', {
          companyOrHandle: "=CMD|' /C calc'!A0",
          title: '+1+1',
          notes: '\rcmd',
          nextAction: '\tcmd',
        });
        await crmService.createManualLead(DEFAULT_TENANT_ID, 'Owner', {
          companyOrHandle: ' -2+3',
          title: '  @SUM(A1)',
          notes: '\n=1+1',
          nextAction: '|calc',
        });
        await crmService.createManualLead(DEFAULT_TENANT_ID, 'Owner', {
          companyOrHandle: '\u0085=1',
          title: '\uFF1D1+1',
          notes: 'Acme, "Inc."\r\nLine2',
          nextAction: ' =1',
        });

        // Also inject an adversarial approvedReplySnapshot directly on adv1
        await adapter.updateLead(DEFAULT_TENANT_ID, adv1.lead.id, {
          approvedReplySnapshot: '\r+1',
          updatedAt: clock.now(),
        });

        // Export via CrmService (CSV)
        const csvExport = await crmService.exportLeads(
          DEFAULT_TENANT_ID,
          'Viewer',
          'csv',
        );
        expect(csvExport.format).toBe('csv');
        expect(csvExport.headers['Content-Disposition']).toBe(
          'attachment; filename="signalflow-leads-cloudpulse-devtools.csv"',
        );
        expect(csvExport.headers['X-Content-Type-Options']).toBe('nosniff');
        expect(csvExport.headers['Cache-Control']).toBe('private, no-store');

        // Rows joined strictly with \r\n (never bare \r inside cells)
        const lines = csvExport.body.split('\r\n');
        expect(lines.length).toBeGreaterThanOrEqual(4);
        // Header row unconditionally double-quoted
        expect(lines[0]).toBe(
          '"id","companyOrHandle","title","source","stage","estimatedValueUsd","notes","nextAction","approvedReplySnapshot","replyApprovedAt","replyCopiedAt","createdAt","updatedAt"',
        );

        expect(csvExport.body).toContain(`"'=CMD|' /C calc'!A0"`);
        expect(csvExport.body).toContain(`"'+1+1"`);
        expect(csvExport.body).toContain(`"'\ncmd"`);
        expect(csvExport.body).toContain(`"'\tcmd"`);
        expect(csvExport.body).toContain(`"'\n+1"`);
        expect(csvExport.body).toContain(`"' -2+3"`);
        expect(csvExport.body).toContain(`"'  @SUM(A1)"`);
        expect(csvExport.body).toContain(`"'\n=1+1"`);
        expect(csvExport.body).toContain(`"'|calc"`);
        expect(csvExport.body).toContain(`"'\u0085=1"`);
        expect(csvExport.body).toContain(`"'\uFF1D1+1"`);
        expect(csvExport.body).toContain(`"Acme, ""Inc.""\nLine2"`);
        expect(csvExport.body).toContain(`"' =1"`);

        // Verify direct exportLeadsCsv parity
        const rawLeads = await adapter.listLeads(DEFAULT_TENANT_ID);
        expect(exportLeadsCsv(rawLeads)).toBe(csvExport.body);

        // Export via CrmService (JSON) — verify security headers on JSON too
        const jsonExport = await crmService.exportLeads(
          DEFAULT_TENANT_ID,
          'Viewer',
          'json',
        );
        expect(jsonExport.format).toBe('json');
        expect(jsonExport.headers['Content-Disposition']).toBe(
          'attachment; filename="signalflow-leads-cloudpulse-devtools.json"',
        );
        expect(jsonExport.headers['X-Content-Type-Options']).toBe('nosniff');
        expect(jsonExport.headers['Cache-Control']).toBe('private, no-store');

        const parsedJson = JSON.parse(jsonExport.body) as {
          tenant: { id: string; slug: string };
          count: number;
          leads: Array<{ tenantId?: string; id: string }>;
        };
        expect(parsedJson.tenant.id).toBe(DEFAULT_TENANT_ID);
        expect(parsedJson.count).toBe(rawLeads.length);

        // Invalid export format ('xml') -> 400 VALIDATION_ERROR
        await expect(
          crmService.exportLeads(DEFAULT_TENANT_ID, 'Viewer', 'xml'),
        ).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });

        // Filename slug sanitization against header injection / path traversal
        expect(
          sanitizeExportFilenameSlug('cloudpulse"\r\nX-Evil: 1/../../etc'),
        ).toBe('cloudpulsex-evil1etc');
        expect(sanitizeExportFilenameSlug('***///...')).toBe('workspace');
        expect(buildExportFilename('Cloud_Pulse 2026!@#', 'csv')).toBe(
          'signalflow-leads-cloudpulse2026.csv',
        );
        const safeHeaders = buildExportHeaders('evil"\r\nInjected: yes', 'csv');
        expect(safeHeaders['Content-Disposition']).not.toContain('\r');
        expect(safeHeaders['Content-Disposition']).not.toContain('\n');
        expect(safeHeaders['X-Content-Type-Options']).toBe('nosniff');
        expect(safeHeaders['Cache-Control']).toBe('private, no-store');
      } finally {
        await fixture.close();
      }
    });

    it('FIX-01 & FIX-04 regression: serializes concurrent updateLead transitions and syncs crm_leads.triage_id after promote-then-triage (with fallback priority join)', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const crmService = new CrmService(adapter, clock);
        const creditService = new CreditService(adapter, clock);
        const rateLimiter = new RateLimiter(adapter, clock);
        const aiService = new AiTriageService({
          storage: adapter,
          creditService,
          rateLimiter,
          clock,
          zeroKeyChunkDelayMs: 0,
          logger: createLogger({ component: 'test-crm-fix', sink: () => {} }),
        });

        // FIX-01: Concurrent updateLead (Contacted -> Booked vs Contacted -> Qualified)
        const manualLead = await crmService.createManualLead(
          DEFAULT_TENANT_ID,
          'Owner',
          {
            companyOrHandle: 'Concurrency Labs',
            title: 'Stage lock parity check',
            stage: 'Contacted',
            estimatedValueUsd: 40_000,
          },
        );

        const [resBooked, resQualified] = await Promise.allSettled([
          crmService.updateLead(DEFAULT_TENANT_ID, manualLead.lead.id, 'Owner', {
            stage: 'Booked',
          }),
          crmService.updateLead(DEFAULT_TENANT_ID, manualLead.lead.id, 'Owner', {
            stage: 'Qualified',
          }),
        ]);

        const wins = [resBooked, resQualified].filter(
          (r) => r.status === 'fulfilled',
        );
        const losses = [resBooked, resQualified].filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        expect(wins).toHaveLength(1);
        expect(losses).toHaveLength(1);
        expect(losses[0]?.reason).toMatchObject({
          statusCode: 400,
          code: 'VALIDATION_ERROR',
        });

        const finalStage = (await adapter.getLeadById(
          DEFAULT_TENANT_ID,
          manualLead.lead.id,
        ))!.stage;
        expect(['Booked', 'Qualified']).toContain(finalStage);

        const stageAudits = (
          await adapter.listAuditLogs(DEFAULT_TENANT_ID, {
            entityType: 'lead',
            entityId: manualLead.lead.id,
          })
        ).filter((l) => l.action === 'stage_changed');
        expect(stageAudits).toHaveLength(1);
        expect(stageAudits[0]?.fromState).toBe('Contacted');
        expect(stageAudits[0]?.toState).toBe(finalStage);

        // FIX-04: Promote untriaged signal sig_cp_06 FIRST (triageId = null), THEN run AI triage
        const promoted = await crmService.promoteSignal(
          DEFAULT_TENANT_ID,
          'sig_cp_06',
          'Analyst',
        );
        expect(promoted.alreadyPromoted).toBe(false);
        expect(promoted.lead.triageId).toBeNull();

        const prepared = await aiService.prepareTriageStream({
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_06',
          actorRole: 'Owner',
        });
        const triageOutcome = await prepared.run(() => {});
        expect(triageOutcome.ok).toBe(true);
        expect(triageOutcome.triage).not.toBeNull();
        const triage = triageOutcome.triage!;

        // getLeadDetail, listLeads({ priority }), and JSON export all agree on triageId
        const detail = await crmService.getLeadDetail(
          DEFAULT_TENANT_ID,
          promoted.lead.id,
          'Viewer',
        );
        expect(detail.lead.triageId).toBe(triage.id);
        expect(detail.triage?.id).toBe(triage.id);

        const byPriority = await crmService.listLeads(
          DEFAULT_TENANT_ID,
          'Viewer',
          { priority: triage.priority },
        );
        const matched = byPriority.find((l) => l.id === promoted.lead.id);
        expect(matched).toBeDefined();
        expect(matched?.triageId).toBe(triage.id);

        const jsonExport = await crmService.exportLeads(
          DEFAULT_TENANT_ID,
          'Viewer',
          'json',
        );
        const exported = JSON.parse(jsonExport.body) as {
          leads: Array<{ id: string; triageId: string | null }>;
        };
        expect(
          exported.leads.find((l) => l.id === promoted.lead.id)?.triageId,
        ).toBe(triage.id);

        // Defense-in-depth: even if a legacy lead row has triageId = null while
        // an ai_triages row exists for its signalId, listLeads({ priority }) finds it.
        const legacyLead = await adapter.createLead({
          id: 'lead_legacy_null_triage',
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_07',
          triageId: null,
          companyOrHandle: 'Legacy Signal Co',
          title: 'Promoted before triage_id backfill',
          source: 'github_issues',
          stage: 'New',
          estimatedValueUsd: 22_000,
          notes: 'Legacy row test',
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });
        await adapter.upsertAiTriage({
          id: 'tri_legacy_sig_cp_07',
          tenantId: DEFAULT_TENANT_ID,
          signalId: 'sig_cp_07',
          intentScore: 88,
          buyingStage: 'evaluation',
          priority: 'urgent',
          confidence: 0.91,
          painPoints: ['Alert noise'],
          recommendedAngle: 'Focus on deterministic routing',
          humanReviewDraftReply:
            'Happy to share how teams cut alert noise with deterministic OTel routing.',
          modelMode: 'zero_key',
          modelId: 'signalflow-zero-key-v1',
          creditCost: 2,
          createdAt: clock.now(),
          updatedAt: clock.now(),
        });

        const urgentLeads = await adapter.listLeads(DEFAULT_TENANT_ID, {
          priority: 'urgent',
        });
        expect(urgentLeads.some((l) => l.id === legacyLead.id)).toBe(true);
      } finally {
        await fixture.close();
      }
    });
  },
);
