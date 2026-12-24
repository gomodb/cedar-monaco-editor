import { JSON_ISSUE_MESSAGES, type JsonDocument, parseJsonDocument } from '../core/json/index.js';
import type { CedarEditorDiagnostic } from '../types.js';
import type { CedarQuickFix } from './cedar-quick-fixes.js';

const JSON_CLOSER_TITLE = 'Insert missing closing characters';
const JSON_COMMA_TITLE = 'Insert missing comma';

/**
 * Computes closing quotes/brackets needed to finish a truncated JSON document
 * from tolerant AST unclosed-container/string errors. Containers that were
 * implicitly closed by a mismatched closer are not at EOF and are not part of
 * the append-at-EOF suffix.
 */
function missingJsonTail(document: JsonDocument): string | null {
  const suffixParts: string[] = [];
  // `Unclosed string` is only emitted by the lexer after scanning to end of
  // input; the EOF guard below is meaningful only for container errors, which
  // can end at an earlier mismatched closer.
  const hasUnclosedString = document.errors.some(
    (issue) => issue.message === JSON_ISSUE_MESSAGES.unclosedString,
  );
  if (hasUnclosedString) {
    let trailingBackslashes = 0;
    for (
      let index = document.text.length - 1;
      index >= 0 && document.text[index] === '\\';
      index -= 1
    ) {
      trailingBackslashes += 1;
    }
    // A lone trailing backslash must be escaped before the closing quote.
    suffixParts.push(trailingBackslashes % 2 === 1 ? '\\"' : '"');
  }
  const closers = document.errors
    .filter(
      (issue) =>
        issue.span.end === document.text.length &&
        (issue.message === JSON_ISSUE_MESSAGES.unclosedObject ||
          issue.message === JSON_ISSUE_MESSAGES.unclosedArray),
    )
    .sort((a, b) => b.span.start - a.span.start)
    .map((issue) => (issue.message === JSON_ISSUE_MESSAGES.unclosedObject ? '}' : ']'));
  suffixParts.push(...closers);
  return suffixParts.length > 0 ? suffixParts.join('') : null;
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
      issue.message !== JSON_ISSUE_MESSAGES.expectedCommaOrClosingBrace &&
      issue.message !== JSON_ISSUE_MESSAGES.expectedCommaOrClosingBracket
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

  const suffix = missingJsonTail(document);
  if (suffix) {
    fixes.push({
      title: `${JSON_CLOSER_TITLE} (\`${suffix}\`)`,
      edits: [{ start: text.length, end: text.length, text: suffix }],
    });
  }
  return fixes;
}
