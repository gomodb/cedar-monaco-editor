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

const ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  '0': '\0',
  '\\': '\\',
  '"': '"',
  "'": "'",
  '/': '/',
};

const HEX_DIGITS = /^[0-9a-fA-F]+$/;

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

/** Scans a double-quoted string starting at `start`, tolerating EOF/newlines. */
function scanString(text: string, start: number): ScannedString {
  let index = start + 1;
  let value = '';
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
    if (char !== '\\') {
      value += char;
      index += 1;
      continue;
    }
    const escape = text[index + 1];
    if (escape === undefined) {
      // A trailing backslash at EOF: keep it and stop as unterminated.
      value += '\\';
      index += 1;
      break;
    }
    if (escape === 'u') {
      if (text[index + 2] === '{') {
        const close = text.indexOf('}', index + 3);
        const hex = close === -1 ? '' : text.slice(index + 3, close);
        const codePoint = HEX_DIGITS.test(hex) ? Number.parseInt(hex, 16) : Number.NaN;
        if (close !== -1 && Number.isFinite(codePoint) && codePoint <= 0x10ffff) {
          value += String.fromCodePoint(codePoint);
          index = close + 1;
          continue;
        }
      } else {
        const hex = text.slice(index + 2, index + 6);
        if (hex.length === 4 && HEX_DIGITS.test(hex)) {
          value += String.fromCharCode(Number.parseInt(hex, 16));
          index += 6;
          continue;
        }
      }
      // Malformed unicode escape: keep the `u` and continue with the rest.
      value += 'u';
      index += 2;
      continue;
    }
    const decoded = ESCAPES[escape];
    // Unknown escapes are kept without the backslash so decoded values stay usable.
    value += decoded ?? escape;
    index += 2;
  }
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
