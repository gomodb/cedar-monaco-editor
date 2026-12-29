import type { CedarNode } from '../core/cedar/index.js';
import { resolveActionDeclaration } from './cedar-schema-actions.js';
import { resolveSchemaCommonType, resolveSchemaEntity } from './cedar-schema-context.js';
import { deepestNodeOfKind, namespaceFromPath, pathHas } from './cedar-schema-cst.js';
import {
  type CedarSchemaModel,
  findAttributeAtPath,
  recordAttributesThroughSets,
  type SchemaAttributeInfo,
} from './schema-types.js';

/**
 * Resolves the attribute declaration named by the CST path (including nested
 * record/set/common chains) within its owning entity, common type, or action
 * context — never by merging same-named attributes across declarations.
 */
export function resolveAttributeInPath(
  model: CedarSchemaModel,
  path: CedarNode[],
): SchemaAttributeInfo | undefined {
  // Quoted attribute names may be empty (`""`, valid in Cedar), so empty names
  // are real chain segments: dropping them would shift the positional path and
  // resolve a sibling attribute instead of the hovered one. Only nodes without
  // a string name are rejected.
  const chain: string[] = [];
  for (const node of path) {
    if (node.kind !== 'attribute') continue;
    const name = node.attrs?.name;
    if (typeof name !== 'string') continue;
    chain.push(name);
  }
  if (chain.length === 0) return undefined;
  const namespace = namespaceFromPath(path);

  const entityDecl = deepestNodeOfKind(path, ['entityDecl']);
  if (entityDecl) {
    // `entity A, B { ... }` shares one shape across both names. Iterate the
    // declared names in order and return the first attribute found, so a name
    // missing from the model (e.g. an external entity) falls through to the
    // next declared name while a resolvable first name still wins.
    const tagsPath = pathHas(path, 'tagsType');
    for (const child of entityDecl.children) {
      if (child.kind !== 'entityName') continue;
      const name = child.attrs?.qualifiedName ?? child.attrs?.name;
      if (typeof name !== 'string') continue;
      const entity = resolveSchemaEntity(model, name, namespace);
      if (!entity) continue;
      const attributes = tagsPath
        ? recordAttributesThroughSets(entity.tagsType)
        : entity.attributes;
      if (!attributes) continue;
      const attribute = findAttributeAtPath(attributes, chain, true);
      if (attribute) return attribute;
    }
    return undefined;
  }

  const commonDecl = deepestNodeOfKind(path, ['commonTypeDecl']);
  if (commonDecl) {
    const nameNode = commonDecl.children.find((child) => child.kind === 'identifier');
    const name = nameNode?.attrs?.qualifiedName ?? nameNode?.attrs?.name;
    if (typeof name !== 'string') return undefined;
    const commonType = resolveSchemaCommonType(model, name, namespace);
    const attributes = recordAttributesThroughSets(commonType?.typeInfo);
    if (!attributes) return undefined;
    return findAttributeAtPath(attributes, chain, true);
  }

  const actionDecl = deepestNodeOfKind(path, ['actionDecl']);
  if (actionDecl && pathHas(path, 'contextType')) {
    const actionId = actionDecl.children.find((child) => child.kind === 'actionId');
    const actionType = actionId?.attrs?.actionType;
    const id = actionId?.attrs?.value;
    if (typeof actionType !== 'string' || typeof id !== 'string') return undefined;
    const action = resolveActionDeclaration(model, actionType, id);
    if (!action) return undefined;
    return findAttributeAtPath(action.contextAttributes, chain, true);
  }

  return undefined;
}
