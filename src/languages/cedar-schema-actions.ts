import { findAllNodes, parseSchema } from '../core/cedar/index.js';

export interface SchemaActionDeclaration {
  id: string;
  namespace: string;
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
