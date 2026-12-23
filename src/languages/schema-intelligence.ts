import type { editor, languages } from 'monaco-editor';

import type { CedarJsonEditorMode, MonacoApi, SchemaInput } from '../types.js';
import type { CedarWorkerService } from '../workers/cedar-service.js';
import {
  type CedarActionReference,
  getCedarActionScope,
  getCedarCompletionContext,
  getCedarHoverTarget,
} from './cedar-context.js';
import { actionMarkdown, attributeMarkdown, entityMarkdown } from './schema-markdown.js';
import {
  type CedarSchemaModel,
  findAction,
  findAttributeAtPath,
  findEntityType,
  findNestedAttributes,
  getAllAttributes,
  getContextAttributes,
  getEntityAttributes,
  normalizeCedarSchema,
  parseJsonSchemaInput,
  resolveActionScope,
  type SchemaAttributeInfo,
  schemaInputKey,
} from './schema-model.js';

export interface SchemaIntelligenceBinding {
  getSchema: () => SchemaInput | undefined;
  getService: () => CedarWorkerService | null;
  isEnabled: () => boolean;
  /** Present for JSON editor bindings: which Cedar JSON mode is active. */
  getMode?: () => CedarJsonEditorMode | null;
}

const modelBindings = new WeakMap<editor.ITextModel, SchemaIntelligenceBinding>();
const resolvedSchemas = new Map<string, CedarSchemaModel>();
const loadingSchemas = new Map<string, Promise<CedarSchemaModel | null>>();
const providersRegistered = new WeakSet<MonacoApi>();

const MAX_SCHEMA_CACHE = 8;

function cacheSchema(key: string, model: CedarSchemaModel): void {
  resolvedSchemas.delete(key);
  resolvedSchemas.set(key, model);
  while (resolvedSchemas.size > MAX_SCHEMA_CACHE) {
    const oldest = resolvedSchemas.keys().next().value;
    if (oldest === undefined) break;
    resolvedSchemas.delete(oldest);
  }
}

function startSchemaLoad(schema: SchemaInput, service: CedarWorkerService | null): void {
  const key = schemaInputKey(schema);
  if (loadingSchemas.has(key) || resolvedSchemas.has(key)) return;

  const promise = (async () => {
    try {
      const local = parseJsonSchemaInput(schema);
      if (local) {
        cacheSchema(key, local);
        return local;
      }
      if (!service) return null;
      const json = await service.describeSchema(schema);
      if (!json) return null;
      const model = normalizeCedarSchema(json);
      cacheSchema(key, model);
      return model;
    } catch {
      return null;
    } finally {
      loadingSchemas.delete(key);
    }
  })();

  loadingSchemas.set(key, promise);
}

/**
 * Returns the normalized schema for a model if it is already cached, while
 * starting a background conversion (worker for Cedar text) on a cache miss.
 * Completion/hover therefore never block on worker initialization.
 */
export function getSchemaModelForBinding(
  binding: SchemaIntelligenceBinding,
): CedarSchemaModel | null {
  if (!binding.isEnabled()) return null;
  const schema = binding.getSchema();
  if (!schema) return null;

  const key = schemaInputKey(schema);
  const cached = resolvedSchemas.get(key);
  if (cached) return cached;

  const local = parseJsonSchemaInput(schema);
  if (local) {
    cacheSchema(key, local);
    return local;
  }

  startSchemaLoad(schema, binding.getService());
  return null;
}

export function bindSchemaIntelligence(
  model: editor.ITextModel,
  binding: SchemaIntelligenceBinding,
): () => void {
  modelBindings.set(model, binding);
  return () => {
    if (modelBindings.get(model) === binding) modelBindings.delete(model);
  };
}

export function getModelBinding(model: editor.ITextModel): SchemaIntelligenceBinding | undefined {
  return modelBindings.get(model);
}

/** Starts schema conversion for a model without waiting for the result. */
export function primeSchemaIntelligence(model: editor.ITextModel): void {
  const binding = modelBindings.get(model);
  if (binding) getSchemaModelForBinding(binding);
}

function actionReferencesForText(text: string, offset: number): CedarActionReference[] {
  return getCedarActionScope(text, offset);
}

function attributeCandidates(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[] = [],
): SchemaAttributeInfo[] {
  const actions = resolveActionScope(schemaModel, actionReferencesForText(text, offset));
  const topLevel =
    base === 'context'
      ? getContextAttributes(schemaModel, actions)
      : base === 'principal' || base === 'resource'
        ? getEntityAttributes(schemaModel, actions, base)
        : getAllAttributes(schemaModel);
  if (path.length === 0) return topLevel;
  return findNestedAttributes(topLevel, path) ?? [];
}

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

const SCOPE_VARIABLES = ['principal', 'resource', 'action'] as const;

type CompletionKinds = typeof languages.CompletionItemKind;

function keywordItems(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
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

function entityItems(
  schemaModel: CedarSchemaModel,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return schemaModel.entityTypes.map((entity, index) => ({
    label: entity.name,
    kind: kinds.Class,
    insertText: entity.name,
    detail: entity.external ? 'external entity type' : 'entity type',
    documentation: { value: entityMarkdown(entity) },
    range,
    sortText: `1_${index.toString().padStart(3, '0')}`,
  }));
}

function actionItems(
  schemaModel: CedarSchemaModel,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
  options: { inString: boolean; actionType?: string },
): languages.CompletionItem[] {
  const candidates = options.actionType
    ? schemaModel.actions.filter(
        (action) =>
          action.actionType === options.actionType ||
          action.actionType.endsWith(`::${options.actionType}`),
      )
    : schemaModel.actions;
  const actions = candidates.length > 0 ? candidates : schemaModel.actions;
  return actions.map((action, index) => {
    const label = options.inString ? action.id : action.fullName;
    let detail = options.inString ? action.fullName : 'action';
    if (action.external) detail = 'external action';
    return {
      label,
      kind: kinds.Function,
      insertText: label,
      filterText: action.id,
      detail,
      documentation: { value: actionMarkdown(action) },
      range,
      sortText: `2_${index.toString().padStart(3, '0')}`,
    };
  });
}

function attributeItems(
  attributes: SchemaAttributeInfo[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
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

function keywordOnlyCompletions(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return keywordItems(range, kinds);
}

/**
 * Builds policy completion items. Exported for unit tests; production calls it
 * from the registered Monaco completion provider.
 */
export function buildPolicyCompletions(
  schemaModel: CedarSchemaModel | null,
  text: string,
  offset: number,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  const context = getCedarCompletionContext(text, offset);
  if (context.kind === 'none') return [];

  if (!schemaModel) {
    if (context.kind === 'expression') return keywordOnlyCompletions(range, kinds);
    if (context.kind === 'scope-variable') {
      return SCOPE_VARIABLES.map((variable, index) => ({
        label: variable,
        kind: kinds.Keyword,
        insertText: variable,
        detail: 'scope variable',
        range,
        sortText: `0_${index.toString().padStart(2, '0')}`,
      }));
    }
    return [];
  }

  switch (context.kind) {
    case 'scope-variable':
      return SCOPE_VARIABLES.map((variable, index) => ({
        label: variable,
        kind: kinds.Keyword,
        insertText: variable,
        detail: 'scope variable',
        range,
        sortText: `0_${index.toString().padStart(2, '0')}`,
      }));
    case 'entity-type':
      return entityItems(schemaModel, range, kinds);
    case 'action':
      return actionItems(schemaModel, range, kinds, {
        inString: context.inString,
        actionType: context.actionType,
      });
    case 'entity-eid': {
      // Entity UID types are namespace-sensitive: do not fall back to a short
      // name for an entity that only exists in another namespace.
      const entity = schemaModel.entityTypes.find(
        (candidate) => candidate.name === context.entityType,
      );
      if (!entity?.enumValues) return [];
      return entity.enumValues.map((value, index) => ({
        label: value,
        kind: kinds.Value,
        insertText: value,
        filterText: value,
        detail: `enum value for ${entity.name}`,
        documentation: { value: `**Enum value** \`${value.replace(/`/g, '\\`')}\`` },
        range,
        sortText: `2_${index.toString().padStart(3, '0')}`,
      }));
    }
    case 'attribute':
      return attributeItems(
        attributeCandidates(schemaModel, text, offset, context.base, context.path),
        range,
        kinds,
      );
    case 'expression':
      return [
        ...keywordItems(range, kinds),
        ...entityItems(schemaModel, range, kinds),
        ...actionItems(schemaModel, range, kinds, { inString: false }),
      ];
  }
}

function resolveHoverAttribute(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[],
): SchemaAttributeInfo | undefined {
  return findAttributeAtPath(attributeCandidates(schemaModel, text, offset, base), path);
}

/**
 * Builds a policy hover response. Exported for unit tests; production calls it
 * from the registered Monaco hover provider.
 */
export function buildPolicyHover(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  lineText: string,
  lineNumber: number,
  column: number,
): languages.Hover | null {
  const target = getCedarHoverTarget(lineText, column);
  if (!target) return null;
  const range = {
    startLineNumber: lineNumber,
    startColumn: target.start + 1,
    endLineNumber: lineNumber,
    endColumn: target.end + 1,
  };

  if (target.kind === 'action') {
    const action = findAction(schemaModel, target.actionType, target.id);
    return action ? { contents: [{ value: actionMarkdown(action) }], range } : null;
  }

  if (target.kind === 'attribute') {
    const attribute = resolveHoverAttribute(schemaModel, text, offset, target.base, target.path);
    return attribute ? { contents: [{ value: attributeMarkdown(attribute) }], range } : null;
  }

  const entity = findEntityType(schemaModel, target.name);
  if (entity) {
    return { contents: [{ value: entityMarkdown(entity) }], range };
  }
  const action = findAction(schemaModel, 'Action', target.name);
  return action ? { contents: [{ value: actionMarkdown(action) }], range } : null;
}

function completionRange(
  model: editor.ITextModel,
  position: { lineNumber: number; column: number },
  text: string,
  offset: number,
  context: ReturnType<typeof getCedarCompletionContext>,
): languages.CompletionItem['range'] {
  const word = model.getWordUntilPosition(position);
  let startColumn = word.startColumn;
  if (context.kind === 'entity-type' || (context.kind === 'action' && !context.inString)) {
    // When the user has already typed a namespace prefix (`App::` / `App::Us`),
    // replace the whole prefix so accepting `App::User` does not produce
    // `App::App::User`.
    const beforeWord = text.slice(0, offset - word.word.length);
    const namespacePrefix = /(?:[A-Za-z_]\w*::)+\s*$/.exec(beforeWord);
    if (namespacePrefix) {
      startColumn -= namespacePrefix[0].trimEnd().length;
    }
  }
  return {
    startLineNumber: position.lineNumber,
    startColumn,
    endLineNumber: position.lineNumber,
    endColumn: word.endColumn,
  };
}

/**
 * Registers schema-aware policy completion and hover providers exactly once
 * per Monaco instance. Providers look up the current model's schema binding.
 */
export function ensureSchemaIntelligenceRegistered(monaco: MonacoApi): void {
  if (providersRegistered.has(monaco)) return;
  providersRegistered.add(monaco);

  monaco.languages.registerCompletionItemProvider('cedar', {
    triggerCharacters: ['.', ':', '"'],
    provideCompletionItems(model, position) {
      const binding = getModelBinding(model);
      if (!binding || !binding.isEnabled()) return { suggestions: [] };
      const schemaModel = getSchemaModelForBinding(binding);
      const offset = model.getOffsetAt(position);
      const text = model.getValue();
      const context = getCedarCompletionContext(text, offset);
      return {
        suggestions: buildPolicyCompletions(
          schemaModel,
          text,
          offset,
          completionRange(model, position, text, offset, context),
          monaco.languages.CompletionItemKind,
        ),
      };
    },
  });

  monaco.languages.registerHoverProvider('cedar', {
    provideHover(model, position) {
      const binding = getModelBinding(model);
      if (!binding || !binding.isEnabled()) return null;
      const schemaModel = getSchemaModelForBinding(binding);
      if (!schemaModel) return null;
      const lineText = model.getLineContent(position.lineNumber);
      return buildPolicyHover(
        schemaModel,
        model.getValue(),
        model.getOffsetAt(position),
        lineText,
        position.lineNumber,
        position.column,
      );
    },
  });
}
