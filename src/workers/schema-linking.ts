import { mapLinkDiagnostics } from '../core/link-diagnostics.js';
import { type LinkErrorLike, mapLinkIssues } from '../core/link-issues.js';
import {
  type CedarErrorLike,
  cedarErrorText,
  convertErrors,
  errorMessage,
  firstLineDiagnostic,
  firstLineDiagnostics,
  locateJsonReference,
  prefixSchemaMessage,
  rangeDiagnostic,
  schemaErrorsToDiagnostics,
  schemaSourceFormat,
  schemaSourceText,
  schemaThrowDiagnostics,
} from '../core/schema-diagnostics.js';
import {
  InvalidSchemaValueError,
  invalidSchemaValueMessage,
  isJsonSchemaObject,
  jsonParseDiagnostics,
  jsonSchemaSyntaxDiagnostics,
  jsonTargetMatch,
  parseJsonSchemaValue,
} from '../core/schema-json-diagnostics.js';
import { issueTarget } from '../core/schema-targets.js';
import type { CedarEditorDiagnostic, CedarSchemaLinkIssue, SchemaInput } from '../types.js';
import type {
  LinkSchemasRequest,
  LinkSchemasResponse,
  SchemaCompletenessRequest,
  SchemaCompletenessResponse,
} from './cedar.protocol.js';

type CedarWasm = typeof import('@cedar-policy/cedar-wasm/web');
type Schema = import('@cedar-policy/cedar-wasm').Schema;
type Entities = import('@cedar-policy/cedar-wasm').Entities;

export interface ResolvedSchemaInputs {
  schema?: Schema;
  diagnostics?: CedarEditorDiagnostic[];
  issues?: CedarSchemaLinkIssue[];
}

/**
 * Shared schema resolution rule:
 * - raw string: trimmed text starting with `{` or `[` must be JSON and is
 *   parsed strictly; JSON arrays are rejected by the same object guard as
 *   `cedarJson`; any other raw string is Cedar-format text;
 * - `{type:'cedarFormat'}` is always Cedar-format text, even when it starts
 *   with `{`;
 * - `{type:'cedarJson'}` is always parsed as JSON (no Cedar-text fallback) and
 *   must decode to a non-null plain object: JSON strings would otherwise be
 *   mistaken for Cedar-format text by the wasm bindings, and null/number/array
 *   values are rejected before they reach `checkParseSchema`.
 *
 * JSON parse failures throw so callers can report a schema error instead of
 * mapping it onto the edited policy/JSON content.
 */
export function resolveSchemaInput(schema?: SchemaInput | null): Schema | undefined {
  if (schema === undefined || schema === null) return undefined;
  if (typeof schema === 'string') {
    if (schemaSourceFormat(schema) === 'json') return parseJsonSchemaValue(schema);
    return schema;
  }
  if (schema.type === 'cedarFormat') return schema.value;
  return parseJsonSchemaValue(schema.value);
}

export const resolvePolicySchema = (schema?: SchemaInput | null): Schema | undefined =>
  resolveSchemaInput(schema);

export const resolveJsonSchema = (schema?: SchemaInput | null): Schema | undefined =>
  resolveSchemaInput(schema);

function schemaErrorMessage(error: unknown): string {
  const message = errorMessage(error);
  // Non-object cedarJson values used to be reported by cedar-wasm as schema
  // validation errors (unprefixed) rather than resolution failures; keep that
  // shape for the link-schemas/completeness responses that return raw messages.
  return error instanceof InvalidSchemaValueError ? message : prefixSchemaMessage(message);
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

interface LinkInput {
  input: SchemaInput;
  schema: Schema;
}

function collectLinkInputs(inputs: SchemaInput[]): LinkInput[] {
  const entries: LinkInput[] = [];
  for (const input of inputs) {
    const schema = resolveSchemaInput(input);
    // Only an absent input is skipped. A provided `cedarJson` value of `null`
    // parses strictly to null and must surface as an invalid-schema error.
    if (schema === undefined) continue;
    entries.push({ input, schema });
  }
  return entries;
}

function errorSignature(error: LinkErrorLike): string {
  const locations = (error.sourceLocations ?? [])
    .map((location) => `${location.start}:${location.end}`)
    .join(',');
  return `${error.message}\u0000${error.help ?? ''}\u0000${locations}`;
}

/**
 * Attributes each link error to one of the linked schemas using cedar-wasm.
 *
 * Individual `checkParseSchema` results are fingerprinted so schema-local
 * errors (parse errors, unresolved type references, duplicates declared within
 * one input) map to the input that actually fails, even when several inputs
 * fail. Errors that link only after combining valid inputs (or that match no
 * fingerprint) are attributed here only when exactly one input still has an
 * unconsumed error; when several inputs do, the error is left unattributed so
 * `mapLinkIssues` can apply token/target attribution (which also handles the
 * `unexpected token` byte-offset match) instead of being pinned to the current
 * schema. Nothing is inferred from input length.
 */
function attributeLinkErrors(
  wasm: CedarWasm,
  errors: LinkErrorLike[],
  entries: LinkInput[],
): Array<number | undefined> {
  const individual = entries.map((entry) => {
    try {
      // Reuse the per-wasm parse-check cache (failure answers included) so
      // link-failure attribution does not re-run identical wasm checks.
      const result = checkParsedSchema(wasm, entry.schema, sourceSchemaCheckKey(entry.input));
      return result.type === 'failure' ? result.errors : [];
    } catch (error) {
      return [
        {
          message: error instanceof Error ? error.message : String(error),
          help: null,
          sourceLocations: [],
        },
      ];
    }
  });
  const remaining = individual.map((list) => list.map((error) => errorSignature(error)));
  return errors.map((error) => {
    const signature = errorSignature(error);
    const fingerprintCandidates: number[] = [];
    for (let index = 0; index < remaining.length; index += 1) {
      if (remaining[index]!.includes(signature)) fingerprintCandidates.push(index);
    }
    if (fingerprintCandidates.length > 0) {
      // Candidates are collected in ascending input order, so the earliest
      // matching input wins: index 0 (the current schema) whenever it still has
      // this error, otherwise the first linked schema that does. Link errors are
      // emitted in input order, so each identical error is consumed by the next
      // matching schema in turn.
      const pick = fingerprintCandidates[0]!;
      const list = remaining[pick]!;
      list.splice(list.indexOf(signature), 1);
      return pick;
    }

    const failing = remaining
      .map((list, index) => (list.length > 0 ? index : -1))
      .filter((index) => index >= 0);
    if (failing.length === 1) return failing[0];
    return undefined;
  });
}

function resolveSchemaInputs(
  inputs: SchemaInput[],
  wasm: CedarWasm | null = cedarWasmForLinking,
): ResolvedSchemaInputs {
  const entries = collectLinkInputs(inputs);
  if (entries.length === 0) return {};
  if (entries.length === 1) return { schema: entries[0]!.schema };
  if (!wasm) throw new Error('Cedar wasm not initialized');
  const result = wasm.linkSchemas({ schemas: entries.map((entry) => entry.schema) });
  if (result.type === 'failure') {
    const schemaIndices = attributeLinkErrors(wasm, result.errors, entries);
    return {
      diagnostics: linkErrorDiagnostics(result.errors),
      issues: mapLinkIssues(
        result.errors,
        entries.map((entry) => entry.input),
        { schemaIndices },
      ),
    };
  }
  return { schema: result.json };
}

let cedarWasmForLinking: CedarWasm | null = null;

export function setSchemaLinkingWasm(wasm: CedarWasm | null): void {
  cedarWasmForLinking = wasm;
}

const schemaInputs = (
  schema?: SchemaInput | null,
  linkedSchemas?: SchemaInput[] | null,
): SchemaInput[] => [
  ...(schema !== undefined && schema !== null ? [schema] : []),
  ...(linkedSchemas ?? []).filter(
    (input): input is SchemaInput => input !== undefined && input !== null,
  ),
];

/** True when the supplied inputs reduce to exactly one Cedar-format schema. */
export function hasSingleCedarInput(
  schema?: SchemaInput | null,
  linkedSchemas?: SchemaInput[] | null,
): boolean {
  const inputs = schemaInputs(schema, linkedSchemas);
  return inputs.length === 1 && schemaSourceFormat(inputs[0]!) === 'cedar';
}

export const resolvePolicySchemas = (
  schema?: SchemaInput | null,
  linkedSchemas?: SchemaInput[] | null,
  wasm: CedarWasm | null = cedarWasmForLinking,
): ResolvedSchemaInputs => resolveSchemaInputs(schemaInputs(schema, linkedSchemas), wasm);

/** JSON-editor alias: both editors now follow the shared schema resolution rule. */
export const resolveJsonSchemas = resolvePolicySchemas;

/**
 * JSON schema mode validation. `checkParseSchemaJsonStr` rejects JSON syntax
 * errors and duplicate keys with line/column information; semantic failures
 * report name-relative `sourceLocations` (e.g. `[0,7)` for `Missing`) that must
 * be located in the document text rather than treated as offsets. A top-level
 * JSON string is rejected because wasm would otherwise treat its contents as
 * Cedar-format text.
 */
export function validateJsonSchemaContent(
  content: string,
  wasm: CedarWasm,
): CedarEditorDiagnostic[] {
  let raw: string;
  try {
    raw = wasm.checkParseSchemaJsonStr(content);
  } catch (error) {
    return jsonSchemaSyntaxDiagnostics(content, errorMessage(error));
  }

  let answer: { type: 'success' } | { type: 'failure'; errors: CedarErrorLike[] };
  try {
    answer = JSON.parse(raw) as typeof answer;
  } catch (error) {
    return firstLineDiagnostics(prefixSchemaMessage(errorMessage(error)));
  }
  if (answer.type === 'success') {
    // `checkParseSchemaJsonStr` also accepts a top-level JSON string and treats
    // its contents as Cedar-format text; a JSON schema document must be an
    // object. Arrays/null/numbers already fail in wasm with the same wording.
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (error) {
      // Never report silent success if wasm ever accepts syntax the strict JSON
      // parser rejects: surface the parse failure as a schema diagnostic.
      return schemaThrowDiagnostics(error);
    }
    if (!isJsonSchemaObject(parsed)) {
      return [firstLineDiagnostic(prefixSchemaMessage(invalidSchemaValueMessage(parsed)))];
    }
    return [];
  }
  return answer.errors.map((error) => {
    const message = prefixSchemaMessage(cedarErrorText(error));
    // Errors that name a declaration target (e.g. a shadowing definition) are
    // anchored through the JSON AST-aware target match before falling back to
    // name-relative semantic reference locating.
    const target = issueTarget(error.message);
    const reference =
      (target ? jsonTargetMatch(content, target) : null) ??
      locateJsonReference(content, error.message, error.help, error.sourceLocations);
    if (!reference) return firstLineDiagnostic(message);
    return rangeDiagnostic(content, message, reference.offset, reference.length);
  });
}

const MAX_SCHEMA_CHECK_CACHE = 8;
type SchemaCheckAnswer = ReturnType<CedarWasm['checkParseSchema']>;
const schemaCheckCaches = new WeakMap<CedarWasm, Map<string, SchemaCheckAnswer>>();

/** Fallback key when no original source text exists (multi-source linked output). */
const schemaCheckCacheKey = (schema: Schema): string =>
  typeof schema === 'string' ? `cedar:${schema}` : `json:${JSON.stringify(schema)}`;

/**
 * Cache key from an input's original source text: JSON schemas use the raw
 * JSON string or `cedarJson` value (so identical texts share and JSON is not
 * re-serialized per check); Cedar-format text uses its text. Whitespace-only
 * JSON variants are distinct keys because their source text differs.
 */
function sourceSchemaCheckKey(input: SchemaInput): string {
  return `${schemaSourceFormat(input)}:${schemaSourceText(input)}`;
}

/**
 * Parse-checks a resolved schema, memoizing per wasm instance and schema
 * source. Policy/JSON validation re-checks the same schema on every content
 * edit and `wasm.validate`/entity/context checks parse it internally, so this
 * pre-check must not re-run wasm unnecessarily. The cache is an LRU bounded to
 * `MAX_SCHEMA_CHECK_CACHE` entries, keyed by wasm identity so swapped/test wasm
 * instances cannot alias; thrown exceptions are never cached. Callers pass
 * `sourceSchemaCheckKey`; `key` is omitted only for multi-source linked output
 * (no single source text), which falls back to serializing the resolved schema.
 */
function checkParsedSchema(
  wasm: CedarWasm,
  schema: Schema,
  key: string = schemaCheckCacheKey(schema),
): SchemaCheckAnswer {
  let cache = schemaCheckCaches.get(wasm);
  if (!cache) {
    cache = new Map();
    schemaCheckCaches.set(wasm, cache);
  }
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const result = wasm.checkParseSchema(schema);
  cache.set(key, result);
  while (cache.size > MAX_SCHEMA_CHECK_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return result;
}

/**
 * Resolves schema inputs, maps link failures onto `content`, and parse-checks
 * the resolved schema. Policy and JSON content handlers share this prelude so
 * schema errors always gate content validation, with one implementation.
 */
export function resolveAndCheckSchemas(
  schema: SchemaInput | undefined,
  linkedSchemas: SchemaInput[] | undefined,
  content: string,
  wasm: CedarWasm,
): { schema?: Schema; diagnostics?: CedarEditorDiagnostic[] } {
  const inputs = schemaInputs(schema, linkedSchemas);
  let resolved: ResolvedSchemaInputs;
  try {
    resolved = resolveSchemaInputs(inputs, wasm);
  } catch (error) {
    return { diagnostics: schemaThrowDiagnostics(error) };
  }
  if (resolved.diagnostics) {
    return { diagnostics: mapLinkDiagnostics(resolved.diagnostics, resolved.issues, content) };
  }
  if (resolved.schema !== undefined) {
    let schemaCheck: SchemaCheckAnswer;
    try {
      // A single input keeps its original source text as the cache key;
      // multi-source linked output has no single source text and falls back to
      // serializing the resolved schema.
      const key = inputs.length === 1 ? sourceSchemaCheckKey(inputs[0]!) : undefined;
      schemaCheck = checkParsedSchema(wasm, resolved.schema, key);
    } catch (error) {
      return { diagnostics: schemaThrowDiagnostics(error) };
    }
    if (schemaCheck.type === 'failure') {
      return { diagnostics: schemaErrorsToDiagnostics(schemaCheck.errors) };
    }
  }
  return { schema: resolved.schema };
}

type JsonContentCheck = (
  parsed: unknown,
  schema: Schema | undefined,
) => ReturnType<CedarWasm['checkParseEntities']>;

/**
 * Shared JSON content validation scaffold for entities and context: resolve and
 * parse-check schemas first so schema errors never land on content coordinates,
 * parse the content JSON, run the wasm check, and convert its errors.
 */
export function validateJsonContent(
  content: string,
  schemaInput: SchemaInput | undefined,
  linkedSchemas: SchemaInput[] | undefined,
  wasm: CedarWasm,
  check: JsonContentCheck,
): CedarEditorDiagnostic[] {
  const checked = resolveAndCheckSchemas(schemaInput, linkedSchemas, content, wasm);
  if (checked.diagnostics) return checked.diagnostics;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    return jsonParseDiagnostics(error, content);
  }
  let result: ReturnType<JsonContentCheck>;
  try {
    result = check(parsed, checked.schema);
  } catch (error) {
    return firstLineDiagnostics(errorMessage(error));
  }
  return result.type === 'success' ? [] : convertErrors(result.errors, content);
}

/**
 * JSON entities validation. Schema resolution and validation run first so
 * schema errors never land on entity content; content JSON syntax errors are
 * positioned from the tolerant JSON AST, with V8's own position as the
 * fallback for comments/JSONC.
 */
export function validateJsonEntitiesContent(
  content: string,
  schemaInput: SchemaInput | undefined,
  linkedSchemas: SchemaInput[] | undefined,
  wasm: CedarWasm,
): CedarEditorDiagnostic[] {
  return validateJsonContent(content, schemaInput, linkedSchemas, wasm, (entities, schema) =>
    wasm.checkParseEntities({ entities: entities as Entities, schema }),
  );
}

export function handleLinkSchemas(
  wasm: CedarWasm | null,
  msg: LinkSchemasRequest,
): LinkSchemasResponse {
  if (!wasm) {
    return { type: 'link-schemas-response', id: msg.id, error: 'Cedar wasm not initialized' };
  }
  try {
    const entries = collectLinkInputs(msg.schemas);
    const result = wasm.linkSchemas({ schemas: entries.map((entry) => entry.schema) });
    if (result.type === 'failure') {
      const inputs = entries.map((entry) => entry.input);
      return {
        type: 'link-schemas-response',
        id: msg.id,
        error: errorsToString(result.errors),
        issues: mapLinkIssues(result.errors, inputs, {
          schemaIndices: attributeLinkErrors(wasm, result.errors, entries),
        }),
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
      error: schemaErrorMessage(error),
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
    if (schema === undefined) {
      return {
        type: 'schema-completeness-response',
        id: msg.id,
        error: 'No schema provided',
      };
    }
    const result = wasm.schemaCompleteness(schema);
    if (result.type === 'failure') {
      const inputs = [msg.schema];
      return {
        type: 'schema-completeness-response',
        id: msg.id,
        error: errorsToString(result.errors),
        issues: mapLinkIssues(result.errors, inputs),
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
      error: schemaErrorMessage(error),
    };
  }
}
