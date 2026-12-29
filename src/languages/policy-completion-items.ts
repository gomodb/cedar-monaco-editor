import type { languages } from 'monaco-editor';

import { extensionMethodsForType, policyMethodMarkdown } from './policy-language-data.js';

const POLICY_KEYWORDS: Array<{ label: string; detail: string }> = [
  { label: 'permit', detail: 'policy effect' },
  { label: 'forbid', detail: 'policy effect' },
  { label: 'when', detail: 'policy condition' },
  { label: 'unless', detail: 'policy condition' },
  { label: 'principal', detail: 'scope variable' },
  { label: 'resource', detail: 'scope variable' },
  { label: 'action', detail: 'scope variable' },
  { label: 'context', detail: 'request context' },
  { label: 'is', detail: 'entity type test' },
  { label: 'in', detail: 'membership test' },
  { label: 'has', detail: 'attribute presence test' },
  { label: 'like', detail: 'pattern match' },
  { label: 'if', detail: 'conditional expression' },
  { label: 'then', detail: 'conditional expression' },
  { label: 'else', detail: 'conditional expression' },
  { label: 'true', detail: 'boolean literal' },
  { label: 'false', detail: 'boolean literal' },
];

/**
 * Keyword operators that replace a partial operator fragment (`=`, `!=`, ...)
 * when accepted. Imported by completion providers instead of re-declaring the
 * subset; every member is also present in `POLICY_KEYWORDS`.
 */
export const POLICY_OPERATOR_KEYWORDS: ReadonlySet<string> = new Set(['is', 'in', 'has', 'like']);

export function keywordItems(
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  return POLICY_KEYWORDS.map((keyword, index) => ({
    label: keyword.label,
    kind: kinds.Keyword,
    insertText: keyword.label,
    detail: keyword.detail,
    range,
    sortText: `0_${index.toString().padStart(2, '0')}`,
  }));
}

/** Completion item for the single template slot allowed in a scope clause. */
export function templateSlotItems(
  slot: 'principal' | 'resource',
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  return [
    {
      label: slot,
      kind: kinds.Keyword,
      insertText: slot,
      detail: 'template slot',
      range,
      sortText: '0_00',
    },
  ];
}

export function extensionMethodItems(
  typeName: string,
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  return extensionMethodsForType(typeName).map((method, index) => ({
    label: method.name,
    kind: kinds.Function,
    insertText: `${method.name}()`,
    filterText: method.name,
    detail: 'extension method',
    documentation: { value: policyMethodMarkdown(method) },
    range,
    sortText: `3_5_${index.toString().padStart(3, '0')}`,
  }));
}
