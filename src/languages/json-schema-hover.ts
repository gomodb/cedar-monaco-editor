/**
 * Schema-document hover for Cedar JSON schemas. Extracted from `json-hover.ts`
 * so each module stays under the repository's per-file size guard while
 * `buildJsonHover` keeps delegating schema mode here.
 */

import type { languages } from 'monaco-editor';

import {
  getJsonCompletionContext,
  isActionMemberOfPath,
  selectedSiblingType,
} from './json-context.js';
import {
  isEntityListValueContext,
  JSON_SCHEMA_EXTENSION_VALUES,
  JSON_SCHEMA_KEY_DOCS,
  JSON_SCHEMA_PRIMITIVE_NAME_VALUES,
  JSON_SCHEMA_TYPE_DOCS,
  schemaNameKinds,
} from './json-schema-data.js';
import {
  collectSchemaNames,
  findScopedModelDeclaration,
  mergeSchemaNamesWithModel,
  modelEntityFor,
  schemaCommonTypeValues,
  schemaEntityTypeValues,
  type SchemaNameIndex,
  schemaNamespaceFromPath,
  schemaRecordCommonTypeValues,
  schemaTypeObjectPosition,
} from './json-schema-names.js';
import { isUserNamedKeyContainer } from './json-schema-paths.js';
import { commonTypeMarkdown, entityMarkdown, inlineCode } from './schema-markdown.js';
import {
  type CedarCommonTypeInfo,
  type CedarSchemaModel,
  resolveTypeInfo,
} from './schema-model.js';

function hover(markdown: string, range: languages.Hover['range']): languages.Hover {
  return { contents: [{ value: markdown }], range };
}

function modelCommonFor(
  model: CedarSchemaModel,
  namespace: string | null,
  value: string,
): CedarCommonTypeInfo | undefined {
  return findScopedModelDeclaration(model.commonTypes, namespace, value);
}

/** True when `value` is a current-namespace declaration written qualified. */
function currentNamespaceHasValue(
  names: SchemaNameIndex,
  namespace: string,
  value: string,
  kind: 'entityTypes' | 'commonTypes',
): boolean {
  if (namespace === '' || !value.startsWith(`${namespace}::`)) return false;
  const local = value.slice(namespace.length + 2);
  return names.namespaces.get(namespace)?.[kind].includes(local) ?? false;
}

function schemaEntityValueAvailable(
  model: CedarSchemaModel | null,
  names: SchemaNameIndex,
  namespace: string | null,
  value: string,
): boolean {
  if (namespace === null) return false;
  if (model && modelEntityFor(model, namespace, value)) return true;
  if (schemaEntityTypeValues(names, namespace).includes(value)) return true;
  return currentNamespaceHasValue(names, namespace, value, 'entityTypes');
}

function schemaCommonValueAvailable(
  model: CedarSchemaModel | null,
  names: SchemaNameIndex,
  namespace: string | null,
  value: string,
): boolean {
  if (namespace === null) return false;
  if (model && modelCommonFor(model, namespace, value)) return true;
  if (schemaCommonTypeValues(names, namespace).includes(value)) return true;
  return currentNamespaceHasValue(names, namespace, value, 'commonTypes');
}

/**
 * True when `value` resolves to a record-typed common type usable as an entity
 * shape or action context. Takes current-namespace shadowing into account so a
 * non-record `App::R` never makes a root `R` record appear valid.
 */
function schemaRecordCommonValueAvailable(
  names: SchemaNameIndex,
  namespace: string | null,
  value: string,
): boolean {
  if (namespace === null) return false;
  if (schemaRecordCommonTypeValues(names, namespace).includes(value)) return true;
  if (namespace === '' || !value.startsWith(`${namespace}::`)) return false;
  const local = value.slice(namespace.length + 2);
  if (!names.namespaces.get(namespace)?.commonTypes.includes(local)) return false;
  return names.commonTypeKinds.get(`${namespace}::${local}`) === 'record';
}

function schemaEntityHover(
  model: CedarSchemaModel | null,
  names: SchemaNameIndex,
  namespace: string | null,
  value: string,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!schemaEntityValueAvailable(model, names, namespace, value)) return null;
  const entity = model ? modelEntityFor(model, namespace, value) : undefined;
  if (entity) return hover(entityMarkdown(entity), range);
  return hover(`**Cedar JSON schema entity type** ${inlineCode(value)}`, range);
}

function schemaCommonHover(
  model: CedarSchemaModel | null,
  names: SchemaNameIndex,
  namespace: string | null,
  value: string,
  range: languages.Hover['range'],
  options: { requireRecord?: boolean } = {},
): languages.Hover | null {
  if (namespace === null) return null;
  const available = options.requireRecord
    ? schemaRecordCommonValueAvailable(names, namespace, value)
    : schemaCommonValueAvailable(model, names, namespace, value);
  if (!available) return null;
  const common = model ? modelCommonFor(model, namespace, value) : undefined;
  const recordOk = !options.requireRecord || resolveTypeInfo(common?.typeInfo)?.kind === 'record';
  if (common && recordOk) return hover(commonTypeMarkdown(common), range);
  return hover(
    `**Cedar JSON schema type** ${inlineCode(value)}\n\nCommon type declared in this schema.`,
    range,
  );
}

function schemaExtensionHover(
  value: string,
  range: languages.Hover['range'],
): languages.Hover | null {
  if (!(JSON_SCHEMA_EXTENSION_VALUES as readonly string[]).includes(value)) return null;
  const doc = JSON_SCHEMA_TYPE_DOCS[value];
  // Extension values derive from the policy table while docs are hand-written;
  // an extension without a doc entry must not render `undefined`.
  if (!doc) return null;
  return hover(`**Cedar JSON schema extension type** \`${value}\`\n\n${doc}`, range);
}

function schemaBuiltinHover(
  value: string,
  range: languages.Hover['range'],
): languages.Hover | null {
  const doc = JSON_SCHEMA_TYPE_DOCS[value];
  if (!doc) return null;
  return hover(`**Cedar JSON schema type** \`${value}\`\n\n${doc}`, range);
}

/**
 * Builds schema-aware hover documentation for Cedar JSON schema documents.
 * Values are only treated as schema types in type positions (the value of a
 * `type` key or a `name` key inside a type object), so annotations, enums,
 * `principalTypes`, and similar strings are never mislabeled.
 */
export function buildSchemaJsonHover(
  text: string,
  offset: number,
  range: languages.Hover['range'],
  schemaModel: CedarSchemaModel | null,
): languages.Hover | null {
  const context = getJsonCompletionContext(text, offset);
  if (context.kind === 'none') return null;
  const string = context.inString && context.stringValue !== undefined ? context.stringValue : null;

  if (context.kind === 'key') {
    if (string === null || isUserNamedKeyContainer(context.path)) return null;
    const doc = JSON_SCHEMA_KEY_DOCS[string];
    return doc ? hover(`**Cedar JSON schema key** \`${string}\`\n\n${doc}`, range) : null;
  }
  if (context.kind !== 'value' || string === null) return null;

  const { path, key } = context;
  // Values of user-named keys (entities/actions/common types/attributes named
  // like schema keywords, and namespaces) are never schema type values.
  if (isUserNamedKeyContainer(path)) return null;
  // `memberOf` type/id objects are action references, not schema types, so
  // return before building the name index.
  if (isActionMemberOfPath(path)) return null;
  const namespace = schemaNamespaceFromPath(path);
  // Only entity lists and `type`/`name` values consume schema declarations.
  // Every other string (enum entries, ids, arbitrary array values) would fall
  // through to null, so skip building the name index for them.
  const entityList = isEntityListValueContext(context);
  if (!entityList && key !== 'type' && key !== 'name') return null;
  // Schema values only exist under a namespace; unsupported unwrapped roots
  // complete nothing, so hover must not document static builtins/extensions
  // there either.
  if (namespace === null) return null;
  const objectPosition = schemaTypeObjectPosition(path);
  const names = mergeSchemaNamesWithModel(collectSchemaNames(text, context.document), schemaModel);

  if (entityList) {
    return schemaEntityHover(schemaModel, names, namespace, string, range);
  }

  if (key === 'type') {
    if (objectPosition !== 'general') {
      if (string === 'Record') return schemaBuiltinHover(string, range);
      if (string === 'EntityOrCommon') {
        return hover(
          `**Cedar JSON schema type** \`${string}\`\n\nFor entity shapes and action contexts, \`name\` must select a common type that resolves to \`Record\`.`,
          range,
        );
      }
      return schemaCommonHover(schemaModel, names, namespace, string, range, {
        requireRecord: true,
      });
    }
    // Cedar resolves declared common types before built-in primitives and
    // extensions, so a common named like an extension (for example `ipaddr`)
    // shadows the built-in documentation.
    return (
      schemaCommonHover(schemaModel, names, namespace, string, range) ??
      schemaBuiltinHover(string, range)
    );
  }

  if (key === 'name') {
    const kinds = schemaNameKinds(objectPosition, selectedSiblingType(text, context));
    if (kinds.length === 0) return null;
    // Share the completion name-kind rules so hover only documents values a
    // completion in the same position offers. Cedar resolves declarations
    // before built-ins: record/common, then entity, then primitive, then
    // extension.
    if (kinds.includes('recordCommon')) {
      return schemaCommonHover(schemaModel, names, namespace, string, range, {
        requireRecord: true,
      });
    }
    if (kinds.includes('common')) {
      const common = schemaCommonHover(schemaModel, names, namespace, string, range);
      if (common) return common;
    }
    if (kinds.includes('entity')) {
      const entity = schemaEntityHover(schemaModel, names, namespace, string, range);
      if (entity) return entity;
    }
    // `Bool` is the only boolean spelling accepted for EntityOrCommon names;
    // `Boolean` is valid as a top-level `type` but not here.
    if (kinds.includes('primitive') && JSON_SCHEMA_PRIMITIVE_NAME_VALUES.includes(string)) {
      const builtin = schemaBuiltinHover(string, range);
      if (builtin) return builtin;
    }
    if (kinds.includes('extension')) {
      const extension = schemaExtensionHover(string, range);
      if (extension) return extension;
    }
    return null;
  }

  return null;
}
