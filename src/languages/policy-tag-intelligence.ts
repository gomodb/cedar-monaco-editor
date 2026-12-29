import type { languages } from 'monaco-editor';

import { type CedarDocument, parsePolicySet } from '../core/cedar/index.js';
import { resolvePolicyScope, tagScopeInfo } from './policy-attribute-intelligence.js';
import {
  getCedarTagGuards,
  getTagCallKeyAtOffset,
  tagGuardAllows,
} from './policy-scope-context.js';
import type { CedarSchemaModel, CedarTypeInfo } from './schema-model.js';

type TagVariable = 'principal' | 'resource';

export interface PolicyTagMethodInfo {
  name: string;
  detail: string;
  documentation: string;
}

export const POLICY_TAG_METHODS: readonly PolicyTagMethodInfo[] = [
  {
    name: 'hasTag',
    detail: 'tag method (Bool)',
    documentation: 'Checks whether the entity has the given tag.',
  },
  {
    name: 'getTag',
    detail: 'tag method',
    documentation: 'Returns the value of the given tag, if present.',
  },
];

export function tagMethodMarkdown(method: PolicyTagMethodInfo, tags: string[]): string {
  const lines = [`**Tag function** \`${method.name}\``, '', method.documentation];
  if (tags.length > 0) {
    lines.push('', `Entity tags: ${tags.map((tag) => `\`${tag}\``).join(', ')}`);
  }
  return lines.join('\n');
}

interface PolicyTagAvailability {
  /** True when an applicable entity can be the tag receiver (any entity works for `hasTag`). */
  hasReceiver: boolean;
  /** Safe `getTag` result types: only when every applicable entity is tagged. */
  commonTagTypes: ReturnType<typeof tagScopeInfo>['tagTypes'];
  /** Display names of all known tag types for documentation. */
  tagNames: string[];
  /** True when a matching `hasTag` guard is required for `getTag` at this cursor. */
  guarded: boolean;
}

function tagAvailability(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  variable: TagVariable,
  options: { key?: string | null; document?: CedarDocument } = {},
): PolicyTagAvailability {
  // Share one parse between scope resolution and guard extraction.
  const document = options.document ?? parsePolicySet(text);
  const scope = resolvePolicyScope(schemaModel, text, offset, document);
  const info = tagScopeInfo(schemaModel, scope, variable);
  const guards = getCedarTagGuards(text, offset, document);
  return {
    hasReceiver: info.hasReceiver,
    commonTagTypes: info.tagTypes,
    tagNames: info.tagNames,
    guarded: tagGuardAllows(guards, variable, options.key),
  };
}

/**
 * Tag methods available for the scoped entity types. `hasTag` is valid on any
 * entity type, tagged or not. `getTag` additionally needs a `hasTag` guard and
 * a single tag value type shared by every applicable entity type. Shared by
 * scope tag completions/hover and general receiver method completion/hover.
 */
export function availableTagMethods(
  hasReceiver: boolean,
  commonTagTypes: readonly CedarTypeInfo[],
  guarded: boolean,
): PolicyTagMethodInfo[] {
  if (!hasReceiver) return [];
  return POLICY_TAG_METHODS.filter((method) => {
    if (method.name === 'hasTag') return true;
    return commonTagTypes.length === 1 && guarded;
  });
}

/** Completion items for `hasTag`/`getTag` after a tagged principal/resource. */
export function tagMethodCompletions(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  variable: TagVariable,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  const availability = tagAvailability(schemaModel, text, offset, variable);
  return availableTagMethods(
    availability.hasReceiver,
    availability.commonTagTypes,
    availability.guarded,
  ).map((method, index) => ({
    label: method.name,
    kind: kinds.Function,
    insertText: `${method.name}("")`,
    filterText: method.name,
    detail: method.detail,
    documentation: { value: tagMethodMarkdown(method, availability.tagNames) },
    range,
    sortText: `4_${index.toString().padStart(2, '0')}`,
  }));
}

/** Hover documentation for `principal.hasTag` / `resource.getTag` and friends. */
export function buildPolicyTagHover(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  variable: TagVariable,
  path: string[],
  range: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  },
): languages.Hover | null {
  if (path.length !== 1) return null;
  const methodName = path[0];
  // Reject non-tag paths before parsing so every ordinary attribute hover
  // (`principal.<attribute>`) does not pay for a full policy parse.
  if (!POLICY_TAG_METHODS.some((candidate) => candidate.name === methodName)) return null;
  const document = parsePolicySet(text);
  const availability = tagAvailability(schemaModel, text, offset, variable, {
    ...(methodName === 'getTag' ? { key: getTagCallKeyAtOffset(text, offset, document) } : {}),
    document,
  });
  const method = availableTagMethods(
    availability.hasReceiver,
    availability.commonTagTypes,
    availability.guarded,
  ).find((candidate) => candidate.name === methodName);
  if (!method) return null;
  return {
    contents: [{ value: tagMethodMarkdown(method, availability.tagNames) }],
    range,
  };
}
