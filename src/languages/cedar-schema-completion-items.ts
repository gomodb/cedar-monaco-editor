import type { languages } from 'monaco-editor';

import {
  actionStringIds,
  isSelfActionEntry,
  type SchemaActionEntry,
  type SchemaActionRefSuggestion,
} from './cedar-schema-actions.js';
import {
  resolveSchemaTypeName,
  type SchemaNameDeclaration,
  type SchemaNameSuggestion,
  type SchemaReferenceScope,
  type SchemaTypeNameLookup,
  toSchemaNameDeclaration,
} from './cedar-schema-context.js';
import {
  BUILTIN_NAMESPACE,
  SCHEMA_TYPE_KEYWORDS,
  type SchemaKeywordInfo,
} from './cedar-schema-data.js';
import { quoteCedarString } from './schema-types.js';

export type CompletionKinds = typeof languages.CompletionItemKind;

// Mirrors Monaco's `languages.CompletionItemInsertTextRule.InsertAsSnippet`
// numeric enum member (4). The runtime `monaco-editor` enum is intentionally not
// imported here to keep this module's dependency on Monaco type-only; the
// schema completion tests assert this exact value so a renumbering is caught.
const INSERT_AS_SNIPPET = 4 as languages.CompletionItemInsertTextRule;
const RECORD_TYPE_LABEL = '{';
const RECORD_TYPE_INSERT = '{ ${1:} }';
const SET_TYPE_INSERT = 'Set<${1:}>';

export function keywordItems(
  keywords: SchemaKeywordInfo[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return keywords.map((keyword, index) => ({
    label: keyword.label,
    kind: kinds.Keyword,
    insertText: keyword.label,
    filterText: keyword.label,
    detail: keyword.detail,
    documentation: { value: keyword.documentation },
    range,
    sortText: `0_${index.toString().padStart(2, '0')}`,
  }));
}

export function typeItems(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  shadowed: ReadonlySet<string>,
): languages.CompletionItem[] {
  return SCHEMA_TYPE_KEYWORDS.filter(
    (type) => type.label === 'Set' || !shadowed.has(type.label),
  ).map((type, index) => {
    const isSet = type.label === 'Set';
    return {
      label: type.label,
      kind: kinds.TypeParameter,
      insertText: isSet ? SET_TYPE_INSERT : type.label,
      filterText: type.label,
      ...(isSet ? { insertTextRules: INSERT_AS_SNIPPET } : {}),
      detail: type.detail,
      documentation: { value: type.documentation },
      range,
      sortText: `1_${index.toString().padStart(2, '0')}`,
    };
  });
}

/** Suffix items for completion after `__cedar::` (the prefix is already typed). */
export function cedarSuffixItems(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return SCHEMA_TYPE_KEYWORDS.filter((type) => type.label.startsWith(`${BUILTIN_NAMESPACE}::`)).map(
    (type, index) => {
      const suffix = type.label.slice(BUILTIN_NAMESPACE.length + 2);
      return {
        label: suffix,
        kind: kinds.TypeParameter,
        insertText: suffix,
        filterText: suffix,
        detail: type.detailUnqualified ?? type.detail,
        documentation: { value: type.documentation },
        range,
        sortText: `1_${index.toString().padStart(2, '0')}`,
      };
    },
  );
}

export function recordTypeItem(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem {
  return {
    label: RECORD_TYPE_LABEL,
    kind: kinds.Class,
    insertText: RECORD_TYPE_INSERT,
    insertTextRules: INSERT_AS_SNIPPET,
    filterText: RECORD_TYPE_LABEL,
    detail: 'record type',
    documentation: { value: 'Cedar record type, e.g. `{ name: String }`.' },
    range,
    sortText: '1_90',
  };
}

export function nameItemsFromSuggestions(
  suggestions: SchemaNameSuggestion[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  kind: number,
  detail: string,
  sortPrefix: string,
): languages.CompletionItem[] {
  return suggestions.map((suggestion, index) => ({
    label: suggestion.insertText,
    kind,
    insertText: suggestion.insertText,
    filterText: suggestion.insertText,
    detail,
    range,
    sortText: `${sortPrefix}_${index.toString().padStart(3, '0')}`,
  }));
}

export function combinedTypeNameItems(
  entities: SchemaNameSuggestion[],
  commonTypes: SchemaNameSuggestion[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  namespace = '',
  scope: SchemaReferenceScope = 'type',
): languages.CompletionItem[] {
  // The reference scope restricts which declaration kinds are valid at the
  // insertion site: entity positions resolve entities only, direct context
  // types resolve common types only, and other type references resolve both.
  const includeEntities = scope !== 'context';
  const includeCommonTypes = scope !== 'entity';
  // Dedupe on the insertion text using Cedar's position-dependent resolution
  // order (current common → current entity → root common → root entity for
  // unqualified type references) so the detail matches what the insertion
  // actually resolves to under cross-namespace shadowing. Entity and context
  // scopes only resolve one kind, so no cross-kind lookup is needed.
  const lookup: SchemaTypeNameLookup | undefined =
    includeEntities && includeCommonTypes
      ? {
          entities: entities.map((suggestion) => toSchemaNameDeclaration(suggestion.fullName)),
          commonTypes: commonTypes.map((suggestion) =>
            toSchemaNameDeclaration(suggestion.fullName),
          ),
        }
      : undefined;
  const byInsertion = new Map<string, languages.CompletionItem>();
  if (includeEntities) {
    for (const suggestion of entities) {
      const resolved = lookup
        ? resolveSchemaTypeName(lookup, suggestion.insertText, namespace, scope)
        : undefined;
      if (resolved?.kind === 'commonType') continue;
      byInsertion.set(suggestion.insertText, {
        label: suggestion.insertText,
        kind: kinds.Class,
        insertText: suggestion.insertText,
        filterText: suggestion.insertText,
        detail: 'entity type',
        range,
        sortText: `2_${suggestion.insertText}`,
      });
    }
  }
  if (includeCommonTypes) {
    for (const suggestion of commonTypes) {
      const resolved = lookup
        ? resolveSchemaTypeName(lookup, suggestion.insertText, namespace, scope)
        : undefined;
      if (resolved?.kind === 'entity') continue;
      byInsertion.set(suggestion.insertText, {
        label: suggestion.insertText,
        kind: kinds.Class,
        insertText: suggestion.insertText,
        filterText: suggestion.insertText,
        detail: 'common type',
        range,
        sortText: `2_${suggestion.insertText}`,
      });
    }
  }
  return [...byInsertion.values()].sort((left, right) =>
    String(left.label).localeCompare(String(right.label)),
  );
}

export function namespaceScopedNameItems(
  declarations: SchemaNameDeclaration[],
  prefix: string,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  detail: string,
  sortPrefix: string,
): languages.CompletionItem[] {
  const seen = new Set<string>();
  const suggestions: SchemaNameSuggestion[] = [];
  for (const declaration of declarations) {
    let insertion: string | undefined;
    if (declaration.namespace === prefix) {
      insertion = declaration.name;
    } else if (declaration.namespace.startsWith(`${prefix}::`)) {
      insertion = declaration.qualifiedName.slice(prefix.length + 2);
    }
    if (!insertion || seen.has(insertion)) continue;
    seen.add(insertion);
    suggestions.push({
      insertText: insertion,
      fullName: declaration.qualifiedName,
    });
  }
  suggestions.sort((left, right) => left.insertText.localeCompare(right.insertText));
  return nameItemsFromSuggestions(suggestions, range, kinds, kinds.Class, detail, sortPrefix);
}

/**
 * Qualified-prefix type/entity name items. A qualified type reference resolves
 * common types before entity types, so when a namespace declares both under the
 * same short name, the common-type item is the one offered.
 */
export function namespaceScopedTypeItems(
  entities: SchemaNameDeclaration[],
  commonTypes: SchemaNameDeclaration[],
  prefix: string,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  const commonItems = namespaceScopedNameItems(
    commonTypes,
    prefix,
    range,
    kinds,
    'common type',
    '3',
  );
  const entityItems = namespaceScopedNameItems(entities, prefix, range, kinds, 'entity type', '2');
  const commonInsertions = new Set(commonItems.map((item) => String(item.label)));
  return [
    ...entityItems.filter((item) => !commonInsertions.has(String(item.label))),
    ...commonItems,
  ];
}

/**
 * Action-reference suffixes when the cursor follows `::` inside an action
 * reference (e.g. `in [B::]` → `Action::"id"`, `in [B::Action::]` → `"id"`).
 */
export function actionInPrefixItems(
  entries: SchemaActionEntry[],
  prefix: string,
  namespace: string,
  selfKeys: ReadonlySet<string>,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  const items: languages.CompletionItem[] = [];
  // `prefix::` may name an action type: the unqualified `Action` type
  // (current namespace first, root fallback) or a qualified `NS::Action` type.
  if (prefix === 'Action' || prefix.endsWith('::Action')) {
    const ids = actionStringIds(entries, prefix, namespace, selfKeys);
    items.push(
      ...ids.map((id, index) => {
        const label = quoteCedarString(id);
        return {
          label,
          kind: kinds.Function,
          insertText: label,
          filterText: label,
          detail: 'action UID',
          range,
          sortText: `2_${index.toString().padStart(3, '0')}`,
        };
      }),
    );
  }
  // The same prefix may also be a namespace path: a namespace whose final
  // segment is `Action` (`App::Action` → actions in `App::Action::Action`), or
  // a parent namespace (`App::` when actions live in `App::Sub::Action`). Offer
  // whatever remains of the qualified action reference after `prefix::`.
  const matches: Array<{ id: string; reference: string }> = [];
  for (const entry of entries) {
    if (isSelfActionEntry(entry, selfKeys)) continue;
    let suffix: string | undefined;
    if (entry.actionType === `${prefix}::Action`) {
      suffix = 'Action';
    } else if (
      entry.actionType.startsWith(`${prefix}::`) &&
      entry.actionType.endsWith('::Action')
    ) {
      suffix = entry.actionType.slice(prefix.length + 2);
    }
    if (!suffix) continue;
    matches.push({ id: entry.id, reference: `${suffix}::${quoteCedarString(entry.id)}` });
  }
  matches.sort(
    (left, right) =>
      left.id.localeCompare(right.id) || left.reference.localeCompare(right.reference),
  );
  const matchOffset = items.length;
  items.push(
    ...matches.map((match, index) => {
      const reference = match.reference;
      return {
        label: reference,
        kind: kinds.Function,
        insertText: reference,
        filterText: reference,
        detail: 'action reference',
        range,
        sortText: `2_${(matchOffset + index).toString().padStart(3, '0')}`,
      };
    }),
  );
  return items;
}

export function actionItems(
  suggestions: SchemaActionRefSuggestion[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return suggestions.map((suggestion, index) => ({
    label: suggestion.label,
    kind: kinds.Function,
    insertText: suggestion.insertText,
    filterText: suggestion.filterText,
    detail: suggestion.detail,
    range,
    sortText: `2_${suggestion.group}_${index.toString().padStart(3, '0')}`,
  }));
}
