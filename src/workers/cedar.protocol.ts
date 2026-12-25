import type { CedarEditorDiagnostic, CedarSchemaLinkIssue, SchemaInput } from '../types.js';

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

/** Stable worker-service state exposed through `useCedar`/`useSyncExternalStore`. */
export interface CedarServiceSnapshot {
  isReady: boolean;
  error: Error | null;
  cedarVersion: string;
}

export interface CedarWorkerServiceOptions {
  /** Creates the single shared Worker; called lazily on first connect/request. */
  workerFactory: () => Worker;
  /** Maximum time to wait for the worker init handshake before failing open. */
  initTimeoutMs?: number;
  /** Maximum time to wait for a single request after initialization. Defaults to 10s. */
  requestTimeoutMs?: number;
  /** Called when repeated request timeouts trigger an automatic worker restart. */
  onWorkerRestart?: () => void;
}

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
  /** Additional schemas linked with `schema` before validation/completion. */
  linkedSchemas?: SchemaInput[];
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
  linkedSchemas?: SchemaInput[];
}

export interface ValidateJsonResponse {
  type: 'validate-json-response';
  id: number;
  diagnostics: CedarEditorDiagnostic[];
}

export interface DescribeSchemaRequest {
  type: 'describe-schema';
  id: number;
  schema: SchemaInput;
  linkedSchemas?: SchemaInput[];
}

export interface DescribeSchemaResponse {
  type: 'describe-schema-response';
  id: number;
  /** Cedar JSON schema representation (`schemaToJson`); absent on failure. */
  schema?: Record<string, unknown>;
  error?: string;
}

export interface LinkSchemasRequest {
  type: 'link-schemas';
  id: number;
  schemas: SchemaInput[];
}

export interface LinkSchemasResponse {
  type: 'link-schemas-response';
  id: number;
  schema?: Record<string, unknown>;
  complete?: boolean;
  externalEntityTypes?: string[];
  externalActions?: string[];
  error?: string;
  issues?: CedarSchemaLinkIssue[];
}

export interface SchemaCompletenessRequest {
  type: 'schema-completeness';
  id: number;
  schema: SchemaInput;
}

export interface SchemaCompletenessResponse {
  type: 'schema-completeness-response';
  id: number;
  complete?: boolean;
  externalEntityTypes?: string[];
  externalActions?: string[];
  error?: string;
  issues?: CedarSchemaLinkIssue[];
}

export type CedarWorkerRequest =
  | InitRequest
  | ValidatePolicyRequest
  | FormatPolicyRequest
  | ValidateSchemaRequest
  | ValidateJsonRequest
  | DescribeSchemaRequest
  | LinkSchemasRequest
  | SchemaCompletenessRequest;

export type CedarWorkerResponse =
  | InitResponse
  | ValidatePolicyResponse
  | FormatPolicyResponse
  | ValidateSchemaResponse
  | ValidateJsonResponse
  | DescribeSchemaResponse
  | LinkSchemasResponse
  | SchemaCompletenessResponse;
