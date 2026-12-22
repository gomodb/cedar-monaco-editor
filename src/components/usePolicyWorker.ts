import { useCallback } from 'react';
import type { CedarEditorDiagnostic, SchemaInput } from '../types';
import type {
  PolicyValidateRequest,
  PolicyValidateResponse,
  PolicyFormatRequest,
  PolicyFormatResponse,
} from '../workers/cedar-policy.protocol';
import type { WorkerFactory } from '../config';
import {
  useWorkerClient,
  useDebouncedWorkerValidation,
  type WorkerClientOptions,
} from './useWorkerClient';

export function usePolicyWorker(workerFactory: WorkerFactory, options?: WorkerClientOptions) {
  const client = useWorkerClient(workerFactory, options);

  const validateImmediate = useCallback(
    (content: string, schema?: SchemaInput): Promise<CedarEditorDiagnostic[]> =>
      client.request<PolicyValidateResponse, CedarEditorDiagnostic[]>({
        responseType: 'validate-response',
        createMessage: (id): PolicyValidateRequest => ({ type: 'validate', id, content, schema }),
        select: (response) => response.diagnostics,
        fallback: [],
      }),
    [client],
  );

  const validate = useDebouncedWorkerValidation(validateImmediate);

  const format = useCallback(
    (content: string): Promise<string | null> =>
      client.request<PolicyFormatResponse, string | null>({
        responseType: 'format-response',
        createMessage: (id): PolicyFormatRequest => ({ type: 'format', id, content }),
        select: (response) => response.formatted,
        fallback: null,
      }),
    [client],
  );

  return { validate, format };
}
