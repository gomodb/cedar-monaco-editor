import { useCallback, useEffect, useRef } from 'react';

import type { CedarEditorDiagnostic } from '../types.js';

const DEFAULT_VALIDATE_DEBOUNCE_MS = 300;

export type DebouncedValidationResult = CedarEditorDiagnostic[] | null;

/**
 * Debounces validation calls (300ms by default). Superseded or in-flight
 * validations resolve with `null` when a newer request arrives or the component
 * unmounts, so callers can ignore stale results without clearing markers or
 * firing an empty `onValidate([])`.
 */
export function useDebouncedValidation<Args extends unknown[]>(
  validateImmediate: (...args: Args) => Promise<CedarEditorDiagnostic[]>,
  delayMs = DEFAULT_VALIDATE_DEBOUNCE_MS,
): (...args: Args) => Promise<DebouncedValidationResult> {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeResolveRef = useRef<((value: DebouncedValidationResult) => void) | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (activeResolveRef.current) {
        const resolveActive = activeResolveRef.current;
        activeResolveRef.current = null;
        resolveActive(null);
      }
    };
  }, []);

  return useCallback(
    (...args: Args): Promise<DebouncedValidationResult> => {
      return new Promise((resolve) => {
        activeResolveRef.current?.(null);
        activeResolveRef.current = resolve;
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          const settle = (value: DebouncedValidationResult) => {
            if (activeResolveRef.current === resolve) activeResolveRef.current = null;
            resolve(value);
          };
          let pending: Promise<CedarEditorDiagnostic[]>;
          try {
            pending = validateImmediate(...args);
          } catch {
            settle([]);
            return;
          }
          pending.then(settle, () => settle([]));
        }, delayMs);
      });
    },
    [validateImmediate, delayMs],
  );
}
