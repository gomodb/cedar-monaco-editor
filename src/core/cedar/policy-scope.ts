import { PolicyExpressionParser } from './policy-expression.js';
import type { CedarNode, CedarNodeAttrs, CedarToken } from './types.js';

/**
 * Policy scope and condition structure: `( principal ..., action ..., resource ... )`
 * clauses plus `when { ... }` / `unless { ... }` blocks.
 */
export abstract class PolicyStructureParser extends PolicyExpressionParser {
  protected isPolicyStartToken(token: CedarToken | undefined): boolean {
    if (!token) return false;
    if (token.text === '@') return true;
    return token.kind === 'word' && (token.text === 'permit' || token.text === 'forbid');
  }

  private isScopeBoundary(token: CedarToken | undefined): boolean {
    if (!token) return true;
    if (token.text === ')' || token.text === ';' || token.text === '{' || token.text === '}') {
      return true;
    }
    if (this.isPolicyStartToken(token)) return true;
    return token.kind === 'word' && (token.text === 'when' || token.text === 'unless');
  }

  protected parseScope(): CedarNode {
    const start = this.currentOffset();
    let opened = false;
    if (this.at('(')) {
      this.advance();
      opened = true;
    } else {
      this.issue(
        "Expected '(' to start policy scope",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-token',
      );
    }
    const clauses: CedarNode[] = [];
    for (;;) {
      const token = this.peek();
      if (!token) break;
      if (token.text === ')') break;
      if (this.isScopeBoundary(token)) break;
      if (token.text === ',') {
        this.issue("Unexpected ',' in policy scope", token.span, 'unexpected-token');
        this.advance();
        continue;
      }
      const before = this.cursor.position();
      const clause = this.parseScopeClause();
      if (clause) clauses.push(clause);
      if (this.cursor.position() === before) {
        this.issue(
          `Expected a scope clause, found '${token.text}'`,
          token.span,
          'unexpected-token',
        );
        this.advance();
        continue;
      }
      if (this.at(',')) {
        this.advance();
        continue;
      }
      if (this.at(')')) break;
      const next = this.peek();
      if (!next || this.isScopeBoundary(next)) break;
      this.issue("Expected ',' or ')' in policy scope", next.span, 'expected-token');
    }
    let closed = false;
    let end: number;
    if (this.at(')')) {
      end = this.advance()!.span.end;
      closed = true;
    } else {
      if (opened || clauses.length > 0) {
        this.issue(
          "Unclosed policy scope: expected ')'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(this.previousEnd(start), this.currentOffset());
      } else {
        end = start;
      }
    }
    if (closed && clauses.length !== 3) {
      this.issue(
        'Policy scope must contain exactly three clauses (principal, action, resource)',
        { start, end },
        'incomplete-scope',
      );
    }
    return this.node('scope', start, end, clauses, { clauseCount: clauses.length });
  }

  private parseScopeClause(): CedarNode | undefined {
    const first = this.peek();
    if (!first) return undefined;
    if (first.kind !== 'word') {
      this.issue(
        `Expected a scope variable, found '${first.text}'`,
        first.span,
        'unexpected-token',
      );
      this.advance();
      return this.node('scopeClause', first.span.start, first.span.end, [], {
        variable: first.text,
        operator: 'bare',
      });
    }
    this.advance();
    const variable = first.text;
    let end = first.span.end;
    const children: CedarNode[] = [];
    const operators: string[] = [];
    let entityType: string | undefined;
    let actionType: string | undefined;
    let actionId: string | undefined;
    let uid: string | undefined;
    for (;;) {
      const token = this.peek();
      if (!token) break;
      if (token.text === ',' || token.text === ')' || this.isScopeBoundary(token)) break;
      if (token.kind === 'word' && token.text === 'is') {
        this.advance();
        operators.push('is');
        const typeNode = this.parseEntityTypeNode();
        if (typeNode) {
          children.push(typeNode);
          end = typeNode.span.end;
          const name = typeNode.attrs?.name;
          if (typeof name === 'string' && entityType === undefined) entityType = name;
        } else {
          const position = this.currentOffset();
          const message = "Expected an entity type after 'is'";
          this.issue(message, this.zeroSpanAtCurrent(), 'expected-type-name');
          children.push(this.errorNode(message, position, position));
          end = Math.max(end, position);
        }
        continue;
      }
      if (token.kind === 'word' && token.text === 'in') {
        this.advance();
        operators.push('in');
        const target = this.at('[') ? this.parseScopeList() : this.parseScopeTarget();
        if (target) {
          children.push(target);
          end = target.span.end;
          if (target.kind === 'actionUid') {
            const targetActionType = target.attrs?.actionType;
            const targetId = target.attrs?.id;
            if (typeof targetActionType === 'string') actionType = targetActionType;
            if (target.attrs?.incomplete !== true && typeof targetId === 'string') {
              actionId = targetId;
            }
            uid ??= target.text;
          } else if (target.kind === 'entityUid' || target.kind === 'templateSlot') {
            uid ??= target.text;
          }
        } else {
          const position = this.currentOffset();
          const message = "Expected an entity or action reference after 'in'";
          this.issue(message, this.zeroSpanAtCurrent(), 'expected-entity-ref');
          children.push(this.errorNode(message, position, position));
          end = Math.max(end, position);
        }
        continue;
      }
      if (token.text === '==') {
        this.advance();
        operators.push('==');
        const target = this.parseScopeTarget();
        if (target) {
          children.push(target);
          end = target.span.end;
          if (target.kind === 'actionUid') {
            const targetActionType = target.attrs?.actionType;
            const targetId = target.attrs?.id;
            if (typeof targetActionType === 'string') actionType = targetActionType;
            if (target.attrs?.incomplete !== true && typeof targetId === 'string') {
              actionId = targetId;
            }
            uid = target.text;
          } else if (target.kind === 'entityUid' || target.kind === 'templateSlot') {
            uid = target.text;
            const targetEntityType = target.attrs?.entityType;
            if (entityType === undefined && typeof targetEntityType === 'string') {
              entityType = targetEntityType;
            }
          } else if (target.kind === 'entityType') {
            this.issue("Expected an entity UID after '=='", target.span, 'expected-entity-uid');
          }
        } else {
          const position = this.currentOffset();
          const message = "Expected an entity or action UID after '=='";
          this.issue(message, this.zeroSpanAtCurrent(), 'expected-entity-uid');
          children.push(this.errorNode(message, position, position));
          end = Math.max(end, position);
        }
        continue;
      }
      this.issue(
        `Unexpected token '${token.text}' in scope clause`,
        token.span,
        'unexpected-token',
      );
      this.advance();
      end = token.span.end;
    }
    const firstOperator = operators[0];
    const attrs: CedarNodeAttrs = { variable, operator: firstOperator ?? 'bare' };
    if (firstOperator !== undefined && firstOperator !== 'in' && operators.includes('in')) {
      attrs.membership = 'in';
    }
    if (entityType !== undefined) attrs.entityType = entityType;
    if (actionType !== undefined) attrs.actionType = actionType;
    if (actionId !== undefined) attrs.actionId = actionId;
    if (uid !== undefined) attrs.uid = uid;
    return this.node('scopeClause', first.span.start, end, children, attrs);
  }

  private parseScopeTarget(): CedarNode | undefined {
    if (this.at('?')) return this.parseTemplateSlotNode();
    const token = this.peek();
    if (!token || token.kind !== 'word') return undefined;
    const uid = this.tryParseUidNode();
    if (uid) return uid;
    const path = this.consumeWordPath();
    if (!path) return undefined;
    if (this.at('::')) {
      const colon = this.advance()!;
      return this.incompleteUidNode(path, colon);
    }
    return this.node('entityType', path.start, path.end, [], { name: path.name });
  }

  private parseScopeList(): CedarNode {
    const open = this.advance()!;
    const entries: CedarNode[] = [];
    let end = open.span.end;
    for (;;) {
      if (this.at(']')) {
        end = this.advance()!.span.end;
        break;
      }
      const token = this.peek();
      if (!token || this.isScopeBoundary(token)) {
        this.issue(
          "Unclosed scope list: expected ']'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.text === ',') {
        this.issue("Unexpected ',' in scope list", token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      const before = this.cursor.position();
      const target = this.parseScopeTarget();
      if (target) {
        entries.push(target);
        end = target.span.end;
      }
      if (this.cursor.position() === before) {
        const message = `Expected an entity or action reference, found '${token.text}'`;
        this.issue(message, token.span, 'unexpected-token');
        entries.push(this.errorNode(message, token.span.start, token.span.end));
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
      if (!next || this.isScopeBoundary(next)) {
        this.issue(
          "Unclosed scope list: expected ']'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      this.issue("Expected ',' or ']' in scope list", next.span, 'expected-token');
    }
    return this.node('set', open.span.start, end, entries, { scope: true });
  }

  private isConditionBoundary(token: CedarToken | undefined): boolean {
    if (!token) return true;
    if (token.text === '}' || token.text === ';') return true;
    if (this.isPolicyStartToken(token)) return true;
    return token.kind === 'word' && (token.text === 'when' || token.text === 'unless');
  }

  protected parseCondition(): CedarNode {
    const keyword = this.advance()!;
    let end = keyword.span.end;
    let opened = false;
    if (this.at('{')) {
      end = this.advance()!.span.end;
      opened = true;
    } else {
      this.issue(
        `Expected '{' after '${keyword.text}'`,
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-token',
      );
    }
    const children: CedarNode[] = [];
    if (opened || !this.isConditionBoundary(this.peek())) {
      const expression = this.parseExpression();
      if (expression) {
        // Conditions wrap their expression in an `expression` node so consumers
        // can read the condition's root without knowing its concrete kind.
        children.push(
          this.node('expression', expression.span.start, expression.span.end, [expression]),
        );
        end = expression.span.end;
      } else {
        this.issue(
          `Expected an expression in '${keyword.text}' condition`,
          this.peek()?.span ?? this.zeroSpanAtCurrent(),
          'expected-expression',
        );
        end = Math.max(end, this.currentOffset());
      }
    }
    if (this.at('}')) {
      end = this.advance()!.span.end;
    } else {
      this.issue(
        `Unclosed '${keyword.text}' condition: expected '}'`,
        this.zeroSpanAtCurrent(),
        'unclosed-delimiter',
      );
      end = Math.max(end, this.currentOffset());
      while (!this.atEnd() && !this.at('}') && !this.isConditionBoundary(this.peek())) {
        end = this.advance()!.span.end;
      }
      if (this.at('}')) end = this.advance()!.span.end;
    }
    return this.node('condition', keyword.span.start, end, children, { keyword: keyword.text });
  }
}
