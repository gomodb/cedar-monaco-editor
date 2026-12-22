import { useCallback } from 'react';
import type { CedarEditorDiagnostic, SchemaInput } from '../types';
import type { ValidateRequest, ValidateResponse, ValidateMode } from '../workers/cedar-json.protocol';
import type { WorkerFactory } from '../config';
import {
  useWorkerClient,
  useDebouncedWorkerValidation,
  type WorkerClientOptions,
} from './useWorkerClient';

export function useJsonWorker(workerFactory: WorkerFactory, options?: WorkerClientOptions) {
  const client = useWorkerClient(workerFactory, options);

  const validateImmediate = useCallback(
    (mode: ValidateMode, content: string, schema?: SchemaInput): Promise<CedarEditorDiagnostic[]> =>
      client.request<ValidateResponse, CedarEditorDiagnostic[]>({
        responseType: 'validate-response',
        createMessage: (id): ValidateRequest => ({ type: 'validate', id, mode, content, schema }),
        select: (response) => response.diagnostics,
        fallback: [],
      }),
    [client],
  );

  const validate = useDebouncedWorkerValidation(validateImmediate);

  return { validate };
}
