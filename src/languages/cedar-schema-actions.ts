import {
  type CedarDocument,
  type CedarNode,
  findAllNodes,
  parseSchema,
} from '../core/cedar/index.js';
import { encodeActionUid } from '../core/schema-diagnostics.js';
import { bareActionName } from './cedar-identifiers.js';
import { deepestNodeOfKind } from './cedar-schema-cst.js';
import { splitQualifiedName } from './qualified-name.js';
import type { CedarActionInfo, CedarSchemaModel } from './schema-model.js';
import { qualifyName, quoteCedarString } from './schema-types.js';

export {
  bareActionName,
  isCedarIdentifier,
  RESERVED_IDENTIFIERS,
  SIMPLE_IDENTIFIER,
} from './cedar-identifiers.js';
export { namespaceFromPath as schemaNamespaceFromPath } from './cedar-schema-cst.js';
export { splitQualifiedName };
export { quoteCedarString };

export interface SchemaActionDeclaration {
  id: string;
  namespace: string;
  actionType: string;
  fullName: string;
}

/** A merged action declaration from the edited document and linked model. */
export type SchemaActionEntry = SchemaActionDeclaration;

export interface SchemaActionRefSuggestion {
  label: string;
  insertText: string;
  filterText: string;
  detail: string;
  /** 0 = bare current/root name, 1 = qualified current/root, 2 = other namespace. */
  group: number;
}

/** Stable identity for an action declaration (action type + id, unescaped). */
export function schemaActionKey(actionType: string, id: string): string {
  return `${actionType}\u0000${id}`;
}

/** True when an action entry is the declaration currently being completed. */
export function isSelfActionEntry(
  entry: Pick<SchemaActionEntry, 'actionType' | 'id'>,
  selfKeys: ReadonlySet<string>,
): boolean {
  return selfKeys.has(schemaActionKey(entry.actionType, entry.id));
}

/** Escapes a value for insertion inside an existing quoted Cedar string. */
export function escapeCedarStringContent(value: string): string {
  return quoteCedarString(value).slice(1, -1);
}

/**
 * Qualified action UID spelling, e.g. `App::Action::"read"` or `Action::"read"`.
 * Delegates to the canonical core `encodeActionUid` helper so completion labels,
 * model entries, target matching, and diagnostics spell UIDs identically.
 */
export function qualifiedActionName(actionType: string, id: string): string {
  return encodeActionUid(splitQualifiedName(actionType).namespace, id);
}

/**
 * Builds an action declaration with `namespace` derived from `actionType` so
 * the two fields cannot disagree.
 */
function actionDeclaration(id: string, actionType: string): SchemaActionDeclaration {
  return {
    id,
    namespace: splitQualifiedName(actionType).namespace,
    actionType,
    fullName: qualifiedActionName(actionType, id),
  };
}

/**
 * Collects action declarations with their enclosing namespace from the schema
 * CST for namespace-aware action UID/ref completion.
 */
export function collectActionDeclarations(
  text: string,
  parsedDocument?: CedarDocument,
): SchemaActionDeclaration[] {
  const document = parsedDocument ?? parseSchema(text);
  const declarations: SchemaActionDeclaration[] = [];
  for (const actionDecl of findAllNodes(document.root, 'actionDecl')) {
    const declaredNamespace =
      typeof actionDecl.attrs?.namespace === 'string' ? actionDecl.attrs.namespace : '';
    const actionType =
      typeof actionDecl.attrs?.actionType === 'string'
        ? actionDecl.attrs.actionType
        : qualifyName(declaredNamespace, 'Action');
    for (const child of actionDecl.children) {
      if (child.kind !== 'actionId') continue;
      const id = child.attrs?.value;
      if (typeof id === 'string' && id.length > 0)
        declarations.push(actionDeclaration(id, actionType));
    }
  }
  return declarations;
}

/** Merges current-document action declarations with the linked schema model. */
export function collectActionEntries(
  text: string,
  model: CedarSchemaModel | null,
  parsedDocument?: CedarDocument,
): SchemaActionEntry[] {
  const entries = new Map<string, SchemaActionEntry>();
  for (const declaration of collectActionDeclarations(text, parsedDocument)) {
    const key = schemaActionKey(declaration.actionType, declaration.id);
    if (!entries.has(key)) entries.set(key, declaration);
  }
  for (const action of model?.actions ?? []) {
    const key = schemaActionKey(action.actionType, action.id);
    if (entries.has(key)) continue;
    entries.set(key, actionDeclaration(action.id, action.actionType));
  }
  return [...entries.values()];
}

/** Self action keys (the declaration whose `in` clause is being completed). */
export function enclosingActionSelfKeys(path: CedarNode[]): Set<string> {
  const keys = new Set<string>();
  const node = deepestNodeOfKind(path, ['actionDecl']);
  if (!node) return keys;
  const namespace = typeof node.attrs?.namespace === 'string' ? node.attrs.namespace : '';
  const declaredType =
    typeof node.attrs?.actionType === 'string'
      ? node.attrs.actionType
      : qualifyName(namespace, 'Action');
  for (const child of node.children) {
    if (child.kind !== 'actionId') continue;
    const id = child.attrs?.value;
    const actionType =
      typeof child.attrs?.actionType === 'string' ? child.attrs.actionType : declaredType;
    if (typeof id === 'string') keys.add(schemaActionKey(actionType, id));
  }
  return keys;
}

/**
 * Resolves the action types an action reference targets. Unqualified `Action`
 * references (and bare names, which carry `writtenType: 'Action'`) resolve to
 * the current namespace first and then the root `Action` type; qualified
 * references are absolute.
 */
export function actionRefTargetTypes(writtenType: string | undefined, namespace: string): string[] {
  const type = writtenType || 'Action';
  if (type.includes('::')) return [type];
  const currentType = qualifyName(namespace, 'Action');
  return currentType === 'Action' ? ['Action'] : [currentType, 'Action'];
}

/** Resolves an action reference against the linked schema model. */
export function resolveActionReference(
  model: CedarSchemaModel,
  writtenType: string | undefined,
  id: string,
  namespace: string,
): CedarActionInfo | undefined {
  for (const actionType of actionRefTargetTypes(writtenType, namespace)) {
    const action = model.actions.find(
      (candidate) => candidate.actionType === actionType && candidate.id === id,
    );
    if (action) return action;
  }
  return undefined;
}

/** Exact lookup for an action declaration (`actionId` nodes). */
export function resolveActionDeclaration(
  model: CedarSchemaModel,
  actionType: string,
  id: string,
): CedarActionInfo | undefined {
  return model.actions.find((action) => action.actionType === actionType && action.id === id);
}

interface UnqualifiedActionTargets {
  /**
   * Ids declared by a non-root current namespace's `Action` type (empty at
   * root, where root ids are not shadowed by a separate current type).
   */
  currentIds: Set<string>;
  /** Current-namespace action per id, falling back to the root `Action` type. */
  targets: Map<string, SchemaActionEntry>;
}

/**
 * Resolves bare/unqualified action references: the current namespace's action
 * type wins per id, with the root `Action` type as fallback.
 */
function unqualifiedActionTargets(
  entries: SchemaActionEntry[],
  currentType: string,
): UnqualifiedActionTargets {
  const currentIds = new Set<string>();
  const targets = new Map<string, SchemaActionEntry>();
  if (currentType !== 'Action') {
    for (const entry of entries) {
      if (entry.actionType !== currentType) continue;
      currentIds.add(entry.id);
      targets.set(entry.id, entry);
    }
  }
  for (const entry of entries) {
    if (entry.actionType === 'Action' && !targets.has(entry.id)) {
      targets.set(entry.id, entry);
    }
  }
  return { currentIds, targets };
}

/** Unqualified targets with the declaration being completed removed. */
function offeredUnqualifiedTargets(
  entries: SchemaActionEntry[],
  currentType: string,
  selfKeys: ReadonlySet<string>,
): UnqualifiedActionTargets {
  const targets = unqualifiedActionTargets(entries, currentType);
  const offered = new Map<string, SchemaActionEntry>();
  for (const [id, entry] of targets.targets) {
    if (!isSelfActionEntry(entry, selfKeys)) offered.set(id, entry);
  }
  return { currentIds: targets.currentIds, targets: offered };
}

/** Entries of `writtenType` (or every type when omitted) excluding self. */
function actionEntriesOfType(
  entries: SchemaActionEntry[],
  writtenType: string | undefined,
  selfKeys: ReadonlySet<string>,
): SchemaActionEntry[] {
  return entries.filter(
    (entry) =>
      (writtenType === undefined || entry.actionType === writtenType) &&
      !isSelfActionEntry(entry, selfKeys),
  );
}

/**
 * Action ids that can complete inside an action UID string or bare string
 * reference, filtered by the action type already written in the reference.
 *
 * - Explicit qualified type (`Other::Action::"`) → only actions in `Other`.
 * - Unqualified `Action::"` (or a bare `"id"` reference) → current namespace
 *   actions with root fallback (current-first).
 * - The action being declared is excluded to avoid self-parent suggestions.
 */
export function actionStringIds(
  entries: SchemaActionEntry[],
  writtenType: string | undefined,
  namespace: string,
  selfKeys: ReadonlySet<string>,
): string[] {
  const currentType = qualifyName(namespace, 'Action');
  const ids = new Set<string>();
  if (writtenType && writtenType.includes('::')) {
    for (const entry of actionEntriesOfType(entries, writtenType, selfKeys)) ids.add(entry.id);
  } else {
    for (const entry of offeredUnqualifiedTargets(
      entries,
      currentType,
      selfKeys,
    ).targets.values()) {
      ids.add(entry.id);
    }
  }
  return [...ids].sort();
}

/**
 * Action references for an action `in` list/value: qualified UIDs for every
 * namespace plus bare `Name` forms for current-namespace and root actions.
 */
export function actionInSuggestions(
  entries: SchemaActionEntry[],
  namespace: string,
  selfKeys: ReadonlySet<string>,
): SchemaActionRefSuggestion[] {
  const currentType = qualifyName(namespace, 'Action');
  const suggestions = new Map<string, SchemaActionRefSuggestion>();

  const add = (suggestion: SchemaActionRefSuggestion): void => {
    if (!suggestions.has(suggestion.label)) suggestions.set(suggestion.label, suggestion);
  };

  // Bare current/root names: `id` (or `"id"` when quoting is required),
  // resolved current-namespace-first with root fallback.
  const { currentIds: currentActionIds, targets: bareTargets } = offeredUnqualifiedTargets(
    entries,
    currentType,
    selfKeys,
  );
  for (const entry of bareTargets.values()) {
    const label = bareActionName(entry.id);
    add({
      label,
      insertText: label,
      filterText: label,
      detail: 'action reference (bare)',
      group: 0,
    });
  }

  // Qualified UIDs. Current-namespace and root references rank above other
  // namespaces; the action being declared is excluded. Unqualified root
  // `Action::"id"` entries follow current-namespace-first resolution: when the
  // current namespace declares the same id, the root spelling resolves to the
  // current action (possibly the action being declared) and is not offered.
  for (const entry of actionEntriesOfType(entries, undefined, selfKeys)) {
    if (entry.actionType === 'Action' && currentActionIds.has(entry.id)) continue;
    const label = qualifiedActionName(entry.actionType, entry.id);
    const currentOrRoot = entry.actionType === currentType || entry.actionType === 'Action';
    add({
      label,
      insertText: label,
      filterText: label,
      detail: 'action reference',
      group: currentOrRoot ? 1 : 2,
    });
  }

  return [...suggestions.values()].sort(
    (left, right) => left.group - right.group || left.label.localeCompare(right.label),
  );
}

export function annotationArgumentState(
  document: CedarDocument,
  path: CedarNode[],
  offset: number,
): 'start' | 'inside' | null {
  const annotationNode = [...path].reverse().find((node) => node.kind === 'annotation');
  if (!annotationNode) return null;
  const annotationTokens = document.tokens.filter(
    (candidate) =>
      candidate.kind !== 'comment' &&
      candidate.span.start >= annotationNode.span.start &&
      candidate.span.start < offset,
  );
  let openIndex = -1;
  for (let index = annotationTokens.length - 1; index >= 0; index -= 1) {
    if (annotationTokens[index].text === '(') {
      openIndex = index;
      break;
    }
  }
  if (openIndex === -1) return null;
  const closed = annotationTokens.slice(openIndex + 1).some((candidate) => candidate.text === ')');
  if (closed) return null;
  // Only comments/whitespace between `(` and the cursor: the argument has not
  // started yet. Any non-comment token after `(` means the cursor is inside.
  return annotationTokens.length === openIndex + 1 ? 'start' : 'inside';
}
