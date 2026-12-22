import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { CedarEditorDiagnostic } from '../types';
import type { WorkerFactory } from '../config';

export interface WorkerClientOptions {
  /**
   * Maximum time (ms) to wait for the worker's init-response before failing
   * open. Intended for tests; defaults to 10 seconds.
   */
  initTimeoutMs?: number;
}

export interface WorkerMessage {
  type: string;
  id?: number;
  ready?: boolean;
}

export interface WorkerRequestSpec<Response extends WorkerMessage, Result> {
  /** Response message type that settles this request. */
  responseType: Response['type'];
  /** Builds the request payload for the client-assigned request id. */
  createMessage: (id: number) => unknown;
  /** Extracts the resolved value from the matching response. */
  select: (response: Response) => Result;
  /** Value used to fail open when the request cannot complete. */
  fallback: Result;
}

export interface WorkerClient {
  /**
   * Posts a request once the current worker reports ready. Resolves with the
   * selected response value, or with the per-request fallback if the request
   * cannot complete (worker not attached, init failed/timed out, worker error,
   * or hook cleanup).
   */
  request<Response extends WorkerMessage, Result>(spec: WorkerRequestSpec<Response, Result>): Promise<Result>;
}

const DEFAULT_INIT_TIMEOUT_MS = 10_000;
const DEFAULT_VALIDATE_DEBOUNCE_MS = 300;

type InitState = 'pending' | 'ready' | 'failed';
type ReadyWaiter = (ready: boolean) => void;

interface PendingRequest {
  responseType: string;
  onResponse: (message: WorkerMessage) => void;
  onFailOpen: () => void;
}

/**
 * Owns the lifecycle shared by the Cedar worker hooks: worker creation, the
 * init-response handshake (including a fail-open timeout), request ids, the
 * pending request map with per-request fallbacks, stale-worker guards, and
 * error/cleanup handling.
 *
 * Worker lifecycle is tied to mount/unmount rather than to workerFactory
 * identity: components pass inline factories, and React StrictMode/Activity
 * may run setup -> cleanup -> setup for the same mounted hook.
 */
export function useWorkerClient(workerFactory: WorkerFactory, options: WorkerClientOptions = {}): WorkerClient {
  const workerRef = useRef<Worker | null>(null);
  const readyRef = useRef(false);
  const initStateRef = useRef<InitState>('pending');
  const readyWaitersRef = useRef<Set<ReadyWaiter>>(new Set());
  const pendingRef = useRef<Map<number, PendingRequest>>(new Map());
  const idRef = useRef(0);
  const initTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initTimeoutMs = options.initTimeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;

  const waitForReady = useCallback((): Promise<boolean> => {
    if (!workerRef.current) return Promise.resolve(false);
    if (initStateRef.current === 'ready') return Promise.resolve(readyRef.current);
    if (initStateRef.current === 'failed') return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      readyWaitersRef.current.add(resolve);
    });
  }, []);

  useEffect(() => {
    const flushReadyWaiters = (ready: boolean) => {
      const waiters = Array.from(readyWaitersRef.current);
      readyWaitersRef.current.clear();
      for (const resolve of waiters) resolve(ready);
    };

    const flushPendingFailOpen = () => {
      const pending = Array.from(pendingRef.current.values());
      pendingRef.current.clear();
      for (const entry of pending) entry.onFailOpen();
    };

    const clearInitTimer = () => {
      if (initTimerRef.current !== null) {
        clearTimeout(initTimerRef.current);
        initTimerRef.current = null;
      }
    };

    const detachHandlers = (worker: Worker) => {
      worker.onmessage = null;
      worker.onerror = null;
    };

    const worker = workerFactory();
    workerRef.current = worker;
    readyRef.current = false;
    initStateRef.current = 'pending';

    const isCurrentWorker = () => workerRef.current === worker;

    const failOpen = () => {
      readyRef.current = false;
      initStateRef.current = 'failed';
      flushReadyWaiters(false);
      flushPendingFailOpen();
    };

    worker.onmessage = (e: MessageEvent) => {
      if (!isCurrentWorker()) return;
      const msg = e.data as WorkerMessage;
      if (msg.type === 'init-response') {
        clearInitTimer();
        const ready = msg.ready === true;
        initStateRef.current = ready ? 'ready' : 'failed';
        readyRef.current = ready;
        flushReadyWaiters(ready);
        // A later ready=false also fails open any request already in flight.
        if (!ready) flushPendingFailOpen();
        return;
      }
      if (typeof msg.id !== 'number') return;
      const entry = pendingRef.current.get(msg.id);
      if (!entry || entry.responseType !== msg.type) return;
      pendingRef.current.delete(msg.id);
      entry.onResponse(msg);
    };

    worker.onerror = (event) => {
      if (!isCurrentWorker()) return;
      clearInitTimer();
      console.error('[cedar-monaco-editor] Worker error:', event);
      failOpen();
    };

    initTimerRef.current = setTimeout(() => {
      if (!isCurrentWorker()) return;
      initTimerRef.current = null;
      console.warn(
        `[cedar-monaco-editor] Worker did not respond to init within ${initTimeoutMs}ms; failing open.`,
      );
      failOpen();
      detachHandlers(worker);
      workerRef.current = null;
      worker.terminate();
    }, initTimeoutMs);

    worker.postMessage({ type: 'init' });

    return () => {
      // Detach and terminate the worker this effect created. Any late message
      // or error from it is ignored both by the detached handlers and by the
      // isCurrentWorker guard inside them.
      detachHandlers(worker);
      if (isCurrentWorker()) {
        clearInitTimer();
        workerRef.current = null;
        readyRef.current = false;
        initStateRef.current = 'pending';
        flushReadyWaiters(false);
        flushPendingFailOpen();
      }
      worker.terminate();
    };
  }, []);

  const request = useCallback(
    <Response extends WorkerMessage, Result>(spec: WorkerRequestSpec<Response, Result>): Promise<Result> => {
      const post = (worker: Worker): Promise<Result> => {
        if (workerRef.current !== worker) return Promise.resolve(spec.fallback);
        const id = ++idRef.current;
        return new Promise<Result>((resolve) => {
          pendingRef.current.set(id, {
            responseType: spec.responseType,
            onResponse: (message) => {
              try {
                resolve(spec.select(message as Response));
              } catch (error) {
                console.error('[cedar-monaco-editor] Failed to read worker response:', error);
                resolve(spec.fallback);
              }
            },
            onFailOpen: () => resolve(spec.fallback),
          });
          try {
            worker.postMessage(spec.createMessage(id));
          } catch (error) {
            pendingRef.current.delete(id);
            console.error('[cedar-monaco-editor] Failed to post worker request:', error);
            resolve(spec.fallback);
          }
        });
      };

      const worker = workerRef.current;
      if (!worker || initStateRef.current === 'failed') return Promise.resolve(spec.fallback);
      if (readyRef.current) return post(worker);
      return waitForReady().then((ready) => {
        if (!ready || workerRef.current !== worker) return spec.fallback;
        return post(worker);
      });
    },
    [waitForReady],
  );

  return useMemo(() => ({ request }), [request]);
}

/**
 * Debounces validation calls (300ms by default) and preserves the existing
 * policy of resolving superseded or in-flight validations with [] when a newer
 * request arrives or the hook cleans up.
 */
export function useDebouncedWorkerValidation<Args extends unknown[]>(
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
