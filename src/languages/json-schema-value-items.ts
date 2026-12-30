/**
 * Value-position completion items for JSON entities/context data modes.
 * Split out of `json-intelligence.ts` so each module stays under the
 * repository's per-file size guard and wrapper, primitive, and extension-arg
 * value rules live together.
 */

import type { languages } from 'monaco-editor';

import { booleanItems } from './json-completion-range.js';
import {
  findExactEntity,
  type JsonCompletionContext,
  selectedSiblingType,
  selectedSiblingValue,
} from './json-context.js';
import { extensionArgumentExample, extensionFunctionForArgument } from './json-schema-constants.js';
import {
  entityTypeName,
  enumValueItems,
  extensionFunctionForType,
  extensionTypeName,
  JSON_SCHEMA_EXTENSION_FUNCTIONS,
  type SchemaJsonValueContext,
  valueItems,
} from './json-schema-data.js';
import { type CedarSchemaModel, type CedarTypeInfo, resolveTypeInfo } from './schema-model.js';

/** One primitive literal template (label and insertText share the literal). */
function primitiveLiteralItem(
  value: string,
  detail: string,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem {
  return {
    label: value,
    kind: kinds.Value,
    insertText: value,
    filterText: value,
    detail,
    range,
    sortText: '3_000',
  };
}

/**
 * Literal templates for a resolved primitive expected type, or null when the
 * declared value is not a primitive (records, sets, entities, extensions, and
 * unknown types keep their existing behavior). Inside a JSON string no
 * primitive items are offered: string content completion is intentionally
 * limited to schema names and enum/entity values that already support it.
 */
function primitiveLiteralItems(
  expected: CedarTypeInfo | undefined,
  context: JsonCompletionContext,
  text: string,
  offset: number,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] | null {
  const resolved = resolveTypeInfo(expected);
  if (resolved?.kind !== 'primitive') return null;
  if (context.inString) return [];
  const name = resolved.name.startsWith('__cedar::')
    ? resolved.name.slice('__cedar::'.length)
    : resolved.name;
  if (name === 'String') return [primitiveLiteralItem('""', 'string literal', range, kinds)];
  if (name === 'Long') return [primitiveLiteralItem('0', 'long literal', range, kinds)];
  // `Bool` is an accepted Cedar primitive spelling and shares boolean items.
  if (name === 'Boolean' || name === 'Bool') {
    return booleanItems(context, text, offset, range, kinds);
  }
  return [];
}

/**
 * Builds value-position completion items for entity/context data modes.
 * Handles entity/extension wrapper insertion, direct UID/extension fields,
 * primitive literal templates, and extension argument examples. `null` means
 * the cursor is not at a completable value slot, so callers emit `[]`.
 */
export function schemaJsonValueItems(
  resolution: SchemaJsonValueContext | null,
  context: JsonCompletionContext,
  schemaModel: CedarSchemaModel | null,
  text: string,
  offset: number,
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
    if (key === 'fn') {
      const fn = extensionFunctionForType(extensionTypeName(resolution.typeInfo));
      return valueItems(
        fn ? [fn] : [...JSON_SCHEMA_EXTENSION_FUNCTIONS],
        context,
        range,
        kinds,
        'extension function',
      );
    }
    if (key === 'arg') {
      // A recognized sibling `fn` wins; an unknown or missing `fn` falls back
      // to the declared extension type, matching extension argument hover.
      const siblingFn = selectedSiblingValue(text, context, 'fn');
      const fn = extensionFunctionForArgument(siblingFn, extensionTypeName(resolution.typeInfo));
      const example = extensionArgumentExample(fn);
      if (example === undefined) return [];
      return valueItems([example], context, range, kinds, 'extension argument example');
    }
    return [];
  }

  // Primitive literals replace the whole value, so they are offered only
  // outside string literals; entity/extension wrappers follow the existing
  // in-string suppression below.
  const expected = resolution.expectedType ?? resolution.typeInfo;
  if (!resolution.expectsWrapper) {
    return primitiveLiteralItems(expected, context, text, offset, range, kinds);
  }
  if (context.inString) return [];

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
