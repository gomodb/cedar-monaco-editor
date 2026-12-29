import type { editor, languages } from 'monaco-editor';

import type { CedarJsonEditorMode, MonacoApi } from '../types.js';
import {
  booleanItems,
  completionRangeForContext,
  finalizeCompletionItems,
} from './json-completion-range.js';
import {
  currentAncestorTypes,
  currentEntityType,
  findExactEntity,
  getJsonCompletionContext,
  isParentUidPath,
  isTagValueObjectPath,
  isTopLevelUidPath,
  type JsonCompletionContext,
  parentEntityTypeValues,
  selectedSiblingType,
  tagValueType,
} from './json-context.js';
import { registerJsonHoverProvider } from './json-hover.js';
import {
  ENTITY_OBJECT_KEYS,
  entityTypeName,
  enumValueItems,
  escapeStringContent,
  EXTENSION_KEYS,
  extensionFunctionForType,
  extensionTypeName,
  isBooleanSchemaValueContext,
  JSON_SCHEMA_EXTENSION_FUNCTIONS,
  JSON_SCHEMA_KEY_DOCS,
  KEY_INSERT_ORDER,
  orderedKeys,
  resolveJsonModeValueContext,
  type SchemaJsonValueContext,
  schemaValueCandidates,
  UID_KEYS,
  valueItems,
} from './json-schema-data.js';
import {
  collectSchemaNames,
  mergeSchemaNamesWithModel,
  schemaKeyCandidates,
} from './json-schema-names.js';
import { getModelBinding, getSchemaModelForBinding } from './schema-binding.js';
import { attributeMarkdown } from './schema-markdown.js';
import { type CedarSchemaModel, type SchemaAttributeInfo } from './schema-model.js';

const jsonProvidersRegistered = new WeakSet<MonacoApi>();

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
    insertText: inString ? escapeStringContent(key) : `${JSON.stringify(key)}: `,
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
      insertText: context.inString
        ? escapeStringContent(attribute.name)
        : `${JSON.stringify(attribute.name)}: `,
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

/**
 * Key completion for entity/extension value objects: wrapper fields inside
 * `__entity`/`__extn`, direct `type`/`id` or `fn`/`arg` fields, or the wrapper
 * key itself when an object is opened for an entity/extension-typed value.
 */
function wrapperKeyItems(
  resolution: SchemaJsonValueContext | null,
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] | null {
  if (!resolution) return null;
  if (resolution.wrapper === 'entity') return structuralKeys(UID_KEYS, context, range, kinds);
  if (resolution.wrapper === 'extension') {
    return structuralKeys(EXTENSION_KEYS, context, range, kinds);
  }
  if (!resolution.expectsWrapper) return null;
  const directKeys = resolution.expectsWrapper === 'entity' ? UID_KEYS : EXTENSION_KEYS;
  const existing = new Set(context.existingKeys);
  if (directKeys.some((key) => existing.has(key))) {
    return structuralKeys(directKeys, context, range, kinds);
  }
  return structuralKeys(
    [resolution.expectsWrapper === 'entity' ? '__entity' : '__extn'],
    context,
    range,
    kinds,
  );
}

/**
 * Shared key fallback for entity `attrs`/`tags` and context containers: offer
 * wrapper keys inside an entity/extension value, otherwise the resolved record
 * attributes. Returns null when neither applies so callers can emit `[]`.
 */
function resolutionKeyItems(
  resolution: SchemaJsonValueContext | null,
  context: JsonCompletionContext,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] | null {
  const wrapperKeys = wrapperKeyItems(resolution, context, range, kinds);
  if (wrapperKeys) return wrapperKeys;
  return resolution?.attributes
    ? attributeKeys(resolution.attributes, context, range, kinds)
    : null;
}

function schemaJsonValueItems(
  resolution: SchemaJsonValueContext | null,
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] | null {
  if (!resolution) return null;
  const key = context.key;
  const wrapper = resolution.wrapper ?? resolution.direct;

  if (wrapper === 'entity') {
    const target = entityTypeName(resolution.typeInfo);
    if (key === 'type') {
      const values = target
        ? [target]
        : (schemaModel?.entityTypes.map((entity) => entity.name) ?? []);
      return valueItems(values, context, range, kinds, 'entity type');
    }
    if (key === 'id') {
      const typeName = target ?? selectedSiblingType(text, context);
      const entity = typeName && schemaModel ? findExactEntity(schemaModel, typeName) : undefined;
      return enumValueItems(entity, context, range, kinds);
    }
    return [];
  }

  if (wrapper === 'extension') {
    if (key !== 'fn') return [];
    const fn = extensionFunctionForType(extensionTypeName(resolution.typeInfo));
    return valueItems(
      fn ? [fn] : [...JSON_SCHEMA_EXTENSION_FUNCTIONS],
      context,
      range,
      kinds,
      'extension function',
    );
  }

  if (!resolution.expectsWrapper) return null;
  if (context.inString) return [];
  const expected = resolution.expectedType ?? resolution.typeInfo;
  if (resolution.expectsWrapper === 'entity') {
    const target = entityTypeName(expected) ?? '';
    return [
      {
        label: '__entity',
        kind: kinds.Value,
        insertText: `{"__entity": {"type": ${JSON.stringify(target)}, "id": ""}}`,
        filterText: '__entity',
        detail: 'entity value',
        range,
        sortText: '3_000',
      },
    ];
  }
  const fn = extensionFunctionForType(extensionTypeName(expected)) ?? '';
  return [
    {
      label: '__extn',
      kind: kinds.Value,
      insertText: `{"__extn": {"fn": ${JSON.stringify(fn)}, "arg": ""}}`,
      filterText: '__extn',
      detail: 'extension value',
      range,
      sortText: '3_000',
    },
  ];
}

function entityModeItems(
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  const entityMode = { type: 'entities' as const };
  if (context.kind === 'value') {
    const tagsType = tagValueType(context, schemaModel, text);
    if (tagsType && isTagValueObjectPath(context.path)) {
      if (context.key === 'type' && tagsType.kind === 'entity') {
        return valueItems([tagsType.name], context, range, kinds, 'entity type');
      }
      if (context.key === 'id' && tagsType.kind === 'entity' && schemaModel) {
        return enumValueItems(findExactEntity(schemaModel, tagsType.name), context, range, kinds);
      }
    }
    if (isParentUidPath(context.path)) {
      if (context.key === 'type') {
        return valueItems(
          parentEntityTypeValues(schemaModel, text, context),
          context,
          range,
          kinds,
          'parent entity type',
        );
      }
      if (context.key === 'id' && schemaModel) {
        const parentType = selectedSiblingType(text, context);
        const allowed = currentAncestorTypes(schemaModel, text, context);
        if (allowed !== null && parentType && !allowed.includes(parentType)) return [];
        const entity = parentType ? findExactEntity(schemaModel, parentType) : undefined;
        return enumValueItems(entity, context, range, kinds);
      }
      return [];
    }
    if (isTopLevelUidPath(context.path)) {
      if (context.key === 'type') {
        const entityTypes = schemaModel ? schemaModel.entityTypes.map((entity) => entity.name) : [];
        return valueItems(entityTypes, context, range, kinds, 'entity type');
      }
      if (context.key === 'id' && schemaModel) {
        const entityType = currentEntityType(text, context);
        const entity = entityType ? findExactEntity(schemaModel, entityType) : undefined;
        return enumValueItems(entity, context, range, kinds);
      }
      return [];
    }
    const resolution = resolveJsonModeValueContext({
      mode: entityMode,
      context,
      schemaModel,
      text,
    });
    return schemaJsonValueItems(resolution, context, schemaModel, text, range, kinds) ?? [];
  }
  if (context.kind !== 'key') return [];

  if (context.path.length === 1) {
    let keys: readonly string[] = ENTITY_OBJECT_KEYS;
    if (schemaModel) {
      const entityType = currentEntityType(text, context);
      const entity = entityType ? findExactEntity(schemaModel, entityType) : undefined;
      if (entity && !entity.tags) keys = keys.filter((key) => key !== 'tags');
    }
    return structuralKeys(keys, context, range, kinds);
  }
  if (isTopLevelUidPath(context.path) || isParentUidPath(context.path)) {
    return structuralKeys(UID_KEYS, context, range, kinds);
  }
  if (context.path.length >= 2 && context.path[1] === 'attrs') {
    const resolution = resolveJsonModeValueContext({
      mode: entityMode,
      context,
      schemaModel,
      text,
    });
    return resolutionKeyItems(resolution, context, range, kinds) ?? [];
  }
  if (context.path.length >= 3 && context.path[1] === 'tags') {
    const tagsType = tagValueType(context, schemaModel, text);
    if (tagsType?.kind === 'entity' && isTagValueObjectPath(context.path)) {
      return structuralKeys(UID_KEYS, context, range, kinds);
    }
    const resolution = resolveJsonModeValueContext({
      mode: entityMode,
      context,
      schemaModel,
      text,
    });
    return resolutionKeyItems(resolution, context, range, kinds) ?? [];
  }
  return [];
}

function schemaModeItems(
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  offset: number,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  if (context.kind === 'key') {
    return structuralKeys(schemaKeyCandidates(context, text), context, range, kinds);
  }
  if (context.kind !== 'value') return [];
  // Boolean values (`required`/`external`) are inserted unquoted and need no
  // schema names, so answer before building the name index.
  if (isBooleanSchemaValueContext(context)) {
    return booleanItems(context, text, offset, range, kinds);
  }
  // Name extraction/classification and model merging are only needed for
  // type/name values; key and boolean suggestions depend on path/context alone.
  const names = mergeSchemaNamesWithModel(collectSchemaNames(text, context.document), schemaModel);
  return valueItems(
    schemaValueCandidates(context, text, names),
    context,
    range,
    kinds,
    'schema value',
  );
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
  const effectiveRange = completionRangeForContext(context, text, offset, range);
  // Boolean values already replace the whole literal with an unquoted token;
  // every other in-string item is finalized as a closed JSON string literal.
  const finish = (items: languages.CompletionItem[], isBoolean = false) =>
    isBoolean ? items : finalizeCompletionItems(items, context, text, offset, effectiveRange);

  switch (mode.type) {
    case 'context': {
      const resolution = resolveJsonModeValueContext({ mode, context, schemaModel, text });
      if (context.kind === 'value') {
        return finish(
          schemaJsonValueItems(resolution, context, schemaModel, text, effectiveRange, kinds) ?? [],
        );
      }
      if (context.kind === 'key') {
        return finish(resolutionKeyItems(resolution, context, effectiveRange, kinds) ?? []);
      }
      return [];
    }
    case 'entities':
      return finish(entityModeItems(context, schemaModel, text, effectiveRange, kinds));
    case 'schema':
      return finish(
        schemaModeItems(context, schemaModel, text, offset, effectiveRange, kinds),
        context.kind === 'value' && isBooleanSchemaValueContext(context),
      );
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
