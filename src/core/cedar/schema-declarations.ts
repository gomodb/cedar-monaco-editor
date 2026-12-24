import { qualifyName } from './parser.js';
import { SchemaAppliesParser } from './schema-applies.js';
import type { CedarNode, CedarNodeAttrs } from './types.js';

// `in` is a reserved identifier; other keywords (including `appliesTo`) are
// valid bare action ids in Cedar schema text.
const ACTION_ID_STOP_WORDS = new Set(['in']);

/**
 * Schema declaration bodies: entity, action, and common-type declarations.
 * Namespace/block dispatch lives in `schema-block.ts`.
 */
export abstract class SchemaDeclarationParser extends SchemaAppliesParser {
  protected parseEntityDecl(
    annotations: CedarNode[],
    namespace: string | undefined,
    start: number,
    external: boolean,
  ): CedarNode {
    const keyword = this.matchWord('entity')!;
    const children: CedarNode[] = [...annotations];
    const names: string[] = [];
    let end = keyword.span.end;
    for (;;) {
      const nameToken = this.peek();
      const missingName =
        !nameToken || nameToken.kind !== 'word' || (names.length === 0 && nameToken.text === 'in');
      if (missingName) {
        if (names.length === 0) {
          this.issue(
            "Expected an entity name after 'entity'",
            nameToken?.span ?? this.zeroSpanAtCurrent(),
            'expected-entity-name',
          );
          end = Math.max(end, this.currentOffset());
        }
        break;
      }
      this.advance();
      names.push(nameToken.text);
      children.push(
        this.node('entityName', nameToken.span.start, nameToken.span.end, [], {
          name: nameToken.text,
          qualifiedName: qualifyName(namespace, nameToken.text),
        }),
      );
      end = nameToken.span.end;
      if (!this.at(',')) break;
      end = this.advance()!.span.end;
      const next = this.peek();
      if (!next || next.kind !== 'word' || next.text === 'in') {
        this.issue(
          "Expected an entity name after ','",
          next?.span ?? this.zeroSpanAtCurrent(),
          'expected-entity-name',
        );
        break;
      }
    }
    let hasMemberOf = false;
    let hasShape = false;
    if (this.atWord('in')) {
      const memberOf = this.parseMemberOf('entity', namespace);
      children.push(memberOf);
      end = Math.max(end, memberOf.span.end);
      hasMemberOf = true;
    }
    if (this.at('=')) {
      end = this.advance()!.span.end;
      hasShape = true;
      const shape = this.parseType();
      if (shape) {
        children.push(shape);
        end = Math.max(end, shape.span.end);
        if (shape.kind !== 'recordType') {
          this.issue(
            "Expected a record type after '=' for the entity shape",
            shape.span,
            'expected-record-type',
          );
        }
      } else {
        this.issue(
          "Expected a record type after '=' for the entity shape",
          this.peek()?.span ?? this.zeroSpanAtCurrent(),
          'expected-type',
        );
        end = Math.max(end, this.currentOffset());
      }
    } else if (this.at('{')) {
      const shape = this.parseRecordType();
      children.push(shape);
      end = Math.max(end, shape.span.end);
      hasShape = true;
    }
    let seenEnum = false;
    let seenTags = false;
    for (;;) {
      if (this.atWord('enum')) {
        if (seenEnum || seenTags) {
          this.issue(
            "Entity declaration accepts only one of 'enum' or 'tags'",
            this.peek()!.span,
            'unexpected-token',
          );
        } else if (hasMemberOf || hasShape) {
          this.issue(
            "Enum entities cannot declare 'in' or a shape",
            this.peek()!.span,
            'unexpected-token',
          );
        }
        const enumNode = this.parseEnumList();
        children.push(enumNode);
        end = Math.max(end, enumNode.span.end);
        seenEnum = true;
        continue;
      }
      if (this.atWord('tags')) {
        if (seenTags || seenEnum) {
          this.issue(
            "Entity declaration accepts only one of 'enum' or 'tags'",
            this.peek()!.span,
            'unexpected-token',
          );
        }
        const tagsNode = this.parseTagsType();
        children.push(tagsNode);
        end = Math.max(end, tagsNode.span.end);
        seenTags = true;
        continue;
      }
      break;
    }
    end = this.expectSemicolon('entity declaration', end);
    const attrs: CedarNodeAttrs = { names: names.join(', ') };
    if (namespace) attrs.namespace = namespace;
    if (external) attrs.external = true;
    return this.node('entityDecl', start, end, children, attrs);
  }

  protected parseActionDecl(
    annotations: CedarNode[],
    namespace: string | undefined,
    start: number,
    external: boolean,
  ): CedarNode {
    const keyword = this.matchWord('action')!;
    const children: CedarNode[] = [...annotations];
    const ids: string[] = [];
    const actionType = qualifyName(namespace, 'Action');
    let end = keyword.span.end;
    for (;;) {
      const token = this.peek();
      if (!token) {
        if (ids.length === 0) {
          this.issue(
            "Expected an action id after 'action'",
            this.zeroSpanAtCurrent(),
            'expected-action-id',
          );
          end = Math.max(end, this.currentOffset());
        }
        break;
      }
      const isBareId = token.kind === 'word' && !ACTION_ID_STOP_WORDS.has(token.text);
      if (token.kind === 'string' || isBareId) {
        this.advance();
        const id = token.kind === 'string' ? (token.value ?? '') : token.text;
        ids.push(id);
        children.push(
          this.node('actionId', token.span.start, token.span.end, [], { value: id, actionType }),
        );
        end = token.span.end;
      } else {
        if (ids.length === 0) {
          this.issue("Expected an action id after 'action'", token.span, 'expected-action-id');
          end = Math.max(end, this.currentOffset());
        }
        break;
      }
      if (!this.at(',')) break;
      end = this.advance()!.span.end;
      const next = this.peek();
      if (
        !next ||
        (next.kind !== 'string' && !(next.kind === 'word' && !ACTION_ID_STOP_WORDS.has(next.text)))
      ) {
        this.issue(
          "Expected an action id after ','",
          next?.span ?? this.zeroSpanAtCurrent(),
          'expected-action-id',
        );
        break;
      }
    }
    if (this.atWord('in')) {
      const memberOf = this.parseMemberOf('action', namespace);
      children.push(memberOf);
      end = Math.max(end, memberOf.span.end);
    }
    if (this.atWord('appliesTo')) {
      const appliesTo = this.parseAppliesTo();
      children.push(appliesTo);
      end = Math.max(end, appliesTo.span.end);
    }
    if (this.at('{')) {
      // Tolerate a bare block after action ids (for example `action "read" {};`)
      // instead of letting its closing brace terminate the namespace early.
      this.issue(
        'Unexpected block after action declaration',
        this.peek()!.span,
        'unexpected-token',
      );
      const open = this.advance()!;
      let depth = 1;
      let closeEnd = open.span.end;
      while (!this.atEnd() && depth > 0) {
        const token = this.peek()!;
        if (token.text === '{') depth += 1;
        else if (token.text === '}') depth -= 1;
        closeEnd = this.advance()!.span.end;
      }
      end = Math.max(end, closeEnd);
    }
    end = this.expectSemicolon('action declaration', end);
    const attrs: CedarNodeAttrs = { ids: ids.join(', '), actionType };
    if (namespace) attrs.namespace = namespace;
    if (external) attrs.external = true;
    return this.node('actionDecl', start, end, children, attrs);
  }

  protected parseCommonTypeDecl(
    annotations: CedarNode[],
    namespace: string | undefined,
    start: number,
  ): CedarNode {
    const keyword = this.matchWord('type')!;
    const children: CedarNode[] = [...annotations];
    let end = keyword.span.end;
    let name = '';
    let qualifiedName = '';
    const nameToken = this.peek();
    if (nameToken?.kind === 'word') {
      this.advance();
      name = nameToken.text;
      qualifiedName = qualifyName(namespace, name);
      children.push(
        this.node('identifier', nameToken.span.start, nameToken.span.end, [], {
          name,
          qualifiedName,
        }),
      );
      end = nameToken.span.end;
    } else {
      this.issue(
        "Expected a type name after 'type'",
        nameToken?.span ?? this.zeroSpanAtCurrent(),
        'expected-type-name',
      );
      end = Math.max(end, this.currentOffset());
    }
    if (this.at('=')) {
      end = this.advance()!.span.end;
      const typeNode = this.parseType();
      if (typeNode) {
        children.push(typeNode);
        end = Math.max(end, typeNode.span.end);
      } else {
        this.issue(
          "Expected a type after '='",
          this.peek()?.span ?? this.zeroSpanAtCurrent(),
          'expected-type',
        );
        end = Math.max(end, this.currentOffset());
      }
    } else {
      this.issue(
        "Expected '=' after common type name",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-token',
      );
    }
    end = this.expectSemicolon('common type declaration', end);
    const attrs: CedarNodeAttrs = { name, qualifiedName };
    if (namespace) attrs.namespace = namespace;
    return this.node('commonTypeDecl', start, end, children, attrs);
  }
}
