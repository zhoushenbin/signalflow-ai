import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import {
  computeRequestHash,
  executeIdempotent,
  validateIdempotencyKey,
} from '@/core/credits/idempotency';
import { getCreditCost, getSourceCreditCost } from '@/core/credits/pricing';
import { RateLimiter } from '@/core/credits/rate-limit';
import { CreditService } from '@/core/credits/service';
import { FakeClock, formatUtcMonthPeriod } from '@/core/shared/clock';
import {
  ConflictError,
  InsufficientCreditsError,
  RateLimitedError,
  UnprocessableEntityError,
  ValidationError,
} from '@/core/shared/errors';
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

async function setTenantAccountBalanceWithReconciledLedger(
  adapter: StorageAdapter,
  tenantId: string,
  targetAvailable: number,
  targetMonthlySpent: number,
  now: Date,
): Promise<void> {
  await adapter.runInTransaction(async (tx) => {
    const account = await tx.lockCreditAccount(tenantId);
    if (!account) {
      throw new Error(`Missing credit account for ${tenantId}`);
    }
    const deltaAvailable = targetAvailable - account.availableBalance;
    await tx.updateCreditAccount(tenantId, {
      availableBalance: targetAvailable,
      reservedBalance: 0,
      monthlySpent: targetMonthlySpent,
      monthlyPeriod: formatUtcMonthPeriod(now),
      updatedAt: now,
    });
    if (deltaAvailable !== 0) {
      await tx.appendCreditLedgerEntry({
        id: createId('led'),
        tenantId,
        reservationId: null,
        entryType: 'adjustment',
        deltaAvailable,
        deltaReserved: 0,
        availableAfter: targetAvailable,
        reservedAfter: 0,
        actionType: 'test_adjustment',
        actorRole: 'Owner',
        reason: 'Test balance adjustment for concurrency setup',
        metadata: {},
        createdAt: now,
      });
    }
  });
}

describe.each(['memory', 'postgres'] as const)(
  'Credits & Guardrails Contract (%s)',
  (driver) => {
    it('TC-UNIT-02: 20x parallel credit reservation contention enforces balance & monthly caps with exact ledger reconciliation', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);

        // Pricing re-export sanity check
        expect(getSourceCreditCost('reddit')).toBe(3);
        expect(getCreditCost('ai_triage')).toBe(2);

        // Setup: available_balance = 20, reserved = 0, per_run = 25, monthly_cap = 500, monthly_spent = 0
        await setTenantAccountBalanceWithReconciledLedger(
          adapter,
          DEFAULT_TENANT_ID,
          20,
          0,
          clock.now(),
        );

        const raceResults = await Promise.allSettled(
          Array.from({ length: 20 }, (_, i) =>
            creditService.reserve({
              tenantId: DEFAULT_TENANT_ID,
              actionType: 'reddit',
              amount: 3,
              actorRole: 'Owner',
              referenceType: 'job',
              referenceId: `job_race_bal_${i}`,
              reason: `Parallel balance race #${i}`,
            }),
          ),
        );

        const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
        const rejected = raceResults.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );

        expect(fulfilled).toHaveLength(6);
        expect(rejected).toHaveLength(14);
        for (const failure of rejected) {
          expect(failure.reason).toBeInstanceOf(InsufficientCreditsError);
          expect((failure.reason as InsufficientCreditsError).code).toBe(
            'INSUFFICIENT_CREDITS',
          );
          expect((failure.reason as InsufficientCreditsError).statusCode).toBe(402);
        }

        const accountAfter = await adapter.getCreditAccount(DEFAULT_TENANT_ID);
        expect(accountAfter?.availableBalance).toBe(2);
        expect(accountAfter?.reservedBalance).toBe(18);
        expect(accountAfter?.monthlySpent).toBe(18);

        const ledger = await creditService.getLedger(DEFAULT_TENANT_ID);
        expect(ledger.summary.sumDeltaAvailable).toBe(2);
        expect(ledger.summary.sumDeltaReserved).toBe(18);
        expect(ledger.reconciliation.availableMatches).toBe(true);
        expect(ledger.reconciliation.reservedMatches).toBe(true);

        // Repeat 20x race against monthly_credit_cap = 15 with ample balance (250)
        await setTenantAccountBalanceWithReconciledLedger(
          adapter,
          METRICFORGE_TENANT_ID,
          250,
          0,
          clock.now(),
        );
        await adapter.updateTenantSettings(METRICFORGE_TENANT_ID, {
          perRunCreditCap: 15,
          monthlyCreditCap: 15,
          updatedByRole: 'Owner',
          updatedAt: clock.now(),
        });

        const capRaceResults = await Promise.allSettled(
          Array.from({ length: 20 }, (_, i) =>
            creditService.reserve({
              tenantId: METRICFORGE_TENANT_ID,
              actionType: 'reddit',
              amount: 3,
              actorRole: 'Analyst',
              referenceType: 'job',
              referenceId: `job_race_cap_${i}`,
              reason: `Parallel monthly cap race #${i}`,
            }),
          ),
        );

        const capFulfilled = capRaceResults.filter((r) => r.status === 'fulfilled');
        const capRejected = capRaceResults.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );

        expect(capFulfilled).toHaveLength(5);
        expect(capRejected).toHaveLength(15);
        for (const failure of capRejected) {
          expect(failure.reason).toBeInstanceOf(UnprocessableEntityError);
          expect((failure.reason as UnprocessableEntityError).code).toBe(
            'MONTHLY_CAP_EXCEEDED',
          );
          expect((failure.reason as UnprocessableEntityError).statusCode).toBe(422);
        }

        const mfAccount = await adapter.getCreditAccount(METRICFORGE_TENANT_ID);
        expect(mfAccount?.monthlySpent).toBe(15);
        expect(mfAccount?.reservedBalance).toBe(15);
        expect(mfAccount?.availableBalance).toBe(235);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-03: enforces per-run/monthly/balance order, first-op UTC rollover (refund/commit/sweep), and cross-month refund boundary', async (ctx) => {
      const clock = new FakeClock('2026-12-31T23:55:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);

        await setTenantAccountBalanceWithReconciledLedger(
          adapter,
          DEFAULT_TENANT_ID,
          100,
          12,
          clock.now(),
        );
        await adapter.updateTenantSettings(DEFAULT_TENANT_ID, {
          perRunCreditCap: 10,
          monthlyCreditCap: 20,
          updatedByRole: 'Owner',
          updatedAt: clock.now(),
        });

        // (1) Exceeds per-run cap -> 422 PER_RUN_CAP_EXCEEDED
        await expect(
          creditService.reserve({
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'web_community',
            amount: 11,
            actorRole: 'Owner',
            referenceType: 'job',
            referenceId: 'job_cap_per_run',
            reason: 'Exceeds per-run cap',
          }),
        ).rejects.toMatchObject({
          code: 'PER_RUN_CAP_EXCEEDED',
          statusCode: 422,
        });

        // (2) Within per-run cap (10), exceeds monthly cap (12 + 10 > 20) -> 422 MONTHLY_CAP_EXCEEDED
        await expect(
          creditService.reserve({
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'web_community',
            amount: 10,
            actorRole: 'Owner',
            referenceType: 'job',
            referenceId: 'job_cap_monthly',
            reason: 'Exceeds monthly cap',
          }),
        ).rejects.toMatchObject({
          code: 'MONTHLY_CAP_EXCEEDED',
          statusCode: 422,
        });

        // (3) Within caps, exceeds balance (available = 4, req = 8) -> 402 INSUFFICIENT_CREDITS
        await setTenantAccountBalanceWithReconciledLedger(
          adapter,
          DEFAULT_TENANT_ID,
          4,
          0,
          clock.now(),
        );
        await expect(
          creditService.reserve({
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'web_community',
            amount: 8,
            actorRole: 'Owner',
            referenceType: 'job',
            referenceId: 'job_low_bal',
            reason: 'Exceeds available balance',
          }),
        ).rejects.toMatchObject({
          code: 'INSUFFICIENT_CREDITS',
          statusCode: 402,
        });

        // Reset to 100 available, 0 monthlySpent, reserve two 2026-12 reservations (8 + 6)
        await setTenantAccountBalanceWithReconciledLedger(
          adapter,
          DEFAULT_TENANT_ID,
          100,
          0,
          clock.now(),
        );
        const decResA = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'web_community',
          amount: 8,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: 'job_dec_a',
          reason: 'Dec reservation A',
        });
        const decResB = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'web_community',
          amount: 6,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: 'job_dec_b',
          reason: 'Dec reservation B',
        });
        expect(decResB.account.monthlyPeriod).toBe('2026-12');
        expect(decResB.account.monthlySpent).toBe(14);
        expect(decResB.account.availableBalance).toBe(86);

        // Advance FakeClock across UTC month boundary to 2027-01-01T00:01:00.000Z
        clock.set('2027-01-01T00:01:00.000Z');

        // Lazy read returns effectiveMonthlySpent === 0 BEFORE any mutating write
        const lazySummary = await creditService.getCreditSummary(DEFAULT_TENANT_ID);
        expect(lazySummary.effectiveMonthlySpent).toBe(0);
        expect(lazySummary.monthlyPeriod).toBe('2027-01');

        // (4a) First op in 2027-01 is refundReservation (BEFORE any 2027-01 reserve)
        const refundA = await creditService.refundReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: decResA.reservation.id,
          actorRole: 'Owner',
          reason: 'Refund Dec A after rollover',
        });
        expect(refundA.settled).toBe(true);
        expect(refundA.account.monthlyPeriod).toBe('2027-01');
        expect(refundA.account.monthlySpent).toBe(0);
        expect(refundA.account.availableBalance).toBe(94);
        expect(refundA.account.reservedBalance).toBe(6);

        // (4b) Reserve 5 in 2027-01, then refund remaining 2026-12 reservation (6), then refund 2027-01 reservation (5)
        const janRes = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'reddit',
          amount: 5,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: 'job_jan_1',
          reason: 'Jan reservation',
        });
        expect(janRes.account.monthlySpent).toBe(5);
        expect(janRes.account.availableBalance).toBe(89);

        // Refund prior-month 2026-12 reservation B (6 credits) -> monthlySpent MUST stay 5
        const refundB = await creditService.refundReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: decResB.reservation.id,
          actorRole: 'Owner',
          reason: 'Cross-month refund Dec B',
        });
        expect(refundB.settled).toBe(true);
        expect(refundB.account.monthlySpent).toBe(5);
        expect(refundB.account.availableBalance).toBe(95);
        expect(refundB.account.reservedBalance).toBe(5);

        // Refund same-month 2027-01 reservation (5 credits) -> monthlySpent drops to 0
        const refundJan = await creditService.refundReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: janRes.reservation.id,
          actorRole: 'Owner',
          reason: 'Same-month refund Jan',
        });
        expect(refundJan.settled).toBe(true);
        expect(refundJan.account.monthlySpent).toBe(0);
        expect(refundJan.account.availableBalance).toBe(100);
        expect(refundJan.account.reservedBalance).toBe(0);

        // Parallel clean sub-cases on MetricForge: commitReservation and sweepExpiredReservations first in 2027-01
        clock.set('2026-12-31T23:55:00.000Z');
        await setTenantAccountBalanceWithReconciledLedger(
          adapter,
          METRICFORGE_TENANT_ID,
          100,
          0,
          clock.now(),
        );
        const mfCommitRes = await creditService.reserve({
          tenantId: METRICFORGE_TENANT_ID,
          actionType: 'reddit',
          amount: 4,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: 'job_mf_dec_commit',
          reason: 'Dec commit rollover test',
        });
        const mfExpireRes = await creditService.reserve({
          tenantId: METRICFORGE_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Owner',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_mf_04',
          reason: 'Dec expiry rollover test',
        });
        expect(mfExpireRes.account.monthlySpent).toBe(6);

        // Jump to 2027-01: commitReservation runs FIRST before any 2027-01 reserve
        clock.set('2027-01-01T00:05:00.000Z');
        const commitRollover = await creditService.commitReservation({
          tenantId: METRICFORGE_TENANT_ID,
          reservationId: mfCommitRes.reservation.id,
          actorRole: 'Owner',
          reason: 'Commit after UTC rollover',
        });
        expect(commitRollover.settled).toBe(true);
        expect(commitRollover.account.monthlyPeriod).toBe('2027-01');
        expect(commitRollover.account.monthlySpent).toBe(0);
        expect(commitRollover.account.reservedBalance).toBe(2);

        // Reset MetricForge period back to 2026-12 with only the expired triage reservation, then test sweepExpiredReservations first in 2027-01
        await adapter.updateCreditAccount(METRICFORGE_TENANT_ID, {
          availableBalance: 94,
          reservedBalance: 2,
          monthlySpent: 6,
          monthlyPeriod: '2026-12',
          updatedAt: new Date('2026-12-31T23:55:00.000Z'),
        });
        const sweepRes = await creditService.sweepExpiredReservations({
          tenantId: METRICFORGE_TENANT_ID,
        });
        expect(sweepRes.refundedCount).toBe(1);
        expect(sweepRes.totalCreditsRefunded).toBe(2);

        const mfAfterSweep = await adapter.getCreditAccount(METRICFORGE_TENANT_ID);
        expect(mfAfterSweep?.monthlyPeriod).toBe('2027-01');
        expect(mfAfterSweep?.monthlySpent).toBe(0);
        expect(mfAfterSweep?.availableBalance).toBe(96);
        expect(mfAfterSweep?.reservedBalance).toBe(0);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-04: enforces double-settlement/commit-after-refund guards, Promise.all([commit, refund]) race, expiry sweep, and 409 TRIAGE_IN_PROGRESS', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);

        // 1. Reserve ai_triage on sig_cp_06 at t = 0
        const triage1 = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Analyst',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_06',
          reason: 'AI triage stream #1',
        });
        expect(triage1.reservation.expiresAt?.getTime()).toBe(
          clock.now().getTime() + 60_000,
        );

        // Concurrent triage on same signal at t = 5_000ms -> 409 TRIAGE_IN_PROGRESS
        clock.advanceMs(5_000);
        await expect(
          creditService.reserve({
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'ai_triage',
            amount: 2,
            actorRole: 'Analyst',
            referenceType: 'ai_triage',
            referenceId: createId('treq'),
            targetSignalId: 'sig_cp_06',
            reason: 'Concurrent AI triage on same signal',
          }),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof ConflictError &&
            err.code === 'TRIAGE_IN_PROGRESS' &&
            err.statusCode === 409,
        );

        // 2a. Concurrent double commit -> exactly 1 settled, 0 duplicate ledger rows
        const [c1, c2] = await Promise.all([
          creditService.commitReservation({
            tenantId: DEFAULT_TENANT_ID,
            reservationId: triage1.reservation.id,
            actorRole: 'Analyst',
            reason: 'Commit #1',
          }),
          creditService.commitReservation({
            tenantId: DEFAULT_TENANT_ID,
            reservationId: triage1.reservation.id,
            actorRole: 'Analyst',
            reason: 'Commit #2',
          }),
        ]);
        expect([c1.settled, c2.settled].filter(Boolean)).toHaveLength(1);

        // Refund after commit -> safe no-op
        const refundAfterCommit = await creditService.refundReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: triage1.reservation.id,
          actorRole: 'Analyst',
          reason: 'Refund after commit',
        });
        expect(refundAfterCommit.settled).toBe(false);
        expect(refundAfterCommit.ledgerEntry).toBeNull();

        // 2b. Double refund + commit-after-refund -> safe no-ops
        const res2 = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'reddit',
          amount: 3,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: 'job_double_refund',
          reason: 'Double refund test',
        });
        const r1 = await creditService.refundReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: res2.reservation.id,
          actorRole: 'Owner',
          reason: 'Refund #1',
        });
        const r2 = await creditService.refundReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: res2.reservation.id,
          actorRole: 'Owner',
          reason: 'Refund #2',
        });
        const commitAfterRefund = await creditService.commitReservation({
          tenantId: DEFAULT_TENANT_ID,
          reservationId: res2.reservation.id,
          actorRole: 'Owner',
          reason: 'Commit after refund',
        });
        expect(r1.settled).toBe(true);
        expect(r2.settled).toBe(false);
        expect(commitAfterRefund.settled).toBe(false);

        // 2c. Promise.all([commit, refund]) race on a fresh reservation
        const resRace = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'github_issues',
          amount: 2,
          actorRole: 'Owner',
          referenceType: 'job',
          referenceId: 'job_commit_refund_race',
          reason: 'Commit vs refund race',
        });
        const [raceCommit, raceRefund] = await Promise.all([
          creditService.commitReservation({
            tenantId: DEFAULT_TENANT_ID,
            reservationId: resRace.reservation.id,
            actorRole: 'Owner',
            reason: 'Race commit',
          }),
          creditService.refundReservation({
            tenantId: DEFAULT_TENANT_ID,
            reservationId: resRace.reservation.id,
            actorRole: 'Owner',
            reason: 'Race refund',
          }),
        ]);
        expect([raceCommit.settled, raceRefund.settled].filter(Boolean)).toHaveLength(1);

        // 3. Expired ai_triage reservation swept cleanly, restoring balance & unblocking signal
        const expTriage = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Analyst',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_07',
          reason: 'Expiring triage stream',
        });
        const balBeforeSweep = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .availableBalance;
        const spentBeforeSweep = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .monthlySpent;

        clock.advanceMs(61_000);
        const swept = await creditService.sweepExpiredReservations({
          tenantId: DEFAULT_TENANT_ID,
        });
        expect(swept.refundedCount).toBe(1);
        expect(swept.refundedReservationIds).toEqual([expTriage.reservation.id]);
        expect(swept.totalCreditsRefunded).toBe(2);

        const afterSweepAcc = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!;
        expect(afterSweepAcc.availableBalance).toBe(balBeforeSweep + 2);
        expect(afterSweepAcc.monthlySpent).toBe(spentBeforeSweep - 2);
        expect(afterSweepAcc.reservedBalance).toBe(0);

        // Signal is now unblocked for a new triage reservation
        const retriedTriage = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Analyst',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_07',
          reason: 'Re-triage after expiry sweep',
        });
        expect(retriedTriage.reservation.status).toBe('reserved');

        // Lazy sweep inside reserve() automatically clears expired triage lock without an explicit sweep call
        clock.advanceMs(61_000);
        const lazySweptTriage = await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Analyst',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_07',
          reason: 'Auto-swept inside reserve()',
        });
        expect(lazySweptTriage.reservation.status).toBe('reserved');
        expect(
          (await adapter.getCreditReservation(
            DEFAULT_TENANT_ID,
            retriedTriage.reservation.id,
          ))?.status,
        ).toBe('refunded');

        // Full ledger reconciliation holds after all settlement paths
        const ledger = await creditService.getLedger(DEFAULT_TENANT_ID);
        expect(ledger.reconciliation.availableMatches).toBe(true);
        expect(ledger.reconciliation.reservedMatches).toBe(true);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-05: enforces single-tx idempotency replay, 10-way Promise.all race, cross-tenant/scope isolation, expiry, and rollback non-poisoning', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);

        // Key validation & canonical hashing
        expect(() => validateIdempotencyKey('a')).toThrow(ValidationError);
        expect(() => validateIdempotencyKey('bad key')).toThrow(ValidationError);
        expect(() => validateIdempotencyKey('x'.repeat(129))).toThrow(ValidationError);
        expect(computeRequestHash({ b: 2, a: 1 })).toBe(
          computeRequestHash({ a: 1, b: 2 }),
        );

        // 1. Sequential replay with 0 extra credit deduction
        let execCount = 0;
        const payload = { monitorId: 'mon_cp_reddit', priority: 0 };
        const first = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors/mon_cp_reddit/run',
          key: 'idem-seq-0001',
          requestPayload: payload,
          clock,
          execute: async (tx) => {
            execCount += 1;
            const res = await creditService.reserveInTx(tx, {
              tenantId: DEFAULT_TENANT_ID,
              actionType: 'reddit',
              amount: 3,
              actorRole: 'Owner',
              referenceType: 'job',
              referenceId: createId('job'),
              reason: 'Idempotent sequential run',
            });
            return {
              status: 201,
              resourceId: res.reservation.id,
              body: { reservationId: res.reservation.id },
            };
          },
        });
        expect(first.replayed).toBe(false);
        expect(first.status).toBe(201);

        const second = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/monitors/mon_cp_reddit/run',
          key: 'idem-seq-0001',
          requestPayload: { priority: 0, monitorId: 'mon_cp_reddit' }, // different key order, same hash
          clock,
          execute: async () => {
            execCount += 1;
            return { status: 201, body: { reservationId: 'should-not-run' } };
          },
        });
        expect(second.replayed).toBe(true);
        expect(second.status).toBe(200);
        expect(second.body).toEqual(first.body);
        expect(execCount).toBe(1);

        // Hash mismatch -> 409 IDEMPOTENCY_KEY_CONFLICT
        await expect(
          executeIdempotent({
            storage: adapter,
            tenantId: DEFAULT_TENANT_ID,
            scope: 'POST:/api/monitors/mon_cp_reddit/run',
            key: 'idem-seq-0001',
            requestPayload: { monitorId: 'mon_cp_reddit', priority: 99 },
            clock,
            execute: async () => ({ status: 201, body: {} }),
          }),
        ).rejects.toMatchObject({
          code: 'IDEMPOTENCY_KEY_CONFLICT',
          statusCode: 409,
        });

        // Uncommitted / response_status === null row -> 409 IDEMPOTENCY_IN_PROGRESS
        await adapter.tryClaimIdempotencyKey({
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/leads',
          key: 'idem-inprog-001',
          requestHash: computeRequestHash({ company: 'Acme' }),
          createdAt: clock.now(),
          expiresAt: new Date(clock.now().getTime() + 60_000),
        });
        await expect(
          executeIdempotent({
            storage: adapter,
            tenantId: DEFAULT_TENANT_ID,
            scope: 'POST:/api/leads',
            key: 'idem-inprog-001',
            requestPayload: { company: 'Acme' },
            clock,
            execute: async () => ({ status: 201, body: {} }),
          }),
        ).rejects.toMatchObject({
          code: 'IDEMPOTENCY_IN_PROGRESS',
          statusCode: 409,
        });

        // 2. 10-way Promise.all race -> strictly 1 credit deduction & 1 execution
        const balBeforeRace = (await adapter.getCreditAccount(DEFAULT_TENANT_ID))!
          .availableBalance;
        let raceExecCount = 0;
        const raceOutcomes = await Promise.allSettled(
          Array.from({ length: 10 }, () =>
            executeIdempotent({
              storage: adapter,
              tenantId: DEFAULT_TENANT_ID,
              scope: 'POST:/api/monitors/mon_cp_hn/run',
              key: 'idem-race-10way',
              requestPayload: { monitorId: 'mon_cp_hn' },
              clock,
              execute: async (tx) => {
                raceExecCount += 1;
                const res = await creditService.reserveInTx(tx, {
                  tenantId: DEFAULT_TENANT_ID,
                  actionType: 'hacker_news',
                  amount: 2,
                  actorRole: 'Analyst',
                  referenceType: 'job',
                  referenceId: createId('job'),
                  reason: '10-way idempotency race',
                });
                return {
                  status: 201,
                  resourceId: res.reservation.id,
                  body: { reservationId: res.reservation.id },
                };
              },
            }),
          ),
        );

        expect(raceExecCount).toBe(1);
        let freshCount = 0;
        let replayedOrInProgress = 0;
        for (const outcome of raceOutcomes) {
          if (outcome.status === 'fulfilled') {
            if (!outcome.value.replayed && outcome.value.status === 201) {
              freshCount += 1;
            } else if (outcome.value.replayed && outcome.value.status === 200) {
              replayedOrInProgress += 1;
            }
          } else {
            expect(outcome.reason).toBeInstanceOf(ConflictError);
            expect((outcome.reason as ConflictError).code).toBe(
              'IDEMPOTENCY_IN_PROGRESS',
            );
            replayedOrInProgress += 1;
          }
        }
        expect(freshCount).toBe(1);
        expect(replayedOrInProgress).toBe(9);
        expect((await adapter.getCreditAccount(DEFAULT_TENANT_ID))!.availableBalance).toBe(
          balBeforeRace - 2,
        );

        // 3. Cross-tenant & cross-scope key reuse succeed independently (201, zero cache bleed)
        const sharedKey = 'idem-shared-key-01';
        const scopes = [
          { tenantId: DEFAULT_TENANT_ID, scope: 'POST:/api/monitors' },
          { tenantId: METRICFORGE_TENANT_ID, scope: 'POST:/api/monitors' },
          { tenantId: DEFAULT_TENANT_ID, scope: 'POST:/api/monitors/mon_cp_reddit/run' },
          { tenantId: DEFAULT_TENANT_ID, scope: 'POST:/api/monitors/mon_cp_hn/run' },
          { tenantId: DEFAULT_TENANT_ID, scope: 'POST:/api/jobs/job_cp_05/retry' },
          { tenantId: DEFAULT_TENANT_ID, scope: 'POST:/api/leads' },
        ];
        const createdIds = new Set<string>();
        for (const entry of scopes) {
          const res = await executeIdempotent({
            storage: adapter,
            tenantId: entry.tenantId,
            scope: entry.scope,
            key: sharedKey,
            requestPayload: { tag: `${entry.tenantId}:${entry.scope}` },
            clock,
            execute: async () => {
              const id = createId('req');
              return { status: 201, resourceId: id, body: { id } };
            },
          });
          expect(res.status).toBe(201);
          expect(res.replayed).toBe(false);
          createdIds.add(res.body.id);
        }
        expect(createdIds.size).toBe(scopes.length);

        // 4. Failed transaction rolls back cleanly without poisoning the key
        let attempt = 0;
        await expect(
          executeIdempotent({
            storage: adapter,
            tenantId: DEFAULT_TENANT_ID,
            scope: 'POST:/api/leads',
            key: 'idem-nonpoison-01',
            requestPayload: { company: 'Retryable Co' },
            clock,
            execute: async () => {
              attempt += 1;
              throw new InsufficientCreditsError('Temporary balance failure');
            },
          }),
        ).rejects.toBeInstanceOf(InsufficientCreditsError);

        const afterRollback = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/leads',
          key: 'idem-nonpoison-01',
          requestPayload: { company: 'Retryable Co' },
          clock,
          execute: async () => {
            attempt += 1;
            return { status: 201, resourceId: 'lead_ok', body: { ok: true } };
          },
        });
        expect(attempt).toBe(2);
        expect(afterRollback.status).toBe(201);
        expect(afterRollback.replayed).toBe(false);

        // 5. Expired key is pruned and replaced atomically
        const shortRes = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/leads',
          key: 'idem-expiry-0001',
          requestPayload: { step: 1 },
          ttlMs: 10_000,
          clock,
          execute: async () => ({ status: 201, resourceId: 'r1', body: { v: 1 } }),
        });
        expect(shortRes.body.v).toBe(1);

        clock.advanceMs(15_000);
        const replaced = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/leads',
          key: 'idem-expiry-0001',
          requestPayload: { step: 2 },
          ttlMs: 10_000,
          clock,
          execute: async () => ({ status: 201, resourceId: 'r2', body: { v: 2 } }),
        });
        expect(replaced.replayed).toBe(false);
        expect(replaced.status).toBe(201);
        expect(replaced.body.v).toBe(2);
      } finally {
        await fixture.close();
      }
    });

    it('TC-UNIT-06: enforces committed sliding-window rate limiter surviving downstream 402/422 and 10-way concurrent burst', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const rateLimiter = new RateLimiter(adapter, clock, 60_000);
        const creditService = new CreditService(adapter, clock);

        await adapter.updateTenantSettings(DEFAULT_TENANT_ID, {
          rateLimitPerMinute: 3,
          perRunCreditCap: 2,
          updatedByRole: 'Owner',
          updatedAt: clock.now(),
        });

        // 1. Sequential 3 hits (including downstream 422 failure that must NOT roll back hit)
        const hit1 = await rateLimiter.checkAndConsume({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'mutations',
        });
        expect(hit1.remaining).toBe(2);

        const hit2 = await rateLimiter.checkAndConsume({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'mutations',
        });
        expect(hit2.remaining).toBe(1);
        // Simulate downstream 422 cap failure after rate limit committed
        await expect(
          creditService.reserve({
            tenantId: DEFAULT_TENANT_ID,
            actionType: 'reddit',
            amount: 3,
            actorRole: 'Owner',
            referenceType: 'job',
            referenceId: 'job_after_rl',
            reason: 'Exceeds per-run cap after rate limit hit',
          }),
        ).rejects.toMatchObject({ code: 'PER_RUN_CAP_EXCEEDED', statusCode: 422 });

        const hit3 = await rateLimiter.checkAndConsume({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'mutations',
        });
        expect(hit3.remaining).toBe(0);

        // 4th hit at t = 10_000ms -> 429 RATE_LIMITED with valid Retry-After
        clock.advanceMs(10_000);
        await expect(
          rateLimiter.checkAndConsume({
            tenantId: DEFAULT_TENANT_ID,
            bucket: 'mutations',
          }),
        ).rejects.toSatisfy((err: unknown) => {
          if (!(err instanceof RateLimitedError)) return false;
          expect(err.code).toBe('RATE_LIMITED');
          expect(err.statusCode).toBe(429);
          expect(err.limit).toBe(3);
          expect(err.remaining).toBe(0);
          expect(Number.isInteger(err.retryAfterSeconds)).toBe(true);
          expect(err.retryAfterSeconds).toBeGreaterThanOrEqual(1);
          expect(err.retryAfterSeconds).toBeLessThanOrEqual(60);
          return true;
        });

        // 5th hit at t = 61_000ms (past 60s window) -> allowed
        clock.advanceMs(51_000);
        const hit5 = await rateLimiter.checkAndConsume({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'mutations',
        });
        expect(hit5.allowed).toBe(true);

        // 2. Fresh window at t = 120_000ms -> 10-way concurrent burst allows strictly 3, rejects 7
        clock.advanceMs(65_000);
        const burst = await Promise.allSettled(
          Array.from({ length: 10 }, () =>
            rateLimiter.checkAndConsume({
              tenantId: DEFAULT_TENANT_ID,
              bucket: 'mutations',
            }),
          ),
        );

        const allowed = burst.filter((r) => r.status === 'fulfilled');
        const throttled = burst.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        );
        expect(allowed).toHaveLength(3);
        expect(throttled).toHaveLength(7);
        for (const failure of throttled) {
          expect(failure.reason).toBeInstanceOf(RateLimitedError);
          expect((failure.reason as RateLimitedError).statusCode).toBe(429);
        }
      } finally {
        await fixture.close();
      }
    });

    it('FIX-02 regression: CreditService.getLedger returns snapshot-consistent reconciliation under concurrent credit mutations', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const creditService = new CreditService(adapter, clock);

        // Seed an expiring reservation so sweepExpiredReservations mutates concurrently too.
        await creditService.reserve({
          tenantId: DEFAULT_TENANT_ID,
          actionType: 'ai_triage',
          amount: 2,
          actorRole: 'Owner',
          referenceType: 'ai_triage',
          referenceId: createId('treq'),
          targetSignalId: 'sig_cp_08',
          expiresAt: new Date(clock.now().getTime() + 1_000),
          reason: 'Concurrent ledger sweep fixture',
        });
        clock.advanceMs(2_000);

        const ledgerChecks = Array.from({ length: 8 }, () =>
          creditService.getLedger(DEFAULT_TENANT_ID),
        );
        const mutations = [
          creditService.sweepExpiredReservations({ tenantId: DEFAULT_TENANT_ID }),
          (async () => {
            const res = await creditService.reserve({
              tenantId: DEFAULT_TENANT_ID,
              actionType: 'reddit',
              amount: 3,
              actorRole: 'Owner',
              referenceType: 'job',
              referenceId: createId('job'),
              reason: 'Concurrent reserve + commit',
            });
            await creditService.commitReservation({
              tenantId: DEFAULT_TENANT_ID,
              reservationId: res.reservation.id,
              actorRole: 'Owner',
              reason: 'Commit concurrent job',
            });
          })(),
          (async () => {
            const res = await creditService.reserve({
              tenantId: DEFAULT_TENANT_ID,
              actionType: 'hacker_news',
              amount: 2,
              actorRole: 'Analyst',
              referenceType: 'job',
              referenceId: createId('job'),
              reason: 'Concurrent reserve + refund',
            });
            await creditService.refundReservation({
              tenantId: DEFAULT_TENANT_ID,
              reservationId: res.reservation.id,
              actorRole: 'Analyst',
              reason: 'Refund concurrent job',
            });
          })(),
        ];

        const [ledgers] = await Promise.all([
          Promise.all(ledgerChecks),
          Promise.all(mutations),
        ]);

        for (const ledger of ledgers) {
          expect(ledger.reconciliation.availableMatches).toBe(true);
          expect(ledger.reconciliation.reservedMatches).toBe(true);
        }

        const finalLedger = await creditService.getLedger(DEFAULT_TENANT_ID);
        expect(finalLedger.reconciliation.availableMatches).toBe(true);
        expect(finalLedger.reconciliation.reservedMatches).toBe(true);
      } finally {
        await fixture.close();
      }
    });

    it('FIX-08 regression: pruneExpiredIdempotencyKeys deletes expired keys while preserving active unexpired replay keys', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;

        // Create 3 short-lived keys (TTL 10s) and 1 long-lived key (TTL 120s)
        for (let i = 1; i <= 3; i += 1) {
          await executeIdempotent({
            storage: adapter,
            tenantId: DEFAULT_TENANT_ID,
            scope: 'POST:/api/leads',
            key: `idem-prune-short-0${i}`,
            requestPayload: { seq: i },
            ttlMs: 10_000,
            clock,
            execute: async () => ({
              status: 201,
              resourceId: `lead_s_${i}`,
              body: { seq: i },
            }),
          });
        }

        const longRes = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/leads',
          key: 'idem-prune-long-01',
          requestPayload: { seq: 99 },
          ttlMs: 120_000,
          clock,
          execute: async () => ({
            status: 201,
            resourceId: 'lead_long_1',
            body: { seq: 99 },
          }),
        });
        expect(longRes.replayed).toBe(false);

        // Advance past short TTL but before long TTL
        clock.advanceMs(15_000);

        // Respects limit parameter cleanly
        const firstBatchDeleted = await adapter.pruneExpiredIdempotencyKeys({
          now: clock.now(),
          limit: 2,
        });
        expect(firstBatchDeleted).toBe(2);

        const secondBatchDeleted = await adapter.pruneExpiredIdempotencyKeys({
          now: clock.now(),
          limit: 10,
        });
        expect(secondBatchDeleted).toBe(1);

        // Calling again with no expired rows returns 0
        expect(
          await adapter.pruneExpiredIdempotencyKeys({ now: clock.now() }),
        ).toBe(0);

        // Active unexpired key still replays cleanly
        const replayedLong = await executeIdempotent({
          storage: adapter,
          tenantId: DEFAULT_TENANT_ID,
          scope: 'POST:/api/leads',
          key: 'idem-prune-long-01',
          requestPayload: { seq: 99 },
          ttlMs: 120_000,
          clock,
          execute: async () => ({
            status: 201,
            resourceId: 'should-not-run',
            body: { seq: -1 },
          }),
        });
        expect(replayedLong.replayed).toBe(true);
        expect(replayedLong.body).toEqual({ seq: 99 });
      } finally {
        await fixture.close();
      }
    });

    it('FIX-13 regression: computes exact Retry-After from activeHits[length - limit] after lowering rateLimitPerMinute', async (ctx) => {
      const clock = new FakeClock('2026-12-30T12:00:00.000Z');
      const fixture = await createDualStorageFixture(driver, clock);
      if (!fixture) {
        ctx.skip('Pre-approved Node >= 25 local PGlite fallback');
        return;
      }

      try {
        const { adapter } = fixture;
        const rateLimiter = new RateLimiter(adapter, clock, 60_000);

        await adapter.updateTenantSettings(DEFAULT_TENANT_ID, {
          rateLimitPerMinute: 10,
          updatedByRole: 'Owner',
          updatedAt: clock.now(),
        });

        // Record 5 hits at t = 0s, 10s, 20s, 30s, 40s
        for (let i = 0; i < 5; i += 1) {
          if (i > 0) {
            clock.advanceMs(10_000);
          }
          const res = await rateLimiter.checkAndConsume({
            tenantId: DEFAULT_TENANT_ID,
            bucket: 'lowered_limit',
          });
          expect(res.allowed).toBe(true);
        }

        // At t = 45s, lower rateLimitPerMinute to 2
        clock.advanceMs(5_000);
        await adapter.updateTenantSettings(DEFAULT_TENANT_ID, {
          rateLimitPerMinute: 2,
          updatedByRole: 'Owner',
          updatedAt: clock.now(),
        });

        // Capacity reopens only when the hit at t = 30s ages out (30s + 60s - 45s = 45s)
        let capturedRetryAfter = 0;
        await expect(
          rateLimiter.checkAndConsume({
            tenantId: DEFAULT_TENANT_ID,
            bucket: 'lowered_limit',
          }),
        ).rejects.toSatisfy((err: unknown) => {
          if (!(err instanceof RateLimitedError)) return false;
          capturedRetryAfter = err.retryAfterSeconds;
          expect(err.statusCode).toBe(429);
          expect(err.retryAfterSeconds).toBe(45);
          return true;
        });

        // Advancing by Retry-After + 1ms guarantees the next request succeeds
        clock.advanceMs(capturedRetryAfter * 1000 + 1);
        const afterWait = await rateLimiter.checkAndConsume({
          tenantId: DEFAULT_TENANT_ID,
          bucket: 'lowered_limit',
        });
        expect(afterWait.allowed).toBe(true);
      } finally {
        await fixture.close();
      }
    });
  },
);
