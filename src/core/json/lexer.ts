import { JSON_ISSUE_MESSAGES as M } from './messages.js';
import type { JsonParseIssue, JsonTrailingComment, TextSpan } from './types.js';

/**
 * Internal tolerant JSON lexer. It never throws: malformed strings, numbers,
 * and comments are reported as issues and best-effort tokens are still emitted.
 * Whitespace and comments (`//`, `/* *\/`) are skipped as trivia.
 */

export type JsonTokenType =
  | 'lbrace'
  | 'rbrace'
  | 'lbracket'
  | 'rbracket'
  | 'colon'
  | 'comma'
  | 'string'
  | 'number'
  | 'true'
  | 'false'
  | 'null'
  | 'unknown'
  | 'eof';

export interface JsonToken {
  type: JsonTokenType;
  span: TextSpan;
  raw: string;
  /** Decoded content of a string token. */
  stringValue?: string;
  /** False when a string token reached end of input before its closing quote. */
  terminated?: boolean;
  /** Numeric value of a number token; null when invalid or out of range. */
  numberValue?: number | null;
}

export interface JsonLexResult {
  tokens: JsonToken[];
  issues: JsonParseIssue[];
  trailingComment?: JsonTrailingComment;
}

const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const HEX_PATTERN = /^[0-9a-fA-F]{4}$/;

export function isJsonWhitespace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9';
}

function isWordStart(char: string): boolean {
  return (
    (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_' || char === '$'
  );
}

function isWordPart(char: string): boolean {
  return isWordStart(char) || isDigit(char);
}

function decodeEscape(
  text: string,
  index: number,
  value: string,
  issues: JsonParseIssue[],
): {
  value: string;
  nextIndex: number;
} {
  const length = text.length;
  const next = text[index + 1];
  if (next === undefined) {
    // Dangling backslash at end of input: keep it as content; the string is
    // reported as unclosed by the caller.
    return { value: `${value}\\`, nextIndex: length };
  }
  switch (next) {
    case '"':
      return { value: `${value}"`, nextIndex: index + 2 };
    case '\\':
      return { value: `${value}\\`, nextIndex: index + 2 };
    case '/':
      return { value: `${value}/`, nextIndex: index + 2 };
    case 'b':
      return { value: `${value}\b`, nextIndex: index + 2 };
    case 'f':
      return { value: `${value}\f`, nextIndex: index + 2 };
    case 'n':
      return { value: `${value}\n`, nextIndex: index + 2 };
    case 'r':
      return { value: `${value}\r`, nextIndex: index + 2 };
    case 't':
      return { value: `${value}\t`, nextIndex: index + 2 };
    case 'u': {
      const hex = text.slice(index + 2, index + 6);
      if (HEX_PATTERN.test(hex)) {
        return {
          value: `${value}${String.fromCharCode(Number.parseInt(hex, 16))}`,
          nextIndex: index + 6,
        };
      }
      issues.push({
        message: M.invalidUnicodeEscapeSequence,
        span: { start: index, end: Math.min(length, index + 6) },
      });
      // Keep the `u` and following characters as literal content so partial
      // input still produces a useful decoded value.
      return { value: `${value}u`, nextIndex: index + 2 };
    }
    default:
      issues.push({
        message: M.invalidEscapeSequence,
        span: { start: index, end: Math.min(length, index + 2) },
      });
      return { value: `${value}${next}`, nextIndex: index + 2 };
  }
}

function scanStringToken(text: string, start: number, issues: JsonParseIssue[]): JsonToken {
  const length = text.length;
  let index = start + 1;
  let value = '';
  let terminated = false;
  while (index < length) {
    const char = text[index];
    if (char === '"') {
      terminated = true;
      index += 1;
      break;
    }
    if (char === '\\') {
      const decoded = decodeEscape(text, index, value, issues);
      value = decoded.value;
      index = decoded.nextIndex;
      continue;
    }
    if (char.charCodeAt(0) < 0x20) {
      issues.push({
        message: M.unescapedControlCharacter,
        span: { start: index, end: index + 1 },
      });
    }
    value += char;
    index += 1;
  }
  if (!terminated) {
    issues.push({ message: M.unclosedString, span: { start, end: index } });
  }
  return {
    type: 'string',
    span: { start, end: index },
    raw: text.slice(start, index),
    stringValue: value,
    terminated,
  };
}

function scanNumberToken(text: string, start: number, issues: JsonParseIssue[]): JsonToken {
  let index = start;
  if (text[index] === '-') index += 1;
  while (isDigit(text[index])) index += 1;
  if (text[index] === '.') {
    index += 1;
    while (isDigit(text[index])) index += 1;
  }
  if (text[index] === 'e' || text[index] === 'E') {
    index += 1;
    if (text[index] === '+' || text[index] === '-') index += 1;
    while (isDigit(text[index])) index += 1;
  }
  const raw = text.slice(start, index);
  let numberValue: number | null = null;
  if (!NUMBER_PATTERN.test(raw)) {
    issues.push({ message: M.invalidNumber, span: { start, end: index } });
  } else {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) numberValue = parsed;
    else issues.push({ message: M.numberOutOfRange, span: { start, end: index } });
  }
  return { type: 'number', span: { start, end: index }, raw, numberValue };
}

/**
 * Tokenizes `text` into significant tokens plus an `eof` token. Comments and
 * whitespace do not produce tokens; an unclosed block comment produces an issue.
 */
export function tokenizeJson(text: string): JsonLexResult {
  const tokens: JsonToken[] = [];
  const issues: JsonParseIssue[] = [];
  const length = text.length;
  let index = 0;
  let trailingComment: JsonTrailingComment | undefined;

  while (index < length) {
    const char = text[index];
    if (isJsonWhitespace(char)) {
      index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      const start = index;
      index += 2;
      while (index < length && text[index] !== '\n' && text[index] !== '\r') index += 1;
      if (index >= length) trailingComment = { kind: 'line', start };
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const start = index;
      const close = text.indexOf('*/', index + 2);
      if (close === -1) {
        issues.push({ message: M.unclosedComment, span: { start: index, end: length } });
        trailingComment = { kind: 'block', start };
        index = length;
        continue;
      }
      index = close + 2;
      continue;
    }
    if (char === '{') {
      tokens.push({ type: 'lbrace', span: { start: index, end: index + 1 }, raw: char });
      index += 1;
      continue;
    }
    if (char === '}') {
      tokens.push({ type: 'rbrace', span: { start: index, end: index + 1 }, raw: char });
      index += 1;
      continue;
    }
    if (char === '[') {
      tokens.push({ type: 'lbracket', span: { start: index, end: index + 1 }, raw: char });
      index += 1;
      continue;
    }
    if (char === ']') {
      tokens.push({ type: 'rbracket', span: { start: index, end: index + 1 }, raw: char });
      index += 1;
      continue;
    }
    if (char === ':') {
      tokens.push({ type: 'colon', span: { start: index, end: index + 1 }, raw: char });
      index += 1;
      continue;
    }
    if (char === ',') {
      tokens.push({ type: 'comma', span: { start: index, end: index + 1 }, raw: char });
      index += 1;
      continue;
    }
    if (char === '"') {
      const token = scanStringToken(text, index, issues);
      tokens.push(token);
      index = token.span.end;
      continue;
    }
    if (char === '-' || isDigit(char)) {
      const token = scanNumberToken(text, index, issues);
      tokens.push(token);
      index = token.span.end;
      continue;
    }
    if (isWordStart(char)) {
      let end = index + 1;
      while (end < length && isWordPart(text[end])) end += 1;
      const raw = text.slice(index, end);
      const type: JsonTokenType =
        raw === 'true' ? 'true' : raw === 'false' ? 'false' : raw === 'null' ? 'null' : 'unknown';
      tokens.push({ type, span: { start: index, end: end }, raw });
      index = end;
      continue;
    }
    tokens.push({ type: 'unknown', span: { start: index, end: index + 1 }, raw: char });
    index += 1;
  }

  tokens.push({ type: 'eof', span: { start: length, end: length }, raw: '' });
  return { tokens, issues, ...(trailingComment ? { trailingComment } : {}) };
}
