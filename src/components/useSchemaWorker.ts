import { useCallback } from 'react';
import type { CedarEditorDiagnostic } from '../types';
import type { SchemaValidateRequest, SchemaValidateResponse } from '../workers/cedar-schema.protocol';
import type { WorkerFactory } from '../config';
import {
  useWorkerClient,
  useDebouncedWorkerValidation,
  type WorkerClientOptions,
} from './useWorkerClient';

export function useSchemaWorker(workerFactory: WorkerFactory, options?: WorkerClientOptions) {
  const client = useWorkerClient(workerFactory, options);

  const validateImmediate = useCallback(
    (content: string): Promise<CedarEditorDiagnostic[]> =>
      client.request<SchemaValidateResponse, CedarEditorDiagnostic[]>({
        responseType: 'validate-response',
        createMessage: (id): SchemaValidateRequest => ({ type: 'validate', id, content }),
        select: (response) => response.diagnostics,
        fallback: [],
      }),
    [client],
  );

  const validate = useDebouncedWorkerValidation(validateImmediate);

  return { validate };
}
