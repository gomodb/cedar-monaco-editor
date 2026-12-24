import type { languages } from 'monaco-editor';

import { getCedarActionScope } from './cedar-context.js';
import { extensionMethodReturnType } from './policy-language-data.js';
import { attributeMarkdown } from './schema-markdown.js';
import {
  type CedarSchemaModel,
  extensionTypeName,
  findAttributeAtPath,
  findNestedAttributes,
  getAllAttributes,
  getContextAttributes,
  getEntityAttributes,
  resolveActionScope,
  type SchemaAttributeInfo,
} from './schema-model.js';

/** Resolves attribute candidates for a policy completion/hover position. */
export function policyAttributeCandidates(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[] = [],
): SchemaAttributeInfo[] {
  const actions = resolveActionScope(schemaModel, getCedarActionScope(text, offset));
  let topLevel: SchemaAttributeInfo[];
  if (base === 'context') {
    topLevel = getContextAttributes(schemaModel, actions);
  } else if (base === 'principal' || base === 'resource') {
    topLevel = getEntityAttributes(schemaModel, actions, base);
  } else {
    topLevel = getAllAttributes(schemaModel);
  }
  if (path.length === 0) return topLevel;
  return findNestedAttributes(topLevel, path) ?? [];
}

/** Builds policy attribute completion items. */
export function policyAttributeItems(
  attributes: SchemaAttributeInfo[],
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  return attributes.map((attribute, index) => ({
    label: attribute.name,
    kind: kinds.Property,
    insertText: attribute.name,
    detail: attribute.type,
    documentation: { value: attributeMarkdown(attribute) },
    range,
    sortText: `3_${index.toString().padStart(3, '0')}`,
  }));
}

/**
 * Infers the extension type reached by an attribute path optionally followed by
 * extension methods, e.g. `createdAt` → datetime, or `createdAt.offset` →
 * datetime. Returns undefined for non-extension or unknown receivers.
 */
export function inferPolicyExtensionType(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[],
): string | undefined {
  if (!base || path.length === 0) return undefined;
  const candidates = policyAttributeCandidates(schemaModel, text, offset, base);
  for (let prefixLength = path.length; prefixLength >= 1; prefixLength -= 1) {
    const attribute = findAttributeAtPath(candidates, path.slice(0, prefixLength));
    if (!attribute) continue;
    let type: string | null | undefined = extensionTypeName(attribute.typeInfo);
    for (const methodName of path.slice(prefixLength)) {
      if (!type) return undefined;
      type = extensionMethodReturnType(type, methodName);
    }
    return type ?? undefined;
  }
  return undefined;
}
