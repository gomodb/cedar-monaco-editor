import type { editor, languages } from 'monaco-editor';

import type { CedarJsonEditorMode, MonacoApi } from '../types.js';
import {
  currentEntityType,
  getJsonCompletionContext,
  type JsonCompletionContext,
} from './json-context.js';
import { registerJsonHoverProvider } from './json-hover.js';
import { JSON_SCHEMA_KEY_DOCS, JSON_SCHEMA_TYPE_VALUES } from './json-schema-data.js';
import {
  collectSchemaNames,
  schemaActionIdValues,
  schemaActionTypeValues,
  schemaEntityTypeValues,
  schemaNamespaceFromPath,
} from './json-schema-names.js';
import { getModelBinding, getSchemaModelForBinding } from './schema-intelligence.js';
import { attributeMarkdown } from './schema-markdown.js';
import {
  type CedarSchemaModel,
  findAction,
  findEntityType,
  findNestedAttributes,
  getAllEntityAttributes,
  getContextAttributes,
  recordAttributes,
  resolveTypeInfo,
  type SchemaAttributeInfo,
} from './schema-model.js';

const ENTITY_OBJECT_KEYS = ['uid', 'attrs', 'parents', 'tags'] as const;
const UID_KEYS = ['type', 'id'] as const;
const SCHEMA_NAMESPACE_KEYS = ['entityTypes', 'actions', 'commonTypes', 'annotations'] as const;
const SCHEMA_ENTITY_KEYS = [
  'shape',
  'enum',
  'memberOfTypes',
  'tags',
  'annotations',
  'external',
] as const;
const SCHEMA_ACTION_KEYS = ['appliesTo', 'memberOf', 'annotations', 'external'] as const;
const SCHEMA_APPLIES_TO_KEYS = ['principalTypes', 'resourceTypes', 'context'] as const;
const SCHEMA_SHAPE_KEYS = ['type', 'attributes', 'additionalAttributes'] as const;
const SCHEMA_TYPE_KEYS = [
  'type',
  'attributes',
  'additionalAttributes',
  'element',
  'name',
  'annotations',
] as const;
const SCHEMA_ATTRIBUTE_TYPE_KEYS = [...SCHEMA_TYPE_KEYS, 'required'] as const;
const KEY_INSERT_ORDER = new Map<string, number>();
const jsonProvidersRegistered = new WeakSet<MonacoApi>();

function orderedKeys(keys: readonly string[]): string[] {
  for (const [index, key] of keys.entries()) {
    if (!KEY_INSERT_ORDER.has(key)) KEY_INSERT_ORDER.set(key, index);
  }
  return [...keys];
}

function createKeyItem(
  key: string,
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
  documentation?: string,
): languages.CompletionItem {
  const inString = context.inString;
  return {
    label: key,
    kind: kinds.Property,
    insertText: inString ? key : `${JSON.stringify(key)}: `,
    filterText: key,
    detail: 'property',
    documentation: documentation ? { value: documentation } : undefined,
    range,
    sortText: `1_${(KEY_INSERT_ORDER.get(key) ?? 99).toString().padStart(3, '0')}`,
  };
}

function attributeKeys(
  attributes: SchemaAttributeInfo[],
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  const existing = new Set(context.existingKeys);
  return attributes
    .filter((attribute) => !existing.has(attribute.name))
    .map((attribute) => ({
      label: attribute.name,
      kind: kinds.Property,
      insertText: context.inString ? attribute.name : `${JSON.stringify(attribute.name)}: `,
      filterText: attribute.name,
      detail: attribute.type,
      documentation: { value: attributeMarkdown(attribute) },
      range,
      sortText: `2_${attribute.name}`,
    }));
}

function structuralKeys(
  keys: readonly string[],
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  const existing = new Set(context.existingKeys);
  return orderedKeys(keys.filter((key) => !existing.has(key))).map((key) =>
    createKeyItem(key, context, range, kinds, JSON_SCHEMA_KEY_DOCS[key]),
  );
}

function isUidObjectPath(path: string[]): boolean {
  if (path.length === 2 && path[1] === 'uid') return true;
  return path.length >= 2 && path[path.length - 2] === 'parents';
}

function isActionMemberOfPath(path: string[]): boolean {
  const actionsIndex = path[0] === 'actions' ? 0 : path[1] === 'actions' ? 1 : -1;
  return (
    actionsIndex >= 0 && path[actionsIndex + 2] === 'memberOf' && path.length >= actionsIndex + 4
  );
}

function selectedMemberOfType(text: string, context: JsonCompletionContext): string | undefined {
  const object = [...context.enclosingObjects]
    .reverse()
    .find(
      (candidate) =>
        candidate.path.length === context.path.length &&
        candidate.path.every((segment, index) => segment === context.path[index]),
    );
  if (!object) return undefined;
  const match = /"type"\s*:\s*"([^"]+)"/.exec(text.slice(object.start, object.end));
  return match?.[1];
}

function schemaKeyCandidates(path: string[], rootSchema: boolean): string[] {
  if (!rootSchema && path.length === 1) return [...SCHEMA_NAMESPACE_KEYS];
  if (rootSchema && path.length === 0) return [...SCHEMA_NAMESPACE_KEYS];

  const offset = rootSchema ? 0 : 1;
  const container = path[offset];
  const depth = path.length - offset;
  if (depth < 2) return [];
  if (depth === 2) {
    if (container === 'entityTypes') return [...SCHEMA_ENTITY_KEYS];
    if (container === 'actions') return [...SCHEMA_ACTION_KEYS];
    if (container === 'commonTypes') return [...SCHEMA_TYPE_KEYS];
    return [];
  }

  const last = path[path.length - 1];
  const previous = path[path.length - 2];

  if (container === 'entityTypes' && last === 'shape') return [...SCHEMA_SHAPE_KEYS];
  if (container === 'actions' && last === 'appliesTo') return [...SCHEMA_APPLIES_TO_KEYS];
  if (isActionMemberOfPath(path)) return ['type', 'id'];
  if (last === 'shape' || last === 'context') return [...SCHEMA_SHAPE_KEYS];
  if (previous === 'attributes') return [...SCHEMA_ATTRIBUTE_TYPE_KEYS];
  if (last === 'element' || last === 'tags') return [...SCHEMA_TYPE_KEYS];
  return [];
}

function schemaValueCandidates(
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  names = collectSchemaNames(text),
): string[] {
  const { path, key } = context;
  const namespace = schemaNamespaceFromPath(names, path);
  if (key === 'type' && path.length >= 3) {
    if (isActionMemberOfPath(path)) return schemaActionTypeValues(names, namespace);
    return [...JSON_SCHEMA_TYPE_VALUES];
  }
  if (key === 'id' && isActionMemberOfPath(path)) {
    return schemaActionIdValues(names, namespace, selectedMemberOfType(text, context));
  }
  const last = path[path.length - 1];
  if (
    key === 'principalTypes' ||
    key === 'resourceTypes' ||
    key === 'memberOfTypes' ||
    last === 'principalTypes' ||
    last === 'resourceTypes' ||
    last === 'memberOfTypes'
  ) {
    const inferred = schemaEntityTypeValues(names, namespace);
    if (inferred.length > 0) return inferred;
    return schemaModel ? schemaModel.entityTypes.map((entity) => entity.name) : [];
  }
  return [];
}

function valueItems(
  values: string[],
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
  detail: string,
): languages.CompletionItem[] {
  return values.map((value, index) => ({
    label: value,
    kind: kinds.Value,
    insertText: context.inString ? value : JSON.stringify(value),
    filterText: value,
    detail,
    range,
    sortText: `3_${index.toString().padStart(3, '0')}`,
  }));
}

function contextModeAttributes(
  schemaModel: CedarSchemaModel | null,
  mode: Extract<CedarJsonEditorMode, { type: 'context' }>,
): SchemaAttributeInfo[] {
  if (!schemaModel) return [];
  const action = findAction(schemaModel, mode.action.actionType, mode.action.id);
  return getContextAttributes(schemaModel, action ? [action] : []);
}

function isTagValueObjectPath(path: string[]): boolean {
  if (path.length === 3 && path[1] === 'tags') return true;
  return path.length === 4 && path[1] === 'tags' && path[3] === '__entity';
}

function tagValueType(
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
) {
  if (!schemaModel || context.path[1] !== 'tags') return undefined;
  const entityType = currentEntityType(text, context);
  const entity = entityType ? findEntityType(schemaModel, entityType) : undefined;
  return resolveTypeInfo(entity?.tagsType);
}

function entityModeItems(
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  if (context.kind === 'value') {
    const tagsType = tagValueType(context, schemaModel, text);
    if (tagsType && isTagValueObjectPath(context.path)) {
      if (context.key === 'type' && tagsType.kind === 'entity') {
        return valueItems([tagsType.name], context, range, kinds, 'entity type');
      }
      if (context.key === 'id' && tagsType.kind === 'entity' && schemaModel) {
        const entity = schemaModel.entityTypes.find(
          (candidate) => candidate.name === tagsType.name,
        );
        return entity?.enumValues
          ? valueItems(entity.enumValues, context, range, kinds, `enum value for ${entity.name}`)
          : [];
      }
    }
    if (context.key === 'id' && context.path.length === 2 && context.path[1] === 'uid') {
      const entityType = currentEntityType(text, context);
      const entity =
        entityType && schemaModel
          ? schemaModel.entityTypes.find((candidate) => candidate.name === entityType)
          : undefined;
      return entity?.enumValues
        ? valueItems(entity.enumValues, context, range, kinds, `enum value for ${entity.name}`)
        : [];
    }
    if (context.key !== 'type' || !isUidObjectPath(context.path)) return [];
    const entityTypes = schemaModel ? schemaModel.entityTypes.map((entity) => entity.name) : [];
    return valueItems(entityTypes, context, range, kinds, 'entity type');
  }
  if (context.kind !== 'key') return [];

  if (context.path.length === 1) {
    return structuralKeys(ENTITY_OBJECT_KEYS, context, range, kinds);
  }
  if (isUidObjectPath(context.path)) {
    return structuralKeys(UID_KEYS, context, range, kinds);
  }
  if (context.path.length >= 2 && context.path[1] === 'attrs') {
    const entityType = currentEntityType(text, context);
    const entity = entityType && schemaModel ? findEntityType(schemaModel, entityType) : undefined;
    const topLevel = entity
      ? entity.attributes
      : schemaModel
        ? getAllEntityAttributes(schemaModel)
        : null;
    if (topLevel) {
      const nestedPath = context.path.slice(2);
      const attributes =
        nestedPath.length === 0 ? topLevel : findNestedAttributes(topLevel, nestedPath);
      if (attributes) return attributeKeys(attributes, context, range, kinds);
    }
  }
  if (context.path.length >= 3 && context.path[1] === 'tags') {
    const tagsType = tagValueType(context, schemaModel, text);
    if (tagsType?.kind === 'entity' && isTagValueObjectPath(context.path)) {
      return structuralKeys(UID_KEYS, context, range, kinds);
    }
    const record = recordAttributes(tagsType);
    if (record) {
      const attributes = findNestedAttributes(record, context.path.slice(3));
      if (attributes) return attributeKeys(attributes, context, range, kinds);
    }
  }
  return [];
}

function schemaModeItems(
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  const names = collectSchemaNames(text);
  if (context.kind === 'key') {
    return structuralKeys(
      schemaKeyCandidates(context.path, names.rootSchema),
      context,
      range,
      kinds,
    );
  }
  if (context.kind === 'value') {
    return valueItems(
      schemaValueCandidates(context, schemaModel, text, names),
      context,
      range,
      kinds,
      'schema value',
    );
  }
  return [];
}

/**
 * Builds schema-aware completion items for `CedarJsonEditor`. Exported for
 * unit tests; production calls it from the JSON completion provider.
 */
export function buildJsonCompletions(options: {
  mode: CedarJsonEditorMode;
  schemaModel: CedarSchemaModel | null;
  text: string;
  offset: number;
  range: languages.CompletionItem['range'];
  kinds: typeof languages.CompletionItemKind;
}): languages.CompletionItem[] {
  const { mode, schemaModel, text, offset, range, kinds } = options;
  if (mode.type === 'json') return [];
  const context = getJsonCompletionContext(text, offset);
  if (context.kind === 'none') return [];

  switch (mode.type) {
    case 'context': {
      if (context.kind !== 'key') return [];
      const topLevel = contextModeAttributes(schemaModel, mode);
      const attributes =
        context.path.length === 0 ? topLevel : findNestedAttributes(topLevel, context.path);
      return attributes ? attributeKeys(attributes, context, range, kinds) : [];
    }
    case 'entities':
      return entityModeItems(context, schemaModel, text, range, kinds);
    case 'schema':
      return schemaModeItems(context, schemaModel, text, range, kinds);
  }
}

function completionRange(
  model: editor.ITextModel,
  position: { lineNumber: number; column: number },
): languages.CompletionItem['range'] {
  const word = model.getWordUntilPosition(position);
  return {
    startLineNumber: position.lineNumber,
    startColumn: word.startColumn,
    endLineNumber: position.lineNumber,
    endColumn: word.endColumn,
  };
}

/**
 * Registers schema-aware completion for `CedarJsonEditor` models. The provider
 * only responds for models bound by the component, so unrelated JSON editors
 * are untouched.
 */
export function ensureJsonIntelligenceRegistered(monaco: MonacoApi): void {
  if (jsonProvidersRegistered.has(monaco)) return;
  jsonProvidersRegistered.add(monaco);

  registerJsonHoverProvider(monaco);

  monaco.languages.registerCompletionItemProvider('json', {
    triggerCharacters: ['"', ':'],
    provideCompletionItems(model, position) {
      const binding = getModelBinding(model);
      if (!binding || !binding.isEnabled()) return { suggestions: [] };
      const mode = binding.getMode?.();
      if (!mode || mode.type === 'json') return { suggestions: [] };

      const schemaModel = getSchemaModelForBinding(binding);
      const text = model.getValue();
      const offset = model.getOffsetAt(position);
      return {
        suggestions: buildJsonCompletions({
          mode,
          schemaModel,
          text,
          offset,
          range: completionRange(model, position),
          kinds: monaco.languages.CompletionItemKind,
        }),
      };
    },
  });
}
