'use client';

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export interface ByokConfigState {
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  model: string;
}

const DEFAULT_BYOK_STATE: ByokConfigState = {
  enabled: false,
  apiKey: '',
  baseUrl: '',
  model: 'gpt-4o-mini',
};

export interface ByokContextValue {
  config: ByokConfigState;
  isConfigured: boolean;
  saveConfig: (next: Omit<ByokConfigState, 'enabled'> & { enabled?: boolean }) => void;
  clearConfig: () => void;
  buildRequestHeaders: () => Record<string, string>;
}

const ByokContext = createContext<ByokContextValue | null>(null);

/**
 * Memory-only BYOK provider. Credentials live strictly in React component state
 * for the active browser tab lifecycle and vanish automatically on reload.
 */
export function ByokProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<ByokConfigState>(DEFAULT_BYOK_STATE);

  const saveConfig = useCallback(
    (next: Omit<ByokConfigState, 'enabled'> & { enabled?: boolean }) => {
      const apiKey = next.apiKey.trim();
      const baseUrl = next.baseUrl.trim();
      const model = next.model.trim() || 'gpt-4o-mini';
      setConfig({
        enabled: next.enabled ?? apiKey.length > 0,
        apiKey,
        baseUrl,
        model,
      });
    },
    [],
  );

  const clearConfig = useCallback(() => {
    setConfig(DEFAULT_BYOK_STATE);
  }, []);

  const isConfigured = config.enabled && config.apiKey.trim().length > 0;

  const buildRequestHeaders = useCallback((): Record<string, string> => {
    if (!config.enabled || config.apiKey.trim().length === 0) {
      return {};
    }
    const headers: Record<string, string> = {
      'x-byok-api-key': config.apiKey.trim(),
    };
    if (config.baseUrl.trim().length > 0) {
      headers['x-byok-base-url'] = config.baseUrl.trim();
    }
    if (config.model.trim().length > 0) {
      headers['x-byok-model'] = config.model.trim();
    }
    return headers;
  }, [config]);

  const value = useMemo<ByokContextValue>(
    () => ({
      config,
      isConfigured,
      saveConfig,
      clearConfig,
      buildRequestHeaders,
    }),
    [config, isConfigured, saveConfig, clearConfig, buildRequestHeaders],
  );

  return <ByokContext.Provider value={value}>{children}</ByokContext.Provider>;
}

export function useByok(): ByokContextValue {
  const ctx = useContext(ByokContext);
  if (!ctx) {
    throw new Error('useByok must be used inside ByokProvider.');
  }
  return ctx;
}
