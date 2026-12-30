import { ServiceUnavailableError, getStorageDriver, logger } from '@/core';
import { errorResponse, jsonResponse } from '@/lib/api/http';
import { getActivePostgresAdapter } from '@/lib/api/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const driver = getStorageDriver();
  const parsedPort = Number(process.env.PORT);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3101;
  const uptimeSec = Math.floor(process.uptime());
  const timestamp = new Date().toISOString();

  if (driver === 'postgres') {
    try {
      const adapter = getActivePostgresAdapter();
      const healthy = await adapter.checkHealth();
      if (!healthy) {
        return errorResponse(
          new ServiceUnavailableError('Database connectivity check failed'),
        );
      }
      return jsonResponse({
        status: 'ok',
        driver,
        port,
        dbConnected: true,
        uptimeSec,
        timestamp,
      });
    } catch {
      // Strictly never echo raw DB driver errors or DATABASE_URL credentials.
      logger.error('PostgreSQL health check failed');
      return errorResponse(
        new ServiceUnavailableError('Database connectivity check failed'),
      );
    }
  }

  // Strictly never allocate MemoryWorld on /api/health.
  return jsonResponse({
    status: 'ok',
    driver,
    port,
    dbConnected: true,
    uptimeSec,
    timestamp,
  });
}
