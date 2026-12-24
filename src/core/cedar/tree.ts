import type { CedarNode, TextSpan } from './types.js';

export type CedarNodeKindFilter = string | readonly string[] | ReadonlySet<string>;

function matchesKind(node: CedarNode, kinds: CedarNodeKindFilter | undefined): boolean {
  if (kinds === undefined) return true;
  if (typeof kinds === 'string') return node.kind === kinds;
  if (Array.isArray(kinds)) return (kinds as readonly string[]).includes(node.kind);
  return (kinds as ReadonlySet<string>).has(node.kind);
}

/**
 * Pre-order traversal over `root` (root included). Returning `false` from
 * `visit` skips that node's children. Iterative, so deep trees cannot overflow
 * the call stack.
 */
export function walkNodes(
  root: CedarNode,
  visit: (node: CedarNode, depth: number) => void | false,
): void {
  const stack: Array<{ node: CedarNode; depth: number }> = [{ node: root, depth: 0 }];
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) break;
    if (visit(entry.node, entry.depth) === false) continue;
    for (let index = entry.node.children.length - 1; index >= 0; index -= 1) {
      const child = entry.node.children[index];
      if (child) stack.push({ node: child, depth: entry.depth + 1 });
    }
  }
}

/** All nodes (root included) whose kind matches `kinds`, in pre-order. */
export function findAllNodes(root: CedarNode, kinds?: CedarNodeKindFilter): CedarNode[] {
  const matches: CedarNode[] = [];
  walkNodes(root, (node) => {
    if (matchesKind(node, kinds)) matches.push(node);
  });
  return matches;
}

/** First node (root included) whose kind matches `kinds`, in pre-order. */
export function findFirstNode(root: CedarNode, kinds?: CedarNodeKindFilter): CedarNode | undefined {
  let found: CedarNode | undefined;
  walkNodes(root, (node) => {
    if (found !== undefined) return false;
    if (matchesKind(node, kinds)) found = node;
    return undefined;
  });
  return found;
}

/**
 * True when `offset` is inside or on the boundary of `span`. The end is
 * inclusive so a cursor directly after a trimmed node is still considered to
 * be in it.
 */
export function spanContainsOffset(span: TextSpan, offset: number): boolean {
  return offset >= span.start && offset <= span.end;
}

/**
 * Ancestor path from `root` to the deepest node containing `offset` (root
 * first). Offsets outside the root span return an empty array. When sibling
 * spans touch at a boundary, the later sibling wins; when several nesting
 * levels touch the cursor, the deepest node wins.
 */
export function nodePathAtOffset(root: CedarNode, offset: number): CedarNode[] {
  if (!spanContainsOffset(root.span, offset)) return [];
  const path: CedarNode[] = [root];
  let current = root;
  for (;;) {
    let next: CedarNode | undefined;
    for (const child of current.children) {
      if (spanContainsOffset(child.span, offset)) next = child;
    }
    if (!next) break;
    path.push(next);
    current = next;
  }
  return path;
}

/** Deepest node containing `offset`, or `undefined` outside the root span. */
export function nodeAtOffset(root: CedarNode, offset: number): CedarNode | undefined {
  const path = nodePathAtOffset(root, offset);
  return path[path.length - 1];
}
