import { decodeCedarStringContent } from './strings.js';
import type { CedarParseIssue, CedarToken, CedarTokenKind } from './types.js';

const TWO_CHAR_PUNCT = new Set(['::', '==', '!=', '<=', '>=', '&&', '||']);
const ONE_CHAR_PUNCT = new Set([
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ',',
  '.',
  ':',
  ';',
  '@',
  '=',
  '<',
  '>',
  '+',
  '-',
  '*',
  '!',
  '?',
]);

export interface CedarLexResult {
  tokens: CedarToken[];
  errors: CedarParseIssue[];
}

function isWhitespace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

function isWordStart(char: string | undefined): boolean {
  if (char === undefined) return false;
  return char === '_' || (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z');
}

function isWordPart(char: string | undefined): boolean {
  return isWordStart(char) || isDigit(char);
}

interface ScannedString {
  token: CedarToken;
  unterminated: boolean;
}

/**
 * Scans a double-quoted string starting at `start`, tolerating EOF/newlines.
 * Only the literal boundaries are found here; escape values are decoded by the
 * shared `decodeCedarStringContent` so lexer token values and schema target
 * matching agree on action ids (`\xHH`, `\u{...}`, `\uXXXX`, `\'`, `\0`, ...).
 */
function scanString(text: string, start: number): ScannedString {
  let index = start + 1;
  let terminated = false;
  while (index < text.length) {
    const char = text[index];
    if (char === undefined) break;
    if (char === '"') {
      terminated = true;
      index += 1;
      break;
    }
    if (char === '\n' || char === '\r') break;
    if (char === '\\') {
      // A trailing backslash at EOF is kept as literal content; anything else
      // (including an escaped quote or newline) belongs to the string body.
      if (text[index + 1] === undefined) {
        index += 1;
        break;
      }
      index += 2;
      continue;
    }
    index += 1;
  }
  const contentEnd = terminated ? index - 1 : index;
  const value = decodeCedarStringContent(text.slice(start + 1, contentEnd));
  const unterminated = !terminated;
  const token: CedarToken = {
    kind: 'string',
    text: text.slice(start, index),
    value,
    span: { start, end: index },
  };
  if (unterminated) token.unterminated = true;
  return { token, unterminated };
}

function scanNumber(text: string, start: number): CedarToken {
  let index = start;
  while (isDigit(text[index])) index += 1;
  if (text[index] === '.' && isDigit(text[index + 1])) {
    index += 1;
    while (isDigit(text[index])) index += 1;
  }
  if (text[index] === 'e' || text[index] === 'E') {
    let exponent = index + 1;
    if (text[exponent] === '+' || text[exponent] === '-') exponent += 1;
    if (isDigit(text[exponent])) {
      index = exponent;
      while (isDigit(text[index])) index += 1;
    }
  }
  return {
    kind: 'number',
    text: text.slice(start, index),
    value: text.slice(start, index),
    span: { start, end: index },
  };
}

function singleCharToken(kind: CedarTokenKind, text: string, start: number): CedarToken {
  return { kind, text, span: { start, end: start + 1 } };
}

/**
 * Lexes Cedar policy/schema text. Never throws: unknown characters become
 * `unknown` tokens, unterminated strings/comments become tokens flagged
 * `unterminated` plus parse issues. Comments are included in the token list.
 */
export function lexCedarWithIssues(text: string): CedarLexResult {
  const tokens: CedarToken[] = [];
  const errors: CedarParseIssue[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }
    const next = text[index + 1];
    if (char === '/' && next === '/') {
      const start = index;
      index += 2;
      while (index < text.length && text[index] !== '\n' && text[index] !== '\r') index += 1;
      tokens.push({ kind: 'comment', text: text.slice(start, index), span: { start, end: index } });
      continue;
    }
    if (char === '/' && next === '*') {
      const start = index;
      index += 2;
      let closed = false;
      while (index < text.length) {
        if (text[index] === '*' && text[index + 1] === '/') {
          index += 2;
          closed = true;
          break;
        }
        index += 1;
      }
      const token: CedarToken = {
        kind: 'comment',
        text: text.slice(start, index),
        span: { start, end: index },
      };
      if (!closed) {
        token.unterminated = true;
        errors.push({
          message: 'Unterminated block comment',
          span: { start, end: index },
          code: 'unterminated-comment',
        });
      }
      tokens.push(token);
      continue;
    }
    if (char === '"') {
      const { token, unterminated } = scanString(text, index);
      tokens.push(token);
      if (unterminated) {
        errors.push({
          message: 'Unterminated string literal',
          span: token.span,
          code: 'unterminated-string',
        });
      }
      index = token.span.end;
      continue;
    }
    if (isDigit(char)) {
      const token = scanNumber(text, index);
      tokens.push(token);
      index = token.span.end;
      continue;
    }
    if (isWordStart(char)) {
      const start = index;
      index += 1;
      while (isWordPart(text[index])) index += 1;
      tokens.push({ kind: 'word', text: text.slice(start, index), span: { start, end: index } });
      continue;
    }
    if (next !== undefined && TWO_CHAR_PUNCT.has(char + next)) {
      tokens.push({ kind: 'punct', text: char + next, span: { start: index, end: index + 2 } });
      index += 2;
      continue;
    }
    if (ONE_CHAR_PUNCT.has(char)) {
      tokens.push(singleCharToken('punct', char, index));
      index += 1;
      continue;
    }
    tokens.push(singleCharToken('unknown', char, index));
    index += 1;
  }
  return { tokens, errors };
}

/** Lexes Cedar text into tokens (comments included). */
export function lexCedar(text: string): CedarToken[] {
  return lexCedarWithIssues(text).tokens;
}

/**
 * Returns the token containing `offset` (character under the cursor), or, for
 * an unterminated string / block comment / line comment, the token ending at
 * `offset` so end-of-line and end-of-input cursors count as inside it.
 */
export function tokenAtOffset(
  tokens: readonly CedarToken[],
  offset: number,
): CedarToken | undefined {
  if (offset < 0) return undefined;
  for (const token of tokens) {
    if (offset >= token.span.start && offset < token.span.end) return token;
  }
  for (const token of tokens) {
    if (offset !== token.span.end) continue;
    if (token.kind !== 'string' && token.kind !== 'comment') continue;
    if (token.unterminated || token.text.startsWith('//')) return token;
  }
  return undefined;
}

/** True when the cursor is inside a string literal or comment. */
export function isInsideStringOrComment(tokens: readonly CedarToken[], offset: number): boolean {
  const token = tokenAtOffset(tokens, offset);
  return token?.kind === 'string' || token?.kind === 'comment';
}
