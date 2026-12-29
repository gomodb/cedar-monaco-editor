import {
  type CedarDocument,
  type CedarNode,
  nodePathAtOffset,
  parsePolicySet,
} from '../core/cedar/index.js';
import { chainFromExpression } from './cedar-attribute-types.js';
import {
  contextAttributesForScope,
  entityAttributesForScope,
  policyScopeForActions,
  type PolicyScopeResolution,
  resolvePolicyScope,
  tagScopeInfo,
} from './policy-attribute-intelligence.js';
import {
  extensionMethodReturnType,
  extensionMethodsForType,
  extensionTypeForFunction,
  findPolicySetMethod,
  POLICY_SET_METHODS,
  policyMethodMarkdown,
  policySetMethodMarkdown,
} from './policy-language-data.js';
import {
  getCedarTagGuards,
  getTagCallKeyFromNode,
  receiverSignature,
  tagGuardAllows,
} from './policy-scope-context.js';
import { availableTagMethods, tagMethodMarkdown } from './policy-tag-intelligence.js';
import {
  BOOLEAN_POLICY_TYPE,
  extensionPolicyType,
  findAttributeOnType,
  hasTagReceiver,
  type InferredPolicyType,
  isUnknownPolicyType,
  joinPolicyTypes,
  LONG_POLICY_TYPE,
  resolvedInfo,
  STRING_POLICY_TYPE,
  tagTypeNames,
  tagTypesForType,
  typeFromAttribute,
  typeFromReturnName,
  UNKNOWN_POLICY_TYPE,
} from './policy-type-info.js';
import {
  type CedarActionInfo,
  type CedarSchemaModel,
  extensionTypeName,
  type SchemaAttributeInfo,
} from './schema-model.js';
import { displayType } from './schema-types.js';

export interface PolicyTypeContext {
  model: CedarSchemaModel;
  actions: CedarActionInfo[];
  /**
   * Full scope resolution (action constraints, `is` narrowing). Callers that
   * only pass `actions` get legacy behavior: an empty list means
   * unconstrained, a non-empty list means exactly those actions.
   */
  scope?: PolicyScopeResolution;
}

export interface PolicyReceiverContext {
  type: InferredPolicyType;
  /** False at `has` attribute-name positions, where methods are invalid. */
  allowMethods: boolean;
  /** Receiver chain (`principal`, `principal.manager`, ...) for tag guards. */
  tagReceiverSignature?: string;
  /**
   * Parsed policy document and cursor CST path used to infer the receiver.
   * Callers that also need guard extraction can pass these to
   * `getCedarTagGuards` instead of parsing and walking the tree again.
   */
  cst: { document: CedarDocument; path: CedarNode[] };
}

export interface PolicyReceiverMethodOptions {
  /** True when a matching `hasTag` guard is proven at the cursor. */
  tagGuarded?: boolean;
}

export type PolicyHoverInference =
  { kind: 'attribute'; attribute: SchemaAttributeInfo } | { kind: 'method'; documentation: string };

export interface PolicyMethodCompletion {
  name: string;
  insertText: string;
  detail: string;
  documentation: string;
  sortText: string;
}

function methodResultType(
  receiver: InferredPolicyType,
  methodName: string,
  model: CedarSchemaModel,
): InferredPolicyType {
  const extensionType = extensionTypeName(receiver.typeInfo);
  if (extensionType) {
    const returned = extensionMethodReturnType(extensionType, methodName);
    return returned ? typeFromReturnName(returned) : UNKNOWN_POLICY_TYPE;
  }
  const info = resolvedInfo(receiver);
  if (info.kind === 'set') {
    return findPolicySetMethod(methodName) ? BOOLEAN_POLICY_TYPE : UNKNOWN_POLICY_TYPE;
  }
  if (methodName === 'hasTag' && hasTagReceiver(receiver)) return BOOLEAN_POLICY_TYPE;
  const tags = tagTypesForType(receiver, model);
  if (methodName === 'getTag' && tags.length > 0) {
    return tags
      .slice(1)
      .reduce((result, tag) => joinPolicyTypes(result, { typeInfo: tag }, model), {
        typeInfo: tags[0],
      });
  }
  return UNKNOWN_POLICY_TYPE;
}

function variableType(
  context: PolicyTypeContext,
  name: 'principal' | 'resource' | 'context',
): InferredPolicyType {
  const scope = context.scope ?? policyScopeForActions(context.model, context.actions);
  if (name === 'context') {
    return {
      typeInfo: {
        kind: 'record',
        attributes: contextAttributesForScope(scope),
      },
    };
  }
  const attributes = entityAttributesForScope(context.model, scope, name);
  const tagInfo = tagScopeInfo(context.model, scope, name);
  return {
    typeInfo: { kind: 'record', attributes },
    ...(tagInfo.hasReceiver ? { canReceiveTags: true } : {}),
    ...(tagInfo.tagTypes.length > 0 ? { tagTypes: tagInfo.tagTypes } : {}),
    ...(tagInfo.knownTagTypes.length > 0 ? { knownTagTypes: tagInfo.knownTagTypes } : {}),
  };
}

const BOOLEAN_BINARY_OPERATORS = new Set([
  '&&',
  '||',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'in',
  'has',
  'like',
  'is',
]);
const LONG_BINARY_OPERATORS = new Set(['+', '-', '*']);

/**
 * Infers a lightweight structural type for a Cedar policy expression. The
 * result is used for completion/hover after arbitrary expressions (not as a
 * semantic validation oracle); unknown shapes collapse to `unknown`.
 */
export function inferPolicyExpressionType(
  node: CedarNode | undefined,
  context: PolicyTypeContext,
): InferredPolicyType {
  if (!node) return UNKNOWN_POLICY_TYPE;
  switch (node.kind) {
    case 'string':
      return STRING_POLICY_TYPE;
    case 'number':
      return LONG_POLICY_TYPE;
    case 'boolean':
      return BOOLEAN_POLICY_TYPE;
    case 'paren':
      return inferPolicyExpressionType(node.children[0], context);
    case 'if': {
      const thenType = inferPolicyExpressionType(node.children[1], context);
      const elseType = inferPolicyExpressionType(node.children[2], context);
      return joinPolicyTypes(thenType, elseType, context.model);
    }
    case 'identifier': {
      const name = node.attrs?.name;
      if (name === 'principal' || name === 'resource' || name === 'context') {
        return variableType(context, name);
      }
      return UNKNOWN_POLICY_TYPE;
    }
    case 'entityUid': {
      const entityType = node.attrs?.entityType;
      return typeof entityType === 'string' && entityType
        ? { typeInfo: { kind: 'entity', name: entityType } }
        : UNKNOWN_POLICY_TYPE;
    }
    case 'call': {
      const name = node.attrs?.name;
      const extension = typeof name === 'string' ? extensionTypeForFunction(name) : undefined;
      return extension ? extensionPolicyType(extension) : UNKNOWN_POLICY_TYPE;
    }
    case 'attribute': {
      const name = node.attrs?.name;
      if (typeof name !== 'string' || name.length === 0) return UNKNOWN_POLICY_TYPE;
      const receiver = inferPolicyExpressionType(node.children[0], context);
      const attribute = findAttributeOnType(receiver, name, context.model);
      return attribute ? typeFromAttribute(attribute) : UNKNOWN_POLICY_TYPE;
    }
    case 'methodCall': {
      const name = node.attrs?.name;
      if (typeof name !== 'string' || name.length === 0) return UNKNOWN_POLICY_TYPE;
      const receiver = inferPolicyExpressionType(node.children[0], context);
      return methodResultType(receiver, name, context.model);
    }
    case 'set': {
      const elementTypes = node.children
        .map((child) => inferPolicyExpressionType(child, context))
        .filter((type) => !isUnknownPolicyType(type));
      let element = UNKNOWN_POLICY_TYPE;
      if (elementTypes.length > 0) {
        element = elementTypes
          .slice(1)
          .reduce((result, type) => joinPolicyTypes(result, type, context.model), elementTypes[0]);
      }
      return { typeInfo: { kind: 'set', element: element.typeInfo } };
    }
    case 'record': {
      const attributes = new Map<string, SchemaAttributeInfo>();
      for (const entry of node.children) {
        if (entry.kind !== 'recordEntry') continue;
        const name = entry.attrs?.name;
        if (typeof name !== 'string') continue;
        const value = inferPolicyExpressionType(entry.children[0], context);
        attributes.set(name, {
          name,
          type: displayType(value.typeInfo),
          required: true,
          typeInfo: value.typeInfo,
        });
      }
      return {
        typeInfo: {
          kind: 'record',
          attributes: [...attributes.values()].sort((left, right) =>
            left.name.localeCompare(right.name),
          ),
        },
      };
    }
    case 'binary': {
      const operator = node.attrs?.operator;
      if (typeof operator !== 'string') return UNKNOWN_POLICY_TYPE;
      if (BOOLEAN_BINARY_OPERATORS.has(operator)) return BOOLEAN_POLICY_TYPE;
      if (LONG_BINARY_OPERATORS.has(operator)) return LONG_POLICY_TYPE;
      return UNKNOWN_POLICY_TYPE;
    }
    case 'unary': {
      const operator = node.attrs?.operator;
      if (operator === '!') return BOOLEAN_POLICY_TYPE;
      if (operator === '-') return LONG_POLICY_TYPE;
      return UNKNOWN_POLICY_TYPE;
    }
    default:
      return UNKNOWN_POLICY_TYPE;
  }
}

function deepestNode<T extends string>(
  path: CedarNode[],
  kinds: readonly T[],
): CedarNode | undefined {
  const kindSet = new Set<string>(kinds);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (kindSet.has(path[index].kind)) return path[index];
  }
  return undefined;
}

function contextForOffset(
  model: CedarSchemaModel,
  text: string,
  offset: number,
  document?: CedarDocument,
): PolicyTypeContext {
  const scope = resolvePolicyScope(model, text, offset, document);
  return {
    model,
    actions: scope.actions,
    scope,
  };
}

/** Methods (extension, set, or tag) available on an inferred receiver type. */
export function policyReceiverMethods(
  type: InferredPolicyType,
  model: CedarSchemaModel,
  options: PolicyReceiverMethodOptions = {},
): PolicyMethodCompletion[] {
  const extensionType = extensionTypeName(type.typeInfo);
  if (extensionType) {
    return extensionMethodsForType(extensionType).map((method, index) => ({
      name: method.name,
      insertText: `${method.name}()`,
      detail: 'extension method',
      documentation: policyMethodMarkdown(method),
      sortText: `3_5_${index.toString().padStart(3, '0')}`,
    }));
  }
  const info = resolvedInfo(type);
  if (info.kind === 'set') {
    return POLICY_SET_METHODS.map((method, index) => ({
      name: method.name,
      insertText: `${method.name}()`,
      detail: 'set method',
      documentation: policySetMethodMarkdown(method),
      sortText: `3_6_${index.toString().padStart(3, '0')}`,
    }));
  }
  // `hasTag` is valid on any entity type. `getTag` needs a matching guard and
  // a single common tag type across every possible entity type.
  const methods = availableTagMethods(
    hasTagReceiver(type),
    tagTypesForType(type, model),
    options.tagGuarded === true,
  );
  if (methods.length === 0) return [];
  const tags = tagTypeNames(type, model);
  return methods.map((method, index) => ({
    name: method.name,
    insertText: `${method.name}("")`,
    detail: method.detail,
    documentation: tagMethodMarkdown(method, tags),
    sortText: `4_${index.toString().padStart(2, '0')}`,
  }));
}

function methodDocumentation(
  type: InferredPolicyType,
  methodName: string,
  model: CedarSchemaModel,
  options: PolicyReceiverMethodOptions = {},
): string | null {
  return (
    policyReceiverMethods(type, model, options).find((method) => method.name === methodName)
      ?.documentation ?? null
  );
}

/**
 * Resolves the receiver expression type for a completion position. Only dot
 * access (`attribute` nodes) allows methods; a `has` attribute-name position
 * only offers attributes.
 */
export function inferPolicyReceiverAtOffset(
  model: CedarSchemaModel,
  text: string,
  offset: number,
): PolicyReceiverContext | null {
  const document = parsePolicySet(text);
  const path = nodePathAtOffset(document.root, offset);
  const attributeNode = deepestNode(path, ['attribute']);
  if (attributeNode) {
    const receiver = attributeNode.children[0];
    if (!receiver) return null;
    const tagReceiverSignature = receiverSignature(receiver);
    return {
      type: inferPolicyExpressionType(receiver, contextForOffset(model, text, offset, document)),
      allowMethods: true,
      ...(tagReceiverSignature !== undefined ? { tagReceiverSignature } : {}),
      cst: { document, path },
    };
  }
  const hasNode = deepestNode(path, ['binary']);
  if (hasNode?.attrs?.operator === 'has') {
    const receiver = hasNode.children[0];
    if (!receiver) return null;
    const tagReceiverSignature = receiverSignature(receiver);
    return {
      type: inferPolicyExpressionType(receiver, contextForOffset(model, text, offset, document)),
      allowMethods: false,
      ...(tagReceiverSignature !== undefined ? { tagReceiverSignature } : {}),
      cst: { document, path },
    };
  }
  return null;
}

/**
 * Resolves the schema attribute or method under a policy hover cursor,
 * including receivers that are arbitrary expressions (if/set/record/literals).
 */
export function inferPolicyHoverAtOffset(
  model: CedarSchemaModel,
  text: string,
  offset: number,
): PolicyHoverInference | null {
  const document = parsePolicySet(text);
  const path = nodePathAtOffset(document.root, offset);
  const chainNode = deepestNode(path, ['attribute', 'methodCall']);
  if (!chainNode) return null;
  const chain = chainFromExpression(chainNode);
  if (!chain || chain.segments.length === 0) return null;
  let segmentIndex = -1;
  for (let index = chain.segments.length - 1; index >= 0; index -= 1) {
    const segment = chain.segments[index];
    if (offset >= segment.start && offset <= segment.end) {
      segmentIndex = index;
      break;
    }
  }
  if (segmentIndex < 0) return null;
  let current: CedarNode | undefined = chainNode;
  for (let index = chain.segments.length - 1; index > segmentIndex; index -= 1) {
    current = current?.children[0];
  }
  const receiver = current?.children[0];
  if (!receiver) return null;
  const receiverType = inferPolicyExpressionType(
    receiver,
    contextForOffset(model, text, offset, document),
  );
  const segment = chain.segments[segmentIndex];
  const tagReceiverSignature = receiverSignature(receiver);
  // Only `getTag` documentation depends on a proven `hasTag` guard (`hasTag`
  // is never gated), so ordinary attribute hovers skip guard extraction.
  let tagGuarded = false;
  if (segment.name === 'getTag' && tagReceiverSignature !== undefined) {
    // `current` is the node for the hovered segment, so a `getTag` call that is
    // not the last chain segment still contributes its key to the guard check.
    const tagKey = getTagCallKeyFromNode(current);
    tagGuarded = tagGuardAllows(
      getCedarTagGuards(text, offset, document, path),
      tagReceiverSignature,
      tagKey,
    );
  }
  const methodOptions: PolicyReceiverMethodOptions = { tagGuarded };
  if (segment.kind === 'method') {
    const documentation = methodDocumentation(receiverType, segment.name, model, methodOptions);
    return documentation ? { kind: 'method', documentation } : null;
  }
  const attribute = findAttributeOnType(receiverType, segment.name, model);
  if (attribute) return { kind: 'attribute', attribute };
  const documentation = methodDocumentation(receiverType, segment.name, model, methodOptions);
  return documentation ? { kind: 'method', documentation } : null;
}
