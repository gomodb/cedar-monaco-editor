import { JSON_ISSUE_MESSAGES, type JsonDocument, parseJsonDocument } from '../core/json/index.js';
import type { CedarEditorDiagnostic } from '../types.js';
import type { CedarQuickFix } from './cedar-quick-fixes.js';

const JSON_CLOSER_TITLE = 'Insert missing closing characters';
const JSON_REPAIR_TITLE = 'Repair mismatched closing characters';
const JSON_REMOVE_STRAY_TITLE = 'Remove stray closing character';
const JSON_REMOVE_COMMENT_TITLE = 'Remove trailing comment';
const JSON_COMMA_TITLE = 'Insert missing comma';

interface JsonTailPlan {
  edits: CedarQuickFix['edits'];
  label: string;
}

interface JsonRootStrayCloser {
  start: number;
  end: number;
  char: '}' | ']';
}

/**
 * Finds closers the parser skipped after the root value. The tolerant parser
 * stops a container at a mismatched closer and leaves later closers at the root
 * as `Unexpected token "}"`/`"]"` errors; these are safe to replace or remove
 * once missing closers have been inserted.
 */
function rootStrayClosers(document: JsonDocument): JsonRootStrayCloser[] {
  const root = document.root;
  if (!root || root.kind === 'error') return [];
  const text = document.text;
  const seen = new Set<number>();
  const stray: JsonRootStrayCloser[] = [];
  for (const issue of document.errors) {
    if (issue.span.start < root.span.end) continue;
    if (issue.span.end !== issue.span.start + 1) continue;
    const char = text[issue.span.start];
    if (char !== '}' && char !== ']') continue;
    if (issue.message !== `${JSON_ISSUE_MESSAGES.unexpectedToken} "${char}"`) continue;
    if (seen.has(issue.span.start)) continue;
    seen.add(issue.span.start);
    stray.push({ start: issue.span.start, end: issue.span.end, char });
  }
  return stray.sort((left, right) => left.start - right.start);
}

/**
 * Computes closing quotes/brackets needed to finish a truncated JSON document
 * from tolerant AST unclosed-container/string errors. EOF containers are
 * appended (inner→outer). Containers implicitly closed by a mismatched closer
 * are repaired by inserting the missing closer before that closer.
 *
 * When `includeTrailingComment` is true, EOF closers are placed after a newline
 * for a trailing line comment or a `*\/` terminator for an unclosed block
 * comment, so they never land inside comment text.
 */
function missingJsonTail(
  document: JsonDocument,
  includeTrailingComment: boolean,
): JsonTailPlan | null {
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
  if (includeTrailingComment && document.trailingComment) {
    if (document.trailingComment.kind === 'block') {
      // An unclosed block comment needs a terminator even when no closers are
      // appended at EOF.
      eof = `*/${eof}`;
    } else if (eof) {
      // Line comments run to EOF; put EOF closers on the next line.
      eof = `\n${eof}`;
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
 * Applies root-level stray-closer repair to a tail plan. A closer inserted at
 * the first stray position replaces that closer (e.g. `[[1}` inserts `]]` at
 * the `}` position), while any additional stray closers are removed.
 */
function repairTailEdits(
  plan: JsonTailPlan | null,
  stray: JsonRootStrayCloser[],
): CedarQuickFix['edits'] {
  const edits = plan ? plan.edits.map((edit) => ({ ...edit })) : [];
  if (stray.length === 0) return edits;
  const first = stray[0];
  const index = edits.findIndex((edit) => edit.start === first.start && edit.end === first.start);
  const inserted = index >= 0 ? edits[index].text : '';
  if (index >= 0) {
    edits.splice(index, 1);
    edits.push({ start: first.start, end: first.end, text: inserted });
  } else {
    edits.push({ start: first.start, end: first.end, text: '' });
  }
  for (const extra of stray.slice(1)) {
    edits.push({ start: extra.start, end: extra.end, text: '' });
  }
  return edits;
}

function describeEdits(text: string, edits: CedarQuickFix['edits']): string {
  return [...edits]
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map((edit) => {
      const removed = text.slice(edit.start, edit.end);
      if (!removed) return `insert \`${edit.text}\``;
      if (!edit.text) return `remove \`${removed}\``;
      return `replace \`${removed}\` with \`${edit.text}\``;
    })
    .join('; ');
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

  const stray = rootStrayClosers(document);
  const tail = missingJsonTail(document, true);
  if (tail || stray.length > 0) {
    const edits = repairTailEdits(tail, stray);
    if (edits.length > 0) {
      let title = '';
      if (stray.length > 0) {
        if (tail) {
          title = `${JSON_REPAIR_TITLE} (${describeEdits(text, edits)})`;
        } else {
          const suffix = stray.length > 1 ? 's' : '';
          title = `${JSON_REMOVE_STRAY_TITLE}${suffix} (\`${stray.map((item) => item.char).join('')}\`)`;
        }
      } else if (tail) {
        title = `${JSON_CLOSER_TITLE} (\`${tail.label}\`)`;
      }
      if (title) fixes.push({ title, edits });
    }
  }

  const trailing = document.trailingComment;
  if (trailing) {
    // Comments are trivial for the tolerant AST but not valid strict JSON.
    // Offer a second candidate that drops the trailing comment so worker JSON
    // validation (JSON.parse) can accept the repaired document.
    const tailWithoutComment = missingJsonTail(document, false);
    const structural: CedarQuickFix['edits'] = repairTailEdits(tailWithoutComment, stray);
    const edits = [...structural, { start: trailing.start, end: text.length, text: '' }];
    let title = JSON_REMOVE_COMMENT_TITLE;
    if (tailWithoutComment) {
      title += ' and insert missing closing characters';
    } else if (stray.length > 0) {
      title += ' and remove stray closing characters';
    }
    fixes.push({ title, edits });
  }
  return fixes;
}
