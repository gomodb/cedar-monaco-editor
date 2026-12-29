import type { languages } from 'monaco-editor';

import { getCedarHoverTarget } from './cedar-context.js';
import {
  inferPolicyExtensionType,
  policyAttributeCandidates,
} from './policy-attribute-intelligence.js';
import {
  extensionMethodsForType,
  findPolicyExtensionFunction,
  policyFunctionMarkdown,
  policyMethodMarkdown,
} from './policy-language-data.js';
import { buildPolicyTagHover } from './policy-tag-intelligence.js';
import { inferPolicyHoverAtOffset } from './policy-type-inference.js';
import {
  actionMarkdown,
  attributeMarkdown,
  entityMarkdown,
  enumValueMarkdown,
} from './schema-markdown.js';
import {
  type CedarSchemaModel,
  findAction,
  findAttributeAtPath,
  findEntityTypeExact,
} from './schema-model.js';

function resolveHoverAttribute(
  schemaModel: CedarSchemaModel,
  text: string,
  offset: number,
  base: 'principal' | 'resource' | 'context' | null,
  path: string[],
) {
  return findAttributeAtPath(policyAttributeCandidates(schemaModel, text, offset, base), path);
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
  const inferredHover = (): languages.Hover | null => {
    const inferred = inferPolicyHoverAtOffset(schemaModel, text, offset);
    if (!inferred) return null;
    let value: string;
    if (inferred.kind === 'attribute') {
      value = attributeMarkdown(inferred.attribute);
    } else {
      value = inferred.documentation;
    }
    return { contents: [{ value }], range };
  };

  if (target.kind === 'action') {
    const action = findAction(schemaModel, target.actionType, target.id);
    return action ? { contents: [{ value: actionMarkdown(action) }], range } : null;
  }

  if (target.kind === 'entity-eid') {
    // Policy UID types are absolute/root; do not fall back to a short name for
    // an entity that only exists in another namespace.
    const entity = findEntityTypeExact(schemaModel, target.entityType);
    if (!entity) return null;
    if (entity.enumValues && !entity.enumValues.includes(target.id)) {
      // An EID outside the declared enum can never match; show no docs rather
      // than claiming it is a valid enum value.
      return null;
    }
    return {
      contents: [
        {
          value: entity.enumValues ? enumValueMarkdown(entity, target.id) : entityMarkdown(entity),
        },
      ],
      range,
    };
  }

  if (target.kind === 'attribute') {
    if (target.base === null) {
      // Base-null targets come from extension-function chains (e.g.
      // `ip(...).isIpv4()`); do not resolve them against unrelated global
      // schema attributes.
      if (target.receiverType) {
        const method = extensionMethodsForType(target.receiverType).find(
          (candidate) => candidate.name === target.name,
        );
        if (method) return { contents: [{ value: policyMethodMarkdown(method) }], range };
      }
      return inferredHover();
    }
    const attribute = resolveHoverAttribute(schemaModel, text, offset, target.base, target.path);
    if (attribute) return { contents: [{ value: attributeMarkdown(attribute) }], range };
    // Base-variable chains infer receivers through schema attributes; base-null
    // extension-function chains are handled above.
    const receiverType = inferPolicyExtensionType(
      schemaModel,
      text,
      offset,
      target.base,
      target.path.slice(0, -1),
    );
    if (receiverType) {
      const method = extensionMethodsForType(receiverType).find(
        (candidate) => candidate.name === target.name,
      );
      if (method) return { contents: [{ value: policyMethodMarkdown(method) }], range };
    }
    if (target.base === 'principal' || target.base === 'resource') {
      const tagHover = buildPolicyTagHover(
        schemaModel,
        text,
        offset,
        target.base,
        target.path,
        range,
      );
      if (tagHover) return tagHover;
      // Direct `hasTag`/`getTag` hovers are decided by the guard-aware tag
      // handler; do not fall back to generic method inference for them.
      if (
        target.path.length === 1 &&
        (target.path[0] === 'hasTag' || target.path[0] === 'getTag')
      ) {
        return null;
      }
    }
    return inferredHover();
  }

  const extensionFunction = /^\s*\(/.test(lineText.slice(target.end))
    ? findPolicyExtensionFunction(target.name)
    : undefined;
  if (extensionFunction) {
    return { contents: [{ value: policyFunctionMarkdown(extensionFunction) }], range };
  }

  // Policy entity type references are absolute; an unqualified short name does
  // not resolve to an entity type declared in another namespace.
  const entity = findEntityTypeExact(schemaModel, target.name);
  if (entity) {
    return { contents: [{ value: entityMarkdown(entity) }], range };
  }
  // Bare identifiers never name action UIDs; action references are always
  // `Action::"id"` and resolve through the `action` hover target.
  return null;
}
