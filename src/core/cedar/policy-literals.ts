import { CedarParserBase } from './parser.js';
import type { CedarNode, CedarToken } from './types.js';

const EXPRESSION_STOP_PUNCT = new Set([')', ']', '}', ',', ';', ':', '@']);
const EXPRESSION_STOP_WORDS = new Set(['permit', 'forbid', 'when', 'unless', 'then', 'else']);

/**
 * Literal/grouping expression parsing (parentheses, sets, records, argument
 * lists) shared with the precedence parser in `policy-expression.ts`.
 */
export abstract class PolicyLiteralParser extends CedarParserBase {
  protected abstract parseExpression(minPrecedence?: number): CedarNode | undefined;

  /** Tokens that cannot start or continue an expression; closers, separators, policy boundaries. */
  protected isExpressionStop(token: CedarToken | undefined): boolean {
    if (!token) return true;
    if (EXPRESSION_STOP_PUNCT.has(token.text)) return true;
    if (token.kind !== 'word' || !EXPRESSION_STOP_WORDS.has(token.text)) return false;
    // `when::"id"` / `when::Type` is a valid UID/type path, not a boundary keyword.
    return this.peek(1)?.text !== '::';
  }

  protected parseParenExpression(): CedarNode {
    const open = this.advance()!;
    const inner = this.parseExpression();
    if (!inner) {
      this.issue(
        'Expected an expression inside parentheses',
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-expression',
      );
    }
    let end = inner?.span.end ?? open.span.end;
    if (this.at(')')) {
      end = this.advance()!.span.end;
    } else {
      this.issue(
        "Unclosed parenthesized expression: expected ')'",
        this.zeroSpanAtCurrent(),
        'unclosed-delimiter',
      );
      end = Math.max(end, this.currentOffset());
      while (!this.atEnd() && !this.at(')') && !this.isExpressionStop(this.peek())) {
        end = this.advance()!.span.end;
      }
      if (this.at(')')) {
        end = this.advance()!.span.end;
      }
    }
    return this.node('paren', open.span.start, end, inner ? [inner] : []);
  }

  protected parseSetLiteral(): CedarNode {
    const open = this.advance()!;
    const children: CedarNode[] = [];
    let end = open.span.end;
    for (;;) {
      if (this.at(']')) {
        end = this.advance()!.span.end;
        break;
      }
      const token = this.peek();
      if (!token || this.isExpressionStop(token)) {
        this.issue(
          "Unclosed set literal: expected ']'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.text === ',') {
        this.issue("Unexpected ',' in set literal", token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      const before = this.cursor.position();
      const item = this.parseExpression();
      if (item) {
        children.push(item);
        end = item.span.end;
      }
      if (this.cursor.position() === before) {
        this.issue(`Expected a set element, found '${token.text}'`, token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      if (this.at(',')) {
        end = this.advance()!.span.end;
        continue;
      }
      if (this.at(']')) continue;
      const next = this.peek();
      if (!next || this.isExpressionStop(next)) {
        this.issue(
          "Unclosed set literal: expected ']'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      this.issue("Expected ',' or ']' in set literal", next.span, 'expected-token');
    }
    return this.node('set', open.span.start, end, children);
  }

  protected parseRecordLiteral(): CedarNode {
    const open = this.advance()!;
    const entries: CedarNode[] = [];
    let end = open.span.end;
    for (;;) {
      if (this.at('}')) {
        end = this.advance()!.span.end;
        break;
      }
      const token = this.peek();
      if (!token || this.isExpressionStop(token)) {
        this.issue(
          "Unclosed record literal: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.text === ',') {
        this.issue("Unexpected ',' in record literal", token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      if (token.kind !== 'word' && token.kind !== 'string') {
        const message = `Expected a record key, found '${token.text}'`;
        this.issue(message, token.span, 'unexpected-token');
        entries.push(this.errorNode(message, token.span.start, token.span.end));
        this.advance();
        end = token.span.end;
        continue;
      }
      this.advance();
      const name = token.kind === 'string' ? (token.value ?? '') : token.text;
      let entryEnd = token.span.end;
      let value: CedarNode | undefined;
      if (this.at(':')) {
        entryEnd = this.advance()!.span.end;
        const valueToken = this.peek();
        if (valueToken && !this.isExpressionStop(valueToken)) {
          const before = this.cursor.position();
          value = this.parseExpression();
          if (value) {
            entryEnd = value.span.end;
          } else if (this.cursor.position() === before) {
            const message = "Expected a record value after ':'";
            this.issue(message, valueToken.span, 'expected-expression');
            value = this.errorNode(message, valueToken.span.start, valueToken.span.end);
            this.advance();
            entryEnd = valueToken.span.end;
          }
        } else {
          const position = this.currentOffset();
          const message = "Expected a record value after ':'";
          this.issue(message, valueToken?.span ?? this.zeroSpanAtCurrent(), 'expected-expression');
          value = this.errorNode(message, position, position);
          entryEnd = position;
        }
      } else {
        this.issue(
          "Expected ':' after record key",
          this.peek()?.span ?? this.zeroSpanAtCurrent(),
          'expected-token',
        );
      }
      entries.push(
        this.node('recordEntry', token.span.start, entryEnd, value ? [value] : [], { name }),
      );
      end = Math.max(end, entryEnd);
      if (this.at(',')) {
        end = this.advance()!.span.end;
        continue;
      }
      if (this.at('}')) continue;
      const next = this.peek();
      if (!next || this.isExpressionStop(next)) {
        this.issue(
          "Unclosed record literal: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      this.issue("Expected ',' or '}' in record literal", next.span, 'expected-token');
    }
    return this.node('record', open.span.start, end, entries);
  }

  /** Parses `(arg, ...)`; the current token must be `(`. */
  protected parseArguments(): { children: CedarNode[]; end: number } {
    const open = this.advance()!;
    const args: CedarNode[] = [];
    let end = open.span.end;
    for (;;) {
      if (this.at(')')) {
        end = this.advance()!.span.end;
        break;
      }
      const token = this.peek();
      if (!token || this.isExpressionStop(token)) {
        this.issue(
          "Unclosed argument list: expected ')'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.text === ',') {
        this.issue("Unexpected ',' in argument list", token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      const before = this.cursor.position();
      const arg = this.parseExpression();
      if (arg) {
        args.push(arg);
        end = arg.span.end;
      }
      if (this.cursor.position() === before) {
        this.issue(`Expected an argument, found '${token.text}'`, token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      if (this.at(',')) {
        end = this.advance()!.span.end;
        continue;
      }
      if (this.at(')')) continue;
      const next = this.peek();
      if (!next || this.isExpressionStop(next)) {
        this.issue(
          "Unclosed argument list: expected ')'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      this.issue("Expected ',' or ')' in argument list", next.span, 'expected-token');
    }
    return { children: args, end };
  }
}
