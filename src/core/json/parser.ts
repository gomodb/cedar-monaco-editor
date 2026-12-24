import { type JsonToken, tokenizeJson } from './lexer.js';
import { JSON_ISSUE_MESSAGES as M } from './messages.js';
import { openContainers } from './meta.js';
import type {
  JsonArrayNode,
  JsonDocument,
  JsonErrorNode,
  JsonNode,
  JsonObjectNode,
  JsonParseIssue,
  JsonPropertyNode,
  JsonStringNode,
  JsonTrailingComment,
  TextSpan,
} from './types.js';

/**
 * Tolerant JSON parser producing a positioned AST.
 *
 * It never throws on malformed input. Comments (`//`, `/* *\/`) are accepted as
 * trivia and are not reported; unclosed comments are reported. Recovery rules:
 * - Missing commas/colons are reported and parsing continues with the next
 *   plausible property/item.
 * - Trailing commas are reported once the matching `}`/`]` is seen.
 * - Stray tokens in value positions become `JsonErrorNode`s; stray tokens in
 *   key positions and after a completed value are reported and skipped.
 * - Unclosed strings/objects/arrays are reported and extend to end of input,
 *   or (for containers) to the mismatched closer that implicitly closed them.
 * - A mismatched `}`/`]` closes the current container implicitly (without
 *   consuming the closer) so an enclosing container can consume it.
 * - Leading garbage is skipped; if no value can be recovered the root is an
 *   `error` node. Extra root values/tokens are reported and ignored.
 */

const MAX_NESTING_DEPTH = 512;

function isValueStart(token: JsonToken): boolean {
  return (
    token.type === 'lbrace' ||
    token.type === 'lbracket' ||
    token.type === 'string' ||
    token.type === 'number' ||
    token.type === 'true' ||
    token.type === 'false' ||
    token.type === 'null'
  );
}

function describeToken(token: JsonToken): string {
  if (token.type === 'eof') return 'end of input';
  const raw = token.raw.length > 24 ? `${token.raw.slice(0, 24)}…` : token.raw;
  return `"${raw}"`;
}

class JsonParser {
  private readonly text: string;
  private readonly tokens: JsonToken[];
  private readonly issues: JsonParseIssue[];
  private readonly trailingComment?: JsonTrailingComment;
  private index = 0;
  private depth = 0;

  constructor(text: string) {
    const lexed = tokenizeJson(text);
    this.text = text;
    this.tokens = lexed.tokens;
    this.issues = lexed.issues;
    this.trailingComment = lexed.trailingComment;
  }

  parseDocument(): JsonDocument {
    let leadingStart: number | null = null;
    let leadingEnd = 0;
    while (!isValueStart(this.peek()) && this.peek().type !== 'eof') {
      const token = this.peek();
      if (leadingStart === null) leadingStart = token.span.start;
      leadingEnd = token.span.end;
      this.issue(`${M.unexpectedToken} ${describeToken(token)}`, token.span);
      this.advance();
    }

    let root: JsonNode | null = null;
    if (isValueStart(this.peek())) {
      root = this.parseValue();
    } else if (leadingStart !== null) {
      root = {
        kind: 'error',
        span: { start: leadingStart, end: leadingEnd },
        message: M.unexpectedToken,
      };
    }

    while (this.peek().type !== 'eof') {
      const token = this.peek();
      if (isValueStart(token)) {
        const start = token.span.start;
        const discarded = this.parseValue();
        this.issue(M.unexpectedTokenAfterRootValue, { start, end: discarded.span.end });
      } else {
        this.issue(`${M.unexpectedToken} ${describeToken(token)}`, token.span);
        this.advance();
      }
    }

    this.issues.sort(
      (left, right) => left.span.start - right.span.start || left.span.end - right.span.end,
    );
    return {
      text: this.text,
      root,
      errors: this.issues,
      ...(this.trailingComment ? { trailingComment: this.trailingComment } : {}),
    };
  }

  private peek(): JsonToken {
    return this.tokens[Math.min(this.index, this.tokens.length - 1)];
  }

  private advance(): JsonToken {
    const token = this.peek();
    if (token.type !== 'eof') this.index += 1;
    return token;
  }

  private issue(message: string, span: TextSpan): void {
    this.issues.push({ message, span: { start: span.start, end: span.end } });
  }

  private stringNode(token: JsonToken): JsonStringNode {
    return {
      kind: 'string',
      span: token.span,
      raw: token.raw,
      value: token.stringValue ?? '',
      terminated: token.terminated !== false,
    };
  }

  private parseValue(): JsonNode {
    const token = this.peek();
    switch (token.type) {
      case 'lbrace':
      case 'lbracket': {
        if (this.depth >= MAX_NESTING_DEPTH) return this.skipDeepContainer();
        this.depth += 1;
        try {
          return token.type === 'lbrace' ? this.parseObject() : this.parseArray();
        } finally {
          this.depth -= 1;
        }
      }
      case 'string': {
        this.advance();
        return this.stringNode(token);
      }
      case 'number': {
        this.advance();
        return {
          kind: 'number',
          span: token.span,
          raw: token.raw,
          value: token.numberValue ?? null,
        };
      }
      case 'true': {
        this.advance();
        return { kind: 'boolean', span: token.span, value: true };
      }
      case 'false': {
        this.advance();
        return { kind: 'boolean', span: token.span, value: false };
      }
      case 'null': {
        this.advance();
        return { kind: 'null', span: token.span };
      }
      default:
        return this.parseErrorValue();
    }
  }

  private parseErrorValue(): JsonErrorNode {
    const token = this.peek();
    if (token.type === 'eof') {
      return { kind: 'error', span: token.span, message: M.unexpectedEndOfInput };
    }
    const message = `${M.unexpectedToken} ${describeToken(token)}`;
    this.issue(message, token.span);
    this.advance();
    return { kind: 'error', span: token.span, message };
  }

  /** Consumes a too-deeply-nested container without recursing. */
  private skipDeepContainer(): JsonErrorNode {
    const open = this.advance();
    const start = open.span.start;
    let end = open.span.end;
    let depth = 1;
    while (depth > 0) {
      const token = this.peek();
      if (token.type === 'eof') {
        end = this.text.length;
        break;
      }
      if (token.type === 'lbrace' || token.type === 'lbracket') depth += 1;
      else if (token.type === 'rbrace' || token.type === 'rbracket') depth -= 1;
      end = token.span.end;
      this.advance();
    }
    const message = 'Maximum nesting depth exceeded';
    this.issue(message, { start, end });
    return { kind: 'error', span: { start, end }, message };
  }

  private parseObject(): JsonObjectNode {
    const open = this.advance();
    const properties: JsonPropertyNode[] = [];
    let unclosed = false;
    let end = this.text.length;
    let trailingComma: JsonToken | null = null;
    let expectKey = true;

    while (true) {
      const token = this.peek();
      if (token.type === 'eof') {
        unclosed = true;
        break;
      }
      if (token.type === 'rbrace') {
        if (trailingComma) this.issue(M.trailingComma, trailingComma.span);
        end = token.span.end;
        this.advance();
        break;
      }
      if (token.type === 'rbracket') {
        unclosed = true;
        end = token.span.start;
        break;
      }

      if (expectKey) {
        if (token.type !== 'string') {
          this.issue(M.expectedPropertyName, token.span);
          this.advance();
          trailingComma = null;
          continue;
        }
        properties.push(this.parseProperty());
        expectKey = false;
        trailingComma = null;
        continue;
      }

      if (token.type === 'comma') {
        trailingComma = token;
        this.advance();
        expectKey = true;
        continue;
      }
      if (token.type === 'string') {
        this.issue(M.expectedCommaOrClosingBrace, token.span);
        expectKey = true;
        continue;
      }
      this.issue(M.expectedCommaOrClosingBrace, token.span);
      this.skipStrayValue();
    }

    const node: JsonObjectNode = {
      kind: 'object',
      span: { start: open.span.start, end },
      properties,
    };
    if (unclosed) {
      this.issue(M.unclosedObject, { start: open.span.start, end });
      openContainers.add(node);
    }
    return node;
  }

  private skipStrayValue(): void {
    const token = this.peek();
    if (token.type === 'eof') return;
    if (isValueStart(token)) {
      this.parseValue();
      return;
    }
    this.advance();
  }

  private parseProperty(): JsonPropertyNode {
    const keyToken = this.advance();
    const key = this.stringNode(keyToken);
    let colon: TextSpan | undefined;
    let value: JsonNode | null = null;
    const next = this.peek();

    if (next.type === 'colon') {
      colon = this.advance().span;
      value = this.parsePropertyValue();
    } else if (next.type === 'eof') {
      // Incomplete property: the object reports the unclosed range.
    } else if (next.type === 'rbrace' || next.type === 'rbracket' || next.type === 'comma') {
      this.issue(M.expectedColon, next.span);
    } else {
      this.issue(M.expectedColon, next.span);
      if (isValueStart(next)) value = this.parseValue();
    }

    const end = value ? value.span.end : colon ? colon.end : key.span.end;
    const property: JsonPropertyNode = {
      kind: 'property',
      span: { start: key.span.start, end },
      key,
      keySpan: key.span,
      value,
    };
    if (colon) property.colon = colon;
    return property;
  }

  private parsePropertyValue(): JsonNode | null {
    const token = this.peek();
    if (token.type === 'eof') return null;
    if (token.type === 'comma' || token.type === 'rbrace' || token.type === 'rbracket') {
      this.issue(M.expectedValue, token.span);
      return null;
    }
    return this.parseValue();
  }

  private parseArray(): JsonArrayNode {
    const open = this.advance();
    const items: JsonNode[] = [];
    let unclosed = false;
    let end = this.text.length;
    let trailingComma: JsonToken | null = null;
    let expectValue = true;

    while (true) {
      const token = this.peek();
      if (token.type === 'eof') {
        unclosed = true;
        break;
      }
      if (token.type === 'rbracket') {
        if (trailingComma) this.issue(M.trailingComma, trailingComma.span);
        end = token.span.end;
        this.advance();
        break;
      }
      if (token.type === 'rbrace') {
        unclosed = true;
        end = token.span.start;
        break;
      }

      if (expectValue) {
        if (token.type === 'comma') {
          this.issue(M.expectedValue, token.span);
          this.advance();
          trailingComma = null;
          continue;
        }
        items.push(this.parseValue());
        expectValue = false;
        trailingComma = null;
        continue;
      }

      if (token.type === 'comma') {
        trailingComma = token;
        this.advance();
        expectValue = true;
        continue;
      }
      if (isValueStart(token)) {
        this.issue(M.expectedCommaOrClosingBracket, token.span);
        expectValue = true;
        continue;
      }
      this.issue(M.expectedCommaOrClosingBracket, token.span);
      this.advance();
    }

    const node: JsonArrayNode = {
      kind: 'array',
      span: { start: open.span.start, end },
      items,
    };
    if (unclosed) {
      this.issue(M.unclosedArray, { start: open.span.start, end });
      openContainers.add(node);
    }
    return node;
  }
}

/**
 * Parses arbitrary JSON-like text into a positioned, error-tolerant AST.
 * Never throws. Errors are collected in `errors`; valid JSON produces none.
 */
const jsonCache = new Map<string, JsonDocument>();
const MAX_JSON_CACHE = 8;

export function parseJsonDocument(text: string): JsonDocument {
  const cached = jsonCache.get(text);
  if (cached) return cached;
  const document = new JsonParser(text).parseDocument();
  jsonCache.set(text, document);
  while (jsonCache.size > MAX_JSON_CACHE) {
    const oldest = jsonCache.keys().next().value;
    if (oldest === undefined) break;
    jsonCache.delete(oldest);
  }
  return document;
}
