import type { WorkerFactory } from './provider.js';
import type { CedarSchemaCompletenessResult, CedarSchemaLinkResult, SchemaInput } from './types.js';
import { CedarWorkerService } from './workers/cedar-service.js';

export interface CedarStandaloneOptions {
  /** Creates the dedicated worker used for this one-shot API call. */
  workerFactory: WorkerFactory;
  /** Maximum time to wait for the worker init handshake before failing open. */
  initTimeoutMs?: number;
}

const notReadyMessage = (error: Error | null) => error?.message ?? 'Cedar WASM not initialized';

async function withCedarService<T>(
  options: CedarStandaloneOptions,
  run: (service: CedarWorkerService) => Promise<T>,
  failOpen: (errors: string[]) => T,
): Promise<T> {
  const service = new CedarWorkerService({
    workerFactory: options.workerFactory,
    initTimeoutMs: options.initTimeoutMs,
  });
  try {
    if (!(await service.connect())) {
      return failOpen([notReadyMessage(service.getSnapshot().error)]);
    }
    const result = await run(service);
    const latest = service.getSnapshot();
    if (!latest.isReady) return failOpen([notReadyMessage(latest.error)]);
    return result;
  } finally {
    service.dispose();
  }
}

/**
 * Standalone schema-linking API for non-React consumers. Creates a dedicated
 * Cedar worker for the call, links the supplied schemas, and disposes it.
 */
export function linkSchemas(
  schemas: SchemaInput[],
  options: CedarStandaloneOptions,
): Promise<CedarSchemaLinkResult> {
  return withCedarService(
    options,
    (service) => service.linkSchemas(schemas),
    (errors) => ({ success: false, errors }),
  );
}

/**
 * Standalone schema-completeness API for non-React consumers. Creates a
 * dedicated Cedar worker for the call, checks the supplied schema, and disposes it.
 */
export function schemaCompleteness(
  schema: SchemaInput,
  options: CedarStandaloneOptions,
): Promise<CedarSchemaCompletenessResult> {
  return withCedarService(
    options,
    (service) => service.schemaCompleteness(schema),
    (errors) => ({ success: false, errors }),
  );
}
