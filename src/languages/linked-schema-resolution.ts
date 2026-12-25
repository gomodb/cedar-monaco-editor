import type { CancellationToken } from 'monaco-editor';

import type { SchemaRegistry } from '../core/schema-registry.js';
import type { SchemaInput } from '../types.js';
import type { CedarSchemaModel } from './schema-model.js';

/** Default wait before completion falls back to current-document suggestions. */
export const DEFAULT_LINKED_SCHEMA_TIMEOUT_MS = 250;

export interface LinkedSchemaResolutionOptions {
  timeoutMs?: number;
  token?: CancellationToken;
}

export interface LinkedSchemaResolution {
  model: CedarSchemaModel | null;
  /** The wait expired; the registry continues resolving/caching in the background. */
  timedOut: boolean;
  /** The Monaco completion token was cancelled before resolution finished. */
  cancelled: boolean;
}

async function resolveSchemaModelWithTimeout(
  registry: SchemaRegistry,
  current: SchemaInput,
  linkedSchemas: SchemaInput[],
  options: LinkedSchemaResolutionOptions = {},
): Promise<LinkedSchemaResolution> {
  const cached = registry.peek(current, linkedSchemas);
  if (cached) return { model: cached.model, timedOut: false, cancelled: false };

  const token = options.token;
  if (token?.isCancellationRequested) {
    return { model: null, timedOut: false, cancelled: true };
  }

  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_LINKED_SCHEMA_TIMEOUT_MS);
  const resolution = registry.resolve(current, linkedSchemas).then(
    (resolved): LinkedSchemaResolution => ({
      model: resolved.model,
      timedOut: false,
      cancelled: false,
    }),
    (): LinkedSchemaResolution => ({ model: null, timedOut: false, cancelled: false }),
  );

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<LinkedSchemaResolution>((resolve) => {
    timeoutHandle = setTimeout(
      () => resolve({ model: null, timedOut: true, cancelled: false }),
      timeoutMs,
    );
  });
  const waits: Promise<LinkedSchemaResolution>[] = [resolution, timeout];
  let cancelSubscription: { dispose(): void } | undefined;
  if (token) {
    const cancelled = new Promise<LinkedSchemaResolution>((resolve) => {
      cancelSubscription = token.onCancellationRequested(() =>
        resolve({ model: null, timedOut: false, cancelled: true }),
      );
    });
    waits.push(cancelled);
  }

  try {
    return await Promise.race(waits);
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    cancelSubscription?.dispose();
  }
}

/**
 * Resolves a linked schema model for an interactive completion request.
 * Cached resolutions return synchronously via `peek`; cold resolutions are
 * awaited only up to the timeout and are never cancelled in the registry, so a
 * later completion can reuse the cached linkage result. Monaco cancellation
 * stops waiting immediately.
 */
export async function resolveLinkedSchemaModel(
  registry: SchemaRegistry,
  current: SchemaInput,
  linkedSchemas: SchemaInput[],
  options: LinkedSchemaResolutionOptions = {},
): Promise<LinkedSchemaResolution> {
  if (linkedSchemas.length === 0) {
    return { model: null, timedOut: false, cancelled: false };
  }
  return resolveSchemaModelWithTimeout(registry, current, linkedSchemas, options);
}

/**
 * Resolves a schema model for interactive hover, including single-schema
 * conversion through the registry describer. Uses the same bounded wait and
 * Monaco cancellation behavior as linked completion.
 */
export function resolveSchemaModelForInteractive(
  registry: SchemaRegistry,
  current: SchemaInput,
  linkedSchemas: SchemaInput[],
  options: LinkedSchemaResolutionOptions = {},
): Promise<LinkedSchemaResolution> {
  return resolveSchemaModelWithTimeout(registry, current, linkedSchemas, options);
}
