import type { CedarNode, CedarNodeAttrs, CedarParseIssue, CedarToken, TextSpan } from './types.js';

/** Token cursor that hides comments while preserving original source spans. */
export class TokenCursor {
  readonly tokens: CedarToken[];
  index = 0;

  constructor(tokens: readonly CedarToken[]) {
    this.tokens = tokens.filter((token) => token.kind !== 'comment');
  }

  peek(offset = 0): CedarToken | undefined {
    return this.tokens[this.index + offset];
  }

  atEnd(): boolean {
    return this.index >= this.tokens.length;
  }

  advance(): CedarToken | undefined {
    const token = this.tokens[this.index];
    if (token) this.index += 1;
    return token;
  }

  previous(): CedarToken | undefined {
    return this.tokens[this.index - 1];
  }

  position(): number {
    return this.index;
  }

  restore(position: number): void {
    this.index = Math.max(0, Math.min(position, this.tokens.length));
  }
}

export interface CedarWordPath {
  name: string;
  segments: string[];
  start: number;
  end: number;
}

const ANNOTATION_STOP_WORDS = new Set([
  'permit',
  'forbid',
  'entity',
  'action',
  'type',
  'namespace',
  'external',
]);

function cleanAttrs(attrs: CedarNodeAttrs | undefined): CedarNodeAttrs | undefined {
  if (!attrs) return undefined;
  const cleaned: CedarNodeAttrs = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) cleaned[key] = value;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * Shared token helpers, node construction, issue collection, and annotation
 * parsing used by both the policy and schema parsers. Subclasses never throw;
 * malformed input is reported through `errors`.
 */
export class CedarParserBase {
  readonly text: string;
  readonly cursor: TokenCursor;
  readonly errors: CedarParseIssue[];

  protected constructor(text: string, tokens: readonly CedarToken[], errors: CedarParseIssue[]) {
    this.text = text;
    this.cursor = new TokenCursor(tokens);
    this.errors = [...errors];
  }

  protected peek(offset = 0): CedarToken | undefined {
    return this.cursor.peek(offset);
  }

  protected advance(): CedarToken | undefined {
    return this.cursor.advance();
  }

  protected atEnd(): boolean {
    return this.cursor.atEnd();
  }

  protected at(text: string): boolean {
    return this.peek()?.text === text;
  }

  protected atWord(word: string): boolean {
    const token = this.peek();
    return token?.kind === 'word' && token.text === word;
  }

  protected match(text: string): CedarToken | undefined {
    const token = this.peek();
    if (token?.text !== text) return undefined;
    return this.advance();
  }

  protected matchWord(word: string): CedarToken | undefined {
    const token = this.peek();
    if (token?.kind !== 'word' || token.text !== word) return undefined;
    return this.advance();
  }

  /** Offset of the next token, or end of text. Insertion point for missing tokens. */
  protected currentOffset(): number {
    return this.peek()?.span.start ?? this.text.length;
  }

  protected zeroSpanAtCurrent(): TextSpan {
    const position = this.currentOffset();
    return { start: position, end: position };
  }

  protected previousEnd(fallback = 0): number {
    return this.cursor.previous()?.span.end ?? fallback;
  }

  protected issue(message: string, span: TextSpan, code = 'parse-error'): void {
    this.errors.push({ message, span, code });
  }

  protected node(
    kind: string,
    start: number,
    end: number,
    children: CedarNode[] = [],
    attrs?: CedarNodeAttrs,
  ): CedarNode {
    const max = this.text.length;
    const safeStart = Math.max(0, Math.min(start, max));
    const safeEnd = Math.max(safeStart, Math.min(end, max));
    const result: CedarNode = {
      kind,
      span: { start: safeStart, end: safeEnd },
      text: this.text.slice(safeStart, safeEnd),
      children,
    };
    const cleaned = cleanAttrs(attrs);
    if (cleaned) result.attrs = cleaned;
    return result;
  }

  protected errorNode(
    message: string,
    start: number,
    end: number,
    children: CedarNode[] = [],
  ): CedarNode {
    return this.node('error', start, end, children, { message });
  }

  protected stringNode(token: CedarToken): CedarNode {
    return this.node('string', token.span.start, token.span.end, [], {
      value: token.value ?? '',
      unterminated: token.unterminated ? true : undefined,
    });
  }

  protected numberNode(token: CedarToken): CedarNode {
    const raw = token.text;
    return this.node('number', token.span.start, token.span.end, [], {
      value: Number(raw),
      raw,
    });
  }

  protected booleanNode(token: CedarToken, value: boolean): CedarNode {
    return this.node('boolean', token.span.start, token.span.end, [], { value });
  }

  /** Consumes `word ('::' word)*`; a trailing `::` is left for the caller. */
  protected consumeWordPath(): CedarWordPath | undefined {
    const first = this.peek();
    if (!first || first.kind !== 'word') return undefined;
    this.advance();
    const segments = [first.text];
    let last = first;
    while (this.at('::') && this.peek(1)?.kind === 'word') {
      this.advance();
      const segment = this.advance();
      if (!segment) break;
      segments.push(segment.text);
      last = segment;
    }
    return {
      name: segments.join('::'),
      segments,
      start: first.span.start,
      end: last.span.end,
    };
  }

  protected isAnnotationStop(token: CedarToken | undefined): boolean {
    if (!token) return true;
    if (token.kind === 'word' && ANNOTATION_STOP_WORDS.has(token.text)) return true;
    return token.text === '@' || token.text === '}' || token.text === ';' || token.text === '{';
  }

  /**
   * Parses zero or more `@name` / `@name("value")` annotations. The value, when
   * present, is also exposed as a child `string` node carrying the argument
   * span (used by annotation-argument completion).
   */
  protected parseAnnotations(): CedarNode[] {
    const annotations: CedarNode[] = [];
    while (this.at('@')) {
      const atToken = this.advance();
      if (!atToken) break;
      let end = atToken.span.end;
      let name = '';
      const nameToken = this.peek();
      if (nameToken?.kind === 'word') {
        this.advance();
        name = nameToken.text;
        end = nameToken.span.end;
      } else {
        this.issue(
          "Expected an annotation name after '@'",
          nameToken?.span ?? this.zeroSpanAtCurrent(),
          'expected-annotation-name',
        );
      }
      const children: CedarNode[] = [];
      let value: string | undefined;
      if (this.at('(')) {
        const open = this.advance();
        if (open) end = open.span.end;
        const valueToken = this.peek();
        if (valueToken?.kind === 'string') {
          this.advance();
          const stringNode = this.stringNode(valueToken);
          children.push(stringNode);
          value = valueToken.value ?? '';
          end = valueToken.span.end;
        } else {
          this.issue(
            'Expected a string annotation argument',
            valueToken?.span ?? this.zeroSpanAtCurrent(),
            'expected-annotation-value',
          );
        }
        if (this.at(')')) {
          const close = this.advance();
          if (close) end = close.span.end;
        } else {
          this.issue(
            "Unclosed annotation: expected ')'",
            this.zeroSpanAtCurrent(),
            'unclosed-delimiter',
          );
          while (!this.atEnd() && !this.at(')') && !this.isAnnotationStop(this.peek())) {
            const skipped = this.advance();
            if (skipped) end = skipped.span.end;
          }
          if (this.at(')')) {
            const close = this.advance();
            if (close) end = close.span.end;
          } else {
            end = Math.max(end, this.currentOffset());
          }
        }
      }
      annotations.push(this.node('annotation', atToken.span.start, end, children, { name, value }));
    }
    return annotations;
  }
}

/** Adds `parent` prefix to a simple name (empty prefix leaves the name unchanged). */
export function qualifyName(parent: string | undefined, name: string): string {
  return parent ? `${parent}::${name}` : name;
}
