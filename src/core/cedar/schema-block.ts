import { SchemaDeclarationParser } from './schema-declarations.js';
import type { CedarNode } from './types.js';

/**
 * Schema block/namespace structure: root and namespace declaration lists,
 * declaration dispatch, and namespace nodes.
 */
export abstract class SchemaBlockParser extends SchemaDeclarationParser {
  protected parseSchemaBlock(namespace: string | undefined, stopAtBrace: boolean): CedarNode[] {
    const declarations: CedarNode[] = [];
    for (;;) {
      if (this.atEnd()) break;
      const token = this.peek()!;
      if (token.text === '}') {
        if (stopAtBrace) break;
        const message = "Unexpected '}' at top level";
        this.issue(message, token.span, 'unexpected-token');
        this.advance();
        declarations.push(this.errorNode(message, token.span.start, token.span.end));
        continue;
      }
      if (token.text === ';') {
        const message = "Unexpected ';'";
        this.issue(message, token.span, 'unexpected-token');
        this.advance();
        declarations.push(this.errorNode(message, token.span.start, token.span.end));
        continue;
      }
      const annotations = this.parseAnnotations();
      if (this.atEnd()) {
        if (annotations.length > 0) {
          const message = 'Expected a declaration after annotation';
          this.issue(message, this.zeroSpanAtCurrent(), 'expected-declaration');
          declarations.push(
            this.errorNode(message, annotations[0]!.span.start, this.currentOffset(), annotations),
          );
        }
        break;
      }
      const current = this.peek()!;
      if (current.text === '}' && stopAtBrace) {
        if (annotations.length > 0) {
          const message = 'Expected a declaration after annotation';
          this.issue(message, current.span, 'expected-declaration');
          declarations.push(
            this.errorNode(
              message,
              annotations[0]!.span.start,
              annotations[annotations.length - 1]!.span.end,
              annotations,
            ),
          );
        }
        break;
      }
      if (this.isDeclarationStartToken(current)) {
        declarations.push(this.parseDeclaration(annotations, namespace));
        continue;
      }
      const message =
        annotations.length > 0
          ? `Expected a declaration after annotation, found '${current.text}'`
          : `Expected a declaration, found '${current.text}'`;
      this.issue(message, current.span, 'unexpected-token');
      const errorStart = annotations[0]?.span.start ?? current.span.start;
      let errorEnd = this.advance()!.span.end;
      while (!this.atEnd() && !this.at('}') && !this.isDeclarationStartToken(this.peek())) {
        errorEnd = this.advance()!.span.end;
      }
      declarations.push(this.errorNode(message, errorStart, errorEnd, annotations));
    }
    return declarations;
  }

  private parseDeclaration(annotations: CedarNode[], namespace: string | undefined): CedarNode {
    const start = annotations[0]?.span.start ?? this.currentOffset();
    if (this.atWord('external')) {
      const externalToken = this.advance()!;
      if (this.atWord('entity')) return this.parseEntityDecl(annotations, namespace, start, true);
      if (this.atWord('action')) return this.parseActionDecl(annotations, namespace, start, true);
      if (this.atWord('type')) {
        this.issue(
          "'external' is only allowed on entity and action declarations",
          externalToken.span,
          'unexpected-external',
        );
        return this.parseCommonTypeDecl(annotations, namespace, start);
      }
      const message = "'external' must be followed by 'entity' or 'action'";
      this.issue(message, externalToken.span, 'unexpected-external');
      return this.node(
        'error',
        start,
        Math.max(externalToken.span.end, this.currentOffset()),
        annotations,
        { message },
      );
    }
    if (this.atWord('entity')) return this.parseEntityDecl(annotations, namespace, start, false);
    if (this.atWord('action')) return this.parseActionDecl(annotations, namespace, start, false);
    if (this.atWord('type')) return this.parseCommonTypeDecl(annotations, namespace, start);
    if (this.atWord('namespace')) return this.parseNamespace(annotations, namespace);
    const message = `Expected a declaration, found '${this.peek()?.text ?? 'end of input'}'`;
    this.issue(message, this.peek()?.span ?? this.zeroSpanAtCurrent(), 'unexpected-token');
    return this.errorNode(message, start, Math.max(start, this.currentOffset()), annotations);
  }

  private parseNamespace(annotations: CedarNode[], parentNamespace: string | undefined): CedarNode {
    const keyword = this.advance()!; // namespace
    const start = annotations[0]?.span.start ?? keyword.span.start;
    let end = keyword.span.end;
    const path = this.consumeWordPath();
    const name = path?.name ?? '';
    if (path) {
      end = path.end;
      if (this.at('::')) {
        const colon = this.advance()!;
        end = Math.max(colon.span.end, this.currentOffset());
        this.issue("Expected a namespace name after '::'", colon.span, 'expected-namespace-name');
      }
    } else {
      this.issue(
        "Expected a namespace name after 'namespace'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-namespace-name',
      );
      end = Math.max(end, this.currentOffset());
    }
    const fullName =
      parentNamespace && name ? `${parentNamespace}::${name}` : name || parentNamespace || '';
    let opened = false;
    if (this.at('{')) {
      end = this.advance()!.span.end;
      opened = true;
    } else {
      this.issue(
        "Expected '{' after namespace name",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-token',
      );
    }
    const declarations = this.parseSchemaBlock(fullName || undefined, true);
    const children = [...annotations, ...declarations];
    if (this.at('}')) {
      end = this.advance()!.span.end;
    } else if (opened || declarations.length > 0) {
      this.issue(
        `Unclosed namespace '${fullName}': expected '}'`,
        this.zeroSpanAtCurrent(),
        'unclosed-delimiter',
      );
      end = Math.max(end, this.currentOffset());
    }
    return this.node('namespace', start, end, children, { name: fullName });
  }
}
