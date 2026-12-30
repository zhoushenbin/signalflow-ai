import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { logger } from '../../shared/logger';
import { createPostgresDb, createPostgresPool, type NodeAppDatabase } from './client';

export function resolveMigrationsFolder(customFolder?: string): string {
  return customFolder ?? path.resolve(process.cwd(), 'drizzle');
}

export async function runPostgresMigrations(
  db: NodeAppDatabase,
  migrationsFolder?: string,
): Promise<void> {
  const folder = resolveMigrationsFolder(migrationsFolder);
  await migrate(db, { migrationsFolder: folder });
}

export async function migrateFromEnv(migrationsFolder?: string): Promise<void> {
  const pool = createPostgresPool();
  const db = createPostgresDb(pool);
  try {
    logger.info('Running PostgreSQL Drizzle migrations', {
      migrationsFolder: resolveMigrationsFolder(migrationsFolder),
    });
    await runPostgresMigrations(db, migrationsFolder);
    logger.info('PostgreSQL Drizzle migrations completed');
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
  migrateFromEnv().catch((error: unknown) => {
    logger.error('PostgreSQL migration failed', { error });
    process.exitCode = 1;
  });
}
