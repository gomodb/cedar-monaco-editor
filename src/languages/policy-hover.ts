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
  findEntityType,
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
    const entity = schemaModel.entityTypes.find(
      (candidate) => candidate.name === target.entityType,
    );
    if (!entity) return null;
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
    }
    return inferredHover();
  }

  const extensionFunction = /^\s*\(/.test(lineText.slice(target.end))
    ? findPolicyExtensionFunction(target.name)
    : undefined;
  if (extensionFunction) {
    return { contents: [{ value: policyFunctionMarkdown(extensionFunction) }], range };
  }

  const entity = findEntityType(schemaModel, target.name);
  if (entity) {
    return { contents: [{ value: entityMarkdown(entity) }], range };
  }
  const action = findAction(schemaModel, 'Action', target.name);
  return action ? { contents: [{ value: actionMarkdown(action) }], range } : null;
}
