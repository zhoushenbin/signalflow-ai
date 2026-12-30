import crypto from 'node:crypto';
import os from 'node:os';

export interface WorkerConfig {
  workerId: string;
  pollIntervalMs: number;
  leaseDurationMs: number;
  heartbeatIntervalMs: number;
  jobMaxRuntimeMs: number;
  shutdownGraceMs: number;
  reservationSweepIntervalMs: number;
  reclaimBatchSize: number;
}

export const DEFAULT_WORKER_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_WORKER_LEASE_DURATION_MS = 30_000;
export const DEFAULT_WORKER_HEARTBEAT_INTERVAL_MS = 10_000;
export const DEFAULT_JOB_MAX_RUNTIME_MS = 30_000;
export const DEFAULT_WORKER_SHUTDOWN_GRACE_MS = 10_000;
export const DEFAULT_RESERVATION_SWEEP_INTERVAL_MS = 30_000;
export const DEFAULT_RECLAIM_BATCH_SIZE = 20;

function parsePositiveIntEnv(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  min = 1,
  max = 3_600_000,
): number {
  const raw = env[key]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `Environment variable ${key} must be an integer between ${min} and ${max}.`,
    );
  }
  return parsed;
}

export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
): WorkerConfig {
  const rawWorkerId = env.WORKER_ID?.trim();
  const suffix = crypto.randomBytes(4).toString('hex');
  const workerId =
    rawWorkerId && rawWorkerId.length > 0
      ? rawWorkerId.slice(0, 64)
      : `worker-${os.hostname().slice(0, 24)}-${process.pid}-${suffix}`;

  return {
    workerId,
    pollIntervalMs: parsePositiveIntEnv(
      env,
      'WORKER_POLL_INTERVAL_MS',
      DEFAULT_WORKER_POLL_INTERVAL_MS,
      10,
      300_000,
    ),
    leaseDurationMs: parsePositiveIntEnv(
      env,
      'WORKER_LEASE_DURATION_MS',
      DEFAULT_WORKER_LEASE_DURATION_MS,
      100,
      600_000,
    ),
    heartbeatIntervalMs: parsePositiveIntEnv(
      env,
      'WORKER_HEARTBEAT_INTERVAL_MS',
      DEFAULT_WORKER_HEARTBEAT_INTERVAL_MS,
      20,
      300_000,
    ),
    jobMaxRuntimeMs: parsePositiveIntEnv(
      env,
      'JOB_MAX_RUNTIME_MS',
      DEFAULT_JOB_MAX_RUNTIME_MS,
      50,
      3_600_000,
    ),
    shutdownGraceMs: parsePositiveIntEnv(
      env,
      'WORKER_SHUTDOWN_GRACE_MS',
      DEFAULT_WORKER_SHUTDOWN_GRACE_MS,
      50,
      300_000,
    ),
    reservationSweepIntervalMs: parsePositiveIntEnv(
      env,
      'WORKER_RESERVATION_SWEEP_INTERVAL_MS',
      DEFAULT_RESERVATION_SWEEP_INTERVAL_MS,
      50,
      3_600_000,
    ),
    reclaimBatchSize: parsePositiveIntEnv(
      env,
      'WORKER_RECLAIM_BATCH_SIZE',
      DEFAULT_RECLAIM_BATCH_SIZE,
      1,
      100,
    ),
  };
}
