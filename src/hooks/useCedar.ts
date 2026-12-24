import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { useCedarRuntime } from '../provider.js';
import type {
  CedarSchemaCompletenessResult,
  CedarSchemaLinkResult,
  SchemaInput,
} from '../types.js';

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
 * Worker-backed Cedar API for programmatic validation, formatting, parsing,
 * schema linking, and schema completeness.
 *
 * The hook shares the provider's single Cedar worker/WASM instance with the
 * editor components; it does not load a second WASM module on the main thread.
 * All operations are asynchronous and resolve after the worker replies (or fail
 * open with an error result when the worker cannot initialize).
 */
export function useCedar() {
  const { service, client } = useCedarRuntime();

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
    async (
      policy: string,
      schema?: SchemaInput,
      linkedSchemas?: SchemaInput[],
    ): Promise<CedarHookValidationResult> => {
      if (!(await service.connect())) {
        return { success: false, errors: [notReadyMessage(service.getSnapshot().error)] };
      }
      const diagnostics = await client.validatePolicy(policy, schema, linkedSchemas);
      const latest = service.getSnapshot();
      if (!latest.isReady) {
        return { success: false, errors: [notReadyMessage(latest.error)] };
      }
      return {
        success: diagnostics.length === 0,
        errors: diagnostics.map((diagnostic) => diagnostic.message),
      };
    },
    [client, service],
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

  const linkSchemas = useCallback(
    async (schemas: SchemaInput[]): Promise<CedarSchemaLinkResult> => {
      if (!(await service.connect())) {
        return { success: false, errors: [notReadyMessage(service.getSnapshot().error)] };
      }
      const result = await service.linkSchemas(schemas);
      const latest = service.getSnapshot();
      if (!latest.isReady) {
        return { success: false, errors: [notReadyMessage(latest.error)] };
      }
      return result;
    },
    [service],
  );

  const schemaCompleteness = useCallback(
    async (schema: SchemaInput): Promise<CedarSchemaCompletenessResult> => {
      if (!(await service.connect())) {
        return { success: false, errors: [notReadyMessage(service.getSnapshot().error)] };
      }
      const result = await service.schemaCompleteness(schema);
      const latest = service.getSnapshot();
      if (!latest.isReady) {
        return { success: false, errors: [notReadyMessage(latest.error)] };
      }
      return result;
    },
    [service],
  );

  const retry = useCallback(() => service.retry(), [service]);

  return {
    validate,
    format,
    parse,
    linkSchemas,
    schemaCompleteness,
    cedarVersion: snapshot.cedarVersion,
    isReady: snapshot.isReady,
    error: snapshot.error,
    retry,
  };
}
