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

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [mutating, setMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionVersion, setSessionVersion] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshSession = useCallback(
    async (opts: { bumpVersion?: boolean } = {}) => {
      try {
        const data = await apiFetch<SessionResponseDto>('/api/session');
        if (!mountedRef.current) return;
        setSession(data);
        setError(null);
        if (opts.bumpVersion) {
          setSessionVersion((v) => v + 1);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to load workspace session.',
        );
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const switchTenant = useCallback(async (tenantId: string) => {
    setMutating(true);
    setError(null);
    try {
      const data = await apiFetch<SessionResponseDto>('/api/session', {
        method: 'PATCH',
        body: JSON.stringify({ activeTenantId: tenantId }),
      });
      if (!mountedRef.current) return;
      setSession(data);
      setSessionVersion((v) => v + 1);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err instanceof ApiError ? err.message : 'Failed to switch workspace.';
      setError(msg);
      throw err;
    } finally {
      if (mountedRef.current) {
        setMutating(false);
      }
    }
  }, []);

  const switchRole = useCallback(async (role: Role) => {
    setMutating(true);
    setError(null);
    try {
      const data = await apiFetch<SessionResponseDto>('/api/session', {
        method: 'PATCH',
        body: JSON.stringify({ activeRole: role }),
      });
      if (!mountedRef.current) return;
      setSession(data);
      setSessionVersion((v) => v + 1);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err instanceof ApiError ? err.message : 'Failed to switch role.';
      setError(msg);
      throw err;
    } finally {
      if (mountedRef.current) {
        setMutating(false);
      }
    }
  }, []);

  const resetDemo = useCallback(async () => {
    setMutating(true);
    setError(null);
    try {
      const data = await apiFetch<SessionResponseDto>('/api/session/reset', {
        method: 'POST',
      });
      if (!mountedRef.current) return;
      setSession(data);
      setSessionVersion((v) => v + 1);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg =
        err instanceof ApiError ? err.message : 'Failed to reset demo session.';
      setError(msg);
      throw err;
    } finally {
      if (mountedRef.current) {
        setMutating(false);
      }
    }
  }, []);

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
