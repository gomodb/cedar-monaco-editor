import type { editor, languages } from 'monaco-editor';

import type { MonacoApi } from '../types.js';
import { getCedarCompletionContext, getCedarTagGuards, tagGuardAllows } from './cedar-context.js';
import { escapeCedarStringContent } from './cedar-schema-actions.js';
import {
  inferPolicyExtensionType,
  policyAttributeCandidates,
  policyAttributeItems,
} from './policy-attribute-intelligence.js';
import {
  extensionMethodItems,
  keywordItems,
  POLICY_OPERATOR_KEYWORDS,
  templateSlotItems,
} from './policy-completion-items.js';
import { buildPolicyHover } from './policy-hover.js';
import { POLICY_EXTENSION_FUNCTIONS, POLICY_OPERATORS } from './policy-language-data.js';
import { tagMethodCompletions } from './policy-tag-intelligence.js';
import { inferPolicyReceiverAtOffset, policyReceiverMethods } from './policy-type-inference.js';
import { attributesForType } from './policy-type-info.js';
import { getModelBinding, getSchemaModelForBinding } from './schema-binding.js';
import { actionMarkdown, entityMarkdown, enumValueMarkdown } from './schema-markdown.js';
import { type CedarSchemaModel, findEntityTypeExact } from './schema-model.js';

export { buildPolicyHover } from './policy-hover.js';

const providersRegistered = new WeakSet<MonacoApi>();

const SCOPE_VARIABLES = ['principal', 'resource', 'action'] as const;

type CompletionKinds = typeof languages.CompletionItemKind;

type CompletionRange = {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
};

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
    // In-string action ids keep the raw schema id as the visible label and
    // filterText (matching the schema editor), while insertText carries the
    // escaped string content so accepting an item always parses. Outside
    // strings the full UID already has an escaped quoted id.
    const fullName = action.fullName;
    const label = options.inString ? action.id : fullName;
    const insertText = options.inString ? escapeCedarStringContent(action.id) : fullName;
    let detail = options.inString ? fullName : 'action';
    if (action.external) detail = 'external action';
    return {
      label,
      kind: kinds.Function,
      insertText,
      filterText: label,
      detail,
      documentation: { value: actionMarkdown(action) },
      range,
      sortText: `2_${index.toString().padStart(3, '0')}`,
    };
  });
}

function scopeOperatorItems(
  operators: string[],
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return operators.map((operator, index) => ({
    label: operator,
    kind: kinds.Keyword,
    insertText: operator,
    detail: operator === ',' ? 'end scope clause' : 'scope operator',
    range,
    sortText: `0_${index.toString().padStart(2, '0')}`,
  }));
}

/**
 * A trailing partial operator: at least one comparison character (`=`, `<`,
 * `>` or `!=`) plus any extra operator characters, or a lone `&`/`|`. This
 * intentionally avoids a regex lookbehind (unsupported by older Safari and not
 * downleveled by bundlers); complete `&&`/`||` are excluded in
 * `operatorCompletionRange`.
 */
const TRAILING_OPERATOR_FRAGMENT = /(?:[=<>]|!=)[=!<>&|]*[ \t]*$|[&|][ \t]*$/;

/**
 * Range for operator items when the cursor follows a partial operator (`=`,
 * `!=`, `<=`, ...). Replacing the whole fragment makes accepting `==` at
 * `principal =|` produce `principal ==` instead of `principal ===`.
 */
function operatorCompletionRange(
  range: CompletionRange,
  text: string,
  offset: number,
): CompletionRange {
  // Include lone-CR line breaks (CR-only documents) as well as LF/CRLF.
  const lineStart =
    Math.max(text.lastIndexOf('\n', offset - 1), text.lastIndexOf('\r', offset - 1)) + 1;
  const fragment = TRAILING_OPERATOR_FRAGMENT.exec(text.slice(lineStart, offset));
  if (!fragment) return range;
  const operator = fragment[0].trim();
  const previous = text[lineStart + fragment.index - 1];
  // Complete `&&`/`||` end in a `&`/`|` preceded by `&`/`|`: keep the range.
  if ((operator === '&' || operator === '|') && (previous === '&' || previous === '|')) {
    return range;
  }
  const column = offset - lineStart + 1;
  return {
    startLineNumber: range.endLineNumber,
    startColumn: column - fragment[0].length,
    endLineNumber: range.endLineNumber,
    endColumn: column,
  };
}

/** Keyword operators (`in`, `is`, `has`, `like`) replace the same fragment. */
function operatorKeywordItems(
  range: CompletionRange,
  operatorRange: CompletionRange,
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  return keywordItems(range, kinds).map((item) =>
    typeof item.label === 'string' && POLICY_OPERATOR_KEYWORDS.has(item.label)
      ? { ...item, range: operatorRange }
      : item,
  );
}

/**
 * Entity UID items for scope `in` / `==` and expression RHS positions. Bare
 * entity type names are a parse error here, so enum types expand to complete
 * UIDs and other entity types insert a balanced empty qualified UID
 * (`App::User::""`) while keeping the clean type name as the label. Accepting
 * an item always leaves valid Cedar text.
 */
function entityUidItems(
  schemaModel: CedarSchemaModel,
  range: languages.CompletionItem['range'],
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  const items: languages.CompletionItem[] = [];
  for (const entity of schemaModel.entityTypes) {
    if (entity.enumValues && entity.enumValues.length > 0) {
      entity.enumValues.forEach((value, index) => {
        const literal = `${entity.name}::"${escapeCedarStringContent(value)}"`;
        items.push({
          label: literal,
          kind: kinds.Value,
          insertText: literal,
          filterText: literal,
          detail: `enum value for ${entity.name}`,
          documentation: { value: enumValueMarkdown(entity, value) },
          range,
          sortText: `2_${items.length.toString().padStart(3, '0')}_${index.toString().padStart(3, '0')}`,
        });
      });
      continue;
    }
    const insertion = `${entity.name}::""`;
    items.push({
      label: entity.name,
      kind: kinds.Class,
      insertText: insertion,
      filterText: entity.name,
      detail: entity.external ? 'external entity UID' : 'entity UID',
      documentation: { value: entityMarkdown(entity) },
      range,
      sortText: `1_${items.length.toString().padStart(3, '0')}`,
    });
  }
  return items;
}

/**
 * Builds policy completion items. Exported for unit tests; production calls it
 * from the registered Monaco completion provider.
 */
export function buildPolicyCompletions(
  schemaModel: CedarSchemaModel | null,
  text: string,
  offset: number,
  range: CompletionRange,
  kinds: CompletionKinds,
): languages.CompletionItem[] {
  const context = getCedarCompletionContext(text, offset);
  if (context.kind === 'none') return [];
  if (context.kind === 'scope-operator') {
    return scopeOperatorItems(
      context.operators,
      operatorCompletionRange(range, text, offset),
      kinds,
    );
  }
  if (context.kind === 'template-slot') {
    // Action clauses cannot contain a template slot.
    return context.variable === 'action' ? [] : templateSlotItems(context.variable, range, kinds);
  }

  if (!schemaModel) {
    if (context.kind === 'expression') {
      return operatorKeywordItems(range, operatorCompletionRange(range, text, offset), kinds);
    }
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
    case 'entity-uid':
      return entityUidItems(schemaModel, range, kinds);
    case 'action':
      return actionItems(schemaModel, range, kinds, {
        inString: context.inString,
        actionType: context.actionType,
      });
    case 'entity-eid': {
      // Entity UID types are namespace-sensitive: do not fall back to a short
      // name for an entity that only exists in another namespace.
      const entity = findEntityTypeExact(schemaModel, context.entityType);
      if (!entity?.enumValues) return [];
      return entity.enumValues.map((value, index) => ({
        label: value,
        kind: kinds.Value,
        // Only the string content is inserted; escape quotes/backslashes.
        insertText: escapeCedarStringContent(value),
        filterText: value,
        detail: `enum value for ${entity.name}`,
        documentation: { value: enumValueMarkdown(entity, value) },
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
          const tagReceiverSignature =
            receiver.tagReceiverSignature ??
            (context.base !== null ? [context.base, ...context.path].join('.') : undefined);
          const tagGuarded =
            tagReceiverSignature !== undefined &&
            tagGuardAllows(
              // Reuse the parsed document/path that receiver inference already
              // computed instead of parsing and walking the policy again.
              getCedarTagGuards(text, offset, receiver.cst.document, receiver.cst.path),
              tagReceiverSignature,
            );
          items.push(
            ...policyReceiverMethods(receiver.type, schemaModel, { tagGuarded }).map((method) => ({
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
    case 'expression': {
      const operatorRange = operatorCompletionRange(range, text, offset);
      return [
        ...operatorKeywordItems(range, operatorRange, kinds),
        ...POLICY_OPERATORS.map((operator, index) => ({
          label: operator.label,
          kind: kinds.Operator,
          insertText: operator.label,
          detail: operator.detail,
          range: operatorRange,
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
}

export function completionRange(
  model: editor.ITextModel,
  position: { lineNumber: number; column: number },
  text: string,
  offset: number,
  context: ReturnType<typeof getCedarCompletionContext>,
): CompletionRange {
  const word = model.getWordUntilPosition(position);
  let startColumn = word.startColumn;
  if (context.kind === 'scope-operator') {
    return operatorCompletionRange(
      {
        startLineNumber: position.lineNumber,
        startColumn,
        endLineNumber: position.lineNumber,
        endColumn: word.endColumn,
      },
      text,
      offset,
    );
  }
  if (
    context.kind === 'entity-type' ||
    context.kind === 'entity-uid' ||
    (context.kind === 'action' && !context.inString)
  ) {
    // When the user has already typed a namespace prefix (`App::` / `App::Us`),
    // replace the whole prefix so accepting `App::User` does not produce
    // `App::App::User`.
    const beforeWord = text.slice(0, offset - word.word.length);
    // Horizontal whitespace only: a newline ends the prefix on the current
    // line, so `App::\n  |` must not subtract earlier lines from the column.
    // A single trailing `:` is a completion trigger while a namespace name is
    // being typed (`App:`), so replace the whole partial prefix as well.
    const namespacePrefix = /(?:[A-Za-z_]\w*:+)+[ \t]*$/.exec(beforeWord);
    if (namespacePrefix) {
      startColumn = Math.max(1, startColumn - namespacePrefix[0].length);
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
