import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { CreditService } from '@/core/credits/service';
import { computeBackoffDelayMs } from '@/core/queue/backoff';
import { QueueEngine } from '@/core/queue/engine';
import { FakeClock } from '@/core/shared/clock';
import { ConflictError, NotFoundError } from '@/core/shared/errors';
import { createId } from '@/core/shared/ids';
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

describe.each(['memory', 'postgres'] as const)(
  'Transactional Queue Engine Contract (%s)',
  (driver) => {
    it('TC-UNIT-08: enforces priority/tenant claim ordering, fencing token rejections, retryable vs dead-letter vs permanent failures, and bounded backoff', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);
        const engine = new QueueEngine({
          storage: adapter,
          creditService,
          clock,
          backoffOptions: {
            baseDelayMs: 5_000,
            maxDelayMs: 300_000,
            jitterRatio: 0,
          },
        });

        // Bounded backoff assertions across attempts 1..10 and extreme values
        const delays = Array.from({ length: 10 }, (_, idx) =>
          computeBackoffDelayMs(idx + 1, {
            baseDelayMs: 5_000,
            maxDelayMs: 300_000,
            jitterRatio: 0.2,
            randomFn: () => 0.5,
          }),
        );
        expect(delays[0]).toBe(5_000);
        expect(delays[1]).toBe(10_000);
        expect(delays[2]).toBe(20_000);
        expect(delays[9]).toBe(300_000);
        for (const d of delays) {
          expect(Number.isFinite(d)).toBe(true);
          expect(d).toBeGreaterThanOrEqual(1);
          expect(d).toBeLessThanOrEqual(300_000);
        }
        expect(
          computeBackoffDelayMs(10_000, {
            baseDelayMs: 5_000,
            maxDelayMs: 300_000,
          }),
        ).toBeLessThanOrEqual(300_000);

        // Enqueue jobs across tenants with distinct priorities
        const lowPrio = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_hn',
          actorRole: 'Owner',
          priority: 1,
          maxAttempts: 3,
        });
        const highPrio = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          actorRole: 'Owner',
          priority: 10,
          maxAttempts: 3,
        });
        const mfJob = await engine.enqueueMonitorRunJob({
          tenantId: METRICFORGE_TENANT_ID,
          monitorId: 'mon_mf_reddit',
          actorRole: 'Owner',
          priority: 50,
          maxAttempts: 3,
        });

        // Tenant-scoped claim picks ONLY CloudPulse high-priority job (ignores higher-priority MetricForge job)
        const claimed = await engine.claimNextJob({
          workerId: 'w-a',
          leaseDurationMs: 30_000,
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(claimed?.id).toBe(highPrio.job.id);
        expect(claimed?.status).toBe('running');
        expect(claimed?.attempts).toBe(1);
        expect(claimed?.workerId).toBe('w-a');

        // Stale fencing attempts by wrong worker or wrong attempts -> 409 STALE_LEASE_CONFLICT
        await expect(
          engine.extendLease({
            tenantId: DEFAULT_TENANT_ID,
            jobId: highPrio.job.id,
            workerId: 'w-b',
            expectedAttempts: 1,
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof ConflictError &&
            err.code === 'STALE_LEASE_CONFLICT' &&
            err.statusCode === 409,
        );

        await expect(
          engine.completeJob({
            tenantId: DEFAULT_TENANT_ID,
            jobId: highPrio.job.id,
            workerId: 'w-a',
            expectedAttempts: 0,
          }),
        ).rejects.toMatchObject({ code: 'STALE_LEASE_CONFLICT', statusCode: 409 });

        await expect(
          engine.failJob({
            tenantId: DEFAULT_TENANT_ID,
            jobId: highPrio.job.id,
            workerId: 'w-b',
            expectedAttempts: 1,
            errorMessage: 'Unauthorized worker fail',
            retryable: true,
          }),
        ).rejects.toMatchObject({ code: 'STALE_LEASE_CONFLICT', statusCode: 409 });

        // Valid lease extension succeeds
        const extended = await engine.extendLease({
          tenantId: DEFAULT_TENANT_ID,
          jobId: highPrio.job.id,
          workerId: 'w-a',
          expectedAttempts: 1,
          leaseDurationMs: 45_000,
        });
        expect(extended.leaseExpiresAt?.getTime()).toBe(
          clock.now().getTime() + 45_000,
        );

        // (a) Retryable transient failure on attempt 1 of 3 -> queued with backoff, reservation stays reserved (0 refunds)
        const ledgerBeforeRetryableFail = await adapter.listCreditLedger(
          DEFAULT_TENANT_ID,
          { entryType: 'refund' },
        );
        const fail1 = await engine.failJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: highPrio.job.id,
          workerId: 'w-a',
          expectedAttempts: 1,
          errorMessage: 'Transient upstream 503',
          retryable: true,
        });
        expect(fail1.requeued).toBe(true);
        expect(fail1.deadLettered).toBe(false);
        expect(fail1.creditRefunded).toBe(false);
        expect(fail1.job.status).toBe('queued');
        expect(fail1.job.runAt.getTime()).toBeGreaterThan(clock.now().getTime());
        expect(
          (await adapter.getCreditReservation(
            DEFAULT_TENANT_ID,
            highPrio.reservation.id,
          ))?.status,
        ).toBe('reserved');
        expect(
          await adapter.listCreditLedger(DEFAULT_TENANT_ID, {
            entryType: 'refund',
          }),
        ).toHaveLength(ledgerBeforeRetryableFail.length);

        // Advance past backoff and fail attempt 2 -> requeued; fail attempt 3 === max_attempts -> dead_letter + refund
        clock.advanceMs(10_000);
        const claim2 = await engine.claimNextJob({
          workerId: 'w-a',
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(claim2?.id).toBe(highPrio.job.id);
        expect(claim2?.attempts).toBe(2);
        await engine.failJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: highPrio.job.id,
          workerId: 'w-a',
          expectedAttempts: 2,
          errorMessage: 'Transient upstream 503 #2',
          retryable: true,
        });

        const balBeforeDeadLetter = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;
        const spentBeforeDeadLetter = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.monthlySpent;

        clock.advanceMs(20_000);
        const claim3 = await engine.claimNextJob({
          workerId: 'w-a',
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(claim3?.id).toBe(highPrio.job.id);
        expect(claim3?.attempts).toBe(3);

        // (b) Retryable error on attempt 3 === max_attempts -> dead_letter + atomic credit refund
        const fail3 = await engine.failJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: highPrio.job.id,
          workerId: 'w-a',
          expectedAttempts: 3,
          errorMessage: 'Transient upstream 503 #3',
          retryable: true,
        });
        expect(fail3.requeued).toBe(false);
        expect(fail3.deadLettered).toBe(true);
        expect(fail3.creditRefunded).toBe(true);
        expect(fail3.job.status).toBe('dead_letter');
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balBeforeDeadLetter + 3);
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.monthlySpent,
        ).toBe(spentBeforeDeadLetter - 3);

        // (c) Permanent non-retryable failure on attempt 1 -> failed immediately + atomic refund
        const lowClaim = await engine.claimNextJob({
          workerId: 'w-a',
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(lowClaim?.id).toBe(lowPrio.job.id);
        const balBeforePermFail = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;

        const permFail = await engine.failJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: lowPrio.job.id,
          workerId: 'w-a',
          expectedAttempts: 1,
          errorMessage: 'SSRF_BLOCKED redirect target',
          retryable: false,
        });
        expect(permFail.requeued).toBe(false);
        expect(permFail.deadLettered).toBe(false);
        expect(permFail.creditRefunded).toBe(true);
        expect(permFail.job.status).toBe('failed');
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balBeforePermFail + 2);

        // Unscoped claim picks MetricForge job and completes cleanly with signal dedup & credit commit
        const unscopedClaim = await engine.claimNextJob({ workerId: 'w-global' });
        expect(unscopedClaim?.id).toBe(mfJob.job.id);
        const completed = await engine.completeJob({
          tenantId: METRICFORGE_TENANT_ID,
          jobId: mfJob.job.id,
          workerId: 'w-global',
          expectedAttempts: 1,
          signals: [
            {
              id: createId('sig'),
              tenantId: METRICFORGE_TENANT_ID,
              source: 'reddit',
              externalId: 'ext-mf-new-1',
              url: 'https://www.reddit.com/r/analytics/comments/new1/',
              author: 'u/data_lead',
              community: 'r/analytics',
              title: 'Replacing ChartVortex',
              body: 'Evaluating alternatives to ChartVortex.',
              matchedKeywords: ['analytics'],
              competitorMentions: ['ChartVortex'],
              publishedAt: clock.now(),
              ingestedAt: clock.now(),
            },
          ],
        });
        expect(completed.job.status).toBe('completed');
        expect(completed.insertedCount).toBe(1);
        expect(completed.creditCommitted).toBe(true);

        const cpLedger = await creditService.getLedger(DEFAULT_TENANT_ID);
        expect(cpLedger.reconciliation.availableMatches).toBe(true);
        expect(cpLedger.reconciliation.reservedMatches).toBe(true);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-09: reclaims expired leases per-job, dead-letters max-attempt expiries with refund, and blocks stalled-worker resurrection', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);
        const engine = new QueueEngine({
          storage: adapter,
          creditService,
          clock,
          backoffOptions: {
            baseDelayMs: 5_000,
            maxDelayMs: 300_000,
            jitterRatio: 0,
          },
        });

        // Job A: attempts = 1, max_attempts = 3, cost = 3 (reddit)
        const enqA = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          actorRole: 'Owner',
          priority: 10,
          maxAttempts: 3,
        });
        // Job B: attempts = 3, max_attempts = 3, cost = 4 (web_community)
        const enqB = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_web',
          actorRole: 'Owner',
          priority: 20,
          maxAttempts: 3,
        });

        // Drive Job B to attempt 3 of 3 via two retryable failures before claiming attempt 3
        const b1 = await engine.claimNextJob({
          workerId: 'w-a',
          leaseDurationMs: 10_000,
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(b1?.id).toBe(enqB.job.id);
        expect(b1?.attempts).toBe(1);
        await engine.failJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: enqB.job.id,
          workerId: 'w-a',
          expectedAttempts: 1,
          errorMessage: 'Transient fault #1',
          retryable: true,
        });
        clock.advanceMs(6_000);
        const b2 = await engine.claimNextJob({
          workerId: 'w-a',
          leaseDurationMs: 10_000,
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(b2?.id).toBe(enqB.job.id);
        expect(b2?.attempts).toBe(2);
        await engine.failJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: enqB.job.id,
          workerId: 'w-a',
          expectedAttempts: 2,
          errorMessage: 'Transient fault #2',
          retryable: true,
        });
        clock.advanceMs(12_000);

        // Claim Job B (attempt 3 of 3) and Job A (attempt 1 of 3) under Worker A
        const claimB = await engine.claimNextJob({
          workerId: 'w-a',
          leaseDurationMs: 10_000,
          tenantId: DEFAULT_TENANT_ID,
        });
        const claimA = await engine.claimNextJob({
          workerId: 'w-a',
          leaseDurationMs: 10_000,
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(claimA?.id).toBe(enqA.job.id);
        expect(claimA?.attempts).toBe(1);
        expect(claimB?.id).toBe(enqB.job.id);
        expect(claimB?.attempts).toBe(3);
        expect(claimB?.maxAttempts).toBe(3);

        const balBeforeReclaim = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;
        const spentBeforeReclaim = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.monthlySpent;
        const signalsBefore = (await adapter.listSignals(DEFAULT_TENANT_ID)).length;

        // Expire both leases
        clock.advanceMs(15_000);
        const reclaimed = await engine.reclaimExpiredLeases({ batchSize: 20 });
        expect(reclaimed.reclaimedCount).toBe(2);
        expect(reclaimed.requeuedJobIds).toEqual([enqA.job.id]);
        expect(reclaimed.deadLetteredJobIds).toEqual([enqB.job.id]);
        expect(reclaimed.refundedCredits).toBe(4);

        // Verify Job A -> queued with backoff, reservation STILL reserved
        const jobAAfter = (await adapter.getJobById(DEFAULT_TENANT_ID, enqA.job.id))!;
        expect(jobAAfter.status).toBe('queued');
        expect(jobAAfter.workerId).toBeNull();
        expect(jobAAfter.lockedAt).toBeNull();
        expect(jobAAfter.leaseExpiresAt).toBeNull();
        expect(jobAAfter.runAt.getTime()).toBeGreaterThan(clock.now().getTime());
        expect(
          (await adapter.getCreditReservation(
            DEFAULT_TENANT_ID,
            enqA.reservation.id,
          ))?.status,
        ).toBe('reserved');

        // Verify Job B -> dead_letter + atomic 4-credit refund
        const jobBAfter = (await adapter.getJobById(DEFAULT_TENANT_ID, enqB.job.id))!;
        expect(jobBAfter.status).toBe('dead_letter');
        expect(
          (await adapter.getCreditReservation(
            DEFAULT_TENANT_ID,
            enqB.reservation.id,
          ))?.status,
        ).toBe('refunded');

        const accAfterReclaim = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!;
        expect(accAfterReclaim.availableBalance).toBe(balBeforeReclaim + 4);
        expect(accAfterReclaim.monthlySpent).toBe(spentBeforeReclaim - 4);

        // Stalled Worker A wakes up and attempts extendLease, completeJob, and failJob on BOTH Job A and Job B
        for (const [jobId, expectedAttempts] of [
          [enqA.job.id, claimA!.attempts],
          [enqB.job.id, claimB!.attempts],
        ] as const) {
          await expect(
            engine.extendLease({
              tenantId: DEFAULT_TENANT_ID,
              jobId,
              workerId: 'w-a',
              expectedAttempts,
            }),
          ).rejects.toMatchObject({ code: 'STALE_LEASE_CONFLICT', statusCode: 409 });

          await expect(
            engine.completeJob({
              tenantId: DEFAULT_TENANT_ID,
              jobId,
              workerId: 'w-a',
              expectedAttempts,
              signals: [
                {
                  id: createId('sig'),
                  tenantId: DEFAULT_TENANT_ID,
                  source: 'reddit',
                  externalId: `zombie-signal-${jobId}`,
                  url: 'https://www.reddit.com/r/devops/comments/zombie/',
                  author: 'u/zombie',
                  community: 'r/devops',
                  title: 'Zombie signal should never persist',
                  body: 'Stalled worker attempt',
                  matchedKeywords: ['zombie'],
                  competitorMentions: [],
                  publishedAt: clock.now(),
                  ingestedAt: clock.now(),
                },
              ],
            }),
          ).rejects.toMatchObject({ code: 'STALE_LEASE_CONFLICT', statusCode: 409 });

          await expect(
            engine.failJob({
              tenantId: DEFAULT_TENANT_ID,
              jobId,
              workerId: 'w-a',
              expectedAttempts,
              errorMessage: 'Zombie fail',
              retryable: false,
            }),
          ).rejects.toMatchObject({ code: 'STALE_LEASE_CONFLICT', statusCode: 409 });
        }

        // Assert zero state corruption after stalled-worker resurrection attempts
        expect((await adapter.getJobById(DEFAULT_TENANT_ID, enqA.job.id))?.status).toBe(
          'queued',
        );
        expect((await adapter.getJobById(DEFAULT_TENANT_ID, enqB.job.id))?.status).toBe(
          'dead_letter',
        );
        expect(await adapter.listSignals(DEFAULT_TENANT_ID)).toHaveLength(signalsBefore);
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balBeforeReclaim + 4);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-10: enforces cancelJob, paid single-use retryJob, cross-tenant 404, and concurrent retry/cancel-vs-claim races', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);
        const engine = new QueueEngine({
          storage: adapter,
          creditService,
          clock,
        });

        // 1. Cancel queued job -> canceled + refund; cancel running & completed -> 409 JOB_NOT_CANCELABLE
        const q1 = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          actorRole: 'Owner',
        });
        const balAfterEnq1 = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .availableBalance;

        const cancelRes = await engine.cancelJob(
          DEFAULT_TENANT_ID,
          q1.job.id,
          'Analyst',
        );
        expect(cancelRes.job.status).toBe('canceled');
        expect(cancelRes.creditRefunded).toBe(true);
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balAfterEnq1 + 3);

        const qRunning = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_hn',
          actorRole: 'Owner',
        });
        await engine.claimNextJob({
          workerId: 'w-run',
          tenantId: DEFAULT_TENANT_ID,
        });
        await expect(
          engine.cancelJob(DEFAULT_TENANT_ID, qRunning.job.id, 'Owner'),
        ).rejects.toMatchObject({ code: 'JOB_NOT_CANCELABLE', statusCode: 409 });

        // Completed seeded job_cp_01 -> 409 JOB_NOT_CANCELABLE
        await expect(
          engine.cancelJob(DEFAULT_TENANT_ID, 'job_cp_01', 'Owner'),
        ).rejects.toMatchObject({ code: 'JOB_NOT_CANCELABLE', statusCode: 409 });

        // Cross-tenant cancel & retry on BOTH actionable (queued/dead_letter) AND non-actionable (completed) jobs -> 404 NOT_FOUND
        const mfQueued = await engine.enqueueMonitorRunJob({
          tenantId: METRICFORGE_TENANT_ID,
          monitorId: 'mon_mf_reddit',
          actorRole: 'Owner',
        });
        for (const crossJobId of [mfQueued.job.id, 'job_mf_01', 'job_mf_04']) {
          await expect(
            engine.cancelJob(DEFAULT_TENANT_ID, crossJobId, 'Owner'),
          ).rejects.toSatisfy(
            (err: unknown) => err instanceof NotFoundError && err.statusCode === 404,
          );
          await expect(
            engine.retryJob({
              tenantId: DEFAULT_TENANT_ID,
              jobId: crossJobId,
              actorRole: 'Owner',
            }),
          ).rejects.toSatisfy(
            (err: unknown) => err instanceof NotFoundError && err.statusCode === 404,
          );
        }

        // 2. Single-use paid retryJob on dead_letter (job_cp_05) and failed (job_cp_04); queued -> 409
        const balBeforeRetry = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .availableBalance;
        const retryDead = await engine.retryJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: 'job_cp_05',
          actorRole: 'Analyst',
        });
        expect(retryDead.status).toBe(201);
        expect(retryDead.newJob.status).toBe('queued');
        expect(retryDead.newJob.payload.retriedFromJobId).toBe('job_cp_05');
        expect(retryDead.originalJob.retriedByJobId).toBe(retryDead.newJob.id);
        expect(retryDead.reservation.status).toBe('reserved');
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balBeforeRetry - retryDead.newJob.creditCost);

        // Second retry on same dead_letter job -> 409 JOB_NOT_RETRYABLE, zero extra billing
        const balAfterFirstRetry = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;
        await expect(
          engine.retryJob({
            tenantId: DEFAULT_TENANT_ID,
            jobId: 'job_cp_05',
            actorRole: 'Owner',
          }),
        ).rejects.toMatchObject({ code: 'JOB_NOT_RETRYABLE', statusCode: 409 });
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balAfterFirstRetry);

        // Retrying a queued job -> 409 JOB_NOT_RETRYABLE
        await expect(
          engine.retryJob({
            tenantId: DEFAULT_TENANT_ID,
            jobId: retryDead.newJob.id,
            actorRole: 'Owner',
          }),
        ).rejects.toMatchObject({ code: 'JOB_NOT_RETRYABLE', statusCode: 409 });

        // 3. Concurrent Promise.all([retryJob, retryJob]) on failed job_cp_04 -> strictly 1 succeeds, 1 rejects 409
        const balBeforeRetryRace = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;
        const [rA, rB] = await Promise.allSettled([
          engine.retryJob({
            tenantId: DEFAULT_TENANT_ID,
            jobId: 'job_cp_04',
            actorRole: 'Owner',
            skipRateLimit: true,
          }),
          engine.retryJob({
            tenantId: DEFAULT_TENANT_ID,
            jobId: 'job_cp_04',
            actorRole: 'Owner',
            skipRateLimit: true,
          }),
        ]);
        const retrySucceeded = [rA, rB].filter((r) => r.status === 'fulfilled');
        const retryFailed = [rA, rB].filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        expect(retrySucceeded).toHaveLength(1);
        expect(retryFailed).toHaveLength(1);
        expect(retryFailed[0]!.reason).toMatchObject({
          code: 'JOB_NOT_RETRYABLE',
          statusCode: 409,
        });
        const wonRetry = (
          retrySucceeded[0] as PromiseFulfilledResult<Awaited<ReturnType<QueueEngine['retryJob']>>>
        ).value;
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balBeforeRetryRace - wonRetry.newJob.creditCost);

        // 4. Concurrent Promise.all([cancelJob, claimNextJob]) on fresh queued MetricForge job -> strict mutual exclusion
        // Drain existing queued job mfQueued first so only our race target is queued for MetricForge
        await engine.cancelJob(METRICFORGE_TENANT_ID, mfQueued.job.id, 'Owner');

        const raceTarget = await engine.enqueueMonitorRunJob({
          tenantId: METRICFORGE_TENANT_ID,
          monitorId: 'mon_mf_hn',
          actorRole: 'Owner',
          skipRateLimit: true,
        });

        const [cancelOutcome, claimOutcome] = await Promise.allSettled([
          engine.cancelJob(METRICFORGE_TENANT_ID, raceTarget.job.id, 'Owner'),
          engine.claimNextJob({
            workerId: 'w-race',
            tenantId: METRICFORGE_TENANT_ID,
          }),
        ]);

        const finalJob = (await adapter.getJobById(
          METRICFORGE_TENANT_ID,
          raceTarget.job.id,
        ))!;
        const finalRes = (await adapter.getCreditReservation(
          METRICFORGE_TENANT_ID,
          raceTarget.reservation.id,
        ))!;

        if (cancelOutcome.status === 'fulfilled') {
          expect(finalJob.status).toBe('canceled');
          expect(finalRes.status).toBe('refunded');
          expect(claimOutcome.status).toBe('fulfilled');
          expect(
            (claimOutcome as PromiseFulfilledResult<Awaited<ReturnType<QueueEngine['claimNextJob']>>>)
              .value,
          ).toBeNull();
        } else {
          expect(cancelOutcome.reason).toMatchObject({
            code: 'JOB_NOT_CANCELABLE',
            statusCode: 409,
          });
          expect(finalJob.status).toBe('running');
          expect(finalRes.status).toBe('reserved');
          expect(claimOutcome.status).toBe('fulfilled');
          expect(
            (claimOutcome as PromiseFulfilledResult<Awaited<ReturnType<QueueEngine['claimNextJob']>>>)
              .value?.id,
          ).toBe(raceTarget.job.id);
        }

        const mfLedger = await creditService.getLedger(METRICFORGE_TENANT_ID);
        expect(mfLedger.reconciliation.availableMatches).toBe(true);
        expect(mfLedger.reconciliation.reservedMatches).toBe(true);
      } finally {
        await fixture.close();
      }
    });

    it('rehydrates Date instances identically on idempotent replays of enqueueMonitorRunJob and retryJob', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);
        const engine = new QueueEngine({
          storage: adapter,
          creditService,
          clock,
        });

        // 1. enqueueMonitorRunJob idempotent replay
        const enqFirst = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          actorRole: 'Owner',
          idempotencyKey: 'idem-enqueue-date-parity-1',
        });
        expect(enqFirst.status).toBe(201);
        expect(enqFirst.replayed).toBe(false);
        const balAfterFirstEnq = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;

        const enqReplay = await engine.enqueueMonitorRunJob({
          tenantId: DEFAULT_TENANT_ID,
          monitorId: 'mon_cp_reddit',
          actorRole: 'Owner',
          idempotencyKey: 'idem-enqueue-date-parity-1',
        });
        expect(enqReplay.status).toBe(200);
        expect(enqReplay.replayed).toBe(true);
        expect(enqReplay.job.runAt).toBeInstanceOf(Date);
        expect(enqReplay.job.createdAt).toBeInstanceOf(Date);
        expect(enqReplay.job.updatedAt).toBeInstanceOf(Date);
        expect(enqReplay.reservation.createdAt).toBeInstanceOf(Date);
        expect(enqReplay.account.updatedAt).toBeInstanceOf(Date);
        expect(enqReplay.job).toEqual(enqFirst.job);
        expect(enqReplay.reservation).toEqual(enqFirst.reservation);
        expect(enqReplay.account).toEqual(enqFirst.account);
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balAfterFirstEnq);

        // 2. retryJob idempotent replay on dead_letter job_cp_05
        const retryFirst = await engine.retryJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: 'job_cp_05',
          actorRole: 'Analyst',
          idempotencyKey: 'idem-retry-date-parity-1',
        });
        expect(retryFirst.status).toBe(201);
        expect(retryFirst.replayed).toBe(false);
        const balAfterFirstRetry = (await adapter.getCreditAccount(
          DEFAULT_TENANT_ID,
        ))!.availableBalance;

        const retryReplay = await engine.retryJob({
          tenantId: DEFAULT_TENANT_ID,
          jobId: 'job_cp_05',
          actorRole: 'Analyst',
          idempotencyKey: 'idem-retry-date-parity-1',
        });
        expect(retryReplay.status).toBe(200);
        expect(retryReplay.replayed).toBe(true);
        expect(retryReplay.originalJob.createdAt).toBeInstanceOf(Date);
        expect(retryReplay.originalJob.updatedAt).toBeInstanceOf(Date);
        expect(retryReplay.originalJob.completedAt).toBeInstanceOf(Date);
        expect(retryReplay.newJob.runAt).toBeInstanceOf(Date);
        expect(retryReplay.newJob.createdAt).toBeInstanceOf(Date);
        expect(retryReplay.newJob.updatedAt).toBeInstanceOf(Date);
        expect(retryReplay.reservation.createdAt).toBeInstanceOf(Date);
        expect(retryReplay.originalJob).toEqual(retryFirst.originalJob);
        expect(retryReplay.newJob).toEqual(retryFirst.newJob);
        expect(retryReplay.reservation).toEqual(retryFirst.reservation);
        expect(
          (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance,
        ).toBe(balAfterFirstRetry);
      } finally {
        await fixture.close();
      }
    });
  },
);
