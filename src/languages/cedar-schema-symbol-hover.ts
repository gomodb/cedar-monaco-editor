import type { languages } from 'monaco-editor';

import {
  type CedarNode,
  nodePathAtOffset,
  parseSchema,
  tokenAtOffset,
} from '../core/cedar/index.js';
import {
  actionMarkdown,
  attributeMarkdown,
  commonTypeMarkdown,
  entityMarkdown,
  enumValueMarkdown,
} from './schema-markdown.js';
import {
  type CedarSchemaModel,
  type CedarTypeInfo,
  findCommonType,
  findEntityType,
  type SchemaAttributeInfo,
} from './schema-model.js';

export interface SchemaSymbolHoverTarget {
  offset: number;
  word: string;
  wordStartOffset: number;
  wordEndOffset: number;
  lineNumber: number;
  startColumn: number;
  endColumn: number;
}

function inlineCode(value: string): string {
  return `\`${value.replace(/`/g, '\\`')}\``;
}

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

function resolveEntity(model: CedarSchemaModel, name: string, namespace: string) {
  if (name.includes('::')) return model.entityTypes.find((entity) => entity.name === name);
  if (namespace) {
    const local = model.entityTypes.find((entity) => entity.name === `${namespace}::${name}`);
    if (local) return local;
  }
  return findEntityType(model, name);
}

function resolveCommonType(model: CedarSchemaModel, name: string, namespace: string) {
  if (name.includes('::')) return model.commonTypes.find((commonType) => commonType.name === name);
  if (namespace) {
    const local = model.commonTypes.find(
      (commonType) => commonType.name === `${namespace}::${name}`,
    );
    if (local) return local;
  }
  return findCommonType(model, name);
}

function actionForId(model: CedarSchemaModel, actionType: string, id: string) {
  // Schema action UIDs are namespace-exact: bare `Action::"id"` means the root
  // action type, while a declaration uses the enclosing namespace.
  return model.actions.find((action) => action.actionType === actionType && action.id === id);
}

function namespaceFromPath(path: CedarNode[]): string {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind === 'namespace') {
      const name = node.attrs?.name;
      return typeof name === 'string' ? name : '';
    }
  }
  return '';
}

function deepestNode(path: CedarNode[], kinds: readonly string[]): CedarNode | undefined {
  const kindSet = new Set(kinds);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (kindSet.has(path[index].kind)) return path[index];
  }
  return undefined;
}

function actionHover(
  model: CedarSchemaModel,
  actionType: string,
  id: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const action = actionForId(model, actionType, id);
  return action ? hoverResult(actionMarkdown(action), target) : null;
}

function stringHover(
  model: CedarSchemaModel,
  path: CedarNode[],
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const actionRef = deepestNode(path, ['actionRef']);
  if (actionRef) {
    const writtenType = actionRef.attrs?.writtenType;
    const id = actionRef.attrs?.id;
    if (typeof writtenType === 'string' && typeof id === 'string') {
      return actionHover(model, writtenType, id, target);
    }
    return null;
  }
  const actionId = deepestNode(path, ['actionId']);
  if (actionId) {
    const actionType = actionId.attrs?.actionType;
    const id = actionId.attrs?.value;
    if (typeof actionType === 'string' && typeof id === 'string') {
      return actionHover(model, actionType, id, target);
    }
    return null;
  }
  if (deepestNode(path, ['annotation'])) return null;

  const enumList = deepestNode(path, ['enumList']);
  if (!enumList) return null;
  const entityDecl = deepestNode(path, ['entityDecl']);
  if (!entityDecl) return null;
  const entityName = [...entityDecl.children]
    .reverse()
    .find((child) => child.kind === 'entityName');
  const name = entityName?.attrs?.qualifiedName ?? entityName?.attrs?.name;
  if (typeof name !== 'string') return null;
  const entity = resolveEntity(model, name, namespaceFromPath(path));
  if (!entity?.enumValues) return null;
  return hoverResult(enumValueMarkdown(entity, target.word), target);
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

  const lines = [`**Namespace** ${inlineCode(name)}`];
  if (entities.length > 0) {
    lines.push('', 'Entity types:', ...entities.map((entity) => `- ${inlineCode(entity)}`));
  }
  if (actions.length > 0) {
    lines.push('', 'Actions:', ...actions.map((action) => `- ${inlineCode(action)}`));
  }
  if (entities.length === 0 && actions.length === 0) {
    lines.push('', 'No direct entity types or actions.');
  }
  return lines.join('\n');
}

interface AttributeSummary {
  types: Set<string>;
  required: boolean;
}

function collectAttributes(model: CedarSchemaModel): Map<string, AttributeSummary> {
  const attributes = new Map<string, AttributeSummary>();
  const visitedTypes = new Set<CedarTypeInfo>();

  const add = (attribute: SchemaAttributeInfo): void => {
    const summary = attributes.get(attribute.name) ?? { types: new Set<string>(), required: true };
    summary.types.add(attribute.type);
    summary.required = summary.required && attribute.required;
    attributes.set(attribute.name, summary);
  };
  const visitType = (typeInfo: CedarTypeInfo | undefined): void => {
    if (!typeInfo || visitedTypes.has(typeInfo)) return;
    visitedTypes.add(typeInfo);
    if (typeInfo.kind === 'record') {
      for (const attribute of typeInfo.attributes) {
        add(attribute);
        visitType(attribute.typeInfo);
      }
    } else if (typeInfo.kind === 'common' && typeInfo.resolved) {
      visitType(typeInfo.resolved);
    } else if (typeInfo.kind === 'set') {
      visitType(typeInfo.element);
    }
  };
  const visitAttributes = (items: SchemaAttributeInfo[]): void => {
    for (const attribute of items) {
      add(attribute);
      visitType(attribute.typeInfo);
    }
  };

  for (const entity of model.entityTypes) visitAttributes(entity.attributes);
  for (const action of model.actions) visitAttributes(action.contextAttributes);
  for (const commonType of model.commonTypes) visitType(commonType.typeInfo);
  return attributes;
}

function attributeHover(
  model: CedarSchemaModel,
  name: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const summary = collectAttributes(model).get(name);
  if (!summary || summary.types.size === 0) return null;
  const attribute: SchemaAttributeInfo = {
    name,
    type: [...summary.types].join(' | '),
    required: summary.required,
  };
  return hoverResult(attributeMarkdown(attribute), target);
}

/**
 * Builds schema-symbol hover documentation (entity/action/common type,
 * namespace, attribute, and action/enum-entity UID strings). The caller loads
 * the current schema model from the worker.
 */
export function buildSchemaSymbolHover(
  model: CedarSchemaModel,
  text: string,
  target: SchemaSymbolHoverTarget,
): languages.Hover | null {
  const document = parseSchema(text);
  const token = tokenAtOffset(document.tokens, target.offset);
  if (token?.kind === 'comment') return null;
  const path = nodePathAtOffset(document.root, target.offset);
  const namespace = namespaceFromPath(path);

  if (token?.kind === 'string') {
    return stringHover(model, path, target);
  }

  const entityDecl = deepestNode(path, ['entityDecl']);
  if (entityDecl) {
    const entityName = entityDecl.children.find(
      (child) =>
        child.kind === 'entityName' &&
        target.offset >= child.span.start &&
        target.offset <= child.span.end,
    );
    const name = entityName?.attrs?.qualifiedName ?? entityName?.attrs?.name;
    if (typeof name === 'string') {
      const entity = resolveEntity(model, name, namespace);
      if (entity) return hoverResult(entityMarkdown(entity), target);
    }
  }

  const commonDecl = deepestNode(path, ['commonTypeDecl']);
  if (commonDecl) {
    const nameNode = commonDecl.children.find(
      (child) =>
        child.kind === 'identifier' &&
        target.offset >= child.span.start &&
        target.offset <= child.span.end,
    );
    const name = nameNode?.attrs?.qualifiedName ?? nameNode?.attrs?.name;
    if (typeof name === 'string') {
      const commonType = resolveCommonType(model, name, namespace);
      if (commonType) return hoverResult(commonTypeMarkdown(commonType), target);
    }
  }

  const actionId = deepestNode(path, ['actionId']);
  if (actionId) {
    const actionType = actionId.attrs?.actionType;
    const id = actionId.attrs?.value;
    if (typeof actionType === 'string' && typeof id === 'string') {
      return actionHover(model, actionType, id, target);
    }
  }

  const namespaceNode = deepestNode(path, ['namespace']);
  if (namespaceNode) {
    const name = namespaceNode.attrs?.name;
    const headerEnd = text.indexOf('{', namespaceNode.span.start);
    const inHeader =
      target.offset >= namespaceNode.span.start && (headerEnd === -1 || target.offset < headerEnd);
    if (inHeader && typeof name === 'string' && model.namespaces.includes(name)) {
      return hoverResult(namespaceMarkdown(model, name), target);
    }
  }

  const reference = deepestNode(path, ['entityRef', 'typeRef', 'identifier', 'actionRef']);
  let name = target.word;
  if (reference) {
    const attrName = reference.attrs?.name ?? reference.attrs?.entityType;
    if (typeof attrName === 'string') name = attrName;
  }

  const commonType = resolveCommonType(model, name, namespace);
  if (commonType) return hoverResult(commonTypeMarkdown(commonType), target);
  const entity = resolveEntity(model, name, namespace);
  if (entity) return hoverResult(entityMarkdown(entity), target);
  if (model.namespaces.includes(name)) {
    return hoverResult(namespaceMarkdown(model, name), target);
  }

  return attributeHover(model, target.word, target);
}
