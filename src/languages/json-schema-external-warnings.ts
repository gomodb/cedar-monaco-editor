import {
  canonicalActionUid,
  EMPTY_WARNING_RANGE,
  incompleteExternalWarningMessage,
} from '../core/incomplete-external-warnings.js';
import { type JsonNode, type JsonObjectNode, parseJsonDocument } from '../core/json/index.js';
import {
  encodeActionUid,
  rangeFromOffsets,
  type TargetRange,
  type TextMatch,
} from '../core/schema-diagnostics.js';
import type { CedarEditorDiagnostic } from '../types.js';

interface JsonExternalDeclarationIndex {
  entities: Map<string, TextMatch>;
  actions: Map<string, TextMatch>;
}

function isObjectNode(node: JsonNode | null | undefined): node is JsonObjectNode {
  return node?.kind === 'object';
}

/** True when a JSON declaration object carries `"external": true`. */
function isExternalDeclaration(value: JsonNode | null | undefined): boolean {
  if (!isObjectNode(value)) return false;
  return value.properties.some(
    (property) =>
      property.key.value === 'external' &&
      property.value?.kind === 'boolean' &&
      property.value.value === true,
  );
}

/** Indexes external entity/action declarations from one `entityTypes`/`actions` object. */
function collectExternalDeclarations(
  namespaceNode: JsonObjectNode,
  namespace: string,
  section: 'entityTypes' | 'actions',
  target: Map<string, TextMatch>,
  qualify: (namespace: string, name: string) => string,
): void {
  const sectionProperty = namespaceNode.properties.find(
    (property) => property.key.value === section,
  );
  if (!isObjectNode(sectionProperty?.value)) return;
  for (const declaration of sectionProperty.value.properties) {
    if (!isExternalDeclaration(declaration.value)) continue;
    target.set(qualify(namespace, declaration.key.value), {
      offset: declaration.keySpan.start,
      length: declaration.keySpan.end - declaration.keySpan.start,
    });
  }
}

/**
 * Indexes JSON-schema external entity/action declarations through the tolerant
 * JSON AST, keyed by namespace-qualified name. The root namespace (`""`) is
 * included, and action keys are canonicalized from the decoded id so escaped
 * action ids match cedar-wasm's wire escaping. Comments and incomplete syntax
 * never throw; malformed declarations simply yield fewer entries, and
 * unresolved externals are reported at 1:1 instead.
 */
function findJsonExternalDeclarationSpans(content: string): JsonExternalDeclarationIndex {
  const entities = new Map<string, TextMatch>();
  const actions = new Map<string, TextMatch>();
  const document = parseJsonDocument(content);
  if (!isObjectNode(document.root)) return { entities, actions };
  for (const namespaceProperty of document.root.properties) {
    if (!isObjectNode(namespaceProperty.value)) continue;
    const namespace = namespaceProperty.key.value;
    collectExternalDeclarations(
      namespaceProperty.value,
      namespace,
      'entityTypes',
      entities,
      (qualifier, name) => (qualifier ? `${qualifier}::${name}` : name),
    );
    collectExternalDeclarations(
      namespaceProperty.value,
      namespace,
      'actions',
      actions,
      encodeActionUid,
    );
  }
  return { entities, actions };
}

/**
 * Builds JSON-schema-editor incomplete-external warnings, anchored to the
 * matching `external: true` entity/action declaration key in the current JSON
 * schema. Root and namespaced declarations are matched by qualified name, and
 * action ids by decoded value (via the shared `encodeActionUid` canonical
 * form), so escaped/special ids still anchor. Unresolved externals without a
 * matching current declaration (declared only by linked schemas, or hidden by
 * malformed/incomplete text) are reported at 1:1 with the neutral note shared
 * with the Cedar-text schema editor.
 */
export function mapJsonSchemaIncompleteExternalWarnings(
  content: string,
  externalEntityTypes: string[],
  externalActions: string[],
): CedarEditorDiagnostic[] {
  const declarations = findJsonExternalDeclarationSpans(content);
  const warnings: CedarEditorDiagnostic[] = [];
  const push = (message: string, range: TargetRange | null) => {
    const resolved = range ?? EMPTY_WARNING_RANGE;
    warnings.push({
      message,
      severity: 'warning',
      startLineNumber: resolved.startLineNumber,
      startColumn: resolved.startColumn,
      endLineNumber: resolved.endLineNumber,
      endColumn: resolved.endColumn,
    });
  };
  for (const entity of externalEntityTypes) {
    const span = declarations.entities.get(entity);
    if (span) {
      push(
        incompleteExternalWarningMessage('entity type', entity, false),
        rangeFromOffsets(content, span.offset, span.length),
      );
    } else {
      push(incompleteExternalWarningMessage('entity type', entity, true), null);
    }
  }
  for (const action of externalActions) {
    const span = declarations.actions.get(canonicalActionUid(action));
    if (span) {
      push(
        incompleteExternalWarningMessage('action', action, false),
        rangeFromOffsets(content, span.offset, span.length),
      );
    } else {
      push(incompleteExternalWarningMessage('action', action, true), null);
    }
  }
  return warnings;
}
