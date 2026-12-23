import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { useCedarRuntime } from '../provider.js';

export interface CedarHookValidationResult {
  success: boolean;
  errors: string[];
}

export interface CedarHookFormatResult {
  success: boolean;
  formatted: string;
}

const notReadyMessage = (error: Error | null) => error?.message ?? 'Cedar WASM not initialized';

/**
 * Worker-backed Cedar API for programmatic validation, formatting, and parsing.
 *
 * The hook shares the provider's single Cedar worker/WASM instance with the
 * editor components; it does not load a second WASM module on the main thread.
 * All three operations are asynchronous and resolve after the worker replies
 * (or fail open with an error result when the worker cannot initialize).
 */
export function useCedar() {
  const { service } = useCedarRuntime();

  const subscribe = useCallback(
    (onStoreChange: () => void) => service.subscribe(onStoreChange),
    [service],
  );
  const getSnapshot = useCallback(() => service.getSnapshot(), [service]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    void service.connect();
  }, [service]);

  const validate = useCallback(
    async (policy: string, schema?: string): Promise<CedarHookValidationResult> => {
      if (!(await service.connect())) {
        return { success: false, errors: [notReadyMessage(service.getSnapshot().error)] };
      }
      const diagnostics = await service.validatePolicy(policy, schema);
      const latest = service.getSnapshot();
      if (!latest.isReady) {
        return { success: false, errors: [notReadyMessage(latest.error)] };
      }
      return {
        success: diagnostics.length === 0,
        errors: diagnostics.map((diagnostic) => diagnostic.message),
      };
    },
    [service],
  );

  const format = useCallback(
    async (policy: string): Promise<CedarHookFormatResult> => {
      if (!(await service.connect())) {
        return { success: false, formatted: policy };
      }
      const formatted = await service.formatPolicy(policy);
      if (formatted === null) return { success: false, formatted: policy };
      const latest = service.getSnapshot();
      if (!latest.isReady) {
        return { success: false, formatted: policy };
      }
      return { success: true, formatted };
    },
    [service],
  );

  const parse = useCallback(
    async (policy: string): Promise<CedarHookValidationResult> => {
      if (!(await service.connect())) {
        return { success: false, errors: [notReadyMessage(service.getSnapshot().error)] };
      }
      const diagnostics = await service.validatePolicy(policy);
      const latest = service.getSnapshot();
      if (!latest.isReady) {
        return { success: false, errors: [notReadyMessage(latest.error)] };
      }
      return {
        success: diagnostics.length === 0,
        errors: diagnostics.map((diagnostic) => diagnostic.message),
      };
    },
    [service],
  );

  const retry = useCallback(() => service.retry(), [service]);

  return {
    validate,
    format,
    parse,
    cedarVersion: snapshot.cedarVersion,
    isReady: snapshot.isReady,
    error: snapshot.error,
    retry,
  };
}
