import crypto from 'node:crypto';
import {
  drainQueuedJobs,
  getMemorySessionStore,
  logger,
  type MemorySessionEntry,
} from '@/core';
import { getActiveClock, getApiRuntimeOverrides } from './session';

const DEFAULT_DEMO_JOB_DELAY_MS = 250;

interface DrainState {
  epoch: number;
  rerunRequested: boolean;
}

const DRAIN_STATE_SYMBOL = Symbol.for('signalflow.memoryWorkerDrainState');

type GlobalWithDrainState = typeof globalThis & {
  [DRAIN_STATE_SYMBOL]?: Map<string, DrainState>;
};

function getDrainStateMap(): Map<string, DrainState> {
  const g = globalThis as GlobalWithDrainState;
  if (!g[DRAIN_STATE_SYMBOL]) {
    g[DRAIN_STATE_SYMBOL] = new Map<string, DrainState>();
  }
  return g[DRAIN_STATE_SYMBOL];
}

function resolveDelayMs(explicitDelayMs?: number): number {
  if (
    explicitDelayMs !== undefined &&
    Number.isFinite(explicitDelayMs) &&
    explicitDelayMs >= 0
  ) {
    return Math.floor(explicitDelayMs);
  }
  const envRaw = process.env.DEMO_JOB_DELAY_MS;
  if (envRaw !== undefined && envRaw.trim().length > 0) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return DEFAULT_DEMO_JOB_DELAY_MS;
}

export function isAutoDrainEnabled(): boolean {
  return process.env.DEMO_WORKER_AUTO_PROCESS?.trim().toLowerCase() !== 'false';
}

export interface ScheduleMemoryDrainOptions {
  delayMs?: number;
  maxJobs?: number;
}

/**
 * Schedules a coalesced `.unref()` background drain for a single memory
 * `SessionEntry` (at most 1 pending timer per entry).
 *
 * Captures `entry.epoch`, `entry.adapter`, and `entry.abortController.signal`
 * up front and re-verifies `current.epoch === capturedEpoch` across every
 * `await` boundary so `Reset Demo` or LRU eviction can never mutate the fresh
 * swapped `MemoryWorld` or reschedule timers on the new epoch.
 */
export function scheduleMemorySessionDrain(
  entry: MemorySessionEntry,
  options: ScheduleMemoryDrainOptions = {},
): boolean {
  if (!isAutoDrainEnabled()) {
    return false;
  }

  const store = getMemorySessionStore();
  const sessionId = entry.sessionId;
  const capturedEpoch = entry.epoch;
  const capturedAdapter = entry.adapter;
  const capturedSignal = entry.abortController.signal;

  if (capturedSignal.aborted) {
    return false;
  }

  const current = store.getSession(sessionId);
  if (!current || current.epoch !== capturedEpoch) {
    return false;
  }

  const inFlightMap = getDrainStateMap();
  const existingInFlight = inFlightMap.get(sessionId);
  if (existingInFlight && existingInFlight.epoch === capturedEpoch) {
    existingInFlight.rerunRequested = true;
    return true;
  }

  // Coalesce: at most 1 pending timer per SessionEntry.
  if (current.drainTimer !== null) {
    return true;
  }

  const delayMs = resolveDelayMs(options.delayMs);
  const maxJobs = options.maxJobs ?? 10;

  const timer = setTimeout(() => {
    void (async () => {
      const liveBefore = store.getSession(sessionId);
      if (
        !liveBefore ||
        liveBefore.epoch !== capturedEpoch ||
        capturedSignal.aborted
      ) {
        return;
      }

      liveBefore.drainTimer = null;

      const drainState: DrainState = {
        epoch: capturedEpoch,
        rerunRequested: false,
      };
      inFlightMap.set(sessionId, drainState);

      try {
        const overrides = getApiRuntimeOverrides();
        const workerId = `mem-worker-${crypto.randomUUID()}`;
        await drainQueuedJobs(capturedAdapter, {
          workerId,
          maxJobs,
          signal: capturedSignal,
          clock: getActiveClock(),
          registry: overrides?.connectorRegistry,
          reclaimBeforeDrain: true,
        });
      } catch (error) {
        if (!capturedSignal.aborted) {
          logger.warn('Memory session background drain encountered an error', {
            sessionId,
            epoch: capturedEpoch,
            error,
          });
        }
      } finally {
        const activeState = inFlightMap.get(sessionId);
        const shouldRerun =
          activeState !== undefined &&
          activeState.epoch === capturedEpoch &&
          activeState.rerunRequested;
        if (activeState?.epoch === capturedEpoch) {
          inFlightMap.delete(sessionId);
        }

        // STRICT EPOCH GUARD: never touch or reschedule if session was reset/evicted.
        const liveAfter = store.getSession(sessionId);
        if (
          shouldRerun &&
          liveAfter &&
          liveAfter.epoch === capturedEpoch &&
          !capturedSignal.aborted
        ) {
          scheduleMemorySessionDrain(liveAfter, options);
        }
      }
    })();
  }, delayMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return store.setDrainTimer(sessionId, capturedEpoch, timer);
}
