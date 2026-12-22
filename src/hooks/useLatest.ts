import { useEffect, useRef } from 'react';

/**
 * Keeps a ref in sync with the latest render value without writing refs during
 * render (which React's hooks lint rules / concurrent rendering disallow).
 * Effects flush before events and timers observe the latest committed value.
 */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}
