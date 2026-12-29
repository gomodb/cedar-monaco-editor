import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  nodePathAtOffset,
  parseSchema,
} from '../core/cedar/index.js';
import {
  deepestNodeOfKind,
  inTokenSpan,
  isAnnotationNameToken,
  isAttributeNameToken,
  namespaceFromPath,
  namespaceHeaderTokens,
  pathHas,
  tokenForHover,
} from './cedar-schema-cst.js';

/**
 * How static keyword/type hover must interact with symbol hover:
 * - `symbol`: declaration/reference/attribute name; static hover must not
 *   preempt it.
 * - `type-reference`: a type/entity reference; symbol docs win, built-in type
 *   docs are the fallback when no symbol resolves.
 * - `keyword`: a real keyword/punctuation position; static docs win.
 * - `none`: comments, non-symbol strings, and annotation names. Annotation names
 *   have no symbol or static docs (Cedar annotations are free-form), so the
 *   provider answers them synchronously instead of awaiting the schema model.
 */
export type SchemaHoverTargetClass = 'symbol' | 'type-reference' | 'keyword' | 'none';

/**
 * The concrete CST target under the cursor. Classification and symbol-hover
 * construction share this resolution so their ordered walk cannot drift.
 * Markdown formatting and model resolution stay in the symbol-hover module.
 */
export type SchemaHoverSymbol =
  | { kind: 'attribute' }
  | { kind: 'entityName'; node: CedarNode }
  | { kind: 'commonTypeName'; node: CedarNode }
  | { kind: 'actionId'; node: CedarNode }
  | { kind: 'actionRef'; node: CedarNode; stringToken: boolean }
  | { kind: 'enumValue' }
  | { kind: 'namespaceName'; node: CedarNode }
  | { kind: 'reference'; node: CedarNode };

export interface SchemaHoverTargetResolution {
  targetClass: SchemaHoverTargetClass;
  token?: CedarToken;
  path: CedarNode[];
  namespace: string;
  /**
   * The concrete target for symbol/type-reference positions when it maps to a
   * declaration or reference node. Absent for `keyword`/`none`, and for
   * symbol-class positions with no resolvable target.
   */
  symbol?: SchemaHoverSymbol;
}

function resolvedTarget(
  targetClass: SchemaHoverTargetClass,
  token: CedarToken | undefined,
  path: CedarNode[],
  namespace: string,
  symbol?: SchemaHoverSymbol,
): SchemaHoverTargetResolution {
  return { targetClass, token, path, namespace, symbol };
}

/**
 * Resolves the hover target at `offset` with one ordered CST walk. Returns the
 * target class used by the static-vs-symbol hover policy plus the token, path,
 * namespace, and concrete symbol node needed to build symbol hover.
 */
export function resolveSchemaHoverTarget(
  document: CedarDocument,
  offset: number,
  word?: string,
): SchemaHoverTargetResolution {
  const token = tokenForHover(document, offset, word);
  const path = nodePathAtOffset(document.root, offset);
  const namespace = namespaceFromPath(path);

  if (token?.kind === 'comment') return resolvedTarget('none', token, path, namespace);
  if (!token) return resolvedTarget('keyword', token, path, namespace);

  if (token.kind === 'string') {
    if (pathHas(path, 'annotation')) return resolvedTarget('none', token, path, namespace);
    const attribute = deepestNodeOfKind(path, ['attribute']);
    if (attribute && isAttributeNameToken(document, attribute, token)) {
      return resolvedTarget('symbol', token, path, namespace, { kind: 'attribute' });
    }
    const actionRef = deepestNodeOfKind(path, ['actionRef']);
    if (actionRef) {
      return resolvedTarget('symbol', token, path, namespace, {
        kind: 'actionRef',
        node: actionRef,
        stringToken: true,
      });
    }
    const actionId = deepestNodeOfKind(path, ['actionId']);
    if (actionId) {
      return resolvedTarget('symbol', token, path, namespace, { kind: 'actionId', node: actionId });
    }
    if (deepestNodeOfKind(path, ['enumList'])) {
      return resolvedTarget('symbol', token, path, namespace, { kind: 'enumValue' });
    }
    return resolvedTarget('none', token, path, namespace);
  }

  const annotation = deepestNodeOfKind(path, ['annotation']);
  if (annotation) {
    return isAnnotationNameToken(document, annotation, token)
      ? resolvedTarget('none', token, path, namespace)
      : resolvedTarget('keyword', token, path, namespace);
  }

  const attribute = deepestNodeOfKind(path, ['attribute']);
  if (attribute && isAttributeNameToken(document, attribute, token)) {
    return resolvedTarget('symbol', token, path, namespace, { kind: 'attribute' });
  }

  const declarationName = deepestNodeOfKind(path, ['entityName', 'identifier']);
  if (declarationName) {
    if (declarationName.kind === 'entityName' && inTokenSpan(token, declarationName)) {
      return resolvedTarget('symbol', token, path, namespace, {
        kind: 'entityName',
        node: declarationName,
      });
    }
    const commonDecl = deepestNodeOfKind(path, ['commonTypeDecl']);
    const nameNode = commonDecl?.children.find((child) => child.kind === 'identifier');
    if (commonDecl && nameNode && inTokenSpan(token, nameNode)) {
      return resolvedTarget('symbol', token, path, namespace, {
        kind: 'commonTypeName',
        node: nameNode,
      });
    }
    return resolvedTarget('symbol', token, path, namespace);
  }

  const actionId = deepestNodeOfKind(path, ['actionId']);
  if (actionId) {
    return resolvedTarget('symbol', token, path, namespace, { kind: 'actionId', node: actionId });
  }

  const actionRef = deepestNodeOfKind(path, ['actionRef']);
  if (actionRef) {
    return resolvedTarget('symbol', token, path, namespace, {
      kind: 'actionRef',
      node: actionRef,
      stringToken: false,
    });
  }

  const namespaceNode = deepestNodeOfKind(path, ['namespace']);
  if (namespaceNode) {
    const header = namespaceHeaderTokens(document, namespaceNode);
    if (header.keyword && header.keyword.span.start === token.span.start) {
      return resolvedTarget('keyword', token, path, namespace);
    }
    if (header.nameTokens.some((nameToken) => nameToken.span.start === token.span.start)) {
      return resolvedTarget('symbol', token, path, namespace, {
        kind: 'namespaceName',
        node: namespaceNode,
      });
    }
  }

  const reference = deepestNodeOfKind(path, ['entityRef', 'typeRef']);
  if (reference) {
    return resolvedTarget('type-reference', token, path, namespace, {
      kind: 'reference',
      node: reference,
    });
  }

  return resolvedTarget('keyword', token, path, namespace);
}

/**
 * Classifies the token at `offset` from the Cedar CST so the hover provider can
 * decide whether static keyword/type docs may answer the request. Callers that
 * already parsed `text` may pass `parsedDocument` to avoid a second parse.
 */
export function classifySchemaHoverTarget(
  text: string,
  offset: number,
  word?: string,
  parsedDocument?: CedarDocument,
): SchemaHoverTargetClass {
  const document = parsedDocument ?? parseSchema(text);
  return resolveSchemaHoverTarget(document, offset, word).targetClass;
}
