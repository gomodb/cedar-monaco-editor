import { JSON_ISSUE_MESSAGES, type JsonDocument, parseJsonDocument } from '../core/json/index.js';
import type { CedarEditorDiagnostic } from '../types.js';
import type { CedarQuickFix } from './cedar-quick-fixes.js';

const JSON_CLOSER_TITLE = 'Insert missing closing characters';
const JSON_COMMA_TITLE = 'Insert missing comma';

interface JsonTailPlan {
  edits: CedarQuickFix['edits'];
  label: string;
}

/**
 * Computes closing quotes/brackets needed to finish a truncated JSON document
 * from tolerant AST unclosed-container/string errors. EOF containers are
 * appended (inner→outer). Containers implicitly closed by a mismatched closer
 * are repaired by inserting the missing closer before that closer; the quick
 * fix is still worker-verified, so candidates that leave a stray closer are
 * rejected.
 */
function missingJsonTail(document: JsonDocument): JsonTailPlan | null {
  const inserts = new Map<number, string>();
  const add = (position: number, text: string): void => {
    if (text) inserts.set(position, (inserts.get(position) ?? '') + text);
  };
  // `Unclosed string` is only emitted by the lexer after scanning to end of
  // input; the EOF guard below is meaningful only for container errors, which
  // can end at an earlier mismatched closer.
  const hasUnclosedString = document.errors.some(
    (issue) => issue.message === JSON_ISSUE_MESSAGES.unclosedString,
  );
  let eof = '';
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
    eof += trailingBackslashes % 2 === 1 ? '\\"' : '"';
  }
  const containers = document.errors
    .filter(
      (issue) =>
        issue.message === JSON_ISSUE_MESSAGES.unclosedObject ||
        issue.message === JSON_ISSUE_MESSAGES.unclosedArray,
    )
    .map((issue) => ({
      start: issue.span.start,
      end: issue.span.end,
      closer: issue.message === JSON_ISSUE_MESSAGES.unclosedObject ? '}' : ']',
    }))
    .sort((a, b) => b.start - a.start);
  for (const container of containers) {
    if (container.end === document.text.length) {
      eof += container.closer;
    } else {
      add(container.end, container.closer);
    }
  }
  if (eof) add(document.text.length, eof);
  if (inserts.size === 0) return null;
  const ordered = [...inserts.entries()].sort((a, b) => a[0] - b[0]);
  return {
    edits: ordered.map(([position, text]) => ({
      start: position,
      end: position,
      text,
    })),
    label: ordered.map(([, text]) => text).join(''),
  };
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

  const tail = missingJsonTail(document);
  if (tail) {
    fixes.push({
      title: `${JSON_CLOSER_TITLE} (\`${tail.label}\`)`,
      edits: tail.edits,
    });
  }
  return fixes;
}
