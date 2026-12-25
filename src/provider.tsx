import React, { createContext, useContext, useEffect, useRef, useState } from 'react';

import { CedarClient } from './core/cedar-client.js';
import type { SchemaRegistry } from './core/schema-registry.js';
import type { MonacoApi, WorkerFactory } from './types.js';
import type { CedarWorkerService } from './workers/cedar-service.js';

export type { WorkerFactory } from './types.js';

export interface CedarProviderProps {
  /** Local Monaco instance; the package never imports Monaco itself. */
  monaco: MonacoApi;
  /**
   * Creates the single shared Cedar worker. The provider calls this lazily,
   * once per mounted provider, on the first validation/format request or when
   * `useCedar` connects. It must return a fresh `cedar.worker` instance.
   */
  workerFactory: WorkerFactory;
  /** Maximum time to wait for the worker init handshake before failing open. */
  initTimeoutMs?: number;
  /** Maximum time to wait for a single worker request after initialization. */
  requestTimeoutMs?: number;
  children?: React.ReactNode;
}

interface CedarRuntime {
  monaco: MonacoApi;
  service: CedarWorkerService;
  /** Shared framework-neutral client (service + schema registry). */
  client: CedarClient;
  /** Schema registry/cache shared by editors and hooks in this provider. */
  schemas: SchemaRegistry;
}

const CedarContext = createContext<CedarRuntime | null>(null);

/**
 * Provides the Monaco instance and one shared Cedar worker/WASM service to all
 * Cedar editors and `useCedar` hooks below it. Cedar languages and the
 * formatting provider are registered by the editor adapter's effect before it
 * creates a Monaco model, so the provider itself has no render-time side
 * effects and is safe to server-render.
 *
 * Create this at the application root (or one per React root). Props are read
 * when the provider first mounts; changing `monaco`/`workerFactory` later does
 * not reconfigure the existing runtime.
 */
export const CedarProvider: React.FC<CedarProviderProps> = ({
  monaco,
  workerFactory,
  initTimeoutMs,
  requestTimeoutMs,
  children,
}) => {
  const [runtime] = useState<CedarRuntime>(() => {
    const client = new CedarClient({ workerFactory, initTimeoutMs, requestTimeoutMs });
    return {
      monaco,
      service: client.service,
      client,
      schemas: client.schemas,
    };
  });

  // Defer disposal by a microtask so StrictMode's setup -> cleanup -> setup
  // sequence does not tear down a service that is about to be reused. A real
  // unmount leaves `mountedRef.current` false and disposes the shared worker.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      queueMicrotask(() => {
        if (!mountedRef.current) runtime.client.dispose();
      });
    };
  }, [runtime]);

  return <CedarContext.Provider value={runtime}>{children}</CedarContext.Provider>;
};

/** Returns the provider runtime, or throws a clear error when misconfigured. */
export function useCedarRuntime(): CedarRuntime {
  const runtime = useContext(CedarContext);
  if (!runtime) {
    throw new Error(
      'CedarProvider is required: wrap your app in <CedarProvider monaco={...} workerFactory={...}> before rendering Cedar editors or calling useCedar().',
    );
  }
  return runtime;
}

/**
 * Returns the runtime when a provider is present. Components use this so they
 * can still render a placeholder during SSR (and show an error on the client)
 * without requiring Monaco to be importable on the server.
 */
export function useOptionalCedarRuntime(): CedarRuntime | null {
  return useContext(CedarContext);
}
