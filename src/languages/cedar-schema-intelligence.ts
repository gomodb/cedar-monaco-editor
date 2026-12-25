import type { editor, languages } from 'monaco-editor';

import { nodePathAtOffset, parseSchema, tokenAtOffset } from '../core/cedar/index.js';
import type { MonacoApi } from '../types.js';
import {
  actionReferenceItems,
  actionReferenceLabels,
  collectActionDeclarations,
  matchesCurrentName,
  schemaNamespaceFromPath,
} from './cedar-schema-actions.js';
import {
  collectDeclaredAnnotations,
  collectDeclaredNames,
  getSchemaCompletionContext,
} from './cedar-schema-context.js';
import {
  KEYWORD_DOCS,
  SCHEMA_KEYWORDS,
  SCHEMA_TYPE_KEYWORDS,
  type SchemaKeywordInfo,
} from './cedar-schema-data.js';
import { buildSchemaSymbolHover } from './cedar-schema-symbol-hover.js';
import {
  resolveLinkedSchemaModel,
  resolveSchemaModelForInteractive,
} from './linked-schema-resolution.js';
import { getModelBinding } from './schema-binding.js';
import { type CedarSchemaModel, normalizeCedarSchema } from './schema-model.js';

type CompletionKinds = typeof languages.CompletionItemKind;

function keywordItems(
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

function typeItems(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return SCHEMA_TYPE_KEYWORDS.map((type, index) => ({
    label: type.label,
    kind: kinds.TypeParameter,
    insertText: type.label,
    filterText: type.label,
    detail: type.detail,
    documentation: { value: type.documentation },
    range,
    sortText: `1_${index.toString().padStart(2, '0')}`,
  }));
}

function nameItems(
  names: string[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  kind: number,
  detail: string,
): languages.CompletionItem[] {
  return names.map((name, index) => ({
    label: name,
    kind,
    insertText: name,
    filterText: name,
    detail,
    range,
    sortText: `2_${index.toString().padStart(3, '0')}`,
  }));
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
  const context = getSchemaCompletionContext(text, offset);
  if (context === 'none') return [];
  const names = collectDeclaredNames(text);
  const namespace = schemaNamespaceFromPath(nodePathAtOffset(parseSchema(text).root, offset));
  const currentEntities = new Set(names.entities);
  const currentCommonTypes = new Set(names.commonTypes);
  const linkedEntities = (linkedModel?.entityTypes ?? [])
    .map((entity) => entity.name)
    .filter((name) => !matchesCurrentName(name, currentEntities, namespace));
  const linkedCommonTypes = (linkedModel?.commonTypes ?? [])
    .map((commonType) => commonType.name)
    .filter((name) => !matchesCurrentName(name, currentCommonTypes, namespace));
  const entityNames = [...new Set([...names.entities, ...linkedEntities])];
  const commonTypeNames = [...new Set([...names.commonTypes, ...linkedCommonTypes])];

  switch (context) {
    case 'type':
      return [
        ...typeItems(range, kinds),
        ...nameItems(entityNames, range, kinds, kinds.Class, 'entity type'),
        ...nameItems(commonTypeNames, range, kinds, kinds.Class, 'common type'),
      ];
    case 'applies-to-key':
      return keywordItems(
        SCHEMA_KEYWORDS.filter((keyword) =>
          ['principal', 'resource', 'context'].includes(keyword.label),
        ),
        range,
        kinds,
      );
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
    case 'annotation-argument':
      // Annotation values are free-form strings in Cedar; there is no value-set completion.
      return [];
    case 'annotation':
      return collectDeclaredAnnotations(text).map((name, index) => ({
        label: name,
        kind: kinds.Property,
        insertText: name,
        filterText: name,
        detail: 'schema annotation',
        documentation: { value: `Annotate a schema declaration with \`@${name}\`.` },
        range,
        sortText: `2_${index.toString().padStart(3, '0')}`,
      }));
    case 'in':
      return [
        ...nameItems(entityNames, range, kinds, kinds.Class, 'entity type'),
        ...actionReferenceItems(
          actionReferenceLabels(collectActionDeclarations(text), linkedModel, namespace),
          range,
          kinds,
        ),
      ];
    case 'action-string': {
      const visible = [
        ...collectActionDeclarations(text)
          .filter((action) => action.namespace === '' || action.namespace === namespace)
          .map((action) => action.id),
        ...(linkedModel?.actions ?? [])
          .filter(
            (action) =>
              action.actionType === 'Action' ||
              (namespace !== '' && action.actionType === `${namespace}::Action`),
          )
          .map((action) => action.id),
      ];
      return [...new Set(visible)].sort().map((name, index) => ({
        label: name,
        kind: kinds.Function,
        insertText: name,
        filterText: name,
        detail: 'action UID',
        range,
        sortText: `2_${index.toString().padStart(3, '0')}`,
      }));
    }
    case 'general':
      return [
        ...keywordItems(SCHEMA_KEYWORDS, range, kinds),
        ...typeItems(range, kinds),
        ...nameItems(entityNames, range, kinds, kinds.Class, 'entity type'),
        ...nameItems(commonTypeNames, range, kinds, kinds.Class, 'common type'),
      ];
  }
}

/**
 * Builds static hover documentation for Cedar schema keywords and type names.
 */
export function buildSchemaHover(
  word: string,
  lineNumber: number,
  startColumn: number,
  endColumn: number,
  text?: string,
  offset?: number,
): languages.Hover | null {
  if (text !== undefined && offset !== undefined) {
    const token = tokenAtOffset(parseSchema(text).tokens, offset);
    if (token?.kind === 'comment' || token?.kind === 'string') return null;
  }
  const docs = KEYWORD_DOCS.get(word);
  if (!docs) return null;
  return {
    contents: [{ value: docs }],
    range: {
      startLineNumber: lineNumber,
      startColumn,
      endLineNumber: lineNumber,
      endColumn,
    },
  };
}

function completionRange(
  model: editor.ITextModel,
  position: { lineNumber: number; column: number },
): languages.CompletionItem['range'] {
  const word = model.getWordUntilPosition(position);
  return {
    startLineNumber: position.lineNumber,
    startColumn: word.startColumn,
    endLineNumber: position.lineNumber,
    endColumn: word.endColumn,
  };
}

const schemaProvidersRegistered = new WeakSet<MonacoApi>();

/**
 * Registers static Cedar schema-language completion and hover. Editing a schema
 * cannot use the old schema as its own source of truth, so this first pass is
 * intentionally syntactic (keywords/types/declared names).
 */
export function ensureCedarSchemaIntelligenceRegistered(monaco: MonacoApi): void {
  if (schemaProvidersRegistered.has(monaco)) return;
  schemaProvidersRegistered.add(monaco);

  monaco.languages.registerCompletionItemProvider('cedarschema', {
    triggerCharacters: [':', '[', '"', '@', '('],
    async provideCompletionItems(model, position, _context, token) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return { suggestions: [] };
      if (token?.isCancellationRequested) return { suggestions: [] };
      const text = model.getValue();
      const versionId = model.getVersionId();
      const offset = model.getOffsetAt(position);
      const range = completionRange(model, position);
      const linkedSchemas = binding?.getLinkedSchemas?.() ?? [];
      let linkedModel: CedarSchemaModel | null = null;
      const registry = binding?.getSchemaRegistry?.();
      if (registry && linkedSchemas.length > 0) {
        const current = { type: 'cedarFormat' as const, value: text };
        const resolution = await resolveLinkedSchemaModel(registry, current, linkedSchemas, {
          token,
        });
        if (resolution.cancelled || token?.isCancellationRequested) return { suggestions: [] };
        linkedModel = resolution.model;
      }
      if (
        token?.isCancellationRequested ||
        model.isDisposed() ||
        model.getVersionId() !== versionId ||
        model.getValue() !== text
      ) {
        return { suggestions: [] };
      }
      return {
        suggestions: buildSchemaCompletions(
          text,
          offset,
          range,
          monaco.languages.CompletionItemKind,
          linkedModel,
        ),
      };
    },
  });

  monaco.languages.registerHoverProvider('cedarschema', {
    async provideHover(model, position, token) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return null;
      if (token?.isCancellationRequested) return null;
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      const text = model.getValue();
      const versionId = model.getVersionId();
      const offset = model.getOffsetAt(position);
      const staticHover = buildSchemaHover(
        word.word,
        position.lineNumber,
        word.startColumn,
        word.endColumn,
        text,
        offset,
      );
      if (staticHover) return staticHover;

      const target = {
        offset,
        word: word.word,
        wordStartOffset: model.getOffsetAt({
          lineNumber: position.lineNumber,
          column: word.startColumn,
        }),
        wordEndOffset: model.getOffsetAt({
          lineNumber: position.lineNumber,
          column: word.endColumn,
        }),
        lineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const linkedSchemas = binding?.getLinkedSchemas?.() ?? [];
      const registry = binding?.getSchemaRegistry?.();
      if (registry) {
        const resolution = await resolveSchemaModelForInteractive(
          registry,
          { type: 'cedarFormat', value: text },
          linkedSchemas,
          { token },
        );
        if (
          resolution.cancelled ||
          resolution.timedOut ||
          token?.isCancellationRequested ||
          !resolution.model
        ) {
          return null;
        }
        if (model.isDisposed() || model.getVersionId() !== versionId || model.getValue() !== text) {
          return null;
        }
        return buildSchemaSymbolHover(resolution.model, text, target);
      }
      const service = binding?.getService();
      if (!service || !service.getSnapshot().isReady) return null;
      let schema: Record<string, unknown> | null;
      try {
        schema = await service.describeSchema(
          { type: 'cedarFormat', value: text },
          linkedSchemas.length > 0 ? linkedSchemas : undefined,
        );
      } catch {
        return null;
      }
      if (
        token?.isCancellationRequested ||
        !schema ||
        model.isDisposed() ||
        model.getVersionId() !== versionId ||
        model.getValue() !== text
      ) {
        return null;
      }
      let schemaModel;
      try {
        schemaModel = normalizeCedarSchema(schema);
      } catch {
        return null;
      }
      return buildSchemaSymbolHover(schemaModel, text, target);
    },
  });
}
