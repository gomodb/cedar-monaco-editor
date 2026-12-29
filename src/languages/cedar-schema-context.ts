import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  findAllNodes,
  nodePathAtOffset,
  parseSchema,
  tokenAtOffset,
} from '../core/cedar/index.js';
import { annotationArgumentState } from './cedar-schema-actions.js';
import {
  deepestNodeOfKind,
  pathHas,
  resolveSchemaModelReference,
  type SchemaTypeNameDeclaration,
  toSchemaNameDeclaration,
} from './cedar-schema-cst.js';
import type { CedarCommonTypeInfo, CedarEntityInfo, CedarSchemaModel } from './schema-model.js';

export {
  classifySchemaReferenceScope,
  type ResolvedSchemaModelReference,
  type ResolvedSchemaTypeName,
  resolveSchemaModelReference,
  resolveSchemaTypeName,
  type SchemaReferenceScope,
  type SchemaTypeDeclarationKind,
  type SchemaTypeNameLookup,
  schemaTypeNameLookupFromModel,
  toSchemaNameDeclaration,
} from './cedar-schema-cst.js';

export type SchemaCompletionKind =
  | 'general'
  | 'type'
  | 'record-type'
  | 'entity-in'
  | 'action-in'
  | 'applies-to-entity'
  | 'context-type'
  | 'applies-to-key'
  | 'attribute-key'
  | 'external-keyword'
  | 'namespace-name'
  | 'annotation'
  | 'annotation-argument'
  | 'annotation-argument-start'
  | 'action-string'
  | 'none';

/** A declared entity or common type with its namespace context. */
export type SchemaNameDeclaration = SchemaTypeNameDeclaration;

export interface DeclaredNames {
  entities: SchemaNameDeclaration[];
  commonTypes: SchemaNameDeclaration[];
}

/**
 * A name completion insertion, already qualified for the current namespace.
 * `insertText` is also the visible label and filter text; it is not duplicated
 * as a separate `label` field that could drift from the inserted name.
 */
export interface SchemaNameSuggestion {
  insertText: string;
  fullName: string;
}

export function lastSchemaTokenBefore(
  tokens: CedarToken[],
  offset: number,
): CedarToken | undefined {
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.kind === 'comment' || token.span.start >= offset) continue;
    return token;
  }
  return undefined;
}

/** Merges declarations by fully-qualified name; `current` entries win. */
export function mergeNameDeclarations(
  current: SchemaNameDeclaration[],
  linked: SchemaNameDeclaration[],
): SchemaNameDeclaration[] {
  return uniqueSortedDeclarations([...current, ...linked]);
}

/**
 * Keeps the first declaration per fully-qualified name, dropping empty names,
 * and sorts deterministically by qualified name.
 */
function uniqueSortedDeclarations(declarations: SchemaNameDeclaration[]): SchemaNameDeclaration[] {
  const merged = new Map<string, SchemaNameDeclaration>();
  for (const declaration of declarations) {
    if (!declaration.name || !declaration.qualifiedName) continue;
    if (!merged.has(declaration.qualifiedName)) {
      merged.set(declaration.qualifiedName, declaration);
    }
  }
  return [...merged.values()].sort((left, right) =>
    left.qualifiedName.localeCompare(right.qualifiedName),
  );
}

function declarationFromNameNode(node: CedarNode): SchemaNameDeclaration | undefined {
  // `entityName` and `commonTypeDecl` nodes always carry `qualifiedName`
  // (possibly empty for a missing declaration name).
  const qualifiedName = node.attrs?.qualifiedName;
  return typeof qualifiedName === 'string' && qualifiedName
    ? toSchemaNameDeclaration(qualifiedName)
    : undefined;
}

export function collectDeclaredNames(text: string, parsedDocument?: CedarDocument): DeclaredNames {
  const document = parsedDocument ?? parseSchema(text);
  const entities: SchemaNameDeclaration[] = [];
  const commonTypes: SchemaNameDeclaration[] = [];
  for (const node of findAllNodes(document.root, ['entityName', 'commonTypeDecl'])) {
    const declaration = declarationFromNameNode(node);
    if (!declaration) continue;
    if (node.kind === 'entityName') {
      entities.push(declaration);
      continue;
    }
    commonTypes.push(declaration);
  }
  return {
    entities: uniqueSortedDeclarations(entities),
    commonTypes: uniqueSortedDeclarations(commonTypes),
  };
}

export function collectDeclaredAnnotations(text: string, parsedDocument?: CedarDocument): string[] {
  const document = parsedDocument ?? parseSchema(text);
  const annotations = new Set<string>(['doc']);
  for (const node of findAllNodes(document.root, 'annotation')) {
    const name = node.attrs?.name;
    if (typeof name === 'string' && name.length > 0) annotations.add(name);
  }
  return [...annotations].sort();
}

/**
 * Names that can be written unqualified inside `namespace`, following Cedar's
 * name resolution: declarations in the current namespace are unqualified, root
 * declarations are unqualified fallbacks (unless shadowed by the current
 * namespace), and declarations in other namespaces must be qualified.
 */
export function visibleSchemaNameSuggestions(
  declarations: SchemaNameDeclaration[],
  namespace: string,
): SchemaNameSuggestion[] {
  const currentShortNames = new Set(
    declarations
      .filter((declaration) => declaration.namespace === namespace)
      .map((declaration) => declaration.name),
  );
  const suggestions: SchemaNameSuggestion[] = [];
  const seen = new Set<string>();
  for (const declaration of declarations) {
    let insertion: string;
    if (declaration.namespace === namespace) {
      insertion = declaration.name;
    } else if (declaration.namespace === '') {
      // A root declaration is a valid unqualified fallback unless the current
      // namespace declares the same short name (which would shadow it).
      if (currentShortNames.has(declaration.name)) continue;
      insertion = declaration.name;
    } else {
      insertion = declaration.qualifiedName;
    }
    if (!insertion || seen.has(insertion)) continue;
    seen.add(insertion);
    suggestions.push({
      insertText: insertion,
      fullName: declaration.qualifiedName,
    });
  }
  return suggestions.sort((left, right) => left.insertText.localeCompare(right.insertText));
}

/** Resolves an entity type reference (entity positions resolve entities only). */
export function resolveSchemaEntity(
  model: CedarSchemaModel,
  name: string,
  namespace: string,
): CedarEntityInfo | undefined {
  const resolved = resolveSchemaModelReference(model, name, namespace, 'entity');
  return resolved?.kind === 'entity' ? resolved.entity : undefined;
}

/** Resolves a common type reference (direct context paths resolve common types only). */
export function resolveSchemaCommonType(
  model: CedarSchemaModel,
  name: string,
  namespace: string,
): CedarCommonTypeInfo | undefined {
  const resolved = resolveSchemaModelReference(model, name, namespace, 'context');
  return resolved?.kind === 'commonType' ? resolved.commonType : undefined;
}

const DECLARATION_BODY_KINDS = new Set([
  'entityDecl',
  'actionDecl',
  'commonTypeDecl',
  'recordType',
  'attribute',
  'appliesTo',
  'principalTypes',
  'resourceTypes',
  'contextType',
  'memberOf',
  'typeRef',
  'entityRef',
  'actionRef',
  'actionId',
  'entityName',
  'enumList',
  'tagsType',
  'setType',
  'identifier',
]);

const DECLARATION_START_WORDS = new Set(['entity', 'action', 'type', 'external']);

function tokenAfter(tokens: CedarToken[], offset: number): CedarToken | undefined {
  for (const token of tokens) {
    if (token.kind === 'comment' || token.span.start < offset) continue;
    return token;
  }
  return undefined;
}

/** Stable parser issue code emitted when `external` is not followed by entity/action. */
const UNEXPECTED_EXTERNAL_CODE = 'unexpected-external';

/**
 * True when the cursor follows an `external` keyword that still expects
 * `entity` or `action` (e.g. `external `, `external e`). Correlates the stable
 * `unexpected-external` parser issue span with the `external` token instead of
 * matching parser prose.
 */
function expectsExternalDeclaration(
  document: CedarDocument,
  previous: CedarToken | undefined,
  previousPrevious: CedarToken | undefined,
): boolean {
  let external: CedarToken | undefined;
  if (previous?.text === 'external') external = previous;
  else if (previousPrevious?.text === 'external') external = previousPrevious;
  if (!external) return false;
  const issue = document.errors.find(
    (candidate) =>
      candidate.code === UNEXPECTED_EXTERNAL_CODE &&
      candidate.span.start === external.span.start &&
      candidate.span.end === external.span.end,
  );
  if (!issue) return false;
  // `external type ...` reports the same code ("only allowed on entity and
  // action declarations"), so it is not a keyword-completion position.
  const next = tokenAfter(document.tokens, external.span.end);
  if (next && (next.text === 'type' || next.kind !== 'word')) return false;
  return true;
}

/**
 * True when `namespace` at `token` begins a declaration: it must be preceded by
 * the start of a schema block (`{`, `}`, `;`), an annotation end (`)`), or BOF,
 * and followed by a namespace path word or the opening brace.
 */
function isNamespaceDeclarationKeyword(document: CedarDocument, token: CedarToken): boolean {
  const previous = lastSchemaTokenBefore(document.tokens, token.span.start);
  if (previous && !['{', '}', ';', ')'].includes(previous.text)) {
    // An annotation without arguments (`@doc namespace ...`) ends at its name.
    const beforePrevious = lastSchemaTokenBefore(document.tokens, previous.span.start);
    if (previous.kind !== 'word' || beforePrevious?.text !== '@') return false;
  }
  const next = tokenAfter(document.tokens, token.span.end);
  return !next || next.kind === 'word' || next.text === '{';
}

/**
 * True when the cursor is in a `namespace ... {` header (before its `{`).
 * `namespace` tokens that are names (attributes, type references, action ids,
 * annotation names, ...) are ignored so they do not create false positives.
 */
function inNamespaceHeader(document: CedarDocument, path: CedarNode[], offset: number): boolean {
  if (path.some((node) => DECLARATION_BODY_KINDS.has(node.kind))) return false;
  for (let index = document.tokens.length - 1; index >= 0; index -= 1) {
    const token = document.tokens[index]!;
    if (token.span.start >= offset || token.kind === 'comment') continue;
    if (token.text === '{' || token.text === '}' || token.text === ';') return false;
    if (token.text === '@') return false;
    if (token.kind !== 'word') continue;
    if (DECLARATION_START_WORDS.has(token.text)) return false;
    if (token.text === 'namespace' && isNamespaceDeclarationKeyword(document, token)) return true;
  }
  return false;
}

function closedStringEndsAt(document: CedarDocument, offset: number): boolean {
  const previous = lastSchemaTokenBefore(document.tokens, offset);
  return previous?.kind === 'string' && !previous.unterminated && previous.span.end === offset;
}

/**
 * True when the cursor is directly after the closing `}` of a record that is
 * the top-level shape of an entity, common type, or entity `tags` type. The
 * cursor is then at declaration level, not inside the record.
 */
function closedDeclarationRecordEnd(
  path: CedarNode[],
  previous: CedarToken | undefined,
  offset: number,
): boolean {
  const last = path[path.length - 1];
  if (!last || last.kind !== 'recordType' || last.span.end !== offset) return false;
  if (previous?.text !== '}') return false;
  const parent = path[path.length - 2];
  if (!parent) return false;
  if (parent.kind === 'entityDecl' || parent.kind === 'commonTypeDecl') return true;
  return parent.kind === 'tagsType' && path[path.length - 3]?.kind === 'entityDecl';
}

/**
 * True when the preceding tokens place the cursor in a schema type position
 * (after `:`, `tags`, `=`, `<`, or inside an incomplete type reference).
 */
function isTypePosition(path: CedarNode[], previous: CedarToken | undefined): boolean {
  const deepest = path[path.length - 1];
  // `spanContainsOffset` is end-inclusive, so the cursor directly after a
  // completed `Set<...>` still has `setType` as its deepest node. A type
  // cannot follow the closing `>` (e.g. `Set<String>Long`), so this is not a
  // type position.
  if (previous?.text === '>') return false;
  if (previous?.text === ':') return true;
  if (previous?.text === '<' && pathHas(path, 'setType')) return true;
  if (previous?.text === '=' && (pathHas(path, 'commonTypeDecl') || pathHas(path, 'entityDecl'))) {
    return true;
  }
  if (previous?.text === 'tags' && pathHas(path, 'tagsType')) return true;
  return deepest?.kind === 'typeRef' || deepest?.kind === 'setType';
}

export function getSchemaCompletionContext(
  text: string,
  offset: number,
  parsedDocument?: CedarDocument,
): SchemaCompletionKind {
  const document = parsedDocument ?? parseSchema(text);
  const tokens = document.tokens;
  const token = tokenAtOffset(tokens, offset);
  if (token?.kind === 'comment') return 'none';
  const path = nodePathAtOffset(document.root, offset);

  if (token?.kind === 'string') {
    return path.some((node) => node.kind === 'actionRef') ? 'action-string' : 'none';
  }
  // The cursor is directly after a closed string literal: inserting anything
  // here would land after the closing quote (`Action::"a"a`, `enum ["red"ns`).
  // Unterminated/in-string positions were handled above.
  if (closedStringEndsAt(document, offset)) return 'none';

  const annotationState = annotationArgumentState(document, path, offset);
  if (annotationState === 'start') return 'annotation-argument-start';
  if (annotationState === 'inside') return 'annotation-argument';

  const previous = lastSchemaTokenBefore(tokens, offset);
  const previousPrevious = previous
    ? lastSchemaTokenBefore(tokens, previous.span.start)
    : undefined;
  if (
    path.some((node) => node.kind === 'annotation') &&
    (previous?.text === '@' || (previous?.kind === 'word' && previousPrevious?.text === '@'))
  ) {
    return 'annotation';
  }

  // `external ` / `external e` — only `entity` and `action` can follow.
  if (expectsExternalDeclaration(document, previous, previousPrevious)) return 'external-keyword';

  if (inNamespaceHeader(document, path, offset)) return 'namespace-name';

  if (pathHas(path, 'appliesTo')) {
    if (pathHas(path, 'principalTypes') || pathHas(path, 'resourceTypes')) {
      // A closed principal/resource list must not receive another entity name.
      if (previous?.text === ']') return 'none';
      return 'applies-to-entity';
    }
    if (pathHas(path, 'contextType')) {
      if (pathHas(path, 'recordType') || pathHas(path, 'attribute') || pathHas(path, 'setType')) {
        return isTypePosition(path, previous) ? 'type' : 'attribute-key';
      }
      return 'context-type';
    }
    if (previous?.text === '{' || previous?.text === ',') return 'applies-to-key';
    if (
      previous?.kind === 'word' &&
      (previousPrevious?.text === '{' || previousPrevious?.text === ',')
    ) {
      return 'applies-to-key';
    }
    return 'none';
  }

  const memberOf = deepestNodeOfKind(path, ['memberOf']);
  if (memberOf && previous?.text !== ']') {
    return memberOf.attrs?.target === 'action' ? 'action-in' : 'entity-in';
  }

  const recordType = deepestNodeOfKind(path, ['recordType']);
  if (recordType) {
    if (closedDeclarationRecordEnd(path, previous, offset)) return 'general';
    return isTypePosition(path, previous) ? 'type' : 'attribute-key';
  }

  if (isTypePosition(path, previous)) {
    // `entity U = ...` only accepts a record type (grammar: `[['='] RecType]`).
    if (previous?.text === '=' && pathHas(path, 'entityDecl')) return 'record-type';
    return 'type';
  }

  return 'general';
}
