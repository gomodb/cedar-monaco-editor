import type { languages } from 'monaco-editor';

import {
  type CedarDocument,
  type CedarNode,
  type CedarToken,
  findAllNodes,
  parseSchema,
} from '../core/cedar/index.js';
import type { CedarSchemaModel } from './schema-model.js';

export interface SchemaActionDeclaration {
  id: string;
  namespace: string;
}

export function lastSchemaTokenBefore(
  tokens: CedarToken[],
  offset: number,
): CedarToken | undefined {
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token.kind === 'comment' || token.span.start >= offset) continue;
    return token;
  }
  return undefined;
}

/**
 * Collects action declarations with their enclosing namespace from the schema
 * CST for namespace-aware action UID/ref completion.
 */
export function collectActionDeclarations(text: string): SchemaActionDeclaration[] {
  const document = parseSchema(text);
  const declarations: SchemaActionDeclaration[] = [];
  for (const actionDecl of findAllNodes(document.root, 'actionDecl')) {
    const namespace =
      typeof actionDecl.attrs?.namespace === 'string' ? actionDecl.attrs.namespace : '';
    for (const child of actionDecl.children) {
      if (child.kind !== 'actionId') continue;
      const id = child.attrs?.value;
      if (typeof id === 'string') declarations.push({ id, namespace });
    }
  }
  return declarations;
}

export function actionReferenceLabels(
  declarations: SchemaActionDeclaration[],
  model: CedarSchemaModel | null,
  namespace: string,
): string[] {
  const references = new Set<string>();
  for (const declaration of declarations) {
    if (declaration.namespace !== '' && declaration.namespace !== namespace) continue;
    references.add(
      declaration.namespace
        ? `${declaration.namespace}::Action::"${declaration.id}"`
        : `Action::"${declaration.id}"`,
    );
  }
  for (const action of model?.actions ?? []) {
    const visible =
      action.actionType === 'Action' ||
      (namespace !== '' && action.actionType === `${namespace}::Action`);
    if (visible) references.add(`${action.actionType}::"${action.id}"`);
  }
  return [...references].sort();
}

export function actionReferenceItems(
  references: string[],
  range: languages.CompletionItem['range'],
  kinds: typeof languages.CompletionItemKind,
): languages.CompletionItem[] {
  return references.map((reference, index) => ({
    label: reference,
    kind: kinds.Function,
    insertText: reference,
    filterText: reference.slice(reference.lastIndexOf('::"') + 3, -1),
    detail: 'action UID',
    range,
    sortText: `2_${index.toString().padStart(3, '0')}`,
  }));
}

/** Returns the innermost namespace name containing the CST path, or ''. */
export function schemaNamespaceFromPath(path: CedarNode[]): string {
  for (let index = path.length - 1; index >= 0; index -= 1) {
    const node = path[index];
    if (node.kind === 'namespace') {
      const name = node.attrs?.name;
      return typeof name === 'string' ? name : '';
    }
  }
  return '';
}

export function matchesCurrentName(
  fullName: string,
  currentNames: Set<string>,
  namespace: string,
): boolean {
  const separator = fullName.lastIndexOf('::');
  if (separator === -1) return namespace === '' && currentNames.has(fullName);
  const nameNamespace = fullName.slice(0, separator);
  const shortName = fullName.slice(separator + 2);
  return nameNamespace === namespace && currentNames.has(shortName);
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
  const open = annotationTokens[openIndex];
  return document.text.slice(open.span.end, offset).trim() === '' ? 'start' : 'inside';
}
