import { referenceTokens } from './cedar/token-cache.js';
import type { CedarToken } from './cedar/types.js';
import {
  actionTypeForNamespace,
  parseActionUid,
  parseShadowDefinition,
  parseUndeclaredActions,
  type TextMatch,
  unescapeCedarString,
} from './schema-diagnostics.js';

/** Extracts the schema symbol named by a link error message, when known. */
export function issueTarget(message: string): string | undefined {
  // Targets can contain backticks (action ids are quoted strings), so capture
  // greedily up to the fixed message suffix instead of using `[^`]+`.
  const duplicateAction = /action `(.+)` is defined twice$/.exec(message);
  if (duplicateAction) return duplicateAction[1];
  const duplicateEntity = /entity type `(.+)` is defined twice$/.exec(message);
  if (duplicateEntity) return duplicateEntity[1];
  const enumMismatch = /enumerated entity type `(.+)` has different values/.exec(message);
  if (enumMismatch) return enumMismatch[1];
  const ancestorChange = /defined entity type `(.+)`$/.exec(message);
  if (ancestorChange) return ancestorChange[1];
  const actionParents = /declarations of action `(.+)` have different parents$/.exec(message);
  if (actionParents) return actionParents[1];
  const shadow = parseShadowDefinition(message);
  if (shadow) return shadow.shadowing;
  const undeclared = parseUndeclaredActions(message);
  if (undeclared) {
    // List messages name several action UIDs (`Action::"a" and Action::"b"`);
    // anchor on the first one. Singular messages already match this pattern.
    return undeclared.uids[0]?.raw ?? undeclared.value;
  }
  return undefined;
}

/** One declaration found by `walkCedarDeclarations`. */
export interface CedarDeclaration {
  kind: 'entity' | 'action' | 'type';
  /** True for `external entity` / `external action` declarations. */
  external: boolean;
  /** Enclosing namespace, or `''` at the root. */
  namespace: string;
  /** Unqualified entity/type name, or the decoded action id. */
  name: string;
  /** Span of the declared name (for actions, the raw id inside the quotes). */
  span: TextMatch;
}

interface DeclarationScope {
  namespace?: string;
  /** Namespace scopes keep declaration level; other braces (shapes, appliesTo) do not. */
  block: boolean;
}

function nextSignificantToken(tokens: readonly CedarToken[], index: number): number {
  let current = index;
  while (tokens[current]?.kind === 'comment') current += 1;
  return current;
}

function parseNamespaceHeader(
  tokens: readonly CedarToken[],
  start: number,
  parentNamespace: string,
): { name: string; braceIndex: number } | null {
  const parts: string[] = [];
  let index = start;
  for (;;) {
    index = nextSignificantToken(tokens, index);
    const token = tokens[index];
    if (!token) return null;
    if (token.kind === 'punct' && token.text === '{') {
      if (parts.length === 0) return null;
      const path = parts.join('::');
      return {
        name: parentNamespace ? `${parentNamespace}::${path}` : path,
        braceIndex: index,
      };
    }
    if (token.kind === 'word') {
      parts.push(token.text);
      index += 1;
      continue;
    }
    if (token.kind === 'punct' && token.text === '::') {
      index += 1;
      continue;
    }
    return null;
  }
}

function parseEntityDeclarations(
  tokens: readonly CedarToken[],
  keywordIndex: number,
  external: boolean,
  namespace: string,
  onDeclaration: (declaration: CedarDeclaration) => void,
): number {
  let cursor = nextSignificantToken(tokens, keywordIndex + 1);
  for (;;) {
    const name = tokens[cursor];
    if (!name || name.kind !== 'word' || name.text === 'in') break;
    onDeclaration({
      kind: 'entity',
      external,
      namespace,
      name: name.text,
      span: { offset: name.span.start, length: name.span.end - name.span.start },
    });
    cursor = nextSignificantToken(tokens, cursor + 1);
    const separator = tokens[cursor];
    if (separator?.kind === 'punct' && separator.text === ',') {
      cursor = nextSignificantToken(tokens, cursor + 1);
      continue;
    }
    break;
  }
  return cursor;
}

function parseActionDeclarations(
  tokens: readonly CedarToken[],
  keywordIndex: number,
  external: boolean,
  namespace: string,
  onDeclaration: (declaration: CedarDeclaration) => void,
): number {
  let cursor = nextSignificantToken(tokens, keywordIndex + 1);
  for (;;) {
    const idToken = tokens[cursor];
    if (!idToken) break;
    let id: string;
    let span: TextMatch;
    if (idToken.kind === 'string') {
      // The lexer already decoded `value` with the shared Cedar decoder; keeps
      // the raw fallback for tokens built without a decoded value. `closed`
      // uses the lexer's `unterminated` flag, not raw trailing-quote inspection:
      // `"a\"` at EOF or before a newline ends in an escaped quote but is not
      // closed, so the raw id (and its span) must keep the escaped quote.
      const closed = !idToken.unterminated;
      id = idToken.value ?? unescapeCedarString(idToken.text.slice(1, closed ? -1 : undefined));
      span = {
        offset: idToken.span.start + 1,
        length: Math.max(
          0,
          (closed ? idToken.span.end - 1 : idToken.span.end) - (idToken.span.start + 1),
        ),
      };
    } else if (idToken.kind === 'word' && idToken.text !== 'in') {
      // `appliesTo` is an action id unless it introduces the appliesTo block
      // (`action appliesTo;`, `action appliesTo, foo;` are valid ids).
      if (idToken.text === 'appliesTo') {
        const next = tokens[nextSignificantToken(tokens, cursor + 1)];
        if (next?.kind === 'punct' && next.text === '{') break;
      }
      id = idToken.text;
      span = { offset: idToken.span.start, length: idToken.span.end - idToken.span.start };
    } else {
      break;
    }
    onDeclaration({ kind: 'action', external, namespace, name: id, span });
    cursor = nextSignificantToken(tokens, cursor + 1);
    const separator = tokens[cursor];
    if (separator?.kind === 'punct' && separator.text === ',') {
      cursor = nextSignificantToken(tokens, cursor + 1);
      continue;
    }
    break;
  }
  return cursor;
}

/**
 * Walks declaration-level Cedar schema declarations, invoking `onDeclaration`
 * for every entity type, action, and common type in source order (including
 * `external` declarations). Namespace scopes are tracked so names are
 * namespace-qualified; comments, strings, and nested shapes/appliesTo blocks
 * cannot contribute declarations. Shared by target matching and incomplete
 * external-declaration indexing so both follow the same declaration grammar.
 */
export function walkCedarDeclarations(
  tokens: readonly CedarToken[],
  onDeclaration: (declaration: CedarDeclaration) => void,
): void {
  const scopes: DeclarationScope[] = [];
  let pendingNamespace: string | undefined;
  let index = 0;
  const currentNamespace = (): string => {
    for (let cursor = scopes.length - 1; cursor >= 0; cursor -= 1) {
      const namespace = scopes[cursor]?.namespace;
      if (namespace) return namespace;
    }
    return '';
  };
  const atDeclarationLevel = (): boolean => scopes.every((scope) => !scope.block);

  while (index < tokens.length) {
    const token = tokens[index];
    if (!token || token.kind === 'comment') {
      index += 1;
      continue;
    }
    if (token.kind === 'punct' && token.text === '{') {
      if (pendingNamespace !== undefined) {
        scopes.push({ namespace: pendingNamespace, block: false });
        pendingNamespace = undefined;
      } else {
        scopes.push({ block: true });
      }
      index += 1;
      continue;
    }
    if (token.kind === 'punct' && token.text === '}') {
      scopes.pop();
      pendingNamespace = undefined;
      index += 1;
      continue;
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'namespace') {
      const header = parseNamespaceHeader(tokens, index + 1, currentNamespace());
      if (header) {
        pendingNamespace = header.name;
        index = header.braceIndex;
        continue;
      }
      index += 1;
      continue;
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'external') {
      const keywordIndex = nextSignificantToken(tokens, index + 1);
      const keyword = tokens[keywordIndex];
      if (keyword?.kind === 'word' && keyword.text === 'entity') {
        index = parseEntityDeclarations(
          tokens,
          keywordIndex,
          true,
          currentNamespace(),
          onDeclaration,
        );
        continue;
      }
      if (keyword?.kind === 'word' && keyword.text === 'action') {
        index = parseActionDeclarations(
          tokens,
          keywordIndex,
          true,
          currentNamespace(),
          onDeclaration,
        );
        continue;
      }
      index += 1;
      continue;
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'entity') {
      index = parseEntityDeclarations(tokens, index, false, currentNamespace(), onDeclaration);
      continue;
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'action') {
      index = parseActionDeclarations(tokens, index, false, currentNamespace(), onDeclaration);
      continue;
    }
    if (atDeclarationLevel() && token.kind === 'word' && token.text === 'type') {
      const nameIndex = nextSignificantToken(tokens, index + 1);
      const name = tokens[nameIndex];
      if (name?.kind === 'word') {
        onDeclaration({
          kind: 'type',
          external: false,
          namespace: currentNamespace(),
          name: name.text,
          span: { offset: name.span.start, length: name.span.end - name.span.start },
        });
        index = nextSignificantToken(tokens, nameIndex + 1);
        continue;
      }
      index += 1;
      continue;
    }
    index += 1;
  }
}

/**
 * Lexer-backed locator for the last declaration matching a qualified entity,
 * action UID, or common-type target. Comments and strings cannot contribute
 * fake declarations, and escaped action ids are matched by their decoded value
 * while the returned span covers the raw id characters inside the quotes.
 */
export function cedarTargetMatch(text: string, target: string): TextMatch | null {
  const action = parseActionUid(target);
  const tokens = referenceTokens(text);
  let found: TextMatch | null = null;
  walkCedarDeclarations(tokens, (declaration) => {
    if (action) {
      if (declaration.kind !== 'action' || declaration.name !== action.id) return;
      if (
        actionTypeForNamespace(declaration.namespace) === actionTypeForNamespace(action.namespace)
      ) {
        found = declaration.span;
      }
      return;
    }
    if (declaration.kind === 'action') return;
    const qualified = declaration.namespace
      ? `${declaration.namespace}::${declaration.name}`
      : declaration.name;
    if (qualified === target) found = declaration.span;
  });
  return found;
}
