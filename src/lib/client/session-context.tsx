'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Role } from '@/core/shared/domain-types';
import type { PermissionAction } from '@/core/tenant/types';
import { ApiError, apiFetch, type SessionResponseDto } from './api-client';

export interface SessionContextValue {
  session: SessionResponseDto | null;
  loading: boolean;
  isReady: boolean;
  mutating: boolean;
  error: string | null;
  sessionVersion: number;
  isOwner: boolean;
  isAnalyst: boolean;
  isViewer: boolean;
  canPerform: (action: PermissionAction) => boolean;
  refreshSession: (opts?: { bumpVersion?: boolean }) => Promise<void>;
  switchTenant: (tenantId: string) => Promise<void>;
  switchRole: (role: Role) => Promise<void>;
  resetDemo: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export interface SessionRequestGuard {
  beginRefresh: () => { seq: number; signal: AbortSignal };
  beginMutation: () => { seq: number };
  abortPendingRefresh: (signal?: AbortSignal) => void;
  isCurrent: (seq: number) => boolean;
  isMounted: () => boolean;
  unmount: () => void;
  clearRefreshController: (signal: AbortSignal) => void;
}

export function createSessionRequestGuard(): SessionRequestGuard {
  let mounted = true;
  let requestSeq = 0;
  let refreshController: AbortController | null = null;

  const abortPendingRefresh = (signal?: AbortSignal) => {
    if (!refreshController) return;
    if (signal && refreshController.signal !== signal) return;
    const ctrl = refreshController;
    refreshController = null;
    ctrl.abort();
  };

  return {
    beginRefresh: () => {
      abortPendingRefresh();
      const controller = new AbortController();
      refreshController = controller;
      const seq = ++requestSeq;
      return { seq, signal: controller.signal };
    },
    beginMutation: () => {
      abortPendingRefresh();
      const seq = ++requestSeq;
      return { seq };
    },
    abortPendingRefresh,
    isCurrent: (seq: number) => mounted && seq === requestSeq,
    isMounted: () => mounted,
    unmount: () => {
      mounted = false;
      abortPendingRefresh();
    },
    clearRefreshController: (signal: AbortSignal) => {
      if (refreshController?.signal === signal) {
        refreshController = null;
      }
    },
  };
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionVersion, setSessionVersion] = useState(0);

  const guardRef = useRef<SessionRequestGuard | null>(null);
  if (!guardRef.current) {
    guardRef.current = createSessionRequestGuard();
  }
  const sessionRef = useRef<SessionResponseDto | null>(null);
  const activeMutationSeqRef = useRef<number | null>(null);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    const guard = createSessionRequestGuard();
    guardRef.current = guard;
    return () => {
      guard.unmount();
    };
  }, []);

  const refreshSession = useCallback(
    async (opts: { bumpVersion?: boolean } = {}) => {
      const guard = guardRef.current;
      if (!guard) return;
      const { seq, signal } = guard.beginRefresh();

      if (sessionRef.current === null && guard.isMounted()) {
        setLoading(true);
        setError(null);
      }

      try {
        const data = await apiFetch<SessionResponseDto>('/api/session', {
          signal,
        });
        if (signal.aborted || !guard.isCurrent(seq)) {
          return;
        }
        sessionRef.current = data;
        setSession(data);
        setError(null);
        if (opts.bumpVersion) {
          setSessionVersion((v) => v + 1);
        }
      } catch (err) {
        if (signal.aborted || isAbortError(err) || !guard.isCurrent(seq)) {
          return;
        }
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to load workspace session.',
        );
      } finally {
        guard.clearRefreshController(signal);
        if (guard.isCurrent(seq)) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const runSessionMutation = useCallback(
    async (
      url: string,
      init: RequestInit,
      fallbackErrorMessage: string,
    ) => {
      const guard = guardRef.current;
      if (!guard) return;
      const { seq } = guard.beginMutation();
      activeMutationSeqRef.current = seq;
      if (guard.isMounted()) {
        setMutating(true);
        setError(null);
      }
      try {
        const data = await apiFetch<SessionResponseDto>(url, init);
        if (!guard.isCurrent(seq)) return;
        sessionRef.current = data;
        setSession(data);
        setError(null);
        setLoading(false);
        setSessionVersion((v) => v + 1);
      } catch (err) {
        if (guard.isCurrent(seq)) {
          const msg =
            err instanceof ApiError ? err.message : fallbackErrorMessage;
          setError(msg);
          setLoading(false);
        }
        throw err;
      } finally {
        if (
          guard.isMounted() &&
          (guard.isCurrent(seq) || activeMutationSeqRef.current === seq)
        ) {
          if (activeMutationSeqRef.current === seq) {
            activeMutationSeqRef.current = null;
          }
          setMutating(false);
        }
      }
    },
    [],
  );

  const switchTenant = useCallback(
    async (tenantId: string) =>
      runSessionMutation(
        '/api/session',
        {
          method: 'PATCH',
          body: JSON.stringify({ activeTenantId: tenantId }),
        },
        'Failed to switch workspace.',
      ),
    [runSessionMutation],
  );

  const switchRole = useCallback(
    async (role: Role) =>
      runSessionMutation(
        '/api/session',
        {
          method: 'PATCH',
          body: JSON.stringify({ activeRole: role }),
        },
        'Failed to switch role.',
      ),
    [runSessionMutation],
  );

  const resetDemo = useCallback(
    async () =>
      runSessionMutation(
        '/api/session/reset',
        { method: 'POST' },
        'Failed to reset demo session.',
      ),
    [runSessionMutation],
  );

  const activeRole = session?.activeRole ?? 'Owner';
  const permissionsSet = useMemo(
    () => new Set<PermissionAction>(session?.permissions ?? []),
    [session?.permissions],
  );

  const canPerform = useCallback(
    (action: PermissionAction) => permissionsSet.has(action),
    [permissionsSet],
  );

  const isReady = session !== null;

  const value = useMemo<SessionContextValue>(
    () => ({
      session,
      loading,
      isReady,
      mutating,
      error,
      sessionVersion,
      isOwner: activeRole === 'Owner',
      isAnalyst: activeRole === 'Analyst',
      isViewer: activeRole === 'Viewer',
      canPerform,
      refreshSession,
      switchTenant,
      switchRole,
      resetDemo,
    }),
    [
      session,
      loading,
      isReady,
      mutating,
      error,
      sessionVersion,
      activeRole,
      canPerform,
      refreshSession,
      switchTenant,
      switchRole,
      resetDemo,
    ],
  );

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside SessionProvider.');
  }
  return ctx;
}
