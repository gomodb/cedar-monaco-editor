import type { editor, languages } from 'monaco-editor';

import type { MonacoApi } from '../types.js';
import {
  KEYWORD_DOCS,
  SCHEMA_KEYWORDS,
  SCHEMA_TYPE_KEYWORDS,
  type SchemaKeywordInfo,
} from './cedar-schema-data.js';
import { getModelBinding } from './schema-intelligence.js';

type SchemaCompletionKind = 'general' | 'type' | 'applies-to-key' | 'in' | 'action-string' | 'none';

interface DeclaredNames {
  entities: string[];
  commonTypes: string[];
  actions: string[];
}

/** Removes comments while preserving strings, so declarations in comments are ignored. */
function stripComments(text: string): string {
  let result = '';
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      result += char;
      if (char === '\\') {
        result += text[index + 1] ?? '';
        index += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      result += '\n';
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        index += 1;
      }
      index += 1;
      result += ' ';
      continue;
    }
    result += char;
  }
  return result;
}

function collectDeclaredNames(text: string): DeclaredNames {
  const source = stripComments(text);
  const entities = new Set<string>();
  const commonTypes = new Set<string>();
  const actions = new Set<string>();

  for (const match of source.matchAll(/\bentity\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/g)) {
    entities.add(match[1]);
  }
  for (const match of source.matchAll(/\btype\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)/g)) {
    commonTypes.add(match[1]);
  }
  for (const match of source.matchAll(/\baction\s+"((?:[^"\\]|\\.)*)"/g)) {
    actions.add(match[1]);
  }

  return {
    entities: [...entities].sort(),
    commonTypes: [...commonTypes].sort(),
    actions: [...actions].sort(),
  };
}

interface ScanState {
  inComment: boolean;
  inString: boolean;
  stringStart: number | null;
}

function scanState(text: string, limit: number): ScanState {
  let inString = false;
  let stringStart: number | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < limit; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') {
        inString = false;
        stringStart = null;
      }
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      stringStart = index;
    }
  }

  return { inComment: inLineComment || inBlockComment, inString, stringStart };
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

  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const linePrefix = text.slice(lineStart, offset);
  const trimmed = linePrefix.trim();

  if (/:\s*$/.test(linePrefix)) return 'type';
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
  names: string[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return names.map((name, index) => ({
    label: `Action::"${name}"`,
    kind: kinds.Function,
    insertText: `Action::"${name}"`,
    filterText: name,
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
    case 'in':
      return [
        ...nameItems(names.entities, range, kinds, kinds.Class, 'entity type'),
        ...actionReferenceItems(names.actions, range, kinds),
      ];
    case 'action-string':
      return names.actions.map((name, index) => ({
        label: name,
        kind: kinds.Function,
        insertText: name,
        filterText: name,
        detail: 'action UID',
        range,
        sortText: `2_${index.toString().padStart(3, '0')}`,
      }));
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
    triggerCharacters: [':', '[', '"'],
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
    provideHover(model, position) {
      const binding = getModelBinding(model);
      if (binding && !binding.isEnabled()) return null;
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      return buildSchemaHover(
        word.word,
        position.lineNumber,
        word.startColumn,
        word.endColumn,
        model.getValue(),
        model.getOffsetAt(position),
      );
    },
  });
}
