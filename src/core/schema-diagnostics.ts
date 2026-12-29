import type { CedarEditorDiagnostic, SchemaInput } from '../types.js';
import { decodeCedarStringContent, quoteCedarString } from './cedar/strings.js';
import { scanJsonString, skipJsonTrivia } from './json/trivia.js';

/** One source range in UTF-16 code units (Monaco offsets). */
export interface TextMatch {
  offset: number;
  length: number;
}

/** Shape shared by cedar-wasm `DetailedError` values and link-error records. */
export interface TargetRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface CedarErrorLike {
  message: string;
  help?: string | null;
  sourceLocations?: Array<{ start: number; end: number }>;
}

export function schemaSourceText(input: SchemaInput): string {
  return typeof input === 'string' ? input : input.value;
}

/**
 * Returns the source format a `SchemaInput` denotes under the shared resolution
 * rule: raw strings whose trimmed text starts with `{` or `[` are JSON schema
 * text, any other raw string is Cedar-format text, `cedarFormat` is always
 * Cedar text and `cedarJson` is always JSON text.
 */
export function schemaSourceFormat(input: SchemaInput): 'cedar' | 'json' {
  if (typeof input === 'string') return /^\s*[[{]/.test(input) ? 'json' : 'cedar';
  return input.type === 'cedarFormat' ? 'cedar' : 'json';
}

/**
 * UTF-8 byte length of a JavaScript string. A lone surrogate is encoded as
 * U+FFFD (3 bytes), so it consumes one code unit; only a valid high+low
 * surrogate pair consumes two code units and counts as 4 bytes.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Converts a UTF-8 byte offset (as reported by cedar-wasm `sourceLocations`)
 * into a UTF-16 code-unit offset suitable for JavaScript string indexing and
 * Monaco columns. Offsets that fall inside a multi-byte code point resolve to
 * the start of that code point; out-of-range offsets clamp to the text bounds.
 * Lone surrogates count as 3 bytes (U+FFFD), matching `utf8ByteLength`.
 */
export function byteOffsetToUtf16(text: string, byteOffset: number): number {
  if (!(byteOffset > 0)) return 0;
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const code = text.codePointAt(index)!;
    const width = code > 0xffff ? 2 : 1;
    let size: number;
    if (code <= 0x7f) size = 1;
    else if (code <= 0x7ff) size = 2;
    else if (code <= 0xffff) size = 3;
    else size = 4;
    if (bytes + size > byteOffset) break;
    bytes += size;
    index += width;
  }
  return index;
}

/**
 * Converts a UTF-16 code-unit offset into a 1-based line/column position.
 * Callers passing cedar-wasm byte offsets should use `positionAtByteOffset`.
 */
export function positionAt(text: string, offset: number): { lineNumber: number; column: number } {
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

/** Converts a UTF-8 byte offset (cedar-wasm `sourceLocations`) to line/column. */
export function positionAtByteOffset(
  text: string,
  byteOffset: number,
): { lineNumber: number; column: number } {
  return positionAt(text, byteOffsetToUtf16(text, byteOffset));
}

export function rangeFromOffsets(text: string, offset: number, length: number): TargetRange {
  const start = positionAt(text, offset);
  const end = positionAt(text, offset + length);
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

export function byteRangeFits(text: string, start: number, end: number): boolean {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  if (start < 0 || end < start) return false;
  // UTF-8 byte length is never smaller than UTF-16 code-unit length: ASCII is
  // 1:1, every other code unit takes 2–3 bytes, and a surrogate pair is two
  // code units but four bytes. A range ending within `text.length` therefore
  // always fits, so hot link-attribution checks avoid an O(n) byte count;
  // only ranges extending past the string's code units need real bytes.
  if (end <= text.length) return true;
  const bytes = utf8ByteLength(text);
  return start <= bytes && end <= bytes;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function prefixSchemaMessage(message: string): string {
  return message.startsWith('Schema: ') ? message : `Schema: ${message}`;
}

export function cedarErrorText(error: CedarErrorLike): string {
  return error.help ? `${error.message}, ${error.help}` : error.message;
}

export function firstLineDiagnostic(message: string): CedarEditorDiagnostic {
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: 1,
    endLineNumber: 1,
    endColumn: 1,
  };
}

export function firstLineDiagnostics(message: string): CedarEditorDiagnostic[] {
  return [firstLineDiagnostic(message)];
}

export function notInitializedDiagnostics(): CedarEditorDiagnostic[] {
  return firstLineDiagnostics('Cedar wasm not initialized');
}

export function schemaThrowDiagnostics(error: unknown): CedarEditorDiagnostic[] {
  return [firstLineDiagnostic(prefixSchemaMessage(errorMessage(error)))];
}

export function schemaErrorsToDiagnostics(errors: CedarErrorLike[]): CedarEditorDiagnostic[] {
  return errors.map((error) => firstLineDiagnostic(prefixSchemaMessage(cedarErrorText(error))));
}

/**
 * Converts cedar-wasm errors into editor diagnostics. Cedar reports
 * `sourceLocations` as UTF-8 byte offsets; the first location is mapped through
 * `positionAtByteOffset` (Monaco columns are UTF-16 code units) and `help` is
 * appended to the message. Errors without locations are reported at 1:1.
 */
export function convertErrors(errors: CedarErrorLike[], content: string): CedarEditorDiagnostic[] {
  return errors.map((error) => {
    const message = cedarErrorText(error);
    const location = error.sourceLocations?.[0];
    if (!location) return firstLineDiagnostic(message);
    const start = positionAtByteOffset(content, location.start);
    const end = positionAtByteOffset(content, location.end);
    return {
      message,
      severity: 'error',
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    };
  });
}

/**
 * Decodes the raw content of a Cedar string literal (without its surrounding
 * quotes). Thin wrapper around the shared lexer decoder so schema target
 * matching and the Cedar lexer cannot drift; unknown/malformed escapes drop the
 * backslash and unknown escapes keep the escaped character.
 */
export function unescapeCedarString(raw: string): string {
  return decodeCedarStringContent(raw);
}

/** Canonical qualified `Action` type for a namespace (`''` is the root). */
export function actionTypeForNamespace(namespace: string): string {
  return namespace ? `${namespace}::Action` : 'Action';
}

/**
 * Canonical action UID spelling for a namespace (`''` for the root) and a
 * decoded action id: `Namespace::Action::"id"` or `Action::"id"`. The id is
 * quoted with `quoteCedarString` so special ids use Cedar's braced unicode
 * escapes (e.g. `Action::"a\u{0}b"`), keeping every UID producer byte-for-byte
 * identical.
 */
export function encodeActionUid(namespace: string, id: string): string {
  return `${actionTypeForNamespace(namespace)}::${quoteCedarString(id)}`;
}

interface JsonStringToken {
  start: number;
  end: number;
  value: string;
  isKey: boolean;
  /** Object property key that owns this value string (null for array items). */
  key: string | null;
  /** Nearest enclosing array's owning property key (e.g. `memberOfTypes`). */
  arrayKey: string | null;
  inAnnotations: boolean;
}

interface JsonContainerFrame {
  kind: 'object' | 'array';
  /** Property key that introduced this container (or an array's owner key). */
  key: string | null;
  arrayKey: string | null;
  /** True for objects keyed by names (namespaces, entity/action/common types, attributes). */
  nameMap: boolean;
  inAnnotations: boolean;
  /** Most recent property key for object frames. */
  pendingKey: string | null;
}

const JSON_NAME_MAP_KEY = /^(?:entityTypes|actions|commonTypes|attributes|attrs|tags)$/;

/**
 * Lightweight JSON scanner that decodes string tokens (via JSON.parse) and
 * records structural context (keys, enclosing arrays, `annotations` ancestors)
 * to rank reference occurrences without importing the JSON AST parser. Trivia
 * and string boundaries use the shared `core/json/trivia.ts` scanners, so the
 * scan loop and key lookahead agree with the JSONC comment/escape rules on a
 * commented key followed by `:` (the key is still recognized).
 */
function scanJsonStrings(text: string): JsonStringToken[] {
  const tokens: JsonStringToken[] = [];
  const stack: JsonContainerFrame[] = [];
  let index = 0;
  while (index < text.length) {
    const triviaEnd = skipJsonTrivia(text, index);
    if (triviaEnd !== index) {
      index = triviaEnd;
      continue;
    }
    const char = text[index]!;
    if (char === '"') {
      const start = index;
      const scanned = scanJsonString(text, start);
      index = scanned.end;
      const raw = text.slice(start, index);
      let value: string;
      try {
        value = JSON.parse(raw) as string;
      } catch {
        value = raw.slice(1, scanned.terminated ? -1 : undefined);
      }
      const lookahead = skipJsonTrivia(text, index);
      const isKey = text[lookahead] === ':';
      const parent = stack[stack.length - 1];
      const key = !isKey && parent?.kind === 'object' ? parent.pendingKey : null;
      let arrayKey: string | null = null;
      if (!isKey) {
        if (parent?.kind === 'array') arrayKey = parent.key;
        else arrayKey = parent?.arrayKey ?? null;
      }
      tokens.push({
        start,
        end: index,
        value,
        isKey,
        key,
        arrayKey,
        inAnnotations: parent?.inAnnotations ?? false,
      });
      if (isKey && parent?.kind === 'object') parent.pendingKey = value;
      continue;
    }
    if (char === '{' || char === '[') {
      const parent = stack[stack.length - 1];
      const key = parent?.kind === 'object' ? parent.pendingKey : (parent?.key ?? null);
      const annotationMap = key === 'annotations' && parent !== undefined && !parent.nameMap;
      stack.push({
        kind: char === '{' ? 'object' : 'array',
        key,
        arrayKey: parent?.kind === 'array' ? parent.key : (parent?.arrayKey ?? null),
        nameMap: char === '{' && (parent === undefined || JSON_NAME_MAP_KEY.test(key ?? '')),
        inAnnotations: (parent?.inAnnotations ?? false) || annotationMap,
        pendingKey: null,
      });
      index += 1;
      continue;
    }
    if (char === '}' || char === ']') {
      stack.pop();
      index += 1;
      continue;
    }
    index += 1;
  }
  return tokens;
}

const SEMANTIC_JSON_VALUE_KEY = /^(?:type|name)$/;
const SEMANTIC_JSON_ARRAY_KEY = /^(?:memberOfTypes|principalTypes|resourceTypes|memberOf)$/;

/**
 * Ranks a JSON string token as a possible schema reference: semantic reference
 * values (`type`/`name` values, `memberOfTypes`, `principalTypes`,
 * `resourceTypes`, `memberOf` including `memberOf[].id`) rank 0, declaration
 * keys rank 1, other value strings rank 2, and annotation content ranks 3.
 */
function jsonStringRank(token: JsonStringToken): number {
  if (token.inAnnotations) return 3;
  if (token.isKey) return 1;
  if (
    SEMANTIC_JSON_VALUE_KEY.test(token.key ?? '') ||
    SEMANTIC_JSON_ARRAY_KEY.test(token.arrayKey ?? '')
  ) {
    return 0;
  }
  return 2;
}

interface JsonStringIndex {
  /** Best-ranked occurrence per decoded value (earliest within a rank). */
  best: Map<string, TextMatch>;
  /** Earliest semantic (rank 0) occurrence per decoded value. */
  semantic: Map<string, TextMatch>;
}

/** Bounded LRU of scanned JSON texts: one scan serves every lookup on a text. */
const MAX_JSON_STRING_INDEX_CACHE = 8;
const jsonStringIndexCache = new Map<string, JsonStringIndex>();

/**
 * Scans `text` once and indexes its decoded string values by best rank and by
 * earliest semantic occurrence. Link attribution asks the same question for
 * every error and every input, so callers that share a schema/error batch (or
 * loop over candidate names) pay one O(n) scan per text instead of one per
 * lookup. Keys are full text strings, so the cache is LRU-bounded: unrelated
 * documents cannot grow it without bound.
 */
function jsonStringIndex(text: string): JsonStringIndex {
  const cached = jsonStringIndexCache.get(text);
  if (cached) {
    jsonStringIndexCache.delete(text);
    jsonStringIndexCache.set(text, cached);
    return cached;
  }
  const best = new Map<string, TextMatch>();
  const bestRanks = new Map<string, number>();
  const semantic = new Map<string, TextMatch>();
  for (const token of scanJsonStrings(text)) {
    const match: TextMatch = { offset: token.start, length: token.end - token.start };
    const rank = jsonStringRank(token);
    if (rank === 0 && !semantic.has(token.value)) semantic.set(token.value, match);
    const currentRank = bestRanks.get(token.value);
    if (currentRank === undefined || rank < currentRank) {
      best.set(token.value, match);
      bestRanks.set(token.value, rank);
    }
  }
  const index: JsonStringIndex = { best, semantic };
  jsonStringIndexCache.set(text, index);
  while (jsonStringIndexCache.size > MAX_JSON_STRING_INDEX_CACHE) {
    const oldest = jsonStringIndexCache.keys().next().value;
    if (oldest === undefined) break;
    jsonStringIndexCache.delete(oldest);
  }
  return index;
}

/**
 * Finds the source span of a quoted JSON string token (`"value"`), matching on
 * decoded string content (so escapes such as `\u0041` match `A`). Occurrences
 * rank semantic reference values ahead of declaration keys, other value
 * strings, and anything inside `annotations`; the earliest occurrence wins
 * within a rank. The returned span covers the raw token including quotes and
 * escapes.
 */
export function findJsonStringSpan(text: string, value: string): TextMatch | null {
  return jsonStringIndex(text).best.get(value) ?? null;
}

/**
 * Finds the earliest semantic reference occurrence of `value` (rank 0 in
 * `jsonStringRank`), ignoring declaration keys, other string values, and
 * annotations. Used for JSON link-error attribution, where name-relative
 * `sourceLocations` cannot be checked against byte offsets.
 */
export function findJsonSemanticReferenceSpan(text: string, value: string): TextMatch | null {
  return jsonStringIndex(text).semantic.get(value) ?? null;
}

/**
 * Parses an action UID of the form `Namespace::Action::"id"` or
 * `Action::"id"` as it appears in link error messages. Returns the namespace
 * (empty for root) and the decoded action id.
 */
export function parseActionUid(target: string): { namespace: string; id: string } | null {
  const match = /^(?:(.*?)::)?Action::"((?:[^"\\]|\\.)*)"$/.exec(target.trim());
  return match ? { namespace: match[1] ?? '', id: unescapeCedarString(match[2] ?? '') } : null;
}

/**
 * Shared cedar-wasm link-error message grammars. `issueTarget` (target
 * extraction) and `referencedJsonNames` (JSON name locating) both read the
 * same messages, so the per-message parsers below are the single source for
 * shadow pairs, undeclared action UIDs, unresolved type lists, and backticked
 * names.
 */

/** Shadowing and shadowed names from `definition of X illegally shadows ... Y`. */
export function parseShadowDefinition(
  message: string,
): { shadowing: string; shadowed: string } | null {
  const shadow = /definition of `(.+)` illegally shadows the existing definition of `(.+)`$/.exec(
    message,
  );
  return shadow?.[1] !== undefined && shadow[2] !== undefined
    ? { shadowing: shadow[1], shadowed: shadow[2] }
    : null;
}

/** One action UID as written in a link error message. */
export interface MessageActionUid {
  /** UID text including its namespace and quotes. */
  raw: string;
  /** Decoded action id. */
  id: string;
}

export interface UndeclaredActions {
  /** Trimmed list text after `undeclared action(s):`. */
  value: string;
  /** Action UIDs listed in the message, in source order. */
  uids: MessageActionUid[];
}

/** Parses the `undeclared action(s): ...` list of an error message. */
export function parseUndeclaredActions(message: string): UndeclaredActions | null {
  const undeclared = /undeclared actions?:\s*(.+)$/.exec(message);
  if (!undeclared) return null;
  const value = undeclared[1].trim();
  const uids: MessageActionUid[] = [];
  for (const match of value.matchAll(/(?:[A-Za-z_][\w:]*)?::"(?:[^"\\]|\\.)*"/g)) {
    const inner = /::"((?:[^"\\]|\\.)*)"$/.exec(match[0])?.[1];
    if (inner !== undefined) uids.push({ raw: match[0], id: unescapeCedarString(inner) });
  }
  return { value, uids };
}

/** Names listed after `failed to resolve type(s):`, trimmed and in order. */
export function parseFailedToResolveTypes(message: string): string[] {
  const resolve = /failed to resolve types?:\s*(.+)$/.exec(message);
  if (!resolve?.[1]) return [];
  return resolve[1]
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Names enclosed in backticks, in source order. */
export function backtickedNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/`([^`]+)`/g)) {
    if (match[1] !== undefined) names.push(match[1]);
  }
  return names;
}

/**
 * Extracts schema symbol names referenced by a link/schema error message (and
 * its help) so JSON-schema name-relative source spans can be located in the
 * original document text.
 */
export function referencedJsonNames(message: string, help?: string | null): string[] {
  const names: string[] = [];
  const push = (name: string | undefined) => {
    const trimmed = name?.trim();
    if (trimmed && !names.includes(trimmed)) names.push(trimmed);
  };
  // Shadow errors name the shadowing definition first and the shadowed one
  // second; only the shadowing declaration should anchor the diagnostic.
  const shadow = parseShadowDefinition(message);
  if (shadow) {
    push(shadow.shadowing);
    return names;
  }
  for (const part of parseFailedToResolveTypes(message)) push(part);
  for (const action of parseUndeclaredActions(message)?.uids ?? []) push(action.id);
  // serde-style messages: `unknown field \`foo\`, expected one of \`a\`, ...`.
  // Only the unknown field itself is a reference; the expected-field list is
  // vocabulary, not document content.
  const unknownField = /unknown field\s+`?([^`,\s]+)`?/.exec(message);
  if (unknownField?.[1]) push(unknownField[1]);
  const expectedFields = new Set<string>();
  const expected = /expected one of\s+(.+)$/.exec(message);
  if (expected?.[1]) {
    for (const field of backtickedNames(expected[1])) expectedFields.add(field);
  }
  for (const source of [message, help ?? '']) {
    for (const raw of backtickedNames(source)) {
      if (expectedFields.has(raw)) continue;
      const action = parseActionUid(raw);
      push(action ? action.id : raw);
    }
    for (const match of source.matchAll(/\b(?:type|name):\s*([A-Za-z_][\w:]*)/g)) {
      push(match[1]);
    }
  }
  return names;
}

/**
 * Error families whose messages name a schema symbol that exists in the JSON
 * document. Structural serde failures (`missing field`, `invalid type`, ...)
 * are deliberately absent: they name expected vocabulary, not document content.
 */
const JSON_REFERENCE_ERROR =
  /failed to resolve types?:|undeclared actions?:|cycle in common type references|illegally shadows|unknown field|is defined twice|has different values|have different parents|add ancestors/;

/**
 * Locates a schema reference name inside JSON schema text using the message's
 * symbol names. Returns a UTF-16 range covering the quoted string token.
 *
 * Name heuristics only apply to reference-style errors (see
 * `JSON_REFERENCE_ERROR`). JSON `sourceLocations` are name-relative, not
 * document offsets, so `_sourceLocations` is accepted for API compatibility
 * but never admits structural failures such as `missing field` or
 * `invalid type`, which stay at 1:1 instead of highlighting an unrelated
 * same-named string.
 */
export function locateJsonReference(
  text: string,
  message: string,
  help?: string | null,
  _sourceLocations?: Array<{ start: number; end: number }>,
): TextMatch | null {
  if (!JSON_REFERENCE_ERROR.test(message)) return null;
  for (const name of referencedJsonNames(message, help)) {
    const found = findJsonStringSpan(text, name);
    if (found) return found;
  }
  return null;
}

export function rangeDiagnostic(
  content: string,
  message: string,
  offset: number,
  length: number,
): CedarEditorDiagnostic {
  return { message, severity: 'error', ...rangeFromOffsets(content, offset, length) };
}
