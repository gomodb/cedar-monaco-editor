import type { languages } from 'monaco-editor';

import { namespaceAtOffset, scanState, stringAtOffset } from './cedar-schema-lex.js';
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

function expandQualifiedName(text: string, start: number, end: number): string {
  let left = start;
  let right = end;
  while (left >= 2 && text.slice(left - 2, left) === '::') {
    let candidate = left - 2;
    while (candidate > 0 && /[A-Za-z0-9_]/.test(text[candidate - 1])) candidate -= 1;
    if (candidate === left - 2) break;
    left = candidate;
  }
  while (text.slice(right, right + 2) === '::') {
    let cursor = right + 2;
    while (cursor < text.length && /[A-Za-z0-9_]/.test(text[cursor])) cursor += 1;
    if (cursor === right + 2) break;
    right = cursor;
  }
  return text.slice(left, right);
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

function stringSymbolHover(
  model: CedarSchemaModel,
  text: string,
  target: SchemaSymbolHoverTarget,
  namespace: string,
): languages.Hover | null {
  const range = stringAtOffset(text, target.offset);
  if (!range) return null;
  const before = text.slice(0, range.start).replace(/\s+$/, '');

  if (/(?:^|[^A-Za-z0-9_])action$/.test(before)) {
    const actionType = namespace ? `${namespace}::Action` : 'Action';
    const action = actionForId(model, actionType, range.value);
    return action ? hoverResult(actionMarkdown(action), target) : null;
  }

  const actionUid = /((?:[A-Za-z_]\w*::)*Action::)$/.exec(before);
  if (actionUid) {
    // An explicit UID type is absolute: `Action::"read"` is the root action
    // even inside a namespace, while `App::Action::"read"` is qualified.
    const actionType = actionUid[1].slice(0, -'::'.length);
    const action = actionForId(model, actionType, range.value);
    return action ? hoverResult(actionMarkdown(action), target) : null;
  }

  const entityUid = /((?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)::$/.exec(before);
  if (entityUid) {
    const entity = resolveEntity(model, entityUid[1], namespace);
    return entity ? hoverResult(entityMarkdown(entity), target) : null;
  }

  const enumOpen = before.lastIndexOf('enum');
  if (enumOpen >= 0 && before.indexOf('[', enumOpen) > enumOpen) {
    const insideList = before.lastIndexOf(']') < enumOpen;
    const declaration =
      /\bentity\s+(?:(?:[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*,\s*)*([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s*$/.exec(
        before.slice(0, enumOpen),
      );
    if (insideList && declaration) {
      const entity = resolveEntity(model, declaration[1], namespace);
      if (entity?.enumValues) {
        return hoverResult(enumValueMarkdown(entity, range.value), target);
      }
    }
  }

  return null;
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
  const state = scanState(text, target.offset);
  if (state.inComment) return null;
  const namespace = namespaceAtOffset(text, target.offset);

  if (state.inString) {
    return stringSymbolHover(model, text, target, namespace);
  }

  const name = expandQualifiedName(text, target.wordStartOffset, target.wordEndOffset);
  if (!name) return null;

  const commonType = resolveCommonType(model, name, namespace);
  if (commonType) return hoverResult(commonTypeMarkdown(commonType), target);

  const entity = resolveEntity(model, name, namespace);
  if (entity) return hoverResult(entityMarkdown(entity), target);

  if (model.namespaces.includes(name)) {
    return hoverResult(namespaceMarkdown(model, name), target);
  }

  return attributeHover(model, target.word, target);
}
