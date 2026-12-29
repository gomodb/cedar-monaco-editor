/**
 * Range and insertion helpers for JSON completion. In-string completions
 * replace the string content (or the whole literal for unterminated strings
 * and booleans) instead of only Monaco's word range. Extracted from
 * `json-intelligence.ts` so each module stays under the repository's per-file
 * size guard.
 */

import type { languages } from 'monaco-editor';

import type { JsonCompletionContext } from './json-context.js';
import { escapeStringContent } from './json-schema-data.js';

function positionAtOffset(text: string, offset: number): { lineNumber: number; column: number } {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  let lineNumber = 1;
  let lineStart = 0;
  for (let index = 0; index < safeOffset; index += 1) {
    // A lone `\r` is a line break too, but CRLF counts once (at its `\n`) so
    // offsets already match Monaco's line mapping for CRLF documents.
    if (text[index] === '\n' || (text[index] === '\r' && text[index + 1] !== '\n')) {
      lineNumber += 1;
      lineStart = index + 1;
    }
  }
  return { lineNumber, column: safeOffset - lineStart + 1 };
}

/** Converts UTF-16 source offsets to a Monaco completion range. */
function completionRangeBetween(
  text: string,
  startOffset: number,
  endOffset: number,
): languages.CompletionItem['range'] {
  const start = positionAtOffset(text, Math.min(startOffset, endOffset));
  const end = positionAtOffset(text, Math.max(startOffset, endOffset));
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

/**
 * In-string completions replace the whole string content so typed prefixes
 * such as `App::Us` are not duplicated. Unterminated strings replace from the
 * opening quote through the caret so closing quotes can be inserted while
 * text after the caret is preserved. Non-string completions keep Monaco's word
 * range from the provider.
 */
export function completionRangeForContext(
  context: JsonCompletionContext,
  text: string,
  offset: number,
  fallback: languages.CompletionItem['range'],
): languages.CompletionItem['range'] {
  const span = context.stringSpan;
  if (!context.inString || !span) return fallback;
  if (span.terminated) {
    const start = span.start + 1;
    return completionRangeBetween(text, start, Math.max(start, span.end - 1));
  }
  // An unterminated literal's lexer span reaches end of input, so stop at the
  // caret and leave any following text (for example trailing `}}`) intact.
  return completionRangeBetween(text, span.start, Math.max(span.start, Math.min(offset, span.end)));
}

/**
 * Finalizes completion items inside an unterminated string literal. Such a
 * literal starts at the opening quote, so content-only insertion would leave
 * the quote unclosed; replace from the opening quote through the caret with a
 * closed, JSON-escaped string and preserve text after the caret. Terminated
 * strings keep their content-only contract. Boolean items already replace the
 * whole token with an unquoted boolean, so callers skip them.
 */
export function finalizeCompletionItems(
  items: languages.CompletionItem[],
  context: JsonCompletionContext,
  text: string,
  offset: number,
  range: languages.CompletionItem['range'],
): languages.CompletionItem[] {
  const span = context.stringSpan;
  if (!context.inString || !span || span.terminated) return items;
  // Monaco filters against the text from the replacement range start (the
  // opening quote) to the cursor, so filterText includes that quote and any
  // leading whitespace typed inside the literal.
  const leading = /^\s*/.exec(text.slice(span.start + 1, Math.min(offset, span.end)))?.[0] ?? '';
  return items.map((item) => {
    const label = typeof item.label === 'string' ? item.label : item.label.label;
    return {
      ...item,
      insertText: JSON.stringify(label),
      filterText: `"${leading}${escapeStringContent(label)}`,
      range,
    };
  });
}

export function booleanItems(
  context: JsonCompletionContext,
  text: string,
  offset: number,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  // JSON booleans are inserted unquoted. Inside a string literal the whole
  // token (including its quotes) is replaced, because inserting an unquoted
  // boolean between quotes would produce the string `"true"`.
  const span = context.inString ? context.stringSpan : undefined;
  // An unterminated string's lexer span reaches end of input, so replacing it
  // wholesale would delete everything after the caret (for example the
  // closing braces of the document). Clamp it to the caret like other
  // in-string completions; terminated tokens still replace through the closing
  // quote.
  const tokenRange = span
    ? completionRangeBetween(
        text,
        span.start,
        span.terminated ? span.end : Math.max(span.start, Math.min(offset, span.end)),
      )
    : range;
  // Monaco filters by the text from the range start to the cursor, which for a
  // whole-token in-string replacement includes the opening quote. Keep the
  // filter text aligned with that word so booleans are not filtered out.
  const filterPrefix = span ? `"${/^\s*/.exec(text.slice(span.start + 1, offset))?.[0] ?? ''}` : '';
  return ['true', 'false'].map((value, index) => ({
    label: value,
    kind: kinds.Value,
    insertText: value,
    filterText: `${filterPrefix}${value}`,
    detail: 'boolean',
    range: tokenRange,
    sortText: `3_${index.toString().padStart(3, '0')}`,
  }));
}
