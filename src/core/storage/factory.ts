import {
  getGlobalMemorySessionStore,
  type MemorySessionStore,
} from './memory/session-store';
import { PostgresStorageAdapter } from './postgres/adapter';
import {
  closeGlobalPostgresClient,
  getGlobalPostgresClient,
  type AppDatabase,
} from './postgres/client';
import type { StorageDriver } from './types';

interface PostgresAdapterSingleton {
  adapter: PostgresStorageAdapter;
  connectionString: string;
}

const PG_ADAPTER_SYMBOL = Symbol.for('signalflow.postgresAdapter');

type GlobalWithPostgresAdapter = typeof globalThis & {
  [PG_ADAPTER_SYMBOL]?: PostgresAdapterSingleton;
};

export function getStorageDriver(env: NodeJS.ProcessEnv = process.env): StorageDriver {
  const raw = env.STORAGE_DRIVER?.trim().toLowerCase();
  if (raw === 'postgres') {
    return 'postgres';
  }
  return 'memory';
}

export function createPostgresStorageAdapter(db: AppDatabase): PostgresStorageAdapter {
  return new PostgresStorageAdapter(db);
}

/**
 * Returns the process-wide PostgresStorageAdapter backed by `DATABASE_URL`.
 * For isolated or custom connection strings (e.g. integration tests), create an
 * explicit pool with `createPostgresPool` + `createPostgresDb` +
 * `createPostgresStorageAdapter` and call `pool.end()` on teardown.
 */
export function getPostgresStorageAdapter(): PostgresStorageAdapter {
  const { db, connectionString } = getGlobalPostgresClient();
  const g = globalThis as GlobalWithPostgresAdapter;
  const existing = g[PG_ADAPTER_SYMBOL];
  if (existing && existing.connectionString === connectionString) {
    return existing.adapter;
  }
  const adapter = new PostgresStorageAdapter(db);
  g[PG_ADAPTER_SYMBOL] = { adapter, connectionString };
  return adapter;
}

export function getMemorySessionStore(): MemorySessionStore {
  return getGlobalMemorySessionStore();
}

export async function resetPostgresStorageSingleton(): Promise<void> {
  const g = globalThis as GlobalWithPostgresAdapter;
  delete g[PG_ADAPTER_SYMBOL];
  await closeGlobalPostgresClient();
}
