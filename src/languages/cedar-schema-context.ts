import {
  type CedarToken,
  findAllNodes,
  nodePathAtOffset,
  parseSchema,
  tokenAtOffset,
} from '../core/cedar/index.js';
import { annotationArgumentState } from './cedar-schema-actions.js';

export type SchemaCompletionKind =
  | 'general'
  | 'type'
  | 'annotation'
  | 'annotation-argument'
  | 'annotation-argument-start'
  | 'applies-to-key'
  | 'in'
  | 'action-string'
  | 'none';

export interface DeclaredNames {
  entities: string[];
  commonTypes: string[];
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

export function collectDeclaredNames(text: string): DeclaredNames {
  const document = parseSchema(text);
  const entities = new Set<string>();
  const commonTypes = new Set<string>();
  for (const node of findAllNodes(document.root, ['entityName', 'commonTypeDecl'])) {
    if (node.kind === 'entityName') {
      const name = node.attrs?.name;
      if (typeof name === 'string') entities.add(name);
      continue;
    }
    const name = node.attrs?.name;
    if (typeof name === 'string') commonTypes.add(name);
  }
  return {
    entities: [...entities].sort(),
    commonTypes: [...commonTypes].sort(),
  };
}

export function collectDeclaredAnnotations(text: string): string[] {
  const annotations = new Set<string>(['doc']);
  for (const node of findAllNodes(parseSchema(text).root, 'annotation')) {
    const name = node.attrs?.name;
    if (typeof name === 'string') annotations.add(name);
  }
  return [...annotations].sort();
}

export function getSchemaCompletionContext(text: string, offset: number): SchemaCompletionKind {
  const document = parseSchema(text);
  const token = tokenAtOffset(document.tokens, offset);
  if (token?.kind === 'comment') return 'none';
  const path = nodePathAtOffset(document.root, offset);

  if (token?.kind === 'string') {
    return path.some((node) => node.kind === 'actionRef') ? 'action-string' : 'none';
  }

  const annotationState = annotationArgumentState(document, path, offset);
  if (annotationState === 'start') return 'annotation-argument-start';
  if (annotationState === 'inside') return 'annotation-argument';

  const previous = lastSchemaTokenBefore(document.tokens, offset);
  const previousPrevious = previous
    ? lastSchemaTokenBefore(document.tokens, previous.span.start)
    : undefined;
  if (
    path.some((node) => node.kind === 'annotation') &&
    (previous?.text === '@' || (previous?.kind === 'word' && previousPrevious?.text === '@'))
  ) {
    return 'annotation';
  }

  if (
    path.some((node) =>
      ['attribute', 'tagsType', 'principalTypes', 'resourceTypes', 'contextType'].includes(
        node.kind,
      ),
    ) &&
    (previous?.text === ':' || previous?.text === 'tags')
  ) {
    return 'type';
  }

  if (path.some((node) => node.kind === 'appliesTo')) {
    if (previous?.text === '{' || previous?.text === ',') return 'applies-to-key';
  }

  if (path.some((node) => node.kind === 'memberOf')) return 'in';

  return 'general';
}
