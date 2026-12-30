import type { languages } from 'monaco-editor';

import type { MonacoApi } from '../types.js';
import {
  contextModeAttributes,
  currentAncestorTypes,
  currentEntityType,
  findExactEntity,
  findSchemaAttributeAtPath,
  getJsonCompletionContext,
  isParentUidPath,
  isTopLevelUidPath,
  type JsonActionSelection,
  type JsonCompletionContext,
  resolveSchemaPathInType,
  selectedSiblingType,
  selectedSiblingValue,
  tagValueType,
} from './json-context.js';
import {
  entityTypeName,
  extensionFunctionForType,
  extensionTypeForFunction,
  extensionTypeName,
  JSON_SCHEMA_TYPE_DOCS,
  resolveJsonModeValueContext,
  resolveSchemaJsonValueContext,
  type SchemaJsonValueContext,
} from './json-schema-data.js';
import { buildSchemaJsonHover } from './json-schema-hover.js';
import { resolveJsonHoverSchemaModel } from './json-schema-linked.js';
import { getModelBinding } from './schema-binding.js';
import {
  attributeMarkdown,
  entityMarkdown,
  enumValueMarkdown,
  inlineCode,
} from './schema-markdown.js';
import {
  type CedarSchemaModel,
  resolveTypeInfo,
  type SchemaAttributeInfo,
} from './schema-model.js';

export interface JsonHoverOptions {
  mode:
    { type: 'schema' } | { type: 'entities' } | { type: 'context'; action: JsonActionSelection };
  schemaModel: CedarSchemaModel | null;
  text: string;
  offset: number;
  range?: languages.Hover['range'];
}

function hover(markdown: string, range: languages.Hover['range']): languages.Hover {
  return { contents: [{ value: markdown }], range };
}

function entityTagHover(
  schemaModel: CedarSchemaModel,
  text: string,
  context: JsonCompletionContext,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (context.path[1] !== 'tags') return null;
  const entityType = currentEntityType(text, context);
  const entity = entityType ? findExactEntity(schemaModel, entityType) : undefined;
  if (!entity?.tags) return null;
  return hover(
    [
      `**Entity tags** \`${entity.name}\``,
      '',
      `Tag values are validated against the entity's tags type: \`${entity.tags}\`.`,
    ].join('\n'),
    range,
  );
}

function entityAttributeHover(
  schemaModel: CedarSchemaModel,
  text: string,
  context: JsonCompletionContext,
  key: string | null,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (key === null || context.path[1] !== 'attrs') return null;
  const entityType = currentEntityType(text, context);
  const entity = entityType ? findExactEntity(schemaModel, entityType) : undefined;
  if (!entity) return null;
  const attribute = findSchemaAttributeAtPath(entity.attributes, [...context.path.slice(2), key]);
  return attribute ? hover(attributeMarkdown(attribute), range) : null;
}

function contextAttributeHover(
  attributes: SchemaAttributeInfo[],
  context: JsonCompletionContext,
  key: string | null,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (key === null) return null;
  const attribute = findSchemaAttributeAtPath(attributes, [...context.path, key]);
  return attribute ? hover(attributeMarkdown(attribute), range) : null;
}

function uidValueHover(
  schemaModel: CedarSchemaModel,
  text: string,
  context: JsonCompletionContext,
  value: string,
  range: languages.Hover['range'],
): languages.Hover | null {
  const topLevelUid = isTopLevelUidPath(context.path);
  const parentUid = isParentUidPath(context.path);
  if (!topLevelUid && !parentUid) return null;

  if (context.key === 'type') {
    const entity = findExactEntity(schemaModel, value);
    if (!entity) return null;
    if (parentUid) {
      const allowed = currentAncestorTypes(schemaModel, text, context);
      if (allowed && !allowed.includes(entity.name)) return null;
    }
    return hover(entityMarkdown(entity), range);
  }

  if (context.key === 'id') {
    const entityType = parentUid
      ? selectedSiblingType(text, context)
      : (currentEntityType(text, context) ?? undefined);
    if (parentUid && entityType) {
      const allowed = currentAncestorTypes(schemaModel, text, context);
      if (allowed && !allowed.includes(entityType)) return null;
    }
    const entity = entityType ? findExactEntity(schemaModel, entityType) : undefined;
    if (!entity?.enumValues?.includes(value)) return null;
    return hover(enumValueMarkdown(entity, value), range);
  }

  return null;
}

function extensionTypeHover(
  typeName: string | undefined,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!typeName) return null;
  const doc = JSON_SCHEMA_TYPE_DOCS[typeName];
  if (!doc) return null;
  const fn = extensionFunctionForType(typeName);
  return hover(
    `**Cedar extension type** \`${typeName}\`${fn ? `\n\nFunction: \`${fn}\`` : ''}\n\n${doc}`,
    range,
  );
}

function extensionArgumentHover(
  value: string,
  typeName: string | undefined,
  fn: string | undefined,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!typeName && !fn) return null;
  const lines = [`**Cedar extension argument** ${inlineCode(value)}`];
  if (typeName) {
    lines.push(
      '',
      `Extension type: ${inlineCode(typeName)}${fn ? ` (function ${inlineCode(fn)})` : ''}`,
    );
  } else if (fn) {
    lines.push('', `Extension function: ${inlineCode(fn)}`);
  }
  const doc = typeName ? JSON_SCHEMA_TYPE_DOCS[typeName] : undefined;
  if (doc) lines.push('', doc);
  return hover(lines.join('\n'), range);
}

/**
 * Hover inside entity/extension value representations (`__entity`/`__extn` or
 * direct `type`/`id` and `fn`/`arg` objects) for attributes, context values,
 * sets, nested records, and tags.
 */
function jsonValueHover(
  resolution: SchemaJsonValueContext | null,
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel,
  text: string,
  value: string,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!resolution) return null;
  const wrapper = resolution.wrapper ?? resolution.direct;

  if (wrapper === 'entity') {
    if (context.key === 'type') {
      const entity = findExactEntity(schemaModel, value);
      return entity ? hover(entityMarkdown(entity), range) : null;
    }
    if (context.key === 'id') {
      // The resolver only reports an `entity` wrapper for entity-typed or
      // unknown declared values, so match the branch with `entityTypeName`.
      const declared = entityTypeName(resolution.typeInfo);
      const typeName = declared ?? selectedSiblingType(text, context);
      const entity = typeName ? findExactEntity(schemaModel, typeName) : undefined;
      if (!entity?.enumValues?.includes(value)) return null;
      return hover(enumValueMarkdown(entity, value), range);
    }
    return null;
  }

  if (wrapper === 'extension') {
    // Symmetrically, an `extension` wrapper only carries extension/unknown types.
    const declared = extensionTypeName(resolution.typeInfo);
    if (context.key === 'fn') {
      return extensionTypeHover(extensionTypeForFunction(value) ?? declared, range);
    }
    if (context.key === 'arg') {
      const fn = selectedSiblingValue(text, context, 'fn');
      return extensionArgumentHover(value, extensionTypeForFunction(fn) ?? declared, fn, range);
    }
  }
  return null;
}

/** Value keys whose hover can be answered through `jsonValueHover`. */
function needsValueResolution(key: string): boolean {
  return key === 'type' || key === 'id' || key === 'fn' || key === 'arg';
}

/** Keys that may be structural fields of an entity/extension value object. */
function isWrapperKeyCandidate(key: string): boolean {
  return key === '__entity' || key === '__extn' || needsValueResolution(key);
}

/**
 * Wrapper-key docs are only meaningful under entity attributes/tags. Top-level
 * tag names (path length 2) are user-defined map keys, and top-level/parent
 * entity UIDs keep their existing key-hover behavior.
 */
function isEntityWrapperKeyPath(path: string[]): boolean {
  if (path[1] === 'attrs') return true;
  // Top-level tag names are map keys, not entity/extension wrapper fields.
  return path[1] === 'tags' && path.length >= 3;
}

function valueKeyHover(
  key: string,
  lines: string[],
  range: languages.Hover['range'],
): languages.Hover {
  return hover([`**Cedar JSON value key** ${inlineCode(key)}`, '', ...lines].join('\n'), range);
}

/** `Declared extension type` line shared by extension `fn`/`arg` key docs. */
function declaredExtensionLine(resolution: SchemaJsonValueContext): string | undefined {
  const declared = extensionTypeName(resolution.typeInfo);
  if (!declared) return undefined;
  const fn = extensionFunctionForType(declared);
  return fn
    ? `Declared extension type: ${inlineCode(declared)} (function ${inlineCode(fn)}).`
    : `Declared extension type: ${inlineCode(declared)}.`;
}

/**
 * Documents wrapper and direct value keys (`__entity`/`__extn`, entity
 * `type`/`id`, extension `fn`/`arg`) in entities/context modes. Only the
 * resolution's wrapper/direct/expectsWrapper classification qualifies a key,
 * so ordinary attributes and record-tag attributes with these names keep their
 * attribute docs.
 */
function jsonValueKeyHover(
  resolution: SchemaJsonValueContext | null,
  key: string,
  schemaModel: CedarSchemaModel,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!resolution) return null;

  if (key === '__entity' && resolution.expectsWrapper === 'entity') {
    const target = entityTypeName(resolution.typeInfo);
    const lines = ['Entity value wrapper: `{"__entity": {"type": ..., "id": ...}}`.'];
    if (target) lines.push('', `Expected entity type: ${inlineCode(target)}.`);
    return valueKeyHover(key, lines, range);
  }

  if (key === '__extn' && resolution.expectsWrapper === 'extension') {
    const target = extensionTypeName(resolution.typeInfo);
    const lines = ['Extension value wrapper: `{"__extn": {"fn": ..., "arg": ...}}`.'];
    if (target) lines.push('', `Expected extension type: ${inlineCode(target)}.`);
    return valueKeyHover(key, lines, range);
  }

  const entityValue = resolution.wrapper === 'entity' || resolution.direct === 'entity';
  if (entityValue && key === 'type') {
    const target = entityTypeName(resolution.typeInfo);
    const lines = ['Entity type of the entity UID inside an entity value.'];
    if (target) lines.push('', `Declared entity type: ${inlineCode(target)}.`);
    return valueKeyHover(key, lines, range);
  }
  if (entityValue && key === 'id') {
    const target = entityTypeName(resolution.typeInfo);
    const entity = target ? findExactEntity(schemaModel, target) : undefined;
    const lines = ['Entity id of the entity UID inside an entity value.'];
    if (target) lines.push('', `Declared entity type: ${inlineCode(target)}.`);
    if (entity?.enumValues) {
      lines.push(
        '',
        `Allowed ids: ${entity.enumValues.map((value) => inlineCode(value)).join(', ')}.`,
      );
    }
    return valueKeyHover(key, lines, range);
  }

  const extensionValue = resolution.wrapper === 'extension' || resolution.direct === 'extension';
  if (extensionValue && (key === 'fn' || key === 'arg')) {
    const lines =
      key === 'fn'
        ? ['Extension function of the extension value; its argument is passed in `arg`.']
        : ['Argument string passed to the extension function in `fn`.'];
    const declared = declaredExtensionLine(resolution);
    if (declared) lines.push('', declared);
    return valueKeyHover(key, lines, range);
  }

  return null;
}

/**
 * Documents record/record-set tag attributes inside an entity's tag value.
 * Top-level tag names and non-record tag values return null so they keep the
 * generic entity-tags docs. Value hover only falls back here for direct
 * primitive attribute values: entity/extension wrapper values resolve earlier
 * and keep their own docs.
 */
function tagAttributeHover(
  schemaModel: CedarSchemaModel,
  text: string,
  context: JsonCompletionContext,
  key: string | null,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (key === null) return null;
  if (context.path[1] !== 'tags' || context.path.length < 3) return null;
  const tagsType = tagValueType(context, schemaModel, text);
  if (!tagsType) return null;
  // Resolve the parent attributes of the hovered key relative to the tag value
  // type; `walkSchemaPath` handles record names and Set array-index segments.
  const relativePath = [...context.path.slice(3), key];
  const parent = resolveSchemaPathInType(tagsType, relativePath.slice(0, -1));
  const attribute = parent?.attributes?.find((candidate) => candidate.name === key);
  if (!attribute) return null;
  if (context.kind === 'value') {
    const resolved = resolveTypeInfo(attribute.typeInfo);
    if (resolved?.kind !== 'primitive') return null;
  }
  return hover(attributeMarkdown(attribute), range);
}

export function buildJsonHover(options: JsonHoverOptions): languages.Hover | null {
  const { mode, schemaModel, text, offset, range } = options;
  if (mode.type === 'schema') return buildSchemaJsonHover(text, offset, range, schemaModel);
  if (!schemaModel) return null;
  const context = getJsonCompletionContext(text, offset);
  if (context.kind === 'none') return null;

  const string = context.inString && context.stringValue !== undefined ? context.stringValue : null;
  const key = context.kind === 'key' ? (string ?? null) : context.key;
  if (key === null) return null;

  if (mode.type === 'entities') {
    if (context.kind === 'key' || context.kind === 'value') {
      const attributeHover = entityAttributeHover(schemaModel, text, context, key, range);
      if (attributeHover) return attributeHover;
      // Resolve the declared value context lazily: key hovers and non-wrapper
      // value keys never reach `jsonValueHover`'s entity/extension branches.
      if (context.kind === 'value' && string !== null && needsValueResolution(key)) {
        const resolution = resolveJsonModeValueContext({ mode, context, schemaModel, text });
        const valueHover = jsonValueHover(resolution, context, schemaModel, text, string, range);
        if (valueHover) return valueHover;
      }
      // Record/record-set tag attributes win over generic entity-tag docs for
      // their keys and direct primitive values, after wrapper value docs.
      const tagAttribute = tagAttributeHover(schemaModel, text, context, key, range);
      if (tagAttribute) return tagAttribute;
      // Wrapper-key docs resolve only for candidate keys at entity attribute or
      // tag value paths, so ordinary key hovers stay lazy.
      if (
        context.kind === 'key' &&
        isWrapperKeyCandidate(key) &&
        isEntityWrapperKeyPath(context.path)
      ) {
        const resolution = resolveJsonModeValueContext({ mode, context, schemaModel, text });
        const keyHover = jsonValueKeyHover(resolution, key, schemaModel, range);
        if (keyHover) return keyHover;
      }
      const tagHover = entityTagHover(schemaModel, text, context, range);
      if (tagHover) return tagHover;
    }
    if (context.kind === 'value' && string !== null) {
      return uidValueHover(schemaModel, text, context, string, range);
    }
    return null;
  }

  // Context mode resolves the action's context attributes once and reuses them
  // for both value-wrapper hover and attribute hover.
  const attributes = contextModeAttributes(schemaModel, mode.action);
  if (context.kind === 'value' && string !== null && needsValueResolution(key)) {
    const resolution = resolveSchemaJsonValueContext({
      root: { attributes },
      path: context.path,
      key: context.key,
      kind: 'value',
    });
    const valueHover = jsonValueHover(resolution, context, schemaModel, text, string, range);
    if (valueHover) return valueHover;
  }
  if (context.kind === 'key') {
    // Attribute docs win for ordinary context attributes named like wrapper
    // keys; only unresolved wrapper keys pay for value-context resolution.
    const attributeHover = contextAttributeHover(attributes, context, key, range);
    if (attributeHover) return attributeHover;
    if (isWrapperKeyCandidate(key)) {
      const resolution = resolveJsonModeValueContext({ mode, context, schemaModel, text });
      return jsonValueKeyHover(resolution, key, schemaModel, range);
    }
    return null;
  }
  return contextAttributeHover(attributes, context, key, range);
}

/** Registers schema-aware hover for models bound by `CedarJsonEditor`. */
export function registerJsonHoverProvider(monaco: MonacoApi): void {
  monaco.languages.registerHoverProvider('json', {
    async provideHover(model, position, token) {
      const binding = getModelBinding(model);
      if (!binding || !binding.isEnabled()) return null;
      const mode = binding.getMode?.();
      if (!mode || mode.type === 'json') return null;
      const text = model.getValue();
      const offset = model.getOffsetAt(position);
      const word = model.getWordAtPosition(position);
      // Schema mode resolves the linked model for the current editor text;
      // other modes keep the binding/schema-prop model exactly as before.
      const resolved = await resolveJsonHoverSchemaModel({
        binding,
        mode,
        model,
        text,
        token,
      });
      if (resolved.aborted) return null;
      const schemaModel = resolved.model;
      if (!schemaModel && mode.type !== 'schema') return null;
      return buildJsonHover({
        mode,
        schemaModel,
        text,
        offset,
        range: word
          ? {
              startLineNumber: position.lineNumber,
              startColumn: word.startColumn,
              endLineNumber: position.lineNumber,
              endColumn: word.endColumn,
            }
          : undefined,
      });
    },
  });
}
