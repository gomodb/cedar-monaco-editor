import type { languages } from 'monaco-editor';

import { type CedarDocument, parsePolicySet } from '../core/cedar/index.js';
import { extensionMethodReturnType } from './policy-language-data.js';
import { getCedarActionScopeDetails, getCedarEntityTypeNarrowing } from './policy-scope-context.js';
import { cedarTypeIdentity, dedupeCedarTypes } from './policy-type-info.js';
import { attributeMarkdown } from './schema-markdown.js';
import {
  type CedarActionInfo,
  type CedarEntityInfo,
  type CedarSchemaModel,
  type CedarTypeInfo,
  extensionTypeName,
  findAction,
  findAttributeAtPath,
  findEntityTypeExact,
  findNestedAttributes,
  getAllAttributes,
  resolveActionScope,
  type SchemaAttributeInfo,
} from './schema-model.js';
import { displayType } from './schema-types.js';

/**
 * Validator-safe view of a policy's scope at a cursor: which actions the
 * policy applies to, and which exact entity types `principal`/`resource` are
 * narrowed to. Empty `principalTypes`/`resourceTypes` means "not narrowed".
 */
export interface PolicyScopeResolution {
  /** Request-applicable actions; every request-applicable schema action when unconstrained. */
  actions: CedarActionInfo[];
  principalTypes: string[];
  resourceTypes: string[];
}

/**
 * An action can apply to a request only when both `appliesTo` targets are
 * non-empty. Cedar group actions with an empty (or missing) `appliesTo` still
 * group descendants, but contribute no request environments themselves, so
 * including them in intersections empties attributes/context.
 */
function isRequestApplicableAction(action: CedarActionInfo): boolean {
  return action.principalTypes.length > 0 && action.resourceTypes.length > 0;
}

interface ResolvedScopeCache {
  model: CedarSchemaModel;
  text: string;
  offset: number;
  scope: PolicyScopeResolution;
}

/**
 * Completion/hover resolve the same policy position several times per request
 * (attributes, extension inference, tag methods). One entry is enough to share
 * the parse and action intersection; the model identity and full text are part
 * of the key, so a stale model or edited text never reuses a resolution.
 * Callers must treat the returned resolution as read-only.
 */
let resolvedScopeCache: ResolvedScopeCache | undefined;

/**
 * Resolves the applicable actions and `is` narrowing for a policy position.
 *
 * Cedar validates a policy against every action it can apply to, so:
 * - `action == X` applies to exactly `X`;
 * - `action in X` applies to `X` (when it has a non-empty `appliesTo`) and its
 *   descendants;
 * - no action clause applies to every request-applicable action;
 * - multiple action clauses intersect;
 * - any unresolvable action reference makes the constraint unusable (no
 *   attribute completions rather than a fallback to all actions).
 * Non-request-applicable actions (group-only declarations and half-empty
 * `appliesTo` shapes) are filtered out before intersecting.
 */
export function resolvePolicyScope(
  model: CedarSchemaModel,
  text: string,
  offset: number,
  document?: CedarDocument,
): PolicyScopeResolution {
  if (
    resolvedScopeCache !== undefined &&
    resolvedScopeCache.model === model &&
    resolvedScopeCache.text === text &&
    resolvedScopeCache.offset === offset
  ) {
    return resolvedScopeCache.scope;
  }
  // One parse serves both extractors; callers that already have a document
  // (hover/receiver inference) can pass it to avoid reparsing the same text.
  const parsed = document ?? parsePolicySet(text);
  const details = getCedarActionScopeDetails(text, offset, parsed);
  const narrowing = getCedarEntityTypeNarrowing(text, offset, parsed);
  let actions: CedarActionInfo[];

  if (!details.hasConstraint) {
    actions = model.actions.filter(isRequestApplicableAction);
  } else {
    // `hasConstraint` is only set together with a pushed clause, so a
    // constrained scope always has at least one clause to intersect.
    let applicable: Set<string> | null = null;
    let unresolved = false;
    for (const clause of details.clauses) {
      if (clause.references.length === 0) {
        unresolved = true;
        break;
      }
      // Any unknown reference makes the clause (and therefore the policy)
      // unusable; do not silently drop it and widen the result.
      if (
        clause.references.some(
          (reference) => !findAction(model, reference.actionType, reference.id),
        )
      ) {
        unresolved = true;
        break;
      }
      const resolved = resolveActionScope(model, clause.references).filter(
        isRequestApplicableAction,
      );
      // `action == emptyGroup` (and `action in` a childless empty group) has
      // no request-applicable target: no attribute suggestions.
      if (resolved.length === 0) {
        unresolved = true;
        break;
      }
      const names = new Set(resolved.map((action) => action.fullName));
      if (applicable === null) {
        applicable = names;
      } else {
        const current: Set<string> = applicable;
        applicable = new Set<string>([...current].filter((name) => names.has(name)));
      }
    }
    // Unresolvable clauses (or a constrained scope with no request-applicable
    // target) yield no actions; consumers gate on `actions.length === 0`.
    if (unresolved || applicable === null) {
      actions = [];
    } else {
      actions = model.actions.filter(
        (action) => isRequestApplicableAction(action) && applicable.has(action.fullName),
      );
    }
  }

  const scope: PolicyScopeResolution = {
    actions,
    principalTypes: narrowing.principal,
    resourceTypes: narrowing.resource,
  };
  resolvedScopeCache = { model, text, offset, scope };
  return scope;
}

/**
 * Scope view for callers that already resolved a list of actions (e.g. direct
 * expression-type inference in tests). An empty list means "unconstrained";
 * a non-empty list means exactly those request-applicable actions (a list with
 * only non-applicable group actions yields no actions).
 */
export function policyScopeForActions(
  model: CedarSchemaModel,
  actions: CedarActionInfo[],
): PolicyScopeResolution {
  const constrained = actions.length > 0;
  const applicable = actions.filter(isRequestApplicableAction);
  return {
    actions: constrained ? applicable : model.actions.filter(isRequestApplicableAction),
    principalTypes: [],
    resourceTypes: [],
  };
}

function sameAttributeType(left: SchemaAttributeInfo, right: SchemaAttributeInfo): boolean {
  if (left.typeInfo && right.typeInfo) {
    return (
      cedarTypeIdentity(left.typeInfo, left.type) === cedarTypeIdentity(right.typeInfo, right.type)
    );
  }
  // Either side may lack `typeInfo` (hand-built, merged, or stale models).
  // Normalize the display spelling instead of comparing raw strings so
  // `Bool`/`Boolean`, `String`/`__cedar::String`, and `ipaddr`/`__cedar::ipaddr`
  // still compare equal.
  return cedarTypeIdentity(undefined, left.type) === cedarTypeIdentity(undefined, right.type);
}

/**
 * Intersects attribute declarations across every shape a policy can observe.
 * An attribute is suggested only when it exists on all shapes with the same
 * type; it is required only when required on all of them.
 */
export function intersectPolicyAttributes(
  attributeLists: SchemaAttributeInfo[][],
): SchemaAttributeInfo[] {
  if (attributeLists.length === 0) return [];
  const [first, ...rest] = attributeLists;
  const result: SchemaAttributeInfo[] = [];
  for (const candidate of first) {
    let required = candidate.required;
    let present = true;
    for (const list of rest) {
      const match = list.find((attribute) => attribute.name === candidate.name);
      if (!match || !sameAttributeType(candidate, match)) {
        present = false;
        break;
      }
      required = required && match.required;
    }
    if (present) result.push({ ...candidate, required });
  }
  return result.sort((left, right) => left.name.localeCompare(right.name));
}

function applicableEntityTypes(
  model: CedarSchemaModel,
  scope: PolicyScopeResolution,
  variable: 'principal' | 'resource',
): CedarEntityInfo[] {
  // No request-applicable actions (including unresolvable action clauses,
  // which resolve to none): there is no safe entity shape to offer (do not
  // fall back to every entity type in the schema).
  if (scope.actions.length === 0) return [];
  const narrowed = variable === 'principal' ? scope.principalTypes : scope.resourceTypes;
  if (narrowed.length > 0) {
    // Conflicting exact type tests cannot be satisfied together.
    const unique = new Set(narrowed);
    if (unique.size !== 1) return [];
    const [name] = [...unique];
    const entity = findEntityTypeExact(model, name);
    return entity ? [entity] : [];
  }
  const typeNames = new Set<string>();
  for (const action of scope.actions) {
    for (const name of variable === 'principal' ? action.principalTypes : action.resourceTypes) {
      typeNames.add(name);
    }
  }
  const entities: CedarEntityInfo[] = [];
  for (const name of typeNames) {
    const entity = findEntityTypeExact(model, name);
    // An unknown appliesTo type means the policy cannot be validated safely;
    // do not widen the intersection by dropping it.
    if (!entity) return [];
    entities.push(entity);
  }
  return entities;
}

/** Context attributes valid for every applicable action. */
export function contextAttributesForScope(scope: PolicyScopeResolution): SchemaAttributeInfo[] {
  if (scope.actions.length === 0) return [];
  return intersectPolicyAttributes(scope.actions.map((action) => action.contextAttributes));
}

/** Entity attributes valid for every applicable principal/resource type. */
export function entityAttributesForScope(
  model: CedarSchemaModel,
  scope: PolicyScopeResolution,
  variable: 'principal' | 'resource',
): SchemaAttributeInfo[] {
  const entities = applicableEntityTypes(model, scope, variable);
  return intersectPolicyAttributes(entities.map((entity) => entity.attributes));
}

export interface PolicyTagScopeInfo {
  /**
   * True when at least one applicable entity type can be a tag receiver.
   * `hasTag` is valid on any entity type, including untagged ones.
   */
  hasReceiver: boolean;
  /**
   * Tag value types for `getTag`: only populated when every applicable entity
   * type is tagged. Mixed tag types remain listed so callers can be
   * conservative (a single common tag type is required to offer `getTag`).
   */
  tagTypes: CedarTypeInfo[];
  /** Every declared tag value type on applicable entity types (for docs). */
  knownTagTypes: CedarTypeInfo[];
  /** Display names of the known tag value types. */
  tagNames: string[];
}

/**
 * Tag information for a scoped variable. `hasTag` needs only a receiver,
 * while `getTag` also needs a single safe tag value type.
 */
export function tagScopeInfo(
  model: CedarSchemaModel,
  scope: PolicyScopeResolution,
  variable: 'principal' | 'resource',
): PolicyTagScopeInfo {
  const entities = applicableEntityTypes(model, scope, variable);
  if (entities.length === 0) {
    return { hasReceiver: false, tagTypes: [], knownTagTypes: [], tagNames: [] };
  }
  const types: CedarTypeInfo[] = [];
  let allTagged = true;
  for (const entity of entities) {
    // Normalized models pair `tags` with a structured `tagsType`; a display
    // string alone must not fabricate a tag value type (which would make an
    // untyped `getTag` look safe).
    if (!entity.tagsType) {
      allTagged = false;
      continue;
    }
    types.push(entity.tagsType);
  }
  const knownTagTypes = dedupeCedarTypes(types);
  return {
    hasReceiver: true,
    tagTypes: allTagged ? knownTagTypes : [],
    knownTagTypes,
    tagNames: [...new Set(knownTagTypes.map((type) => displayType(type)))],
  };
}

/** Resolves attribute candidates for a policy completion/hover position. */
export function policyAttributeCandidates(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[] = [],
): SchemaAttributeInfo[] {
  const scope = resolvePolicyScope(schemaModel, text, offset);
  let topLevel: SchemaAttributeInfo[];
  if (base === 'context') {
    topLevel = contextAttributesForScope(scope);
  } else if (base === 'principal' || base === 'resource') {
    topLevel = entityAttributesForScope(schemaModel, scope, base);
  } else {
    topLevel = getAllAttributes(schemaModel);
  }
  if (path.length === 0) return topLevel;
  return findNestedAttributes(topLevel, path) ?? [];
}

/** Builds policy attribute completion items. */
export function policyAttributeItems(
  attributes: SchemaAttributeInfo[],
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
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

/**
 * Infers the extension type reached by an attribute path optionally followed by
 * extension methods, e.g. `createdAt` → datetime, or `createdAt.offset` →
 * datetime. Returns undefined for non-extension or unknown receivers.
 */
export function inferPolicyExtensionType(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[],
): string | undefined {
  if (!base || path.length === 0) return undefined;
  const candidates = policyAttributeCandidates(schemaModel, text, offset, base);
  for (let prefixLength = path.length; prefixLength >= 1; prefixLength -= 1) {
    const attribute = findAttributeAtPath(candidates, path.slice(0, prefixLength));
    if (!attribute) continue;
    let type: string | null | undefined = extensionTypeName(attribute.typeInfo);
    for (const methodName of path.slice(prefixLength)) {
      if (!type) return undefined;
      type = extensionMethodReturnType(type, methodName);
    }
    return type ?? undefined;
  }
  return undefined;
}
