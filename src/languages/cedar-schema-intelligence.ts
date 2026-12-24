import type { editor, languages } from 'monaco-editor';

import type { MonacoApi } from '../types.js';
import { collectActionDeclarations, type SchemaActionDeclaration } from './cedar-schema-actions.js';
import {
  KEYWORD_DOCS,
  SCHEMA_KEYWORDS,
  SCHEMA_TYPE_KEYWORDS,
  type SchemaKeywordInfo,
} from './cedar-schema-data.js';
import {
  annotationArgumentContext,
  namespaceAtOffset,
  scanState,
  stripComments,
} from './cedar-schema-lex.js';
import { buildSchemaSymbolHover } from './cedar-schema-symbol-hover.js';
import { getModelBinding } from './schema-intelligence.js';
import { normalizeCedarSchema } from './schema-model.js';

type SchemaCompletionKind =
  | 'general'
  | 'type'
  | 'annotation'
  | 'annotation-argument'
  | 'annotation-argument-start'
  | 'applies-to-key'
  | 'in'
  | 'action-string'
  | 'none';

interface DeclaredNames {
  entities: string[];
  commonTypes: string[];
}

function collectDeclaredNames(text: string): DeclaredNames {
  const source = stripComments(text);
  const entities = new Set<string>();
  const commonTypes = new Set<string>();

  const entityName = '[A-Za-z_]\\w*(?:::[A-Za-z_]\\w*)*';
  for (const match of source.matchAll(
    new RegExp(`\\bentity\\s+(${entityName}(?:\\s*,\\s*${entityName})*)`, 'g'),
  )) {
    for (const name of match[1].split(',')) entities.add(name.trim());
  }
  for (const match of source.matchAll(/\btype\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/g)) {
    commonTypes.add(match[1]);
  }
  return {
    entities: [...entities].sort(),
    commonTypes: [...commonTypes].sort(),
  };
}

function collectDeclaredAnnotations(text: string): string[] {
  const source = stripComments(text);
  const annotations = new Set<string>(['doc']);
  for (const match of source.matchAll(/@([A-Za-z_]\w*)/g)) annotations.add(match[1]);
  return [...annotations].sort();
}

/** Returns the brace depth inside the most recent `appliesTo { ...` block. */
function appliesToDepth(text: string, offset: number): number {
  const marker = text.lastIndexOf('appliesTo', offset);
  if (marker === -1) return 0;
  let depth = 0;
  let inString = false;
  for (let index = marker + 'appliesTo'.length; index < offset; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
  }
  return depth;
}

function getSchemaCompletionContext(text: string, offset: number): SchemaCompletionKind {
  const state = scanState(text, offset);
  if (state.inComment) return 'none';

  if (state.inString) {
    if (state.stringStart === null) return 'none';
    const beforeString = text.slice(0, state.stringStart);
    return /(?:[A-Za-z_]\w*::)*Action::$/.test(beforeString) ? 'action-string' : 'none';
  }

  const annotationContext = annotationArgumentContext(text, offset);
  if (annotationContext === 'start') return 'annotation-argument-start';
  if (annotationContext === 'inside') return 'annotation-argument';
  if (/@([A-Za-z_]\w*)?$/.test(text.slice(0, offset))) return 'annotation';

  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const linePrefix = text.slice(lineStart, offset);
  const trimmed = linePrefix.trim();

  if (/:\s*$/.test(linePrefix)) return 'type';
  if (/\btags\s+$/.test(linePrefix)) return 'type';
  if (/\bin\s*(?:\[[^\]]*)?$/.test(linePrefix)) return 'in';

  if (appliesToDepth(text, offset) === 1) {
    if (trimmed === '' || trimmed.endsWith('{') || trimmed.endsWith(',')) {
      return 'applies-to-key';
    }
  }

  return 'general';
}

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

function actionReferenceItems(
  declarations: SchemaActionDeclaration[],
  namespace: string,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  const references = new Set<string>();
  for (const declaration of declarations) {
    if (declaration.namespace !== '' && declaration.namespace !== namespace) continue;
    references.add(
      declaration.namespace
        ? `${declaration.namespace}::Action::"${declaration.id}"`
        : `Action::"${declaration.id}"`,
    );
  }
  return [...references].sort().map((reference, index) => ({
    label: reference,
    kind: kinds.Function,
    insertText: reference,
    filterText: reference.slice(reference.lastIndexOf('::"') + 3, -1),
    detail: 'action UID',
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
): languages.CompletionItem[] {
  const context = getSchemaCompletionContext(text, offset);
  if (context === 'none') return [];
  const names = collectDeclaredNames(text);
  const namespace = namespaceAtOffset(text, offset);

  switch (context) {
    case 'type':
      return [
        ...typeItems(range, kinds),
        ...nameItems(names.entities, range, kinds, kinds.Class, 'entity type'),
        ...nameItems(names.commonTypes, range, kinds, kinds.Class, 'common type'),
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
          detail: 'annotation string value',
          documentation: {
            value: 'Cedar schema annotations accept an optional string value, e.g. `@doc("...")`.',
          },
          range,
          sortText: '0_00',
        },
      ];
    case 'annotation-argument':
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
        ...nameItems(names.entities, range, kinds, kinds.Class, 'entity type'),
        ...actionReferenceItems(collectActionDeclarations(text), namespace, range, kinds),
      ];
    case 'action-string': {
      const visible = collectActionDeclarations(text)
        .filter((action) => action.namespace === '' || action.namespace === namespace)
        .map((action) => action.id);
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
        ...nameItems(names.entities, range, kinds, kinds.Class, 'entity type'),
        ...nameItems(names.commonTypes, range, kinds, kinds.Class, 'common type'),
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
    const state = scanState(text, offset);
    if (state.inComment || state.inString) return null;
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
    provideCompletionItems(model, position) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return { suggestions: [] };
      const text = model.getValue();
      const offset = model.getOffsetAt(position);
      return {
        suggestions: buildSchemaCompletions(
          text,
          offset,
          completionRange(model, position),
          monaco.languages.CompletionItemKind,
        ),
      };
    },
  });

  monaco.languages.registerHoverProvider('cedarschema', {
    async provideHover(model, position) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return null;
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      const text = model.getValue();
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

      const service = binding?.getService();
      if (!service || !service.getSnapshot().isReady) return null;
      let schema: Record<string, unknown> | null;
      try {
        const linkedSchemas = binding?.getLinkedSchemas?.() ?? [];
        schema = await service.describeSchema(
          { type: 'cedarFormat', value: text },
          linkedSchemas.length > 0 ? linkedSchemas : undefined,
        );
      } catch {
        return null;
      }
      if (!schema || model.isDisposed() || model.getValue() !== text) return null;
      let schemaModel;
      try {
        schemaModel = normalizeCedarSchema(schema);
      } catch {
        return null;
      }
      return buildSchemaSymbolHover(schemaModel, text, {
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
      });
    },
  });
}
