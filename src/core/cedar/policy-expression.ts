import type { CedarWordPath } from './parser.js';
import { PolicyLiteralParser } from './policy-literals.js';
import type { CedarNode, CedarNodeAttrs, CedarToken } from './types.js';

/** Binary operator precedence (higher binds tighter); `has`/`like`/`is`/`in` are relations. */
const BINARY_PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 3,
  '<=': 3,
  '>': 3,
  '>=': 3,
  in: 3,
  has: 3,
  like: 3,
  is: 3,
  '+': 4,
  '-': 4,
  '*': 5,
};

/**
 * Precedence-climbing expression parser for Cedar policies.
 *
 * Node kinds: `binary`, `unary`, `paren`, `attribute`, `methodCall`, `call`,
 * `if`, `entityUid`, `actionUid`, `templateSlot`, `entityType`, `string`,
 * `number`, `boolean`, `identifier`, `set`, `record`, `recordEntry`, `error`.
 */
export class PolicyExpressionParser extends PolicyLiteralParser {
  protected parseExpression(minPrecedence = 0): CedarNode | undefined {
    let left = this.parseUnary();
    if (!left) return undefined;
    for (;;) {
      const operator = this.peekBinaryOperator();
      if (!operator || operator.precedence < minPrecedence) break;
      this.advance();
      if (operator.name === 'is') {
        left = this.parseIsExpression(left, operator.precedence);
        continue;
      }
      if (operator.name === 'has') {
        left = this.parseHasExpression(left);
        continue;
      }
      const right = this.parseExpression(operator.precedence + 1);
      if (!right) {
        const position = this.currentOffset();
        const message = `Expected an expression after '${operator.name}'`;
        this.issue(message, this.zeroSpanAtCurrent(), 'expected-expression');
        left = this.node(
          'binary',
          left.span.start,
          position,
          [left, this.errorNode(message, position, position)],
          { operator: operator.name },
        );
        continue;
      }
      left = this.node('binary', left.span.start, right.span.end, [left, right], {
        operator: operator.name,
      });
    }
    return left;
  }

  private peekBinaryOperator(): { name: string; precedence: number } | undefined {
    const token = this.peek();
    if (!token) return undefined;
    if (token.kind !== 'punct' && token.kind !== 'word') return undefined;
    const precedence = BINARY_PRECEDENCE[token.text];
    return precedence === undefined ? undefined : { name: token.text, precedence };
  }

  /** `left is Type [in rhs]`: binary node; children `[left, entityType, rhs?]`. */
  private parseIsExpression(left: CedarNode, precedence: number): CedarNode {
    const typeNode = this.parseEntityTypeNode();
    if (!typeNode) {
      const position = this.currentOffset();
      const message = "Expected an entity type after 'is'";
      this.issue(message, this.zeroSpanAtCurrent(), 'expected-type-name');
      return this.node(
        'binary',
        left.span.start,
        position,
        [left, this.errorNode(message, position, position)],
        { operator: 'is' },
      );
    }
    const typeName = typeNode.attrs?.name;
    const attrs: CedarNodeAttrs = {
      operator: 'is',
      entityType: typeof typeName === 'string' ? typeName : undefined,
    };
    const children = [left, typeNode];
    let end = typeNode.span.end;
    if (this.atWord('in')) {
      this.advance();
      const membership = this.parseExpression(precedence + 1);
      if (membership) {
        children.push(membership);
        end = membership.span.end;
      } else {
        const position = this.currentOffset();
        const message = "Expected an expression after 'in'";
        this.issue(message, this.zeroSpanAtCurrent(), 'expected-expression');
        children.push(this.errorNode(message, position, position));
        end = position;
      }
      attrs.membership = 'in';
    }
    return this.node('binary', left.span.start, end, children, attrs);
  }

  /** `left has attr|"attr"`: binary node with `name`; right is identifier or string. */
  private parseHasExpression(left: CedarNode): CedarNode {
    const attrToken = this.peek();
    let right: CedarNode | undefined;
    let name: string | undefined;
    if (attrToken?.kind === 'word') {
      this.advance();
      name = attrToken.text;
      right = this.node('identifier', attrToken.span.start, attrToken.span.end, [], { name });
    } else if (attrToken?.kind === 'string') {
      this.advance();
      name = attrToken.value ?? '';
      right = this.stringNode(attrToken);
    }
    if (!right || name === undefined) {
      const position = this.currentOffset();
      const message = "Expected an attribute name after 'has'";
      this.issue(message, this.zeroSpanAtCurrent(), 'expected-attribute-name');
      return this.node(
        'binary',
        left.span.start,
        position,
        [left, this.errorNode(message, position, position)],
        { operator: 'has' },
      );
    }
    return this.node('binary', left.span.start, right.span.end, [left, right], {
      operator: 'has',
      name,
    });
  }

  private parseUnary(): CedarNode | undefined {
    const token = this.peek();
    if (!token) return undefined;
    if (token.text === '!' || token.text === '-') {
      this.advance();
      const operand = this.parseUnary();
      if (!operand) {
        const position = this.currentOffset();
        const message = `Expected an expression after '${token.text}'`;
        this.issue(message, this.zeroSpanAtCurrent(), 'expected-expression');
        return this.node(
          'unary',
          token.span.start,
          position,
          [this.errorNode(message, position, position)],
          { operator: token.text },
        );
      }
      return this.node('unary', token.span.start, operand.span.end, [operand], {
        operator: token.text,
      });
    }
    return this.parsePostfix();
  }

  private parsePostfix(): CedarNode | undefined {
    let expression = this.parsePrimary();
    if (!expression) return undefined;
    for (;;) {
      if (!this.at('.')) break;
      const dot = this.advance()!;
      const nameToken = this.peek();
      if (nameToken?.kind === 'word') {
        this.advance();
        if (this.at('(')) {
          const args = this.parseArguments();
          expression = this.node(
            'methodCall',
            expression.span.start,
            args.end,
            [expression, ...args.children],
            { name: nameToken.text },
          );
        } else {
          expression = this.node(
            'attribute',
            expression.span.start,
            nameToken.span.end,
            [expression],
            { name: nameToken.text },
          );
        }
        continue;
      }
      const position = this.currentOffset();
      this.issue(
        "Expected an attribute or method name after '.'",
        nameToken?.span ?? this.zeroSpanAtCurrent(),
        'expected-attribute-name',
      );
      expression = this.node(
        'attribute',
        expression.span.start,
        Math.max(dot.span.end, position),
        [expression],
        { name: '' },
      );
    }
    return expression;
  }

  private parsePrimary(): CedarNode | undefined {
    const token = this.peek();
    if (!token || this.isExpressionStop(token)) return undefined;
    if (token.kind === 'string') {
      this.advance();
      return this.stringNode(token);
    }
    if (token.kind === 'number') {
      this.advance();
      return this.numberNode(token);
    }
    if (token.kind === 'word') return this.parseWordPrimary();
    if (token.text === '(') return this.parseParenExpression();
    if (token.text === '[') return this.parseSetLiteral();
    if (token.text === '{') return this.parseRecordLiteral();
    if (token.text === '?') return this.parseTemplateSlotNode();
    const message = `Unexpected token '${token.text}' in expression`;
    this.issue(message, token.span, 'unexpected-token');
    this.advance();
    return this.errorNode(message, token.span.start, token.span.end);
  }

  private parseWordPrimary(): CedarNode {
    const token = this.peek()!;
    if ((token.text === 'true' || token.text === 'false') && this.peek(1)?.text !== '::') {
      this.advance();
      return this.booleanNode(token, token.text === 'true');
    }
    if (token.text === 'if' && this.peek(1)?.text !== '::') return this.parseIfExpression();
    const uid = this.tryParseUidNode();
    if (uid) return uid;
    const path = this.consumeWordPath()!;
    if (this.at('::')) {
      const colon = this.advance()!;
      return this.incompleteUidNode(path, colon);
    }
    if (path.segments.length === 1 && this.at('(')) {
      const args = this.parseArguments();
      return this.node('call', path.start, args.end, args.children, { name: path.name });
    }
    return this.node('identifier', path.start, path.end, [], {
      name: path.name,
      qualified: path.segments.length > 1 ? true : undefined,
    });
  }

  /** `if condition then expression else expression` (lowest-precedence form). */
  private parseIfExpression(): CedarNode {
    const keyword = this.advance()!;
    let end = keyword.span.end;
    const condition = this.parseExpression();
    let conditionNode: CedarNode;
    if (!condition) {
      const position = this.currentOffset();
      this.issue(
        "Expected an expression after 'if'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-expression',
      );
      conditionNode = this.errorNode("Expected an expression after 'if'", position, position);
    } else {
      end = condition.span.end;
      conditionNode = condition;
    }
    const thenToken = this.matchWord('then');
    if (!thenToken) {
      this.issue(
        "Expected 'then' in conditional expression",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-then',
      );
    } else {
      end = thenToken.span.end;
    }
    const thenBranch = this.parseExpression();
    let thenNode: CedarNode;
    if (!thenBranch) {
      const position = this.currentOffset();
      this.issue(
        "Expected an expression after 'then'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-expression',
      );
      thenNode = this.errorNode("Expected an expression after 'then'", position, position);
    } else {
      end = thenBranch.span.end;
      thenNode = thenBranch;
    }
    const elseToken = this.matchWord('else');
    if (!elseToken) {
      this.issue(
        "Expected 'else' in conditional expression",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-else',
      );
    } else {
      end = elseToken.span.end;
    }
    const elseBranch = this.parseExpression();
    let elseNode: CedarNode;
    if (!elseBranch) {
      const position = this.currentOffset();
      this.issue(
        "Expected an expression after 'else'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-expression',
      );
      elseNode = this.errorNode("Expected an expression after 'else'", position, position);
    } else {
      end = elseBranch.span.end;
      elseNode = elseBranch;
    }
    return this.node('if', keyword.span.start, Math.max(end, this.previousEnd()), [
      conditionNode,
      thenNode,
      elseNode,
    ]);
  }

  /**
   * Partial `Type::` UID (no quoted id yet). The synthetic zero-width id string
   * sits at the cursor so completion can find the UID prefix and the insertion
   * point. `attrs.incomplete` is true and `attrs.id` is empty.
   */
  protected incompleteUidNode(path: CedarWordPath, colon: CedarToken): CedarNode {
    const position = Math.max(colon.span.end, this.currentOffset());
    this.issue("Expected a quoted string after '::'", colon.span, 'expected-uid-string');
    const typeName = path.name;
    const lastSegment = path.segments[path.segments.length - 1];
    const isAction = lastSegment === 'Action';
    const namespace = path.segments.length > 1 ? path.segments.slice(0, -1).join('::') : undefined;
    const idNode = this.node('string', position, position, [], { value: '' });
    return this.node(
      isAction ? 'actionUid' : 'entityUid',
      path.start,
      position,
      [idNode],
      isAction
        ? { actionType: typeName, id: '', namespace, incomplete: true }
        : { entityType: typeName, id: '', namespace, incomplete: true },
    );
  }

  /**
   * Consumes `Type::"id"` (qualified type paths allowed). Returns `undefined`
   * without consuming when the tokens are not a UID.
   */
  protected tryParseUidNode(): CedarNode | undefined {
    const first = this.peek();
    if (!first || first.kind !== 'word') return undefined;
    const segments = [first.text];
    let offset = 0;
    while (this.peek(offset + 1)?.text === '::' && this.peek(offset + 2)?.kind === 'word') {
      segments.push(this.peek(offset + 2)!.text);
      offset += 2;
    }
    if (this.peek(offset + 1)?.text !== '::' || this.peek(offset + 2)?.kind !== 'string') {
      return undefined;
    }
    for (let step = 0; step <= offset; step += 1) this.advance();
    this.advance();
    const idToken = this.advance()!;
    const typeName = segments.join('::');
    const namespace = segments.length > 1 ? segments.slice(0, -1).join('::') : undefined;
    const isAction = segments[segments.length - 1] === 'Action';
    return this.node(
      isAction ? 'actionUid' : 'entityUid',
      first.span.start,
      idToken.span.end,
      [this.stringNode(idToken)],
      isAction
        ? { actionType: typeName, id: idToken.value ?? '', namespace }
        : { entityType: typeName, id: idToken.value ?? '', namespace },
    );
  }

  protected parseTemplateSlotNode(): CedarNode {
    const question = this.advance()!;
    const nameToken = this.peek();
    if (nameToken?.kind === 'word') {
      this.advance();
      return this.node('templateSlot', question.span.start, nameToken.span.end, [], {
        name: nameToken.text,
      });
    }
    const position = this.currentOffset();
    const message = "Expected a template slot name after '?'";
    this.issue(message, this.zeroSpanAtCurrent(), 'expected-template-slot');
    return this.errorNode(message, question.span.start, Math.max(question.span.end, position));
  }

  /** Consumes a (possibly qualified) entity type name for `is` and scope clauses. */
  protected parseEntityTypeNode(): CedarNode | undefined {
    const path = this.consumeWordPath();
    if (!path) return undefined;
    let end = path.end;
    if (this.at('::')) {
      const colon = this.advance()!;
      end = Math.max(colon.span.end, this.currentOffset());
      this.issue("Expected an entity type name after '::'", colon.span, 'expected-type-name');
    }
    return this.node('entityType', path.start, end, [], { name: path.name });
  }
}
