import type { CedarAttributeBase } from './cedar-attribute-types.js';

/** A hover target discovered in a policy line by the lexical scanner. */
export type CedarHoverTarget =
  | {
      kind: 'action';
      actionType: string;
      id: string;
      start: number;
      end: number;
    }
  | {
      kind: 'entity-eid';
      entityType: string;
      id: string;
      start: number;
      end: number;
    }
  | {
      kind: 'attribute';
      base: CedarAttributeBase | null;
      /** Attribute segments from the root variable, e.g. `['photo', 'file_size']`. */
      path: string[];
      name: string;
      start: number;
      end: number;
      /** Extension type of the receiver when inferred from an extension-function chain. */
      receiverType?: string;
    }
  | {
      kind: 'identifier';
      name: string;
      start: number;
      end: number;
    };
