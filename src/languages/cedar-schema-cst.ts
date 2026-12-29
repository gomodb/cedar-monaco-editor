import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  tokenAtOffset,
} from '../core/cedar/index.js';
import { splitQualifiedName } from './qualified-name.js';
import type { CedarCommonTypeInfo, CedarEntityInfo, CedarSchemaModel } from './schema-model.js';

export function inTokenSpan(token: CedarToken | undefined, node: CedarNode): boolean {
  if (!token) return false;
  return token.span.start >= node.span.start && token.span.end <= node.span.end;
}

/**
 * Finds the token under the cursor, tolerating a cursor placed directly after a
 * word/string token (Monaco positions are between characters).
 */
export function tokenForHover(
  document: CedarDocument,
  offset: number,
  word?: string,
): CedarToken | undefined {
  if (offset < 0) return undefined;
  const direct = tokenAtOffset(document.tokens, offset);
  let ending: CedarToken | undefined;
  for (const token of document.tokens) {
    if (token.kind === 'comment') {
      if (token.span.end === offset && token.text.startsWith('//')) return token;
      continue;
    }
    if (token.span.end !== offset) continue;
    if (
      token.kind === 'word' &&
      (word === undefined || token.text === word || direct === undefined)
    ) {
      ending = token;
      break;
    }
    if (token.kind === 'string') {
      if (
        word === undefined ||
        token.value === word ||
        token.text === word ||
        direct === undefined
      ) {
        ending = token;
        break;
      }
    }
  }
  if (ending && (!direct || direct.kind === 'punct')) return ending;
  return direct ?? ending;
}

export function deepestNodeOfKind(
  path: CedarNode[],
  kinds: readonly string[],
): CedarNode | undefined {
  const kindSet = new Set(kinds);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (kindSet.has(path[index]!.kind)) return path[index];
  }
  return undefined;
}

export function pathHas(path: CedarNode[], kind: string): boolean {
  return path.some((node) => node.kind === kind);
}

export function namespaceFromPath(path: CedarNode[]): string {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index]!;
    if (node.kind === 'namespace') {
      const name = node.attrs?.name;
      return typeof name === 'string' ? name : '';
    }
  }
  return '';
}

/** Token covering the attribute's name (skipping leading annotations). */
function attributeNameToken(document: CedarDocument, attribute: CedarNode): CedarToken | undefined {
  let start = attribute.span.start;
  for (const child of attribute.children) {
    if (child.kind === 'annotation') start = Math.max(start, child.span.end);
  }
  for (const token of document.tokens) {
    if (token.kind === 'comment' || token.span.start < start) continue;
    if (token.span.start >= attribute.span.end) break;
    return token;
  }
  return undefined;
}

export function isAttributeNameToken(
  document: CedarDocument,
  attribute: CedarNode,
  token: CedarToken | undefined,
): boolean {
  if (!token) return false;
  const nameToken = attributeNameToken(document, attribute);
  return Boolean(
    nameToken && nameToken.span.start === token.span.start && nameToken.span.end === token.span.end,
  );
}

function annotationNameToken(
  document: CedarDocument,
  annotation: CedarNode,
): CedarToken | undefined {
  for (const token of document.tokens) {
    if (token.kind === 'comment' || token.span.start < annotation.span.start) continue;
    if (token.span.start >= annotation.span.end) break;
    if (token.text === '@') continue;
    return token.kind === 'word' ? token : undefined;
  }
  return undefined;
}

export function isAnnotationNameToken(
  document: CedarDocument,
  annotation: CedarNode,
  token: CedarToken | undefined,
): boolean {
  const nameToken = annotationNameToken(document, annotation);
  return Boolean(
    token &&
    nameToken &&
    token.span.start === nameToken.span.start &&
    token.span.end === nameToken.span.end,
  );
}

export interface NamespaceHeaderTokens {
  keyword?: CedarToken;
  nameTokens: CedarToken[];
}

/** True when the reference node ends with a dangling `::` (e.g. `App::`). */
export function nodeEndsWithTrailingScope(document: CedarDocument, node: CedarNode): boolean {
  let last: CedarToken | undefined;
  for (const token of document.tokens) {
    if (
      token.kind === 'comment' ||
      token.span.start < node.span.start ||
      token.span.end > node.span.end
    ) {
      continue;
    }
    last = token;
  }
  return last?.text === '::';
}

export function namespaceHeaderTokens(
  document: CedarDocument,
  namespaceNode: CedarNode,
): NamespaceHeaderTokens {
  let start = namespaceNode.span.start;
  for (const child of namespaceNode.children) {
    if (child.kind === 'annotation') start = Math.max(start, child.span.end);
  }
  const tokens = document.tokens.filter(
    (token) =>
      token.kind !== 'comment' &&
      token.span.start >= start &&
      token.span.start < namespaceNode.span.end,
  );
  let keywordIndex = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind !== 'word' || token.text !== 'namespace') continue;
    // Skip `@namespace(...)`: an annotation whose name collides with the keyword.
    if (tokens[index - 1]?.text === '@') continue;
    keywordIndex = index;
    break;
  }
  if (keywordIndex === -1) return { nameTokens: [] };
  const nameTokens: CedarToken[] = [];
  // Header grammar: `namespace` word ('::' word)* `{`. Stop at the first token
  // that cannot continue the namespace path (e.g. body words when `{` is
  // missing, as in `namespace App entity U;`).
  let index = keywordIndex + 1;
  while (index < tokens.length) {
    const token = tokens[index]!;
    if (token.kind !== 'word') break;
    nameTokens.push(token);
    index += 1;
    if (tokens[index]?.text !== '::') break;
    index += 1;
  }
  return { keyword: tokens[keywordIndex], nameTokens };
}

/**
 * How an unqualified type name is resolved in Cedar schema text:
 * - `entity`: entity positions (`appliesTo` principal/resource, entity `in`).
 * - `context`: a direct `context:` type path.
 * - `type`: every other type reference (record attributes, `Set<...>`, tags, ...).
 */
export type SchemaReferenceScope = 'entity' | 'context' | 'type';

export type SchemaTypeDeclarationKind = 'entity' | 'commonType';

/** The declaration fields needed to resolve unqualified/qualified names. */
export interface SchemaTypeNameDeclaration {
  name: string;
  namespace: string;
  qualifiedName: string;
}

/** Declarations available for unqualified/qualified name resolution. */
export interface SchemaTypeNameLookup {
  entities: SchemaTypeNameDeclaration[];
  commonTypes: SchemaTypeNameDeclaration[];
}

export interface ResolvedSchemaTypeName {
  kind: SchemaTypeDeclarationKind;
  declaration: SchemaTypeNameDeclaration;
}

export type ResolvedSchemaModelReference =
  | { kind: 'entity'; entity: CedarEntityInfo }
  | { kind: 'commonType'; commonType: CedarCommonTypeInfo };

/**
 * Classifies the reference at a CST path using Cedar's position-dependent name
 * resolution. Entity references (`entityRef`) only ever name entity types; a
 * direct `context:` type path only names common types; all other type
 * references may name either kind. Record, attribute, and `Set<...>` nesting
 * under `contextType` are general type positions: a type reference inside
 * `context: Set<Foo>` or `context: { a: Foo }` may name an entity (Cedar only
 * restricts the top-level context type itself).
 */
export function classifySchemaReferenceScope(path: CedarNode[]): SchemaReferenceScope {
  if (path.some((node) => node.kind === 'entityRef')) return 'entity';
  let contextIndex = -1;
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (path[index]!.kind === 'contextType') {
      contextIndex = index;
      break;
    }
  }
  if (contextIndex !== -1) {
    const nested = path
      .slice(contextIndex + 1)
      .some(
        (node) =>
          node.kind === 'recordType' || node.kind === 'attribute' || node.kind === 'setType',
      );
    if (!nested) return 'context';
  }
  return 'type';
}

function qualifiedDeclaration(
  declarations: SchemaTypeNameDeclaration[],
  qualifiedName: string,
): SchemaTypeNameDeclaration | undefined {
  return declarations.find((declaration) => declaration.qualifiedName === qualifiedName);
}

function unqualifiedDeclaration(
  declarations: SchemaTypeNameDeclaration[],
  name: string,
  namespace: string,
): SchemaTypeNameDeclaration | undefined {
  if (namespace) {
    const local = declarations.find(
      (declaration) => declaration.namespace === namespace && declaration.name === name,
    );
    if (local) return local;
  }
  return declarations.find(
    (declaration) => declaration.namespace === '' && declaration.name === name,
  );
}

/**
 * Resolves a type/entity reference name against declared names, following
 * Cedar's position-dependent lookup order:
 * - `entity`: current entity → root entity.
 * - `context`: current common type → root common type.
 * - `type`: current common type → current entity → root common type → root
 *   entity; qualified names are absolute (common type before entity type).
 */
export function resolveSchemaTypeName(
  lookup: SchemaTypeNameLookup,
  name: string,
  namespace: string,
  scope: SchemaReferenceScope,
): ResolvedSchemaTypeName | undefined {
  const qualified = name.includes('::');
  if (scope === 'entity') {
    const declaration = qualified
      ? qualifiedDeclaration(lookup.entities, name)
      : unqualifiedDeclaration(lookup.entities, name, namespace);
    return declaration ? { kind: 'entity', declaration } : undefined;
  }
  if (scope === 'context') {
    const declaration = qualified
      ? qualifiedDeclaration(lookup.commonTypes, name)
      : unqualifiedDeclaration(lookup.commonTypes, name, namespace);
    return declaration ? { kind: 'commonType', declaration } : undefined;
  }
  if (qualified) {
    const commonType = qualifiedDeclaration(lookup.commonTypes, name);
    if (commonType) return { kind: 'commonType', declaration: commonType };
    const entity = qualifiedDeclaration(lookup.entities, name);
    return entity ? { kind: 'entity', declaration: entity } : undefined;
  }
  if (namespace) {
    const localCommon = lookup.commonTypes.find(
      (declaration) => declaration.namespace === namespace && declaration.name === name,
    );
    if (localCommon) return { kind: 'commonType', declaration: localCommon };
    const localEntity = lookup.entities.find(
      (declaration) => declaration.namespace === namespace && declaration.name === name,
    );
    if (localEntity) return { kind: 'entity', declaration: localEntity };
  }
  const rootCommon = lookup.commonTypes.find(
    (declaration) => declaration.namespace === '' && declaration.name === name,
  );
  if (rootCommon) return { kind: 'commonType', declaration: rootCommon };
  const rootEntity = lookup.entities.find(
    (declaration) => declaration.namespace === '' && declaration.name === name,
  );
  return rootEntity ? { kind: 'entity', declaration: rootEntity } : undefined;
}

/** Builds a name declaration from a fully-qualified schema name. */
export function toSchemaNameDeclaration(qualifiedName: string): SchemaTypeNameDeclaration {
  const { namespace, name } = splitQualifiedName(qualifiedName);
  return { name, namespace, qualifiedName };
}

const typeNameLookups = new WeakMap<CedarSchemaModel, SchemaTypeNameLookup>();

/**
 * Cached declaration index for `model`; schema models are treated as immutable,
 * so the lookup is built once per model and reused by every hover resolution.
 */
export function schemaTypeNameLookupFromModel(model: CedarSchemaModel): SchemaTypeNameLookup {
  const cached = typeNameLookups.get(model);
  if (cached) return cached;
  const lookup: SchemaTypeNameLookup = {
    entities: model.entityTypes.map((entity) => toSchemaNameDeclaration(entity.name)),
    commonTypes: model.commonTypes.map((commonType) => toSchemaNameDeclaration(commonType.name)),
  };
  typeNameLookups.set(model, lookup);
  return lookup;
}

/** Resolves a schema reference against the model using {@link resolveSchemaTypeName}. */
export function resolveSchemaModelReference(
  model: CedarSchemaModel,
  name: string,
  namespace: string,
  scope: SchemaReferenceScope,
): ResolvedSchemaModelReference | undefined {
  const resolved = resolveSchemaTypeName(
    schemaTypeNameLookupFromModel(model),
    name,
    namespace,
    scope,
  );
  if (!resolved) return undefined;
  if (resolved.kind === 'entity') {
    const entity = model.entityTypes.find(
      (candidate) => candidate.name === resolved.declaration.qualifiedName,
    );
    return entity ? { kind: 'entity', entity } : undefined;
  }
  const commonType = model.commonTypes.find(
    (candidate) => candidate.name === resolved.declaration.qualifiedName,
  );
  return commonType ? { kind: 'commonType', commonType } : undefined;
}
