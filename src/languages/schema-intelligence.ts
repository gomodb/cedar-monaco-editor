import type { editor, languages } from 'monaco-editor';

import type { MonacoApi } from '../types.js';
import { getCedarCompletionContext } from './cedar-context.js';
import {
  inferPolicyExtensionType,
  policyAttributeCandidates,
  policyAttributeItems,
} from './policy-attribute-intelligence.js';
import { extensionMethodItems, keywordItems } from './policy-completion-items.js';
import { buildPolicyHover } from './policy-hover.js';
import { POLICY_EXTENSION_FUNCTIONS, POLICY_OPERATORS } from './policy-language-data.js';
import { tagMethodCompletions } from './policy-tag-intelligence.js';
import { inferPolicyReceiverAtOffset, policyReceiverMethods } from './policy-type-inference.js';
import { attributesForType } from './policy-type-info.js';
import { getModelBinding, getSchemaModelForBinding } from './schema-binding.js';
import { actionMarkdown, entityMarkdown } from './schema-markdown.js';
import type { CedarSchemaModel } from './schema-model.js';

export { buildPolicyHover } from './policy-hover.js';

const providersRegistered = new WeakSet<MonacoApi>();

const SCOPE_VARIABLES = ['principal', 'resource', 'action'] as const;

type CompletionKinds = typeof languages.CompletionItemKind;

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
    if (context.kind === 'expression') return keywordItems(range, kinds);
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
      const receiver = inferPolicyReceiverAtOffset(schemaModel, text, offset);
      if (receiver) {
        const items = policyAttributeItems(
          attributesForType(receiver.type, schemaModel),
          range,
          kinds,
        );
        if (receiver.allowMethods) {
          items.push(
            ...policyReceiverMethods(receiver.type, schemaModel).map((method) => ({
              label: method.name,
              kind: kinds.Function,
              insertText: method.insertText,
              filterText: method.name,
              detail: method.detail,
              documentation: { value: method.documentation },
              range,
              sortText: method.sortText,
            })),
          );
        }
        return items;
      }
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
        const extensionType = inferPolicyExtensionType(
          schemaModel,
          text,
          offset,
          context.base,
          context.path,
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
