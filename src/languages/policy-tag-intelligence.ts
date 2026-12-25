import type { languages } from 'monaco-editor';

import { getCedarActionScope } from './cedar-context.js';
import { type CedarSchemaModel, getEntityTags, resolveActionScope } from './schema-model.js';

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
  return [
    `**Tag function** \`${method.name}\``,
    '',
    method.documentation,
    '',
    `Entity tags: ${tags.map((tag) => `\`${tag}\``).join(', ')}`,
  ].join('\n');
}

function tagsForVariable(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  variable: TagVariable,
): string[] {
  const actions = resolveActionScope(schemaModel, getCedarActionScope(text, offset));
  return getEntityTags(schemaModel, actions, variable);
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
  const tags = tagsForVariable(schemaModel, text, offset, variable);
  if (tags.length === 0) return [];
  return POLICY_TAG_METHODS.map((method, index) => ({
    label: method.name,
    kind: kinds.Function,
    insertText: `${method.name}("")`,
    filterText: method.name,
    detail: method.detail,
    documentation: { value: tagMethodMarkdown(method, tags) },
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
  const method = POLICY_TAG_METHODS.find((candidate) => candidate.name === path[0]);
  if (!method) return null;
  const tags = tagsForVariable(schemaModel, text, offset, variable);
  if (tags.length === 0) return null;
  return {
    contents: [{ value: tagMethodMarkdown(method, tags) }],
    range,
  };
}
