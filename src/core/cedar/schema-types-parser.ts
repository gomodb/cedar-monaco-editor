import { CedarParserBase, qualifyName } from './parser.js';
import type { CedarNode, CedarNodeAttrs, CedarToken } from './types.js';

const DECLARATION_WORDS = new Set(['entity', 'action', 'type', 'namespace', 'external']);
const REF_STOP_PUNCT = new Set([']', '}', ';', ',', ')']);

/**
 * Shared schema grammar: type references, record types, set types, entity/action
 * references, and lookahead heuristics used for boundary recovery.
 */
export abstract class SchemaTypeParser extends CedarParserBase {
  protected isDeclarationKeywordWord(word: string): boolean {
    return DECLARATION_WORDS.has(word);
  }

  /** True for `@` or a declaration keyword at the current token. */
  protected isDeclarationStartToken(token: CedarToken | undefined): boolean {
    if (!token) return false;
    if (token.text === '@') return true;
    return token.kind === 'word' && this.isDeclarationKeywordWord(token.text);
  }

  /**
   * Distinguishes a declaration from an attribute whose name happens to be a
   * keyword (e.g. `entity: String`). Used to recover a missing `}` before the
   * next declaration inside record types.
   */
  protected looksLikeDeclarationAhead(): boolean {
    const token = this.peek();
    if (!token || token.kind !== 'word') return false;
    const next = this.peek(1);
    switch (token.text) {
      case 'entity':
        return next?.kind === 'word';
      case 'action':
        return next?.kind === 'string' || next?.kind === 'word';
      case 'type':
      case 'namespace':
        return next?.kind === 'word';
      case 'external':
        return next?.kind === 'word' && (next.text === 'entity' || next.text === 'action');
      default:
        return false;
    }
  }

  /** True when the current token begins a record attribute (after annotations are handled). */
  protected looksLikeAttributeAhead(): boolean {
    const token = this.peek();
    if (!token) return false;
    if (token.text === '@') return true;
    if (token.kind !== 'word' && token.kind !== 'string') return false;
    return this.peek(1)?.text === ':' || this.peek(1)?.text === '?';
  }

  protected isRefStopToken(token: CedarToken | undefined): boolean {
    return !token || REF_STOP_PUNCT.has(token.text);
  }

  /**
   * Type := 'Set' '<' Type '>' | RecordType | TypePath
   * Returns `undefined` without consuming when no type starts here.
   */
  protected parseType(): CedarNode | undefined {
    const token = this.peek();
    if (!token) return undefined;
    if (token.text === '{') return this.parseRecordType();
    if (token.text === 'Set' && this.peek(1)?.text === '<') return this.parseSetType();
    if (token.kind === 'word') {
      if (this.looksLikeDeclarationAhead()) return undefined;
      return this.parseTypeRef();
    }
    return undefined;
  }

  private parseSetType(): CedarNode {
    const startToken = this.advance()!;
    this.advance(); // '<'
    const inner = this.parseType();
    let end = this.previousEnd(startToken.span.end);
    if (!inner) {
      this.issue(
        "Expected a type inside 'Set<...>'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-type',
      );
      end = Math.max(end, this.currentOffset());
    }
    if (this.at('>')) {
      end = this.advance()!.span.end;
    } else {
      this.issue(
        "Unclosed 'Set' type: expected '>'",
        this.zeroSpanAtCurrent(),
        'unclosed-delimiter',
      );
      end = Math.max(end, this.currentOffset());
    }
    return this.node('setType', startToken.span.start, end, inner ? [inner] : [], { name: 'Set' });
  }

  private parseTypeRef(): CedarNode | undefined {
    const path = this.consumeWordPath();
    if (!path) return undefined;
    let end = path.end;
    if (this.at('::')) {
      const colon = this.advance()!;
      end = Math.max(colon.span.end, this.currentOffset());
      this.issue("Expected a type name after '::'", colon.span, 'expected-type-name');
    }
    return this.node('typeRef', path.start, end, [], { name: path.name });
  }

  /**
   * RecordType := '{' Attribute* '}'
   * Attribute := Annotation* (IDENT|STRING) '?'? ':' Type
   */
  protected parseRecordType(): CedarNode {
    const open = this.advance()!;
    const attributes: CedarNode[] = [];
    let end = open.span.end;
    for (;;) {
      if (this.at('}')) {
        end = this.advance()!.span.end;
        break;
      }
      if (this.atEnd()) {
        this.issue(
          "Unclosed record type: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (this.at(',')) {
        const comma = this.advance()!;
        this.issue("Unexpected ',' in record type", comma.span, 'unexpected-token');
        end = comma.span.end;
        continue;
      }
      const annotationsStart = this.cursor.position();
      const annotations = this.parseAnnotations();
      const token = this.peek();
      if (!token) {
        this.issue(
          "Unclosed record type: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        if (annotations.length > 0) {
          attributes.push(
            this.errorNode(
              'Expected an attribute after annotation',
              annotations[0]!.span.start,
              this.currentOffset(),
              annotations,
            ),
          );
        }
        break;
      }
      if (token.text === '}') {
        if (annotations.length > 0) {
          const message = 'Expected an attribute name after annotation';
          this.issue(message, token.span, 'expected-attribute-name');
          attributes.push(
            this.errorNode(message, annotations[0]!.span.start, this.currentOffset(), annotations),
          );
          end = Math.max(end, this.currentOffset());
        }
        continue;
      }
      if (this.looksLikeDeclarationAhead()) {
        if (annotations.length > 0) this.cursor.restore(annotationsStart);
        this.issue(
          "Unclosed record type: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.kind !== 'word' && token.kind !== 'string') {
        const message = `Expected an attribute name in record type, found '${token.text}'`;
        this.issue(message, token.span, 'expected-attribute-name');
        const errorStart = annotations[0]?.span.start ?? token.span.start;
        this.advance();
        attributes.push(this.errorNode(message, errorStart, token.span.end, annotations));
        end = token.span.end;
        continue;
      }
      this.advance();
      const name = token.kind === 'string' ? (token.value ?? '') : token.text;
      let attributeEnd = token.span.end;
      let optional = false;
      if (this.at('?')) {
        optional = true;
        attributeEnd = this.advance()!.span.end;
      }
      let typeNode: CedarNode | undefined;
      if (this.at(':')) {
        attributeEnd = this.advance()!.span.end;
        typeNode = this.parseType();
        if (typeNode) {
          attributeEnd = typeNode.span.end;
        } else {
          this.issue(
            "Expected a type after ':'",
            this.peek()?.span ?? this.zeroSpanAtCurrent(),
            'expected-type',
          );
          attributeEnd = Math.max(attributeEnd, this.currentOffset());
        }
      } else {
        this.issue(
          "Expected ':' after attribute name",
          this.peek()?.span ?? this.zeroSpanAtCurrent(),
          'expected-token',
        );
      }
      const start = annotations[0]?.span.start ?? token.span.start;
      const children = typeNode ? [...annotations, typeNode] : annotations;
      attributes.push(
        this.node('attribute', start, attributeEnd, children, {
          name,
          optional: optional ? true : undefined,
        }),
      );
      end = Math.max(end, attributeEnd);
      if (this.at(',')) {
        end = this.advance()!.span.end;
        continue;
      }
      if (this.at('}')) continue;
      if (this.atEnd()) {
        this.issue(
          "Unclosed record type: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (this.looksLikeDeclarationAhead()) {
        this.issue(
          "Unclosed record type: expected '}'",
          this.zeroSpanAtCurrent(),
          'unclosed-delimiter',
        );
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (this.looksLikeAttributeAhead()) {
        this.issue("Expected ',' or '}' in record type", this.peek()!.span, 'expected-token');
        continue;
      }
      this.issue(
        "Unclosed record type: expected '}'",
        this.zeroSpanAtCurrent(),
        'unclosed-delimiter',
      );
      end = Math.max(end, this.currentOffset());
      break;
    }
    return this.node('recordType', open.span.start, end, attributes);
  }

  /** Entity reference: a possibly namespace-qualified entity type name. */
  protected parseEntityRef(): CedarNode {
    const start = this.currentOffset();
    const path = this.consumeWordPath();
    if (!path) {
      const token = this.peek();
      const message = 'Expected an entity type reference';
      this.issue(message, token?.span ?? this.zeroSpanAtCurrent(), 'expected-entity-ref');
      if (token && !this.isRefStopToken(token)) {
        this.advance();
        return this.errorNode(message, token.span.start, token.span.end);
      }
      return this.errorNode(message, start, start);
    }
    let end = path.end;
    if (this.at('::')) {
      const colon = this.advance()!;
      end = Math.max(colon.span.end, this.currentOffset());
      this.issue("Expected a type name after '::'", colon.span, 'expected-type-name');
    }
    // `name` matches typeRef; `entityType` is the same written name for
    // consumers that use the UID-style attribute name.
    return this.node('entityRef', path.start, end, [], {
      name: path.name,
      entityType: path.name,
    });
  }

  /**
   * Action reference: `Action::"id"`, `Namespace::Action::"id"`, or a bare
   * action name (`Name := IDENT | STR`, e.g. `in [ReadActions]` or
   * `in ["read"]`). Bare names, like unqualified `Action::"id"`, resolve to
   * the enclosing namespace's action type first and fall back to the root
   * `Action` type; qualified references are absolute. Both bare forms carry
   * `name` (the written action name) so consumers can distinguish them from
   * typed references while retaining `id`/`writtenType` for UID-style lookup.
   */
  protected parseActionRef(namespace: string | undefined): CedarNode {
    const start = this.currentOffset();
    const first = this.peek();
    if (first?.kind === 'string') {
      this.advance();
      const actionType = qualifyName(namespace, 'Action');
      const id = first.value ?? '';
      return this.node('actionRef', first.span.start, first.span.end, [this.stringNode(first)], {
        actionType,
        writtenType: 'Action',
        id,
        name: id,
      });
    }
    const path = this.consumeWordPath();
    if (!path) {
      const message = 'Expected an action reference (e.g. Action::"id")';
      this.issue(message, first?.span ?? this.zeroSpanAtCurrent(), 'expected-action-ref');
      if (first && !this.isRefStopToken(first)) {
        this.advance();
        return this.errorNode(message, first.span.start, first.span.end);
      }
      return this.errorNode(message, start, start);
    }
    // `Ref := Name` — a single bare identifier is a complete action reference,
    // not an action type missing its `::"id"` suffix.
    if (path.segments.length === 1 && !this.at('::')) {
      const actionType = qualifyName(namespace, 'Action');
      return this.node('actionRef', path.start, path.end, [], {
        actionType,
        writtenType: 'Action',
        id: path.name,
        name: path.name,
      });
    }
    const writtenType = path.name;
    const actionType =
      path.segments.length === 1 ? qualifyName(namespace, writtenType) : writtenType;
    const attrs: CedarNodeAttrs = { actionType, writtenType };
    let idNode: CedarNode | undefined;
    let end = path.end;
    if (this.at('::')) {
      const colon = this.advance()!;
      const idToken = this.peek();
      if (idToken?.kind === 'string') {
        this.advance();
        idNode = this.stringNode(idToken);
        attrs.id = idToken.value ?? '';
        end = idToken.span.end;
      } else {
        const position = Math.max(colon.span.end, this.currentOffset());
        this.issue("Expected a quoted action id after '::'", colon.span, 'expected-action-id');
        attrs.id = '';
        attrs.incomplete = true;
        end = position;
        idNode = this.node('string', position, position, [], { value: '' });
      }
    } else {
      this.issue(
        'Expected \'::"id"\' after action type',
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-action-id',
      );
      end = Math.max(end, this.currentOffset());
    }
    return this.node('actionRef', path.start, end, idNode ? [idNode] : [], attrs);
  }

  /**
   * Parses a bracketed, comma-separated reference list; the current token must
   * be `[`. The caller supplies the reference parser.
   */
  protected parseRefList(parseRef: () => CedarNode): { children: CedarNode[]; end: number } {
    const open = this.advance()!;
    const children: CedarNode[] = [];
    let end = open.span.end;
    for (;;) {
      if (this.at(']')) {
        end = this.advance()!.span.end;
        break;
      }
      const token = this.peek();
      if (!token || this.isRefStopToken(token)) {
        this.issue("Unclosed list: expected ']'", this.zeroSpanAtCurrent(), 'unclosed-delimiter');
        end = Math.max(end, this.currentOffset());
        break;
      }
      if (token.text === ',') {
        this.issue("Unexpected ',' in list", token.span, 'unexpected-token');
        this.advance();
        end = token.span.end;
        continue;
      }
      // An unclosed list followed by (or running into) the next field/declaration:
      // `word:` is a field separator, never a valid reference.
      if (token.text === ':' || (token.kind === 'word' && this.peek(1)?.text === ':')) {
        this.issue("Unclosed list: expected ']'", this.zeroSpanAtCurrent(), 'unclosed-delimiter');
        end = Math.max(end, this.currentOffset());
        break;
      }
      const before = this.cursor.position();
      const ref = parseRef();
      children.push(ref);
      if (this.cursor.position() === before) {
        this.advance();
        end = token.span.end;
        continue;
      }
      end = Math.max(end, ref.span.end);
      if (this.at(',')) {
        end = this.advance()!.span.end;
        continue;
      }
      if (this.at(']')) continue;
      const next = this.peek();
      if (!next || this.isRefStopToken(next)) {
        this.issue("Unclosed list: expected ']'", this.zeroSpanAtCurrent(), 'unclosed-delimiter');
        end = Math.max(end, this.currentOffset());
        break;
      }
      this.issue("Expected ',' or ']' in list", next.span, 'expected-token');
    }
    return { children, end };
  }

  /** Consumes `;`, or reports it missing and resynchronizes at the next declaration/close. */
  protected expectSemicolon(label: string, fallbackEnd: number): number {
    if (this.at(';')) return this.advance()!.span.end;
    this.issue(`Expected ';' after ${label}`, this.zeroSpanAtCurrent(), 'missing-semicolon');
    let end = Math.max(fallbackEnd, this.currentOffset());
    while (
      !this.atEnd() &&
      !this.at(';') &&
      !this.at('}') &&
      !this.isDeclarationStartToken(this.peek())
    ) {
      end = this.advance()!.span.end;
    }
    if (this.at(';')) end = this.advance()!.span.end;
    return end;
  }
}
