/**
 * Resolves JSON entities/context value contexts against the schema model.
 * Split out of `json-schema-data.ts` to keep each internal helper module under
 * the repository's per-file size guard.
 */

import {
  contextModeAttributes,
  entityAttributeContext,
  type JsonActionSelection,
  type JsonCompletionContext,
  resolveSchemaPath,
  resolveSchemaPathInType,
  type SchemaPathResolution,
  tagValueType,
} from './json-context.js';
import {
  type CedarSchemaModel,
  type CedarTypeInfo,
  resolveTypeInfo,
  type SchemaAttributeInfo,
} from './schema-model.js';

export type SchemaJsonValueWrapper = 'entity' | 'extension';

export interface SchemaJsonValueRoot {
  attributes?: SchemaAttributeInfo[] | null;
  typeInfo?: CedarTypeInfo;
}

export interface SchemaJsonValueContext {
  /** Declared type at the cursor, after removing a wrapper key. */
  typeInfo?: CedarTypeInfo;
  /** Record attributes at the cursor container, when it is a record. */
  attributes?: SchemaAttributeInfo[] | null;
  /** Cursor is inside a `__entity`/`__extn` wrapper object. */
  wrapper?: SchemaJsonValueWrapper;
  /** Cursor is inside a direct entity/extension object (no wrapper key). */
  direct?: SchemaJsonValueWrapper;
  /** Expected type for a newly inserted value at a value slot. */
  expectedType?: CedarTypeInfo;
  /** Cursor is at a key position of an entity/extension value object. */
  expectsWrapper?: SchemaJsonValueWrapper;
}

function valueWrapperKind(typeInfo: CedarTypeInfo | undefined): SchemaJsonValueWrapper | undefined {
  const resolved = resolveTypeInfo(typeInfo);
  if (resolved?.kind === 'entity') return 'entity';
  if (resolved?.kind === 'extension') return 'extension';
  return undefined;
}

/**
 * Resolves what completion/hover should do at a JSON entities/context cursor.
 * Paths are relative to `root` (entity attributes, context attributes, or an
 * entity's `tags` value type); they include `__entity`/`__extn` wrapper keys and
 * array indices so nested records, sets, and tags resolve.
 */
export function resolveSchemaJsonValueContext(options: {
  root: SchemaJsonValueRoot;
  path: string[];
  key: string | null;
  kind: 'key' | 'value';
  /** Expected type for a user-defined map entry (for example a tag value). */
  mapValueType?: CedarTypeInfo;
}): SchemaJsonValueContext | null {
  const { root, path, key, kind, mapValueType } = options;
  const resolveAt = (segments: string[]): SchemaPathResolution | null => {
    if (root.typeInfo) return resolveSchemaPathInType(root.typeInfo, segments);
    if (root.attributes) return resolveSchemaPath(root.attributes, segments);
    return null;
  };

  const last = path[path.length - 1];
  if (last === '__entity' || last === '__extn') {
    const wrapper: SchemaJsonValueWrapper = last === '__entity' ? 'entity' : 'extension';
    const resolved = resolveAt(path.slice(0, -1));
    const resolvedType = resolveTypeInfo(resolved?.typeInfo);
    const matches =
      wrapper === 'entity'
        ? resolvedType?.kind === 'entity' || resolvedType?.kind === 'unknown'
        : resolvedType?.kind === 'extension' || resolvedType?.kind === 'unknown';
    if (resolved && matches) {
      return { wrapper, typeInfo: resolved.typeInfo, attributes: resolved.attributes };
    }
  }

  if (kind === 'key') {
    const resolved = resolveAt(path);
    if (!resolved) return null;
    // Direct UID/extension objects are exactly the non-record-attributes case;
    // reuse the same wrapper classifier as value positions.
    const direct = resolved.attributes === null ? valueWrapperKind(resolved.typeInfo) : undefined;
    return {
      typeInfo: resolved.typeInfo,
      attributes: resolved.attributes,
      direct,
      expectsWrapper: direct,
    };
  }

  if (key !== null) {
    if (mapValueType) {
      const expected = resolveTypeInfo(mapValueType);
      return { expectedType: expected, expectsWrapper: valueWrapperKind(expected) };
    }
    const resolved = resolveAt(path);
    if (!resolved) return null;
    const direct = resolved.attributes === null ? valueWrapperKind(resolved.typeInfo) : undefined;
    if (direct) return { typeInfo: resolved.typeInfo, attributes: null, direct };
    if (!resolved.attributes) {
      return { typeInfo: resolved.typeInfo, attributes: resolved.attributes };
    }
    const attribute = resolved.attributes.find((candidate) => candidate.name === key);
    if (!attribute) return { typeInfo: resolved.typeInfo, attributes: resolved.attributes };
    return {
      typeInfo: resolved.typeInfo,
      attributes: resolved.attributes,
      expectedType: resolveTypeInfo(attribute.typeInfo),
      expectsWrapper: valueWrapperKind(attribute.typeInfo),
    };
  }

  const resolved = resolveAt(path);
  if (!resolved) return null;
  const resolvedType = resolveTypeInfo(resolved.typeInfo);
  if (resolvedType?.kind === 'set') {
    const element = resolveTypeInfo(resolvedType.element);
    return {
      typeInfo: resolved.typeInfo,
      attributes: resolved.attributes,
      expectedType: element,
      expectsWrapper: valueWrapperKind(element),
    };
  }
  return { typeInfo: resolved.typeInfo, attributes: resolved.attributes };
}

export interface JsonValueModeSelection {
  type: 'entities' | 'context';
  action?: JsonActionSelection;
}

/**
 * Resolves the data-mode value context for entities or context documents,
 * choosing the right root (attrs, tags, or action context) and relative path.
 */
export function resolveJsonModeValueContext(options: {
  mode: JsonValueModeSelection;
  context: JsonCompletionContext;
  schemaModel: CedarSchemaModel | null;
  text: string;
}): SchemaJsonValueContext | null {
  const { mode, context, schemaModel, text } = options;
  const { path } = context;
  const kind = context.kind === 'key' ? 'key' : 'value';
  if (mode.type === 'entities') {
    if (path[1] === 'attrs') {
      const attributes = entityAttributeContext(schemaModel, text, context);
      if (!attributes) return null;
      return resolveSchemaJsonValueContext({
        root: { attributes },
        path: path.slice(2),
        key: context.key,
        kind,
      });
    }
    if (path[1] === 'tags') {
      const tagsType = tagValueType(context, schemaModel, text);
      if (!tagsType) return null;
      if (path.length === 2) {
        if (kind !== 'value' || context.key === null) return null;
        return resolveSchemaJsonValueContext({
          root: { typeInfo: tagsType },
          path: [],
          key: context.key,
          kind,
          mapValueType: tagsType,
        });
      }
      return resolveSchemaJsonValueContext({
        root: { typeInfo: tagsType },
        path: path.slice(3),
        key: context.key,
        kind,
      });
    }
    return null;
  }
  return resolveSchemaJsonValueContext({
    root: { attributes: contextModeAttributes(schemaModel, mode.action) },
    path,
    key: context.key,
    kind,
  });
}
