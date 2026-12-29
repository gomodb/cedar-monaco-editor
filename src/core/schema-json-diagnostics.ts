import type { CedarEditorDiagnostic } from '../types.js';
import type { JsonNode, JsonParseIssue } from './json/index.js';
import { JSON_ISSUE_MESSAGES, parseJsonDocument } from './json/index.js';
import {
  byteOffsetToUtf16,
  errorMessage,
  firstLineDiagnostics,
  parseActionUid,
  prefixSchemaMessage,
  rangeDiagnostic,
  type TextMatch,
} from './schema-diagnostics.js';

/**
 * Exact message cedar-wasm throws when `checkParseSchemaJsonStr` detects
 * duplicate object keys. cedar-wasm exposes no structured code for this case,
 * so the positioner matches this one constant; tests import it too so
 * production and assertions cannot drift from the wasm wording.
 */
export const DUPLICATE_JSON_KEY_MESSAGE =
  'expected a schema in the Cedar or JSON policy format (with no duplicate keys)';

type Schema = import('@cedar-policy/cedar-wasm').Schema;

/** Raised when a JSON schema value is valid JSON but not a plain JSON object. */
export class InvalidSchemaValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSchemaValueError';
  }
}

export function isJsonSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeJsonValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'sequence';
  switch (typeof value) {
    case 'string': {
      const truncated = value.length > 40 ? `${value.slice(0, 40)}…` : value;
      return `string ${JSON.stringify(truncated)}`;
    }
    case 'number':
      return Number.isInteger(value) ? `integer \`${value}\`` : `floating point \`${value}\``;
    case 'boolean':
      return `boolean \`${value}\``;
    default:
      return typeof value;
  }
}

export function invalidSchemaValueMessage(value: unknown): string {
  return `failed to parse schema from JSON: invalid type: ${describeJsonValue(value)}, expected a map`;
}

/**
 * Parses a JSON schema string and requires it to decode to a non-null plain
 * object. Raw JSON strings and `cedarJson` values share this guard so arrays,
 * strings, numbers, and null are rejected identically instead of being handed
 * to cedar-wasm (which would treat JSON strings as Cedar-format text).
 */
export function parseJsonSchemaValue(value: string): Schema {
  const parsed: unknown = JSON.parse(value);
  if (!isJsonSchemaObject(parsed)) {
    throw new InvalidSchemaValueError(invalidSchemaValueMessage(parsed));
  }
  return parsed as Schema;
}

function keyContentRange(text: string, start: number, end: number): TextMatch {
  if (text[start] === '"') {
    const closes = end > start + 1 && text[end - 1] === '"';
    return {
      offset: start + 1,
      length: Math.max(0, (closes ? end - 1 : end) - (start + 1)),
    };
  }
  return { offset: start, length: end - start };
}

/** Locates a qualified entity/action declaration in JSON schema text. */
export function jsonTargetMatch(text: string, target: string): TextMatch | null {
  const action = parseActionUid(target);
  let namespace: string;
  let name: string;
  if (action) {
    namespace = action.namespace;
    name = action.id;
  } else {
    const separator = target.lastIndexOf('::');
    namespace = separator === -1 ? '' : target.slice(0, separator);
    name = separator === -1 ? target : target.slice(separator + 2);
  }
  // Non-action targets can name entity types or common types (e.g. a shadowing
  // common-type declaration); actions only live under `actions`.
  const sections = action ? ['actions'] : ['entityTypes', 'commonTypes'];
  const document = parseJsonDocument(text);
  const root = document.root;
  if (!root || root.kind !== 'object') return null;
  const namespaceProperty = root.properties.find((property) => property.key.value === namespace);
  if (!namespaceProperty || namespaceProperty.value?.kind !== 'object') return null;
  const namespaceProperties = new Map(
    namespaceProperty.value.properties.map((property) => [property.key.value, property]),
  );
  for (const section of sections) {
    const sectionProperty = namespaceProperties.get(section);
    if (!sectionProperty || sectionProperty.value?.kind !== 'object') continue;
    let found: TextMatch | null = null;
    for (const property of sectionProperty.value.properties) {
      if (property.key.value !== name) continue;
      found = keyContentRange(text, property.keySpan.start, property.keySpan.end);
    }
    if (found) return found;
  }
  return null;
}

function diagnosticFromLineColumn(
  content: string,
  message: string,
  line: number,
  column: number,
): CedarEditorDiagnostic {
  const lines = content.split('\n');
  const lineIndex = Math.max(0, Math.min(lines.length - 1, line - 1));
  // cedar-wasm reports 1-based UTF-8 byte columns; strip a trailing CR before
  // clamping and convert the byte column into UTF-16 code units.
  const lineText = (lines[lineIndex] ?? '').replace(/\r$/, '');
  const maxColumn = lineText.length + 1;
  const startLineNumber = lineIndex + 1;
  const utf16Column = byteOffsetToUtf16(lineText, Math.max(0, column - 1)) + 1;
  const startColumn = Math.max(1, Math.min(utf16Column, maxColumn));
  const endColumn = Math.min(maxColumn, startColumn + 1);
  return {
    message,
    severity: 'error',
    startLineNumber,
    startColumn,
    endLineNumber: startLineNumber,
    endColumn,
  };
}

/** True for the outermost "container was never closed" AST issues. */
function isUnclosedContainerIssue(issue: JsonParseIssue): boolean {
  return (
    issue.message === JSON_ISSUE_MESSAGES.unclosedObject ||
    issue.message === JSON_ISSUE_MESSAGES.unclosedArray
  );
}

function pickMostSpecificIssue(candidates: JsonParseIssue[]): JsonParseIssue | null {
  let best: JsonParseIssue | null = null;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const candidateSpan = candidate.span.end - candidate.span.start;
    const bestSpan = best.span.end - best.span.start;
    if (
      candidateSpan < bestSpan ||
      (candidateSpan === bestSpan && candidate.span.start > best.span.start)
    ) {
      best = candidate;
    }
  }
  return best;
}

function issueDiagnostic(
  content: string,
  message: string,
  issue: JsonParseIssue,
): CedarEditorDiagnostic {
  return rangeDiagnostic(content, message, issue.span.start, issue.span.end - issue.span.start);
}

/**
 * Extracts the engine's UTF-16 position from a `JSON.parse` error message:
 * V8 reports `at position N` and, on newer Node versions, a redundant
 * `(line X column Y)` suffix (both UTF-16 code units). Older V8 wording only
 * has a position; some errors ("Unexpected end of JSON input") have neither.
 */
function engineOffsetFromMessage(content: string, message: string): number | null {
  const trimmed = message.trimEnd();
  // Anchor to the message tail so quoted input snippets (Node includes them in
  // `Unexpected token ...` messages) cannot spoof a position like "at position 9".
  const position = /at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(trimmed);
  if (position?.[1]) {
    const offset = Number(position[1]);
    if (Number.isFinite(offset)) return Math.max(0, Math.min(content.length, offset));
  }
  const lineColumn = /\(line (\d+) column (\d+)\)$/.exec(trimmed);
  if (!lineColumn?.[1] || !lineColumn[2]) return null;
  const line = Number(lineColumn[1]);
  const column = Number(lineColumn[2]);
  if (!Number.isFinite(line) || !Number.isFinite(column)) return null;
  const lines = content.split('\n');
  const lineIndex = Math.max(0, Math.min(lines.length - 1, line - 1));
  let offset = 0;
  for (let index = 0; index < lineIndex; index += 1) offset += lines[index]!.length + 1;
  const lineText = (lines[lineIndex] ?? '').replace(/\r$/, '');
  return Math.min(content.length, offset + Math.max(0, Math.min(column - 1, lineText.length)));
}

function enginePositionDiagnostic(
  content: string,
  message: string,
  offset: number,
): CedarEditorDiagnostic {
  // Mark the offending character; at end of input the range is zero-width.
  return rangeDiagnostic(content, message, offset, offset < content.length ? 1 : 0);
}

/**
 * JSON content syntax errors: positioned from the most specific tolerant-AST
 * error, falling back to V8's own position for comments/JSONC (which the
 * tolerant parser treats as trivia) and for outer unclosed containers where
 * marking the whole document would be misleading.
 */
export function jsonParseDiagnostics(error: unknown, content: string): CedarEditorDiagnostic[] {
  const message = errorMessage(error);
  const document = parseJsonDocument(content);
  const issues = document.errors;
  const engineOffset = engineOffsetFromMessage(content, message);
  const specific = issues.filter((issue) => !isUnclosedContainerIssue(issue));

  if (issues.length === 0) {
    if (engineOffset !== null) return [enginePositionDiagnostic(content, message, engineOffset)];
    return firstLineDiagnostics(message);
  }

  if (engineOffset !== null) {
    // Prefer an error whose span covers the engine position (exact or EOF).
    const covering = specific.filter(
      (issue) => issue.span.start <= engineOffset && engineOffset <= issue.span.end,
    );
    const coveringIssue = pickMostSpecificIssue(covering);
    if (coveringIssue) return [issueDiagnostic(content, message, coveringIssue)];
    // An AST error that starts before the engine position is a more specific
    // earlier issue (e.g. a trailing comma before a comment).
    const earlier = specific.filter((issue) => issue.span.start <= engineOffset);
    const earlierIssue = pickMostSpecificIssue(earlier);
    if (earlierIssue) return [issueDiagnostic(content, message, earlierIssue)];
    // Specific errors all begin after the engine position: the tolerant parser
    // skipped comments/trivia and landed later, so trust the engine's position.
    // This also anchors container-only failures at the missing closer instead
    // of highlighting the entire document.
    return [enginePositionDiagnostic(content, message, engineOffset)];
  }

  const specificIssue = pickMostSpecificIssue(specific);
  if (specificIssue) return [issueDiagnostic(content, message, specificIssue)];
  // No engine position and only unclosed containers: anchor at the end of the
  // unclosed span (where the missing closer belongs) rather than the whole span.
  const container = pickMostSpecificIssue(issues);
  if (!container) return firstLineDiagnostics(message);
  return [rangeDiagnostic(content, message, Math.min(content.length, container.span.end), 0)];
}

interface DuplicateJsonKey {
  offset: number;
  length: number;
}

function collectDuplicateKeys(node: JsonNode | null, found: DuplicateJsonKey[]): void {
  if (!node) return;
  if (node.kind === 'object') {
    const seen = new Set<string>();
    for (const property of node.properties) {
      const key = property.key.value;
      if (seen.has(key)) {
        found.push({
          offset: property.keySpan.start,
          length: Math.max(1, property.keySpan.end - property.keySpan.start),
        });
      } else {
        seen.add(key);
      }
      collectDuplicateKeys(property.value, found);
    }
    return;
  }
  if (node.kind === 'array') {
    for (const item of node.items) collectDuplicateKeys(item, found);
  }
}

/** Locates the first duplicate object key in source order (tolerant AST). */
function findDuplicateJsonKey(content: string): DuplicateJsonKey | null {
  const document = parseJsonDocument(content);
  const found: DuplicateJsonKey[] = [];
  collectDuplicateKeys(document.root, found);
  if (found.length === 0) return null;
  found.sort((left, right) => left.offset - right.offset);
  return found[0]!;
}

/**
 * Positions thrown `checkParseSchemaJsonStr` errors (JSON syntax errors with
 * line/column, duplicate keys located through the tolerant AST, or a 1:1
 * fallback) with a `Schema:` message prefix.
 */
export function jsonSchemaSyntaxDiagnostics(
  content: string,
  message: string,
): CedarEditorDiagnostic[] {
  const schemaMessage = prefixSchemaMessage(message);
  if (message.includes(DUPLICATE_JSON_KEY_MESSAGE)) {
    const duplicate = findDuplicateJsonKey(content);
    if (duplicate) {
      return [rangeDiagnostic(content, schemaMessage, duplicate.offset, duplicate.length)];
    }
    return firstLineDiagnostics(schemaMessage);
  }
  const lineColumn = /line (\d+) column (\d+)/.exec(message);
  if (lineColumn) {
    return [
      diagnosticFromLineColumn(
        content,
        schemaMessage,
        Number(lineColumn[1]),
        Number(lineColumn[2]),
      ),
    ];
  }
  return firstLineDiagnostics(schemaMessage);
}
