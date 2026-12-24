import type { editor, languages } from 'monaco-editor';

import type { SchemaRegistry } from '../core/schema-registry.js';
import type { CedarJsonEditorMode, MonacoApi, SchemaInput } from '../types.js';
import type { CedarWorkerService } from '../workers/cedar-service.js';
import { getCedarCompletionContext } from './cedar-context.js';
import {
  policyAttributeCandidates,
  policyAttributeItems,
} from './policy-attribute-intelligence.js';
import { buildPolicyHover } from './policy-hover.js';
import {
  extensionMethodsForType,
  POLICY_EXTENSION_FUNCTIONS,
  POLICY_OPERATORS,
  policyMethodMarkdown,
} from './policy-language-data.js';
import { tagMethodCompletions } from './policy-tag-intelligence.js';
import { actionMarkdown, entityMarkdown } from './schema-markdown.js';
import {
  type CedarSchemaModel,
  extensionTypeName,
  findAttributeAtPath,
  normalizeCedarSchema,
  parseJsonSchemaInput,
  schemaInputKey,
} from './schema-model.js';

export { buildPolicyHover } from './policy-hover.js';

export interface SchemaIntelligenceBinding {
  getSchema: () => SchemaInput | undefined;
  /** Additional schemas linked with `getSchema` before conversion. */
  getLinkedSchemas?: () => SchemaInput[] | undefined;
  getService: () => CedarWorkerService | null;
  /** Shared schema registry/cache; preferred over ad-hoc describeSchema loads. */
  getSchemaRegistry?: () => SchemaRegistry | null;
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

function schemaInputsKey(schemas: SchemaInput[]): string {
  return schemas.length === 1 ? schemaInputKey(schemas[0]) : JSON.stringify(schemas);
}

function startSchemaLoad(schemas: SchemaInput[], service: CedarWorkerService | null): void {
  const key = schemaInputsKey(schemas);
  if (loadingSchemas.has(key) || resolvedSchemas.has(key)) return;

  const promise = (async () => {
    try {
      if (schemas.length === 1) {
        const local = parseJsonSchemaInput(schemas[0]);
        if (local) {
          cacheSchema(key, local);
          return local;
        }
      }
      if (!service) return null;
      const [primary, ...linkedSchemas] = schemas;
      const json = await service.describeSchema(
        primary,
        linkedSchemas.length > 0 ? linkedSchemas : undefined,
      );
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
  const schemas = [schema, ...(binding.getLinkedSchemas?.() ?? [])];

  const key = schemaInputsKey(schemas);
  const cached = resolvedSchemas.get(key);
  if (cached) return cached;

  if (schemas.length === 1) {
    const local = parseJsonSchemaInput(schemas[0]);
    if (local) {
      cacheSchema(key, local);
      return local;
    }
  }

  const registry = binding.getSchemaRegistry?.();
  if (registry) {
    const linked = binding.getLinkedSchemas?.() ?? [];
    const resolved = registry.peek(schema, linked);
    if (resolved) return resolved.model;
    void registry.resolve(schema, linked);
    return null;
  }

  startSchemaLoad(schemas, binding.getService());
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
  // Action UID strings are type-specific: `Action::"..."` only matches root
  // actions, while `App::Action::"..."` only matches that namespace.
  const actions = options.actionType
    ? schemaModel.actions.filter((action) => action.actionType === options.actionType)
    : schemaModel.actions;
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

function keywordOnlyCompletions(
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return keywordItems(range, kinds);
}

function extensionMethodItems(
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
    case 'attribute': {
      if (context.receiverType) {
        return extensionMethodItems(context.receiverType, range, kinds);
      }
      if (context.base === null) return [];
      const items = policyAttributeItems(
        policyAttributeCandidates(schemaModel, text, offset, context.base, context.path),
        range,
        kinds,
      );
      if (context.path.length > 0) {
        const topLevel = policyAttributeCandidates(schemaModel, text, offset, context.base, []);
        const extensionType = extensionTypeName(
          findAttributeAtPath(topLevel, context.path)?.typeInfo,
        );
        if (extensionType) items.push(...extensionMethodItems(extensionType, range, kinds));
      }
      if (
        context.path.length === 0 &&
        (context.base === 'principal' || context.base === 'resource')
      ) {
        items.push(...tagMethodCompletions(schemaModel, text, offset, context.base, range, kinds));
      }
      return items;
    }
    case 'expression':
      return [
        ...keywordItems(range, kinds),
        ...POLICY_OPERATORS.map((operator, index) => ({
          label: operator.label,
          kind: kinds.Operator,
          insertText: operator.label,
          detail: operator.detail,
          range,
          sortText: `0_5_${index.toString().padStart(3, '0')}`,
        })),
        ...POLICY_EXTENSION_FUNCTIONS.map((fn, index) => ({
          label: fn.name,
          kind: kinds.Function,
          insertText: `${fn.name}("")`,
          filterText: fn.name,
          detail: 'extension function',
          documentation: {
            value: `**Extension function** \`${fn.name}\`\n\n\`${fn.signature}\`\n\n${fn.description}`,
          },
          range,
          sortText: `0_6_${index.toString().padStart(3, '0')}`,
        })),
        ...entityItems(schemaModel, range, kinds),
        ...actionItems(schemaModel, range, kinds, { inString: false }),
      ];
  }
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
