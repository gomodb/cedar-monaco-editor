import { lexCedarWithIssues } from './lexer.js';
import { SchemaBlockParser } from './schema-block.js';
import type { CedarDocument, CedarNode, CedarParseIssue, CedarToken } from './types.js';

class SchemaParser extends SchemaBlockParser {
  constructor(text: string, tokens: readonly CedarToken[], errors: CedarParseIssue[]) {
    super(text, tokens, errors);
  }

  parseSchema(): CedarNode {
    const declarations = this.parseSchemaBlock(undefined, false);
    return this.node('schema', 0, this.text.length, declarations);
  }
}

const schemaCache = new Map<string, CedarDocument>();
const MAX_SCHEMA_CACHE = 8;

/**
 * Parses Cedar textual schema text into a tolerant CST. Never throws; malformed
 * and incomplete input yields partial declarations plus `errors`. Results are
 * cached by source text so completion/declaration/hover queries share a parse.
 */
export function parseSchema(text: string): CedarDocument {
  const cached = schemaCache.get(text);
  if (cached) return cached;
  const { tokens, errors: lexErrors } = lexCedarWithIssues(text);
  const errors: CedarParseIssue[] = [...lexErrors];
  let root: CedarNode;
  try {
    const parser = new SchemaParser(text, tokens, lexErrors);
    root = parser.parseSchema();
    errors.splice(0, errors.length, ...parser.errors);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push({
      message: `Internal parser error: ${message}`,
      span: { start: 0, end: text.length },
      code: 'internal-error',
    });
    root = { kind: 'schema', span: { start: 0, end: text.length }, text, children: [] };
  }
  errors.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end);
  const document: CedarDocument = { kind: 'schema', text, root, tokens, errors };
  schemaCache.set(text, document);
  while (schemaCache.size > MAX_SCHEMA_CACHE) {
    const oldest = schemaCache.keys().next().value;
    if (oldest === undefined) break;
    schemaCache.delete(oldest);
  }
  return document;
}
