import { createLogger } from '../core/shared/logger';
import {
  getMemorySessionStore,
  getPostgresStorageAdapter,
  getStorageDriver,
  resetPostgresStorageSingleton,
} from '../core/storage/factory';
import { loadWorkerConfig } from './config';
import { WorkerRunner } from './runner';

async function main(): Promise<void> {
  const logger = createLogger({ component: 'worker-main' });
  const config = loadWorkerConfig(process.env);
  const driver = getStorageDriver(process.env);

  const storage =
    driver === 'postgres'
      ? getPostgresStorageAdapter()
      : getMemorySessionStore().getOrCreateSession('standalone-worker').adapter;

  const runner = new WorkerRunner({
    storage,
    config,
    logger: logger.child('runner'),
  });

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = (signal: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    shutdownPromise = (async () => {
      logger.info(`Received ${signal}; shutting down worker gracefully.`, {
        workerId: config.workerId,
        driver,
      });
      const stopResult = await runner.stop();
      logger.info('Worker runner stopped.', {
        workerId: config.workerId,
        ...stopResult,
      });
      if (driver === 'postgres') {
        await resetPostgresStorageSingleton();
      }
      process.exitCode = 0;
    })();
    return shutdownPromise;
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  logger.info('Starting SignalFlow standalone worker.', {
    workerId: config.workerId,
    driver,
  });

  runner.start();
}

main().catch(async (error: unknown) => {
  const logger = createLogger({ component: 'worker-main' });
  logger.error('Worker failed to start.', { error });
  await resetPostgresStorageSingleton().catch(() => {});
  process.exitCode = 1;
});
