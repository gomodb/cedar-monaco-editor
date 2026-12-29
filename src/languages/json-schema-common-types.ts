/**
 * Classifies Cedar JSON schema common-type definitions as record or non-record
 * so shape/context completion and hover only offer types Cedar accepts.
 * Extracted from `json-schema-names.ts` to stay within the per-file size guard.
 */

import type { JsonNode } from '../core/json/types.js';
import { JSON_SCHEMA_NON_RECORD_TYPE_VALUES } from './json-schema-constants.js';
import { qualifyName } from './schema-types.js';

export { qualifyName as qualifiedKey };

export type SchemaCommonTypeKind = 'record' | 'non-record' | 'unknown';

export interface CommonTypeDeclaration {
  namespace: string;
  node: JsonNode;
}

const NON_RECORD_TYPE_NAMES = new Set(JSON_SCHEMA_NON_RECORD_TYPE_VALUES);

function directString(node: JsonNode | null | undefined, key: string): string | undefined {
  if (!node || node.kind !== 'object') return undefined;
  let found: string | undefined;
  for (const property of node.properties) {
    if (property.key.value === key && property.value?.kind === 'string') {
      found = property.value.value;
    }
  }
  return found;
}

function resolveCommonDeclaration(
  name: string,
  namespace: string,
  declarations: Map<string, CommonTypeDeclaration>,
): string | undefined {
  const candidates = name.includes('::') ? [name] : [qualifyName(namespace, name), name];
  for (const candidate of new Set(candidates)) {
    if (declarations.has(candidate)) return candidate;
  }
  return undefined;
}

export function classifyCommonTypes(
  declarations: Map<string, CommonTypeDeclaration>,
): Map<string, SchemaCommonTypeKind> {
  const kinds = new Map<string, SchemaCommonTypeKind>();
  const visiting = new Set<string>();

  function classifyKey(key: string): SchemaCommonTypeKind {
    const cached = kinds.get(key);
    if (cached) return cached;
    if (visiting.has(key)) return 'unknown';
    visiting.add(key);
    const declaration = declarations.get(key);
    const result = declaration ? classifyNode(declaration.node, declaration.namespace) : 'unknown';
    visiting.delete(key);
    kinds.set(key, result);
    return result;
  }

  function classifyNode(node: JsonNode, namespace: string): SchemaCommonTypeKind {
    if (node.kind !== 'object') return 'unknown';
    const type = directString(node, 'type');
    if (!type) return 'unknown';
    if (type === 'Record') return 'record';
    if (type === 'EntityOrCommon') {
      const name = directString(node, 'name');
      if (!name) return 'unknown';
      const target = resolveCommonDeclaration(name, namespace, declarations);
      // Entities, builtins, and extensions are not record types.
      return target ? classifyKey(target) : 'non-record';
    }
    const target = resolveCommonDeclaration(type, namespace, declarations);
    if (target) return classifyKey(target);
    if (NON_RECORD_TYPE_NAMES.has(type) || type.startsWith('__cedar::')) return 'non-record';
    return 'unknown';
  }

  for (const key of declarations.keys()) classifyKey(key);
  return kinds;
}
