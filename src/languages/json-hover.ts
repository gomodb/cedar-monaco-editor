import type { languages } from 'monaco-editor';

import type { MonacoApi } from '../types.js';
import {
  currentEntityType,
  getJsonCompletionContext,
  type JsonCompletionContext,
} from './json-context.js';
import { JSON_SCHEMA_KEY_DOCS, JSON_SCHEMA_TYPE_DOCS } from './json-schema-data.js';
import { getModelBinding, getSchemaModelForBinding } from './schema-intelligence.js';
import { attributeMarkdown, entityMarkdown, enumValueMarkdown } from './schema-markdown.js';
import {
  type CedarEntityInfo,
  type CedarSchemaModel,
  findAction,
  findAttributeAtPath,
  getContextAttributes,
} from './schema-model.js';

export interface JsonHoverOptions {
  mode:
    | { type: 'schema' }
    | { type: 'entities' }
    | { type: 'context'; action: { actionType: string; id: string } };
  schemaModel: CedarSchemaModel | null;
  text: string;
  offset: number;
  range?: languages.Hover['range'];
}

function exactEntity(model: CedarSchemaModel, name: string): CedarEntityInfo | undefined {
  return model.entityTypes.find((entity) => entity.name === name);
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
  const entity = entityType ? exactEntity(schemaModel, entityType) : undefined;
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
  if (!key || context.path[1] !== 'attrs') return null;
  const entityType = currentEntityType(text, context);
  const entity = entityType ? exactEntity(schemaModel, entityType) : undefined;
  if (!entity) return null;
  const attribute = findAttributeAtPath(entity.attributes, [...context.path.slice(2), key]);
  return attribute ? hover(attributeMarkdown(attribute), range) : null;
}

function contextAttributeHover(
  schemaModel: CedarSchemaModel,
  options: JsonHoverOptions,
  context: JsonCompletionContext,
  key: string | null,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!key || options.mode.type !== 'context') return null;
  const action = findAction(schemaModel, options.mode.action.actionType, options.mode.action.id);
  const attributes = getContextAttributes(schemaModel, action ? [action] : []);
  const attribute = findAttributeAtPath(attributes, [...context.path, key]);
  return attribute ? hover(attributeMarkdown(attribute), range) : null;
}

function uidValueHover(
  schemaModel: CedarSchemaModel,
  text: string,
  context: JsonCompletionContext,
  value: string,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (context.path.length < 2) return null;
  const belongsToUid =
    (context.path.length === 2 && context.path[1] === 'uid') ||
    context.path[context.path.length - 2] === 'parents';
  if (!belongsToUid) return null;

  if (context.key === 'type') {
    const entity = exactEntity(schemaModel, value);
    return entity ? hover(entityMarkdown(entity), range) : null;
  }
  if (context.key === 'id' && context.path.length === 2 && context.path[1] === 'uid') {
    const entityType = currentEntityType(text, context);
    const entity = entityType ? exactEntity(schemaModel, entityType) : undefined;
    return entity?.enumValues ? hover(enumValueMarkdown(entity, value), range) : null;
  }
  return null;
}

/**
 * Builds schema-aware hover documentation for Cedar JSON editors. Exported for
 * unit tests; production calls it from the JSON hover provider.
 */
function buildSchemaJsonHover(
  text: string,
  offset: number,
  range: languages.Hover['range'],
): languages.Hover | null {
  const context = getJsonCompletionContext(text, offset);
  if (context.kind === 'none') return null;
  const string =
    context.inString && context.stringValue !== undefined ? { value: context.stringValue } : null;
  if (context.kind === 'key') {
    const key = string?.value;
    const doc = key ? JSON_SCHEMA_KEY_DOCS[key] : undefined;
    return doc ? hover(`**Cedar JSON schema key** \`${key}\`\n\n${doc}`, range) : null;
  }
  if (context.kind === 'value' && string) {
    const doc = JSON_SCHEMA_TYPE_DOCS[string.value];
    return doc ? hover(`**Cedar JSON schema type** \`${string.value}\`\n\n${doc}`, range) : null;
  }
  return null;
}

export function buildJsonHover(options: JsonHoverOptions): languages.Hover | null {
  const { mode, schemaModel, text, offset, range } = options;
  if (mode.type === 'schema') return buildSchemaJsonHover(text, offset, range);
  if (!schemaModel) return null;
  const context = getJsonCompletionContext(text, offset);
  if (context.kind === 'none') return null;

  const string =
    context.inString && context.stringValue !== undefined ? { value: context.stringValue } : null;
  const key = context.kind === 'key' ? (string?.value ?? null) : context.key;
  if (!key) return null;

  if (context.kind === 'value' && string) {
    const uidHover = uidValueHover(schemaModel, text, context, string.value, range);
    if (uidHover) return uidHover;
  }

  if (mode.type === 'entities') {
    if (context.kind === 'key' || context.kind === 'value') {
      const attributeHover = entityAttributeHover(schemaModel, text, context, key, range);
      if (attributeHover) return attributeHover;
      const tagHover = entityTagHover(schemaModel, text, context, range);
      if (tagHover) return tagHover;
    }
    if (context.kind === 'value' && string) {
      return uidValueHover(schemaModel, text, context, string.value, range);
    }
    return null;
  }

  return contextAttributeHover(schemaModel, options, context, key, range);
}

/** Registers schema-aware hover for models bound by `CedarJsonEditor`. */
export function registerJsonHoverProvider(monaco: MonacoApi): void {
  monaco.languages.registerHoverProvider('json', {
    provideHover(model, position) {
      const binding = getModelBinding(model);
      if (!binding || !binding.isEnabled()) return null;
      const mode = binding.getMode?.();
      if (!mode || mode.type === 'json') return null;
      const schemaModel = getSchemaModelForBinding(binding);
      if (!schemaModel && mode.type !== 'schema') return null;
      const word = model.getWordAtPosition(position);
      return buildJsonHover({
        mode,
        schemaModel,
        text: model.getValue(),
        offset: model.getOffsetAt(position),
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
