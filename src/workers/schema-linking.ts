import { type LinkErrorLike, mapLinkIssues } from '../core/link-issues.js';
import type { CedarEditorDiagnostic, CedarSchemaLinkIssue, SchemaInput } from '../types.js';
import type {
  LinkSchemasRequest,
  LinkSchemasResponse,
  SchemaCompletenessRequest,
  SchemaCompletenessResponse,
} from './cedar.protocol.js';

type CedarWasm = typeof import('@cedar-policy/cedar-wasm/web');
type Schema = import('@cedar-policy/cedar-wasm').Schema;

export interface ResolvedSchemaInputs {
  schema?: Schema;
  diagnostics?: CedarEditorDiagnostic[];
  issues?: CedarSchemaLinkIssue[];
}

/** Policy semantics: tolerate non-JSON strings as Cedar-format schemas. */
export function resolvePolicySchema(schema?: SchemaInput): Schema | undefined {
  if (!schema) return undefined;
  if (typeof schema === 'string') {
    try {
      return JSON.parse(schema);
    } catch {
      return schema;
    }
  }
  if (schema.type === 'cedarFormat') return schema.value;
  try {
    return JSON.parse(schema.value);
  } catch {
    return schema.value;
  }
}

/**
 * JSON editor semantics: string/cedarJson schemas must be valid JSON; invalid
 * JSON should surface as a parse diagnostic instead of being treated as Cedar
 * schema text.
 */
export function resolveJsonSchema(schema?: SchemaInput): Schema | undefined {
  if (!schema) return undefined;
  if (typeof schema === 'string') return JSON.parse(schema);
  if (schema.type === 'cedarFormat') return schema.value;
  return JSON.parse(schema.value);
}

function errorsToString(errors: Array<{ message: string; help?: string | null }>): string {
  return errors
    .map((error) => (error.help ? `${error.message}, ${error.help}` : error.message))
    .join('; ');
}

function linkErrorDiagnostics(errors: LinkErrorLike[]): CedarEditorDiagnostic[] {
  return errors.map((error) => ({
    message: errorsToString([error]),
    severity: 'error',
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 1,
  }));
}

function resolveSchemaInputs(
  inputs: SchemaInput[],
  resolve: (input: SchemaInput) => Schema | undefined,
): ResolvedSchemaInputs {
  const resolved = inputs.map(resolve).filter((schema): schema is Schema => schema !== undefined);
  if (resolved.length === 0) return {};
  if (resolved.length === 1) return { schema: resolved[0] };
  const result = cedarWasmForLinking!.linkSchemas({ schemas: resolved });
  return result.type === 'failure'
    ? {
        diagnostics: linkErrorDiagnostics(result.errors),
        issues: mapLinkIssues(result.errors, inputs),
      }
    : { schema: result.json };
}

let cedarWasmForLinking: CedarWasm | null = null;

export function setSchemaLinkingWasm(wasm: CedarWasm | null): void {
  cedarWasmForLinking = wasm;
}

const schemaInputs = (schema?: SchemaInput, linkedSchemas?: SchemaInput[]): SchemaInput[] => [
  ...(schema ? [schema] : []),
  ...(linkedSchemas ?? []),
];

export const resolvePolicySchemas = (
  schema?: SchemaInput,
  linkedSchemas?: SchemaInput[],
): ResolvedSchemaInputs =>
  resolveSchemaInputs(schemaInputs(schema, linkedSchemas), resolvePolicySchema);

export const resolveJsonSchemas = (
  schema?: SchemaInput,
  linkedSchemas?: SchemaInput[],
): ResolvedSchemaInputs =>
  resolveSchemaInputs(schemaInputs(schema, linkedSchemas), resolveJsonSchema);

export function handleLinkSchemas(
  wasm: CedarWasm | null,
  msg: LinkSchemasRequest,
): LinkSchemasResponse {
  if (!wasm) {
    return { type: 'link-schemas-response', id: msg.id, error: 'Cedar wasm not initialized' };
  }
  try {
    const schemas = msg.schemas.map((schema) => resolvePolicySchema(schema)) as Schema[];
    const result = wasm.linkSchemas({ schemas });
    if (result.type === 'failure') {
      return {
        type: 'link-schemas-response',
        id: msg.id,
        error: errorsToString(result.errors),
        issues: mapLinkIssues(result.errors, msg.schemas),
      };
    }
    return {
      type: 'link-schemas-response',
      id: msg.id,
      schema: result.json as Record<string, unknown>,
      complete: result.complete,
      externalEntityTypes: result.externalEntityTypes,
      externalActions: result.externalActions,
    };
  } catch (error) {
    return {
      type: 'link-schemas-response',
      id: msg.id,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function handleSchemaCompleteness(
  wasm: CedarWasm | null,
  msg: SchemaCompletenessRequest,
): SchemaCompletenessResponse {
  if (!wasm) {
    return {
      type: 'schema-completeness-response',
      id: msg.id,
      error: 'Cedar wasm not initialized',
    };
  }
  try {
    const schema = resolvePolicySchema(msg.schema);
    if (!schema) {
      return {
        type: 'schema-completeness-response',
        id: msg.id,
        error: 'No schema provided',
      };
    }
    const result = wasm.schemaCompleteness(schema);
    if (result.type === 'failure') {
      return {
        type: 'schema-completeness-response',
        id: msg.id,
        error: errorsToString(result.errors),
        issues: mapLinkIssues(result.errors, [msg.schema]),
      };
    }
    return {
      type: 'schema-completeness-response',
      id: msg.id,
      complete: result.complete,
      externalEntityTypes: result.externalEntityTypes,
      externalActions: result.externalActions,
    };
  } catch (error) {
    return {
      type: 'schema-completeness-response',
      id: msg.id,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
