import type { CedarNode } from '../core/cedar/index.js';
import { extensionMethodReturnType, extensionTypeForFunction } from './policy-language-data.js';

export type CedarAttributeBase = 'principal' | 'resource' | 'context';

const VARIABLES = new Set(['principal', 'resource', 'context']);

export interface ChainSegment {
  name: string;
  start: number;
  end: number;
  kind: 'attribute' | 'method';
}

export interface AttributeChain {
  base: CedarAttributeBase | null;
  baseSpan?: { start: number; end: number };
  baseType?: string;
  receiverType?: string;
  segments: ChainSegment[];
}

function segmentStart(node: CedarNode, name: string): number | null {
  const index = node.text.lastIndexOf(`.${name}`);
  if (index === -1) return null;
  return node.span.start + index + 1;
}

export function chainFromExpression(node: CedarNode | undefined): AttributeChain | null {
  if (!node) return null;
  const segments: ChainSegment[] = [];
  let current: CedarNode | undefined = node;
  while (current && (current.kind === 'attribute' || current.kind === 'methodCall')) {
    const name = current.attrs?.name;
    if (typeof name === 'string' && name.length > 0) {
      const start = segmentStart(current, name);
      if (start !== null) {
        segments.unshift({
          name,
          start,
          end: start + name.length,
          kind: current.kind === 'methodCall' ? 'method' : 'attribute',
        });
      }
    }
    current = current.children[0];
  }
  if (!current) return null;
  let base: CedarAttributeBase | null = null;
  let baseType: string | undefined;
  if (current.kind === 'identifier') {
    const name = current.attrs?.name;
    if (typeof name === 'string' && VARIABLES.has(name)) {
      base = name as CedarAttributeBase;
    }
  } else if (current.kind === 'call') {
    const name = current.attrs?.name;
    if (typeof name === 'string') baseType = extensionTypeForFunction(name);
  }
  let receiverType = baseType;
  for (const segment of segments) {
    if (!receiverType || segment.kind !== 'method') {
      receiverType = undefined;
      break;
    }
    receiverType = extensionMethodReturnType(receiverType, segment.name);
  }
  return { base, baseSpan: current.span, baseType, receiverType, segments };
}
