import type { languages } from 'monaco-editor';

import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  parseSchema,
} from '../core/cedar/index.js';
import {
  actionRefTargetTypes,
  resolveActionDeclaration,
  resolveActionReference,
} from './cedar-schema-actions.js';
import { resolveAttributeInPath } from './cedar-schema-attribute-hover.js';
import { resolveSchemaCommonType, resolveSchemaEntity } from './cedar-schema-context.js';
import {
  classifySchemaReferenceScope,
  deepestNodeOfKind,
  namespaceFromPath,
  type NamespaceHeaderTokens,
  namespaceHeaderTokens,
  nodeEndsWithTrailingScope,
  resolveSchemaModelReference,
} from './cedar-schema-cst.js';
import { BUILTIN_NAMESPACE, KEYWORD_DOCS } from './cedar-schema-data.js';
import { resolveSchemaHoverTarget } from './cedar-schema-hover-cst.js';
import {
  actionMarkdown,
  attributeMarkdown,
  commonTypeMarkdown,
  entityMarkdown,
  enumValueMarkdown,
  inlineCode,
} from './schema-markdown.js';
import type { CedarSchemaModel } from './schema-model.js';

export interface SchemaSymbolHoverTarget {
  offset: number;
  word: string;
  lineNumber: number;
  startColumn: number;
  endColumn: number;
}

const BUILTIN_NAMESPACE_MARKDOWN = [
  '**Cedar built-in namespace** `__cedar`',
  '',
  'Use `__cedar::` to unambiguously name primitive and extension types, e.g. `__cedar::String` or `__cedar::ipaddr`.',
].join('\n');

function hoverResult(markdown: string, target: SchemaSymbolHoverTarget): languages.Hover {
  return {
    contents: [{ value: markdown }],
    range: {
      startLineNumber: target.lineNumber,
      startColumn: target.startColumn,
      endLineNumber: target.lineNumber,
      endColumn: target.endColumn,
    },
  };
}

function namespaceMarkdown(model: CedarSchemaModel, name: string): string {
  const prefix = `${name}::`;
  const isDirect = (fullName: string): boolean => {
    if (!fullName.startsWith(prefix)) return false;
    return !fullName.slice(prefix.length).includes('::');
  };
  const entities = model.entityTypes
    .filter((entity) => isDirect(entity.name))
    .map((entity) => entity.name);
  const actions = model.actions
    .filter((action) => isDirect(action.actionType))
    .map((action) => action.fullName);
  const commonTypes = model.commonTypes
    .filter((commonType) => isDirect(commonType.name))
    .map((commonType) => commonType.name);

  const lines = [`**Namespace** ${inlineCode(name)}`];
  if (entities.length > 0) {
    lines.push('', 'Entity types:', ...entities.map((entity) => `- ${inlineCode(entity)}`));
  }
  if (commonTypes.length > 0) {
    lines.push(
      '',
      'Common types:',
      ...commonTypes.map((commonType) => `- ${inlineCode(commonType)}`),
    );
  }
  if (actions.length > 0) {
    lines.push('', 'Actions:', ...actions.map((action) => `- ${inlineCode(action)}`));
  }
  if (entities.length === 0 && actions.length === 0 && commonTypes.length === 0) {
    lines.push('', 'No direct entity types, common types, or actions.');
  }
  return lines.join('\n');
}

function namespacePrefixMarkdown(prefix: string, namespaces: string[]): string {
  return [
    `**Namespace prefix** ${inlineCode(prefix)}`,
    '',
    'Namespaces starting with this prefix:',
    ...namespaces.map((namespace) => `- ${inlineCode(namespace)}`),
  ].join('\n');
}

function actionTypeMarkdown(actionType: string): string {
  return [
    `**Action type** ${inlineCode(actionType)}`,
    '',
    `Action UIDs of this type are written ${inlineCode(`${actionType}::"id"`)}.`,
  ].join('\n');
}

function actionHoverForReference(
  model: CedarSchemaModel,
  writtenType: string | undefined,
  id: string,
  namespace: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const action = resolveActionReference(model, writtenType, id, namespace);
  return action ? hoverResult(actionMarkdown(action), target) : null;
}

/**
 * Hover for the type word of an action reference. Unqualified `Action`
 * resolves current-namespace-first for the referenced id (root fallback), so
 * the shown action type matches the action the UID actually resolves to.
 * Qualified action types must exist in the model.
 */
function actionTypeWordHover(
  model: CedarSchemaModel,
  writtenType: string,
  id: string,
  namespace: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  if (writtenType.includes('::')) {
    const exists = model.actions.some((action) => action.actionType === writtenType);
    return exists ? hoverResult(actionTypeMarkdown(writtenType), target) : null;
  }
  // An unqualified action type is always `Action`; any other bare word is a
  // namespace prefix (e.g. `BasicAction::`), never an action type.
  if (writtenType !== 'Action') return null;
  if (id) {
    const action = resolveActionReference(model, writtenType, id, namespace);
    if (action) return hoverResult(actionTypeMarkdown(action.actionType), target);
  }
  // Incomplete/unknown id: fall back to the current namespace's `Action` type,
  // then the root type (unqualified `Action` resolves current-first).
  for (const candidate of actionRefTargetTypes(writtenType, namespace)) {
    if (model.actions.some((action) => action.actionType === candidate)) {
      return hoverResult(actionTypeMarkdown(candidate), target);
    }
  }
  return null;
}

function attributeHoverAt(
  model: CedarSchemaModel,
  path: CedarNode[],
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const attribute = resolveAttributeInPath(model, path);
  return attribute ? hoverResult(attributeMarkdown(attribute), target) : null;
}

function enumStringHover(
  model: CedarSchemaModel,
  path: CedarNode[],
  value: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const entityDecl = deepestNodeOfKind(path, ['entityDecl']);
  if (!entityDecl) return null;
  // `entity A, B enum [...]` shares one enum list across both names. Enum-value
  // strings are not inside any `entityName` span, so offset lookup cannot
  // disambiguate them; iterate the declared names in order so the first
  // resolvable name carrying the hovered value wins. A name missing from the
  // model (e.g. an external entity) falls through to the next declared name,
  // while a resolvable first name still wins. Entity-name hover remains
  // offset-accurate for each name.
  const namespace = namespaceFromPath(path);
  for (const child of entityDecl.children) {
    if (child.kind !== 'entityName') continue;
    const name = child.attrs?.qualifiedName ?? child.attrs?.name;
    if (typeof name !== 'string') continue;
    const entity = resolveSchemaEntity(model, name, namespace);
    if (!entity?.enumValues || !entity.enumValues.includes(value)) continue;
    return hoverResult(enumValueMarkdown(entity, value), target);
  }
  return null;
}

function actionRefStringHover(
  model: CedarSchemaModel,
  path: CedarNode[],
  actionRef: CedarNode,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const writtenType =
    typeof actionRef.attrs?.writtenType === 'string' ? actionRef.attrs.writtenType : undefined;
  const id = actionRef.attrs?.id;
  if (typeof id !== 'string') return null;
  return actionHoverForReference(model, writtenType, id, namespaceFromPath(path), target);
}

function actionRefWordHover(
  model: CedarSchemaModel,
  document: CedarDocument,
  path: CedarNode[],
  actionRef: CedarNode,
  token: CedarToken,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const namespace = namespaceFromPath(path);
  const writtenName = actionRef.attrs?.name;
  if (typeof writtenName === 'string') {
    const id = typeof actionRef.attrs?.id === 'string' ? actionRef.attrs.id : writtenName;
    return actionHoverForReference(model, 'Action', id, namespace, target);
  }

  const writtenType =
    typeof actionRef.attrs?.writtenType === 'string' ? actionRef.attrs.writtenType : 'Action';
  const segments = writtenType.split('::');
  const index = tokenIndexWithin(document.tokens, actionRef, token);
  if (index === -1) return null;
  const prefix = segments.slice(0, index + 1).join('::');
  if (index < segments.length - 1) return prefixHover(model, prefix, target);

  const id = typeof actionRef.attrs?.id === 'string' ? actionRef.attrs.id : '';
  if (nodeEndsWithTrailingScope(document, actionRef)) {
    // A dangling `::` makes the hovered segment a namespace path (`App::`,
    // `App::Sub::`, `BasicAction::`); only unqualified `Action::` (and known
    // qualified action types) still resolve as an action type.
    return (
      prefixHover(model, prefix, target) ??
      actionTypeWordHover(model, writtenType, id, namespace, target)
    );
  }
  return actionTypeWordHover(model, writtenType, id, namespace, target);
}

function prefixHover(
  model: CedarSchemaModel,
  prefix: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  if (prefix === BUILTIN_NAMESPACE) return hoverResult(BUILTIN_NAMESPACE_MARKDOWN, target);
  if (model.namespaces.includes(prefix)) {
    return hoverResult(namespaceMarkdown(model, prefix), target);
  }
  const nested = model.namespaces.filter((namespace) => namespace.startsWith(`${prefix}::`));
  if (nested.length > 0) {
    return hoverResult(namespacePrefixMarkdown(prefix, nested.sort()), target);
  }
  return null;
}

/** Index of `token` among the word tokens inside `node` (for `A::B` paths). */
function tokenIndexWithin(tokens: CedarToken[], node: CedarNode, token: CedarToken): number {
  const wordTokens = tokens.filter(
    (candidate) =>
      candidate.kind === 'word' &&
      candidate.span.start >= node.span.start &&
      candidate.span.end <= node.span.end,
  );
  return wordTokens.findIndex((candidate) => candidate.span.start === token.span.start);
}

function referenceWordHover(
  model: CedarSchemaModel,
  document: CedarDocument,
  path: CedarNode[],
  reference: CedarNode,
  token: CedarToken,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const fullName = reference.attrs?.name ?? reference.attrs?.entityType;
  if (typeof fullName !== 'string' || fullName.length === 0) return null;
  const segments = fullName.split('::');
  const index = tokenIndexWithin(document.tokens, reference, token);
  if (index === -1) return null;
  // For multi-segment references intermediate segments are namespaces; a
  // dangling `::` makes the final segment a namespace prefix too.
  if (index < segments.length - 1 || nodeEndsWithTrailingScope(document, reference)) {
    return prefixHover(model, segments.slice(0, index + 1).join('::'), target);
  }
  const lastSegment = segments[segments.length - 1] ?? '';
  // Entity-only positions never resolve built-in/extension types, even when
  // written `__cedar::`-qualified; they resolve declared entity types only.
  if (reference.kind !== 'entityRef' && fullName.startsWith(`${BUILTIN_NAMESPACE}::`)) {
    const docs = KEYWORD_DOCS.get(lastSegment);
    return docs ? hoverResult(docs, target) : null;
  }
  const namespace = namespaceFromPath(path);
  // `reference` comes from `path`, so an `entityRef` already makes
  // `classifySchemaReferenceScope` return the entity-only scope.
  const resolved = resolveSchemaModelReference(
    model,
    fullName,
    namespace,
    classifySchemaReferenceScope(path),
  );
  if (resolved?.kind === 'commonType') {
    return hoverResult(commonTypeMarkdown(resolved.commonType), target);
  }
  if (resolved?.kind === 'entity') return hoverResult(entityMarkdown(resolved.entity), target);
  return null;
}

function namespaceDeclarationHover(
  model: CedarSchemaModel,
  document: CedarDocument,
  namespaceNode: CedarNode,
  token: CedarToken,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const header: NamespaceHeaderTokens = namespaceHeaderTokens(document, namespaceNode);
  const nameIndex = header.nameTokens.findIndex(
    (nameToken) => nameToken.span.start === token.span.start,
  );
  if (nameIndex === -1) return null;
  const fullName = typeof namespaceNode.attrs?.name === 'string' ? namespaceNode.attrs.name : '';
  const segments = fullName.split('::').filter((segment) => segment.length > 0);
  // Nested namespace blocks (`namespace App { namespace Sub { ... } }`) only
  // write the local path in the header while `fullName` includes its parents.
  const firstWrittenSegment = Math.max(0, segments.length - header.nameTokens.length);
  const prefix = segments.slice(0, firstWrittenSegment + nameIndex + 1).join('::');
  if (!prefix) return null;
  return prefixHover(model, prefix, target);
}

/**
 * Builds schema-symbol hover documentation (entity/action/common type,
 * namespace, attribute, and action/enum-entity UID strings). The caller loads
 * the current schema model from the worker and may pass an already-parsed
 * `parsedDocument` for `text`.
 */
export function buildSchemaSymbolHover(
  model: CedarSchemaModel,
  text: string,
  target: SchemaSymbolHoverTarget,
  parsedDocument?: CedarDocument,
): languages.Hover | null {
  const document = parsedDocument ?? parseSchema(text);
  const resolution = resolveSchemaHoverTarget(document, target.offset, target.word);
  if (resolution.targetClass === 'none' || resolution.targetClass === 'keyword') return null;
  const token = resolution.token;
  const symbol = resolution.symbol;
  if (!token || !symbol) return null;

  switch (symbol.kind) {
    case 'attribute':
      return attributeHoverAt(model, resolution.path, target);
    case 'entityName': {
      const name = symbol.node.attrs?.qualifiedName ?? symbol.node.attrs?.name;
      if (typeof name !== 'string') return null;
      const entity = resolveSchemaEntity(model, name, resolution.namespace);
      return entity ? hoverResult(entityMarkdown(entity), target) : null;
    }
    case 'commonTypeName': {
      const name = symbol.node.attrs?.qualifiedName ?? symbol.node.attrs?.name;
      if (typeof name !== 'string') return null;
      const commonType = resolveSchemaCommonType(model, name, resolution.namespace);
      return commonType ? hoverResult(commonTypeMarkdown(commonType), target) : null;
    }
    case 'actionId': {
      const actionType = symbol.node.attrs?.actionType;
      const id = symbol.node.attrs?.value;
      if (typeof actionType !== 'string' || typeof id !== 'string') return null;
      const action = resolveActionDeclaration(model, actionType, id);
      return action ? hoverResult(actionMarkdown(action), target) : null;
    }
    case 'actionRef':
      return symbol.stringToken
        ? actionRefStringHover(model, resolution.path, symbol.node, target)
        : actionRefWordHover(model, document, resolution.path, symbol.node, token, target);
    case 'enumValue':
      return enumStringHover(model, resolution.path, token.value ?? '', target);
    case 'namespaceName':
      return namespaceDeclarationHover(model, document, symbol.node, token, target);
    case 'reference':
      return referenceWordHover(model, document, resolution.path, symbol.node, token, target);
  }
}
