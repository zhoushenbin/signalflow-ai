import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Drizzle PgDatabase is invariant in TQueryResult across node-postgres and PGlite test drivers
export type AppDatabase = PgDatabase<any, typeof schema>;

export type NodeAppDatabase = NodePgDatabase<typeof schema>;

interface PostgresSingletonState {
  pool: Pool;
  db: NodeAppDatabase;
  connectionString: string;
}

const PG_SINGLETON_SYMBOL = Symbol.for('signalflow.postgresPool');

type GlobalWithPostgres = typeof globalThis & {
  [PG_SINGLETON_SYMBOL]?: PostgresSingletonState;
};

export function resolveDatabaseUrl(explicitUrl?: string): string {
  const url = explicitUrl ?? process.env.DATABASE_URL;
  if (!url || url.trim().length === 0) {
    throw new Error(
      'DATABASE_URL environment variable is required when STORAGE_DRIVER=postgres.',
    );
  }
  return url;
}

export function createPostgresPool(
  connectionString?: string,
  config: Partial<PoolConfig> = {},
): Pool {
  const resolvedUrl = resolveDatabaseUrl(connectionString);
  return new Pool({
    connectionString: resolvedUrl,
    max: config.max ?? 10,
    idleTimeoutMillis: config.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: config.connectionTimeoutMillis ?? 10_000,
    ...config,
  });
}

export function createPostgresDb(pool: Pool): NodeAppDatabase {
  return drizzle(pool, { schema });
}

export function getGlobalPostgresClient(): {
  pool: Pool;
  db: NodeAppDatabase;
  connectionString: string;
} {
  const resolvedUrl = resolveDatabaseUrl();
  const g = globalThis as GlobalWithPostgres;
  const existing = g[PG_SINGLETON_SYMBOL];
  if (existing && existing.connectionString === resolvedUrl) {
    return existing;
  }

  if (existing) {
    void existing.pool.end().catch(() => {});
  }

  const pool = createPostgresPool(resolvedUrl);
  const db = createPostgresDb(pool);
  const nextState: PostgresSingletonState = {
    pool,
    db,
    connectionString: resolvedUrl,
  };
  g[PG_SINGLETON_SYMBOL] = nextState;
  return nextState;
}

export async function closeGlobalPostgresClient(): Promise<void> {
  const g = globalThis as GlobalWithPostgres;
  const existing = g[PG_SINGLETON_SYMBOL];
  if (existing) {
    delete g[PG_SINGLETON_SYMBOL];
    await existing.pool.end();
  }
}
