import type { CedarEditorDiagnostic, SchemaInput } from '../types.js';

/**
 * Validation mode for the JSON editor's Cedar-aware modes.
 *
 * For `context`, the editor-facing shape uses `action.actionType`, while the
 * legacy worker-facing shape used `action.type`. The unified worker accepts
 * both and normalizes them to a Cedar action entity UID.
 */
export type CedarJsonValidateMode =
  | { type: 'json' }
  | { type: 'schema' }
  | { type: 'entities' }
  | {
      type: 'context';
      action: { type: string; id: string } | { actionType: string; id: string };
    };

export interface InitRequest {
  type: 'init';
}

export interface InitResponse {
  type: 'init-response';
  ready: boolean;
  /** `getCedarVersion()` from cedar-wasm; empty string when initialization failed. */
  version: string;
  /** Present when `ready` is false. */
  error?: string;
}

export interface ValidatePolicyRequest {
  type: 'validate-policy';
  id: number;
  content: string;
  schema?: SchemaInput;
}

export interface ValidatePolicyResponse {
  type: 'validate-policy-response';
  id: number;
  diagnostics: CedarEditorDiagnostic[];
}

export interface FormatPolicyRequest {
  type: 'format-policy';
  id: number;
  content: string;
}

export interface FormatPolicyResponse {
  type: 'format-policy-response';
  id: number;
  formatted: string | null;
}

export interface ValidateSchemaRequest {
  type: 'validate-schema';
  id: number;
  content: string;
}

export interface ValidateSchemaResponse {
  type: 'validate-schema-response';
  id: number;
  diagnostics: CedarEditorDiagnostic[];
}

export interface ValidateJsonRequest {
  type: 'validate-json';
  id: number;
  mode: CedarJsonValidateMode;
  content: string;
  schema?: SchemaInput;
}

export interface ValidateJsonResponse {
  type: 'validate-json-response';
  id: number;
  diagnostics: CedarEditorDiagnostic[];
}

export type CedarWorkerRequest =
  | InitRequest
  | ValidatePolicyRequest
  | FormatPolicyRequest
  | ValidateSchemaRequest
  | ValidateJsonRequest;

export type CedarWorkerResponse =
  | InitResponse
  | ValidatePolicyResponse
  | FormatPolicyResponse
  | ValidateSchemaResponse
  | ValidateJsonResponse;
