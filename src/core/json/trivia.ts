/**
 * Shared JSONC trivia scanning: string literals plus `//` line comments and
 * `/* *\/` block comments. The tolerant tokenizer, cursor helpers,
 * comment-offset checks, schema reference diagnostics, and JSON-vs-Cedar
 * content detection all reuse these scanners so they agree on escapes, line
 * endings (CR/LF and U+2028/U+2029), and unclosed comments or strings.
 * `skipJsonTrivia` documents the deliberately tolerant whitespace rule used by
 * reference scanning.
 */

export interface JsonStringScan {
  /** Offset of the opening quote. */
  start: number;
  /** Offset after the closing quote, or end of input when unterminated. */
  end: number;
  terminated: boolean;
}

export interface JsonCommentScan {
  kind: 'line' | 'block';
  /** Offset of the `//` or `/*` opener. */
  start: number;
  /**
   * End offset: after `*\/` for a closed block comment, at CR/LF or end of
   * input for a line comment, after a terminating U+2028/U+2029 for a line
   * comment (the strict JSON lexer/cursor do not treat those separators as
   * whitespace, so the span absorbs them), and end of input for an unclosed
   * block comment.
   */
  end: number;
  /** False only for a block comment that reaches end of input without `*\/`. */
  closed: boolean;
  /**
   * True only when the span includes its terminating U+2028/U+2029 (line
   * comments absorb those separators). False when a line comment stops before
   * CR/LF, reaches end of input, or for any block comment. Comment-offset
   * checks use this flag instead of re-reading the span's last code unit.
   */
  terminatorIncluded: boolean;
}

/** Scans a JSON string literal beginning at `start` (the opening quote). */
export function scanJsonString(text: string, start: number): JsonStringScan {
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2;
      continue;
    }
    if (text[index] === '"') return { start, end: index + 1, terminated: true };
    index += 1;
  }
  return { start, end: text.length, terminated: false };
}

/** Scans a JSONC comment beginning at `start`, or returns null for other text. */
export function scanJsonComment(text: string, start: number): JsonCommentScan | null {
  if (text[start] !== '/') return null;
  if (text[start + 1] === '/') {
    let end = start + 2;
    let terminatorIncluded = false;
    while (end < text.length && text[end] !== '\n' && text[end] !== '\r') {
      // JavaScript/TypeScript line comments also end at U+2028/U+2029. Unlike
      // CR/LF, those separators are not strict JSON whitespace, so include them
      // in the span: the JSON lexer/cursor reuse this scanner and would
      // otherwise surface an unknown token between the comment and the next
      // key/value.
      if (text[end] === '\u2028' || text[end] === '\u2029') {
        end += 1;
        terminatorIncluded = true;
        break;
      }
      end += 1;
    }
    return { kind: 'line', start, end, closed: true, terminatorIncluded };
  }
  if (text[start + 1] === '*') {
    const close = text.indexOf('*/', start + 2);
    if (close === -1) {
      return { kind: 'block', start, end: text.length, closed: false, terminatorIncluded: false };
    }
    return { kind: 'block', start, end: close + 2, closed: true, terminatorIncluded: false };
  }
  return null;
}

/**
 * Whitespace tolerated by the tolerant JSON/JSONC scanners below. This is
 * intentionally the broader ECMAScript `\s` set (including form feed and
 * Unicode spaces), not the strict JSON lexical whitespace used by the JSON
 * lexer and cursor: schema diagnostics still search hand-edited/JSONC-like
 * text, so the two trivia users and `schemaSourceFormat` agree on `\s`.
 * Trivia never includes strings; only whitespace and comments are skipped.
 * The pattern is hoisted so per-character checks do not allocate a fresh regex.
 */
const JSON_TRIVIA_WHITESPACE = /\s/;

function isJsonTriviaWhitespace(char: string): boolean {
  return JSON_TRIVIA_WHITESPACE.test(char);
}

/**
 * Skips JSON/JSONC trivia (tolerated whitespace plus `//` and block comments)
 * starting at `start` and returns the index of the next non-trivia character.
 * A line comment stops before CR/LF (so CRLF works) or absorbs a terminating
 * U+2028/U+2029; an unclosed block comment runs to end of input. Returns
 * `start` when no trivia begins there.
 */
export function skipJsonTrivia(text: string, start: number): number {
  const length = text.length;
  let index = start;
  while (index < length) {
    if (isJsonTriviaWhitespace(text[index]!)) {
      index += 1;
      continue;
    }
    const comment = scanJsonComment(text, index);
    if (!comment) break;
    index = comment.end;
  }
  return index;
}

/**
 * True when `offset` falls inside a `//` line comment or `/* *\/` block
 * comment. Scans only up to `offset`, skipping comments and complete string
 * literals with the shared scanners above.
 */
export function isJsonCommentOffset(text: string, offset: number): boolean {
  const length = text.length;
  let index = 0;
  while (index < length) {
    if (index >= offset) return false;
    if (text[index] === '"') {
      const string = scanJsonString(text, index);
      if (!string.terminated || string.end > offset) return false;
      index = string.end;
      continue;
    }
    const comment = scanJsonComment(text, index);
    if (comment) {
      if (comment.kind === 'line') {
        // U+2028/U+2029 are included in the comment span, so the separator
        // itself (the last span code unit) belongs to the comment while the
        // following character does not. CR/LF stay outside the span and a
        // caret at CR still belongs to the comment.
        if (
          offset > comment.start &&
          (comment.terminatorIncluded ? offset < comment.end : offset <= comment.end)
        ) {
          return true;
        }
        // Skip the line ending so a comment on the next line is scanned too.
        index = comment.terminatorIncluded || comment.end >= length ? comment.end : comment.end + 1;
      } else {
        if (
          offset > comment.start &&
          (comment.closed ? offset < comment.end : offset <= comment.end)
        ) {
          return true;
        }
        index = comment.end;
      }
      continue;
    }
    index += 1;
  }
  return false;
}
