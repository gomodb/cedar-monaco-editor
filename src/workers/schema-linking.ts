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

interface LinkErrorLike {
  message: string;
  help?: string | null;
  sourceLocations?: Array<{ start: number; end: number }>;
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

function schemaSourceText(input: SchemaInput): string {
  return typeof input === 'string' ? input : input.value;
}

function positionAt(text: string, offset: number): { lineNumber: number; column: number } {
  const bounded = Math.max(0, Math.min(text.length, offset));
  let lineNumber = 1;
  let column = 1;
  for (let index = 0; index < bounded; index += 1) {
    if (text[index] === '\n') {
      lineNumber += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { lineNumber, column };
}

function issueTarget(message: string): string | undefined {
  const action = /action `([^`]+)` is defined twice/.exec(message);
  if (action) return action[1];
  const entity = /entity type `([^`]+)` is defined twice/.exec(message);
  if (entity) return entity[1];
  return undefined;
}

function findSourceIndex(inputs: SchemaInput[], start: number, token: string | undefined): number {
  for (let index = inputs.length - 1; index >= 0; index -= 1) {
    const text = schemaSourceText(inputs[index]);
    if (start > text.length) continue;
    if (!token) return index;
    if (token.length > 0 && text.startsWith(token, start)) return index;
  }
  return -1;
}

function targetMatch(
  input: SchemaInput,
  target: string,
): { offset: number; length: number } | null {
  const text = schemaSourceText(input);
  const actionUid = /^(?:(.*?)::)?Action::"([^"]*)"$/.exec(target);
  if (actionUid) {
    const id = actionUid[2];
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const declaration = new RegExp(
      `\\baction\\s+(?:"(?:[^"\\\\]|\\\\.)*"\\s*,\\s*)*(?:"${escapedId}")`,
      'g',
    );
    let found: RegExpExecArray | null = null;
    for (const match of text.matchAll(declaration)) found = match;
    if (found) {
      const quote = found[0].lastIndexOf(`"${id}"`);
      return { offset: found.index + quote + 1, length: id.length };
    }
    let jsonFound: RegExpExecArray | null = null;
    for (const match of text.matchAll(new RegExp(`"${escapedId}"\\s*:`, 'g'))) {
      jsonFound = match;
    }
    if (jsonFound) return { offset: jsonFound.index + 1, length: id.length };
    return null;
  }

  const shortName = target.includes('::') ? target.slice(target.lastIndexOf('::') + 2) : target;
  const escaped = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let cedar: RegExpExecArray | null = null;
  for (const match of text.matchAll(
    new RegExp(`\\bentity\\s+(?:[A-Za-z_]\\w*\\s*,\\s*)*${escaped}\\b`, 'g'),
  )) {
    cedar = match;
  }
  if (cedar) {
    const offset = cedar.index + cedar[0].lastIndexOf(shortName);
    return { offset, length: shortName.length };
  }
  let json: RegExpExecArray | null = null;
  for (const match of text.matchAll(new RegExp(`"${escaped}"\\s*:`, 'g'))) {
    json = match;
  }
  if (json) return { offset: json.index + 1, length: shortName.length };
  return null;
}

function locateTarget(
  inputs: SchemaInput[],
  target: string,
): { schemaIndex: number; offset: number; length: number } | null {
  for (let index = inputs.length - 1; index >= 0; index -= 1) {
    const match = targetMatch(inputs[index], target);
    if (match) return { schemaIndex: index, ...match };
  }
  return null;
}

/** Maps Cedar link errors to schema indices and source positions where possible. */
export function mapLinkIssues(
  errors: LinkErrorLike[],
  inputs: SchemaInput[],
): CedarSchemaLinkIssue[] {
  return errors.map((error) => {
    const target = issueTarget(error.message);
    const issue: CedarSchemaLinkIssue = {
      message: error.message,
      ...(error.help ? { help: error.help } : {}),
      ...(target ? { target } : {}),
    };
    const locations = error.sourceLocations ?? [];
    if (locations.length > 0) {
      const location = locations[0];
      const token = /unexpected token `([^`]+)`/.exec(error.message)?.[1];
      const schemaIndex = findSourceIndex(inputs, location.start, token);
      if (schemaIndex !== -1) {
        const text = schemaSourceText(inputs[schemaIndex]);
        const start = positionAt(text, location.start);
        const end = positionAt(text, location.end);
        issue.schemaIndex = schemaIndex;
        issue.startLineNumber = start.lineNumber;
        issue.startColumn = start.column;
        issue.endLineNumber = end.lineNumber;
        issue.endColumn = end.column;
      }
    } else if (target) {
      const found = locateTarget(inputs, target);
      if (found) {
        const text = schemaSourceText(inputs[found.schemaIndex]);
        const start = positionAt(text, found.offset);
        const end = positionAt(text, found.offset + found.length);
        issue.schemaIndex = found.schemaIndex;
        issue.startLineNumber = start.lineNumber;
        issue.startColumn = start.column;
        issue.endLineNumber = end.lineNumber;
        issue.endColumn = end.column;
      }
    }
    return issue;
  });
}

/**
 * Moves link-failure diagnostics (normally reported at 1:1) onto the matching
 * symbol reference in the edited policy/JSON text when one is known.
 */
export function mapLinkDiagnostics(
  diagnostics: CedarEditorDiagnostic[],
  issues: CedarSchemaLinkIssue[] | undefined,
  content: string,
): CedarEditorDiagnostic[] {
  if (!issues || issues.length !== diagnostics.length) return diagnostics;
  return diagnostics.map((diagnostic, index) => {
    const target = issues[index]?.target;
    if (!target) return diagnostic;
    const offset = content.indexOf(target);
    if (offset === -1) return diagnostic;
    const start = positionAt(content, offset);
    return {
      ...diagnostic,
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: start.lineNumber,
      endColumn: start.column + target.length,
    };
  });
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
