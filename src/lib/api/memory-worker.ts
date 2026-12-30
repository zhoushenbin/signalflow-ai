import crypto from 'node:crypto';
import {
  drainQueuedJobs,
  getMemorySessionStore,
  logger,
  type DrainQueuedJobsResult,
  type MemorySessionEntry,
} from '@/core';
import { getActiveClock, getApiRuntimeOverrides } from './session';

const DEFAULT_DEMO_JOB_DELAY_MS = 250;

interface DrainState {
  epoch: number;
  rerunRequested: boolean;
  rerunDelayMs?: number;
}

interface ScheduledWakeupState {
  epoch: number;
  fireAtWallMs: number;
}

interface PendingRequeueState {
  epoch: number;
  earliestRunAtMs: number;
}

const DRAIN_STATE_SYMBOL = Symbol.for('signalflow.memoryWorkerDrainState');
const SCHEDULED_WAKEUP_SYMBOL = Symbol.for('signalflow.memoryWorkerWakeups');
const PENDING_REQUEUE_SYMBOL = Symbol.for('signalflow.memoryWorkerPendingRequeue');

type GlobalWithDrainState = typeof globalThis & {
  [DRAIN_STATE_SYMBOL]?: Map<string, DrainState>;
  [SCHEDULED_WAKEUP_SYMBOL]?: Map<string, ScheduledWakeupState>;
  [PENDING_REQUEUE_SYMBOL]?: Map<string, PendingRequeueState>;
};

function getDrainStateMap(): Map<string, DrainState> {
  const g = globalThis as GlobalWithDrainState;
  if (!g[DRAIN_STATE_SYMBOL]) {
    g[DRAIN_STATE_SYMBOL] = new Map<string, DrainState>();
  }
  return g[DRAIN_STATE_SYMBOL];
}

function getScheduledWakeupMap(): Map<string, ScheduledWakeupState> {
  const g = globalThis as GlobalWithDrainState;
  if (!g[SCHEDULED_WAKEUP_SYMBOL]) {
    g[SCHEDULED_WAKEUP_SYMBOL] = new Map<string, ScheduledWakeupState>();
  }
  return g[SCHEDULED_WAKEUP_SYMBOL];
}

function getPendingRequeueMap(): Map<string, PendingRequeueState> {
  const g = globalThis as GlobalWithDrainState;
  if (!g[PENDING_REQUEUE_SYMBOL]) {
    g[PENDING_REQUEUE_SYMBOL] = new Map<string, PendingRequeueState>();
  }
  return g[PENDING_REQUEUE_SYMBOL];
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
 *
 * Supports burst continuation (`processedCount >= maxJobs`), automatic backoff
 * wakeup scheduling (`requeuedCount > 0`), and timer preemption when a fresh
 * enqueue arrives during a longer backoff delay.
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

  const delayMs = resolveDelayMs(options.delayMs);
  const maxJobs = Math.max(1, Math.min(50, options.maxJobs ?? 10));

  const inFlightMap = getDrainStateMap();
  const existingInFlight = inFlightMap.get(sessionId);
  if (existingInFlight && existingInFlight.epoch === capturedEpoch) {
    existingInFlight.rerunRequested = true;
    existingInFlight.rerunDelayMs =
      existingInFlight.rerunDelayMs !== undefined
        ? Math.min(existingInFlight.rerunDelayMs, delayMs)
        : delayMs;
    return true;
  }

  const wakeupMap = getScheduledWakeupMap();
  const existingWakeup = wakeupMap.get(sessionId);
  if (existingWakeup && existingWakeup.epoch !== capturedEpoch) {
    wakeupMap.delete(sessionId);
  }

  const pendingRequeueMap = getPendingRequeueMap();
  const existingRequeue = pendingRequeueMap.get(sessionId);
  if (existingRequeue && existingRequeue.epoch !== capturedEpoch) {
    pendingRequeueMap.delete(sessionId);
  }

  const desiredFireAtWallMs = Date.now() + delayMs;

  // Coalesce if an equal-or-earlier timer is already scheduled for this epoch;
  // preempt and replace if a new enqueue needs an earlier wakeup than a pending
  // backoff timer.
  if (current.drainTimer !== null) {
    const liveWakeup = wakeupMap.get(sessionId);
    if (
      liveWakeup &&
      liveWakeup.epoch === capturedEpoch &&
      desiredFireAtWallMs >= liveWakeup.fireAtWallMs
    ) {
      return true;
    }
  }

  const timer = setTimeout(() => {
    void (async () => {
      const recordedWakeup = wakeupMap.get(sessionId);
      if (recordedWakeup?.epoch === capturedEpoch) {
        wakeupMap.delete(sessionId);
      }

      const liveBefore = store.getSession(sessionId);
      if (
        !liveBefore ||
        liveBefore.epoch !== capturedEpoch ||
        capturedSignal.aborted
      ) {
        const staleRequeue = pendingRequeueMap.get(sessionId);
        if (staleRequeue?.epoch === capturedEpoch) {
          pendingRequeueMap.delete(sessionId);
        }
        return;
      }

      liveBefore.drainTimer = null;

      const drainState: DrainState = {
        epoch: capturedEpoch,
        rerunRequested: false,
      };
      inFlightMap.set(sessionId, drainState);

      let drainResult: DrainQueuedJobsResult | null = null;

      try {
        const activeClock = getActiveClock();
        const dueRequeue = pendingRequeueMap.get(sessionId);
        if (
          dueRequeue &&
          dueRequeue.epoch === capturedEpoch &&
          dueRequeue.earliestRunAtMs <= activeClock.now().getTime()
        ) {
          pendingRequeueMap.delete(sessionId);
        }

        const overrides = getApiRuntimeOverrides();
        const workerId = `mem-worker-${crypto.randomUUID()}`;
        drainResult = await drainQueuedJobs(capturedAdapter, {
          workerId,
          maxJobs,
          signal: capturedSignal,
          clock: activeClock,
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
        const rerunDelayMs =
          activeState !== undefined && activeState.epoch === capturedEpoch
            ? activeState.rerunDelayMs
            : undefined;
        if (activeState?.epoch === capturedEpoch) {
          inFlightMap.delete(sessionId);
        }

        // STRICT EPOCH GUARD: never touch or reschedule if session was reset/evicted.
        const liveAfter = store.getSession(sessionId);
        if (
          !liveAfter ||
          liveAfter.epoch !== capturedEpoch ||
          capturedSignal.aborted
        ) {
          const staleRequeue = pendingRequeueMap.get(sessionId);
          if (staleRequeue?.epoch === capturedEpoch) {
            pendingRequeueMap.delete(sessionId);
          }
        } else {
          // Record earliest backoff wakeup if any jobs were requeued during this pass.
          if (drainResult && drainResult.requeuedCount > 0) {
            let earliestRunAtMs = Number.POSITIVE_INFINITY;
            for (const item of drainResult.results) {
              if (item.outcome === 'requeued' && item.job?.runAt) {
                const runAtMs = item.job.runAt.getTime();
                if (runAtMs < earliestRunAtMs) {
                  earliestRunAtMs = runAtMs;
                }
              }
            }
            if (Number.isFinite(earliestRunAtMs)) {
              const prev = pendingRequeueMap.get(sessionId);
              const nextEarliest =
                prev && prev.epoch === capturedEpoch
                  ? Math.min(prev.earliestRunAtMs, earliestRunAtMs)
                  : earliestRunAtMs;
              pendingRequeueMap.set(sessionId, {
                epoch: capturedEpoch,
                earliestRunAtMs: nextEarliest,
              });
            }
          }

          if (shouldRerun) {
            scheduleMemorySessionDrain(liveAfter, {
              ...options,
              delayMs: rerunDelayMs ?? options.delayMs,
            });
          } else if (drainResult && drainResult.processedCount >= maxJobs) {
            scheduleMemorySessionDrain(liveAfter, {
              ...options,
              delayMs: 0,
            });
          } else {
            const pendingRequeue = pendingRequeueMap.get(sessionId);
            if (pendingRequeue && pendingRequeue.epoch === capturedEpoch) {
              const nowAfterMs = getActiveClock().now().getTime();
              if (pendingRequeue.earliestRunAtMs <= nowAfterMs) {
                pendingRequeueMap.delete(sessionId);
              }
              const backoffDelayMs = Math.max(
                0,
                pendingRequeue.earliestRunAtMs - nowAfterMs,
              );
              scheduleMemorySessionDrain(liveAfter, {
                ...options,
                delayMs: backoffDelayMs,
              });
            }
          }
        }
      }
    })();
  }, delayMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  const installed = store.setDrainTimer(sessionId, capturedEpoch, timer);
  if (installed) {
    wakeupMap.set(sessionId, {
      epoch: capturedEpoch,
      fireAtWallMs: desiredFireAtWallMs,
    });
  }
  return installed;
}
