import { SchemaTypeParser } from './schema-types-parser.js';
import type { CedarNode, CedarToken } from './types.js';

/**
 * Schema membership and action `appliesTo` parsing: `entityDecl in [...]`,
 * `actionDecl in [...]`, `appliesTo { principal, resource, context }`, entity
 * enum lists, and `tags` types.
 */
export abstract class SchemaAppliesParser extends SchemaTypeParser {
  protected parseMemberOf(kind: 'entity' | 'action', namespace: string | undefined): CedarNode {
    const inToken = this.advance()!;
    let end = inToken.span.end;
    let refs: CedarNode[];
    if (this.at('[')) {
      const list = this.parseRefList(() =>
        kind === 'entity' ? this.parseEntityRef() : this.parseActionRef(namespace),
      );
      refs = list.children;
      end = list.end;
    } else {
      const ref = kind === 'entity' ? this.parseEntityRef() : this.parseActionRef(namespace);
      refs = [ref];
      end = Math.max(end, ref.span.end);
    }
    return this.node('memberOf', inToken.span.start, end, refs, { target: kind });
  }

  private isEnumBoundary(token: CedarToken): boolean {
    return token.text === ';' || token.text === '}' || this.isDeclarationStartToken(token);
  }

  protected parseEnumList(): CedarNode {
    const keyword = this.advance()!; // enum
    const children: CedarNode[] = [];
    let end = keyword.span.end;
    if (this.at('[')) {
      end = this.advance()!.span.end;
      for (;;) {
        if (this.at(']')) {
          end = this.advance()!.span.end;
          break;
        }
        const token = this.peek();
        if (!token || this.isEnumBoundary(token)) {
          this.issue(
            "Unclosed enum list: expected ']'",
            this.zeroSpanAtCurrent(),
            'unclosed-delimiter',
          );
          end = Math.max(end, this.currentOffset());
          break;
        }
        if (token.text === ',') {
          this.issue("Unexpected ',' in enum list", token.span, 'unexpected-token');
          this.advance();
          end = token.span.end;
          continue;
        }
        if (token.kind === 'string') {
          this.advance();
          children.push(this.stringNode(token));
        } else {
          const message = `Expected a string literal in enum list, found '${token.text}'`;
          this.issue(message, token.span, 'expected-string');
          this.advance();
          children.push(this.errorNode(message, token.span.start, token.span.end));
        }
        end = token.span.end;
        if (this.at(',')) {
          end = this.advance()!.span.end;
          continue;
        }
        if (this.at(']')) continue;
        const next = this.peek();
        if (!next || this.isEnumBoundary(next)) {
          this.issue(
            "Unclosed enum list: expected ']'",
            this.zeroSpanAtCurrent(),
            'unclosed-delimiter',
          );
          end = Math.max(end, this.currentOffset());
          break;
        }
        this.issue("Expected ',' or ']' in enum list", next.span, 'expected-token');
      }
    } else {
      this.issue(
        "Expected '[' after 'enum'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-token',
      );
      while (this.peek()?.kind === 'string') {
        const token = this.advance()!;
        children.push(this.stringNode(token));
        end = token.span.end;
        if (this.at(',')) {
          end = this.advance()!.span.end;
          continue;
        }
        break;
      }
      end = Math.max(end, this.currentOffset());
    }
    return this.node('enumList', keyword.span.start, end, children);
  }

  protected parseTagsType(): CedarNode {
    const keyword = this.advance()!;
    const typeNode = this.parseType();
    let end = keyword.span.end;
    if (typeNode) {
      end = typeNode.span.end;
    } else {
      this.issue(
        "Expected a type after 'tags'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-type',
      );
      end = Math.max(end, this.currentOffset());
    }
    return this.node('tagsType', keyword.span.start, end, typeNode ? [typeNode] : []);
  }

  private skipAppliesToValue(start: number): number {
    let end = start;
    let depth = 0;
    while (!this.atEnd()) {
      const token = this.peek()!;
      if (depth === 0 && (token.text === ',' || token.text === '}' || token.text === ';')) break;
      if (token.text === '{' || token.text === '[' || token.text === '<' || token.text === '(') {
        depth += 1;
      } else if (
        token.text === '}' ||
        token.text === ']' ||
        token.text === '>' ||
        token.text === ')'
      ) {
        if (depth === 0) break;
        depth -= 1;
      }
      end = this.advance()!.span.end;
    }
    return end;
  }

  protected parseAppliesTo(): CedarNode {
    const keyword = this.advance()!; // appliesTo
    const children: CedarNode[] = [];
    let end = keyword.span.end;
    if (!this.at('{')) {
      this.issue(
        "Expected '{' after 'appliesTo'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-token',
      );
      return this.node(
        'appliesTo',
        keyword.span.start,
        Math.max(end, this.currentOffset()),
        children,
      );
    }
    end = this.advance()!.span.end;
    for (;;) {
      if (this.at('}')) {
        end = this.advance()!.span.end;
        break;
      }
      const token = this.peek();
      if (!token || token.text === ';') {
        this.issue(
          "Unclosed appliesTo block: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.text === ',') {
        this.issue("Unexpected ',' in appliesTo block", token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      if (this.looksLikeDeclarationAhead()) {
        this.issue(
          "Unclosed appliesTo block: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.kind !== 'word') {
        this.issue(
          `Expected an appliesTo field name, found '${token.text}'`,
          token.span,
          'unexpected-token',
        );
        this.advance();
        end = token.span.end;
        continue;
      }
      const keyToken = token;
      this.advance();
      const key = keyToken.text;
      let fieldEnd = keyToken.span.end;
      if (!this.at(':')) {
        this.issue(
          `Expected ':' after '${key}'`,
          this.peek()?.span ?? this.zeroSpanAtCurrent(),
          'expected-token',
        );
        fieldEnd = this.skipAppliesToValue(fieldEnd);
        children.push(this.errorNode(`Expected ':' after '${key}'`, keyToken.span.start, fieldEnd));
        end = Math.max(end, fieldEnd);
        if (this.at(',')) {
          end = this.advance()!.span.end;
          continue;
        }
        continue;
      }
      fieldEnd = this.advance()!.span.end;
      if (key === 'principal' || key === 'resource') {
        const nodeKind = key === 'principal' ? 'principalTypes' : 'resourceTypes';
        let refs: CedarNode[];
        if (this.at('[')) {
          const list = this.parseRefList(() => this.parseEntityRef());
          refs = list.children;
          fieldEnd = list.end;
        } else {
          const ref = this.parseEntityRef();
          refs = [ref];
          fieldEnd = Math.max(fieldEnd, ref.span.end);
        }
        children.push(this.node(nodeKind, keyToken.span.start, fieldEnd, refs));
        end = Math.max(end, fieldEnd);
      } else if (key === 'context') {
        const typeNode = this.parseType();
        if (typeNode) {
          fieldEnd = typeNode.span.end;
        } else {
          this.issue(
            "Expected a context type after ':'",
            this.peek()?.span ?? this.zeroSpanAtCurrent(),
            'expected-type',
          );
          fieldEnd = Math.max(fieldEnd, this.currentOffset());
        }
        children.push(
          this.node('contextType', keyToken.span.start, fieldEnd, typeNode ? [typeNode] : []),
        );
        end = Math.max(end, fieldEnd);
      } else {
        const message = `Unknown appliesTo field '${key}'`;
        this.issue(message, keyToken.span, 'unexpected-field');
        fieldEnd = this.skipAppliesToValue(fieldEnd);
        children.push(this.errorNode(message, keyToken.span.start, fieldEnd));
        end = Math.max(end, fieldEnd);
      }
      if (this.at(',')) {
        end = this.advance()!.span.end;
        continue;
      }
      if (this.at('}')) continue;
      const next = this.peek();
      if (!next || next.text === ';') {
        this.issue(
          "Unclosed appliesTo block: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      this.issue("Expected ',' or '}' in appliesTo block", next.span, 'expected-token');
    }
    return this.node('appliesTo', keyword.span.start, end, children);
  }
}
