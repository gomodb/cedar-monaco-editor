import { parseJsonDocument } from '../core/json/index.js';
import type { CedarEditorDiagnostic } from '../types.js';
import type { CedarQuickFix } from './cedar-quick-fixes.js';

const JSON_CLOSER_TITLE = 'Insert missing closing characters';
const JSON_COMMA_TITLE = 'Insert missing comma';

/**
 * Computes closing quotes/brackets needed to finish a truncated JSON document.
 * Returns null when the delimiters are balanced (including unterminated strings
 * handled below).
 */
function missingJsonTail(text: string): string | null {
  const stack: string[] = [];
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === '{') {
      stack.push('}');
    } else if (char === '[') {
      stack.push(']');
    } else if (char === '}' || char === ']') {
      if (stack[stack.length - 1] === char) stack.pop();
    }
  }

  let suffix = '';
  if (inString) {
    let trailingBackslashes = 0;
    for (let index = text.length - 1; index >= 0 && text[index] === '\\'; index -= 1) {
      trailingBackslashes += 1;
    }
    // A lone trailing backslash must be escaped before the closing quote.
    suffix += trailingBackslashes % 2 === 1 ? '\\"' : '"';
  }
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    suffix += stack[index];
  }
  return suffix.length > 0 ? suffix : null;
}

/**
 * Builds candidate quick fixes for truncated JSON. Candidates are verified by
 * the JSON editor's worker validation before being offered.
 */
export function buildJsonQuickFixes(
  text: string,
  diagnostics: CedarEditorDiagnostic[],
): CedarQuickFix[] {
  if (diagnostics.length === 0) return [];
  const fixes: CedarQuickFix[] = [];
  const seen = new Set<number>();
  const document = parseJsonDocument(text);
  for (const issue of document.errors) {
    if (
      issue.message !== 'Expected comma or closing brace' &&
      issue.message !== 'Expected comma or closing bracket'
    ) {
      continue;
    }
    const position = issue.span.start;
    if (position <= 0 || position >= text.length || seen.has(position)) continue;
    if (text.slice(0, position).trimEnd().endsWith(',')) continue;
    seen.add(position);
    fixes.push({
      title: JSON_COMMA_TITLE,
      edits: [{ start: position, end: position, text: ',' }],
    });
  }

  const suffix = missingJsonTail(text);
  if (suffix) {
    fixes.push({
      title: `${JSON_CLOSER_TITLE} (\`${suffix}\`)`,
      edits: [{ start: text.length, end: text.length, text: suffix }],
    });
  }
  return fixes;
}
