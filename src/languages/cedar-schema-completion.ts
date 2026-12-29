import type { languages } from 'monaco-editor';

import {
  type CedarDocument,
  type CedarNode,
  nodePathAtOffset,
  parseSchema,
} from '../core/cedar/index.js';
import {
  actionInSuggestions,
  actionStringIds,
  collectActionEntries,
  enclosingActionSelfKeys,
  escapeCedarStringContent,
  type SchemaActionEntry,
  schemaNamespaceFromPath,
} from './cedar-schema-actions.js';
import {
  actionInPrefixItems,
  actionItems,
  cedarSuffixItems,
  combinedTypeNameItems,
  type CompletionKinds,
  keywordItems,
  nameItemsFromSuggestions,
  namespaceScopedNameItems,
  namespaceScopedTypeItems,
  recordTypeItem,
  typeItems,
} from './cedar-schema-completion-items.js';
import {
  classifySchemaReferenceScope,
  collectDeclaredAnnotations,
  collectDeclaredNames,
  type DeclaredNames,
  getSchemaCompletionContext,
  lastSchemaTokenBefore,
  mergeNameDeclarations,
  type SchemaCompletionKind,
  type SchemaNameDeclaration,
  type SchemaNameSuggestion,
  toSchemaNameDeclaration,
  visibleSchemaNameSuggestions,
} from './cedar-schema-context.js';
import { deepestNodeOfKind } from './cedar-schema-cst.js';
import { BUILTIN_NAMESPACE, SCHEMA_KEYWORDS } from './cedar-schema-data.js';
import type { CedarSchemaModel } from './schema-model.js';

/**
 * When the cursor follows a `::` inside a type/entity/action reference, returns
 * the written namespace/type prefix so only its remaining segments are offered
 * (inserting a full qualified name after `NS::` would duplicate the prefix).
 */
function completionNamespacePrefix(
  document: CedarDocument,
  path: CedarNode[],
  offset: number,
  context: SchemaCompletionKind,
): string | undefined {
  if (!['type', 'entity-in', 'applies-to-entity', 'context-type', 'action-in'].includes(context)) {
    return undefined;
  }
  const previous = lastSchemaTokenBefore(document.tokens, offset);
  const reference = deepestNodeOfKind(path, ['actionRef', 'typeRef', 'entityRef']);
  const written =
    reference?.kind === 'actionRef' ? reference.attrs?.writtenType : reference?.attrs?.name;
  if (previous?.text === '::') {
    if (typeof written === 'string' && written.length > 0) return written;
    const previousPrevious = lastSchemaTokenBefore(document.tokens, previous.span.start);
    return previousPrevious?.kind === 'word' ? previousPrevious.text : undefined;
  }
  // A partially-typed qualified name (`NS::Na|`): replace only the last
  // segment with names from `NS`, instead of inserting a second `NS::`.
  if (previous?.kind === 'word' && typeof written === 'string') {
    const separator = written.lastIndexOf('::');
    if (separator > 0 && written.endsWith(`::${previous.text}`)) {
      return written.slice(0, separator);
    }
  }
  return undefined;
}

function appliesToDeclaredKeys(path: CedarNode[]): Set<string> {
  const declared = new Set<string>();
  const appliesTo = deepestNodeOfKind(path, ['appliesTo']);
  for (const child of appliesTo?.children ?? []) {
    if (child.kind === 'principalTypes') declared.add('principal');
    else if (child.kind === 'resourceTypes') declared.add('resource');
    else if (child.kind === 'contextType') declared.add('context');
  }
  return declared;
}

/**
 * Builds schema-language completion items. Exported for unit tests.
 */
export function buildSchemaCompletions(
  text: string,
  offset: number,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  linkedModel: CedarSchemaModel | null = null,
): languages.CompletionItem[] {
  const document = parseSchema(text);
  const context = getSchemaCompletionContext(text, offset, document);
  // These contexts have no suggestions; return before walking the CST or
  // collecting declarations (attribute-key is the most frequent request).
  if (
    context === 'none' ||
    context === 'attribute-key' ||
    context === 'namespace-name' ||
    context === 'annotation-argument'
  ) {
    return [];
  }
  const path = nodePathAtOffset(document.root, offset);
  const namespace = schemaNamespaceFromPath(path);
  const referenceScope = classifySchemaReferenceScope(path);
  const prefix = completionNamespacePrefix(document, path, offset, context);

  // Declaration lists are only needed by name-offering contexts, so compute
  // them lazily (and memoize per call) instead of on every completion request.
  let declaredNamesCache: DeclaredNames | undefined;
  const declaredNames = (): DeclaredNames =>
    (declaredNamesCache ??= collectDeclaredNames(text, document));
  let entityDeclarationsCache: SchemaNameDeclaration[] | undefined;
  const entityDeclarations = (): SchemaNameDeclaration[] =>
    (entityDeclarationsCache ??= mergeNameDeclarations(
      declaredNames().entities,
      (linkedModel?.entityTypes ?? []).map((entity) => toSchemaNameDeclaration(entity.name)),
    ));
  let commonDeclarationsCache: SchemaNameDeclaration[] | undefined;
  const commonDeclarations = (): SchemaNameDeclaration[] =>
    (commonDeclarationsCache ??= mergeNameDeclarations(
      declaredNames().commonTypes,
      (linkedModel?.commonTypes ?? []).map((commonType) =>
        toSchemaNameDeclaration(commonType.name),
      ),
    ));
  let entitySuggestionsCache: SchemaNameSuggestion[] | undefined;
  const entitySuggestions = (): SchemaNameSuggestion[] =>
    (entitySuggestionsCache ??= visibleSchemaNameSuggestions(entityDeclarations(), namespace));
  let commonSuggestionsCache: SchemaNameSuggestion[] | undefined;
  const commonSuggestions = (): SchemaNameSuggestion[] =>
    (commonSuggestionsCache ??= visibleSchemaNameSuggestions(commonDeclarations(), namespace));
  let shadowedTypeLabelsCache: Set<string> | undefined;
  const shadowedTypeLabels = (): Set<string> =>
    (shadowedTypeLabelsCache ??= new Set(
      [...entitySuggestions(), ...commonSuggestions()].map((suggestion) => suggestion.insertText),
    ));
  const actionContext = (): {
    entries: SchemaActionEntry[];
    selfKeys: Set<string>;
  } => ({
    entries: collectActionEntries(text, linkedModel, document),
    selfKeys: enclosingActionSelfKeys(path),
  });

  switch (context) {
    case 'type': {
      if (prefix !== undefined) {
        if (prefix === BUILTIN_NAMESPACE) return cedarSuffixItems(range, kinds);
        return namespaceScopedTypeItems(
          entityDeclarations(),
          commonDeclarations(),
          prefix,
          range,
          kinds,
        );
      }
      return [
        ...typeItems(range, kinds, shadowedTypeLabels()),
        ...combinedTypeNameItems(
          entitySuggestions(),
          commonSuggestions(),
          range,
          kinds,
          namespace,
          referenceScope,
        ),
        recordTypeItem(range, kinds),
      ];
    }
    case 'record-type':
      return [recordTypeItem(range, kinds)];
    case 'entity-in':
    case 'applies-to-entity': {
      if (prefix !== undefined) {
        return namespaceScopedNameItems(
          entityDeclarations(),
          prefix,
          range,
          kinds,
          'entity type',
          '2',
        );
      }
      return nameItemsFromSuggestions(
        entitySuggestions(),
        range,
        kinds,
        kinds.Class,
        'entity type',
        '2',
      );
    }
    case 'context-type': {
      if (prefix !== undefined) {
        return namespaceScopedNameItems(
          commonDeclarations(),
          prefix,
          range,
          kinds,
          'common type',
          '3',
        );
      }
      return [
        recordTypeItem(range, kinds),
        ...nameItemsFromSuggestions(
          commonSuggestions(),
          range,
          kinds,
          kinds.Class,
          'common type',
          '3',
        ),
      ];
    }
    case 'action-in': {
      const { entries: actionEntries, selfKeys } = actionContext();
      if (prefix !== undefined) {
        return actionInPrefixItems(actionEntries, prefix, namespace, selfKeys, range, kinds);
      }
      return actionItems(actionInSuggestions(actionEntries, namespace, selfKeys), range, kinds);
    }
    case 'action-string': {
      const { entries: actionEntries, selfKeys } = actionContext();
      const actionRef = deepestNodeOfKind(path, ['actionRef']);
      const writtenType =
        typeof actionRef?.attrs?.writtenType === 'string' ? actionRef.attrs.writtenType : undefined;
      const ids = actionStringIds(actionEntries, writtenType, namespace, selfKeys);
      return ids.map((id, index) => ({
        label: id,
        kind: kinds.Function,
        insertText: escapeCedarStringContent(id),
        filterText: id,
        detail: 'action UID',
        range,
        sortText: `2_${index.toString().padStart(3, '0')}`,
      }));
    }
    case 'applies-to-key': {
      const declared = appliesToDeclaredKeys(path);
      return keywordItems(
        SCHEMA_KEYWORDS.filter(
          (keyword) =>
            ['principal', 'resource', 'context'].includes(keyword.label) &&
            !declared.has(keyword.label),
        ),
        range,
        kinds,
      );
    }
    case 'external-keyword':
      return keywordItems(
        SCHEMA_KEYWORDS.filter((keyword) => ['entity', 'action'].includes(keyword.label)),
        range,
        kinds,
      );
    case 'annotation': {
      const currentAnnotation = deepestNodeOfKind(path, ['annotation']);
      const currentName =
        typeof currentAnnotation?.attrs?.name === 'string' ? currentAnnotation.attrs.name : '';
      return collectDeclaredAnnotations(text, document)
        .filter((name) => name.length > 0 && name !== currentName)
        .map((name, index) => ({
          label: name,
          kind: kinds.Property,
          insertText: name,
          filterText: name,
          detail: 'schema annotation',
          documentation: { value: `Annotate a schema declaration with \`@${name}\`.` },
          range,
          sortText: `2_${index.toString().padStart(3, '0')}`,
        }));
    }
    case 'annotation-argument-start':
      return [
        {
          label: '"..."',
          kind: kinds.Value,
          insertText: '""',
          filterText: '""',
          detail: 'free-form annotation string',
          documentation: {
            value: 'Cedar annotations are free-form strings; no value sets are declared.',
          },
          range,
          sortText: '0_00',
        },
      ];
    case 'general':
      return [
        ...keywordItems(SCHEMA_KEYWORDS, range, kinds),
        ...typeItems(range, kinds, shadowedTypeLabels()),
        ...combinedTypeNameItems(
          entitySuggestions(),
          commonSuggestions(),
          range,
          kinds,
          namespace,
          referenceScope,
        ),
      ];
  }
}
