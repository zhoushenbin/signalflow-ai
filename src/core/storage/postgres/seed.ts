import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SystemClock, type Clock } from '../../shared/clock';
import { logger } from '../../shared/logger';
import { buildSeedDataset } from '../seed-data';
import { createPostgresDb, createPostgresPool, type AppDatabase } from './client';
import {
  aiTriages,
  creditAccounts,
  creditLedger,
  creditReservations,
  crmAuditLogs,
  crmLeads,
  jobQueue,
  monitors,
  signals,
  tenantSettings,
  tenants,
} from './schema';

async function insertSeedDataset(db: AppDatabase, now: Date): Promise<void> {
  const data = buildSeedDataset(now);

  if (data.tenants.length > 0) {
    await db.insert(tenants).values(data.tenants).onConflictDoNothing();
  }
  if (data.tenantSettings.length > 0) {
    await db.insert(tenantSettings).values(data.tenantSettings).onConflictDoNothing();
  }
  if (data.creditAccounts.length > 0) {
    await db.insert(creditAccounts).values(data.creditAccounts).onConflictDoNothing();
  }
  if (data.monitors.length > 0) {
    await db.insert(monitors).values(data.monitors).onConflictDoNothing();
  }

  const jobReservations = data.creditReservations.filter(
    (reservation) => reservation.referenceType === 'job',
  );
  const triageReservations = data.creditReservations.filter(
    (reservation) => reservation.referenceType === 'ai_triage',
  );

  if (jobReservations.length > 0) {
    await db.insert(creditReservations).values(jobReservations).onConflictDoNothing();
  }
  if (data.jobQueue.length > 0) {
    await db.insert(jobQueue).values(data.jobQueue).onConflictDoNothing();
  }
  if (data.signals.length > 0) {
    await db.insert(signals).values(data.signals).onConflictDoNothing();
  }
  if (triageReservations.length > 0) {
    await db.insert(creditReservations).values(triageReservations).onConflictDoNothing();
  }
  if (data.aiTriages.length > 0) {
    await db.insert(aiTriages).values(data.aiTriages).onConflictDoNothing();
  }
  if (data.crmLeads.length > 0) {
    await db.insert(crmLeads).values(data.crmLeads).onConflictDoNothing();
  }
  if (data.creditLedger.length > 0) {
    await db.insert(creditLedger).values(data.creditLedger).onConflictDoNothing();
  }
  if (data.crmAuditLogs.length > 0) {
    await db.insert(crmAuditLogs).values(data.crmAuditLogs).onConflictDoNothing();
  }
}

export async function seedPostgresIfEmpty(
  db: AppDatabase,
  clock: Clock = new SystemClock(),
): Promise<{ seeded: boolean }> {
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: tenants.id }).from(tenants).limit(1);
    if (existing.length > 0) {
      return { seeded: false };
    }
    await insertSeedDataset(tx, clock.now());
    return { seeded: true };
  });
}

export async function resetPostgresDemoData(
  db: AppDatabase,
  clock: Clock = new SystemClock(),
): Promise<{ seeded: boolean }> {
  return db.transaction(async (tx) => {
    await tx.delete(tenants);
    await insertSeedDataset(tx, clock.now());
    return { seeded: true };
  });
}

export async function seedFromEnv(): Promise<{ seeded: boolean }> {
  const pool = createPostgresPool();
  const db = createPostgresDb(pool);
  try {
    const result = await seedPostgresIfEmpty(db, new SystemClock());
    logger.info('PostgreSQL seed check completed', result);
    return result;
  } finally {
    await pool.end();
  }
}

function isDirectCliRun(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

if (isDirectCliRun()) {
  seedFromEnv().catch((error: unknown) => {
    logger.error('PostgreSQL seed failed', { error });
    process.exitCode = 1;
  });
}
