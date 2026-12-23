import { useCallback, useEffect, useRef } from 'react';

import type { CedarEditorDiagnostic } from '../types.js';

const DEFAULT_VALIDATE_DEBOUNCE_MS = 300;

/**
 * Debounces validation calls (300ms by default). Superseded or in-flight
 * validations resolve with [] when a newer request arrives or the component
 * unmounts, so stale diagnostics never overwrite newer markers.
 */
export function useDebouncedValidation<Args extends unknown[]>(
  validateImmediate: (...args: Args) => Promise<CedarEditorDiagnostic[]>,
  delayMs = DEFAULT_VALIDATE_DEBOUNCE_MS,
): (...args: Args) => Promise<CedarEditorDiagnostic[]> {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevResolveRef = useRef<((value: CedarEditorDiagnostic[]) => void) | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (prevResolveRef.current) {
        const resolvePrev = prevResolveRef.current;
        prevResolveRef.current = null;
        resolvePrev([]);
      }
    };
  }, []);

  return useCallback(
    (...args: Args): Promise<CedarEditorDiagnostic[]> => {
      return new Promise((resolve) => {
        if (prevResolveRef.current) {
          prevResolveRef.current([]);
        }
        prevResolveRef.current = resolve;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          prevResolveRef.current = null;
          timerRef.current = null;
          validateImmediate(...args).then(resolve);
        }, delayMs);
      });
    },
    [validateImmediate, delayMs],
  );
}
