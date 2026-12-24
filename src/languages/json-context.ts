/**
 * Tolerant JSON path/state scanner for Cedar JSON editor completion.
 *
 * It does not build a full AST: it scans up to the cursor, tracking object /
 * array containers and partial strings, so completion works while the document
 * is incomplete or invalid.
 */

export interface JsonObjectRange {
  path: string[];
  start: number;
  end: number;
}

export interface JsonCompletionContext {
  kind: 'key' | 'value' | 'none';
  /** Container path from the JSON root; array elements are indexed as strings. */
  path: string[];
  /** True when the cursor is inside an unterminated string. */
  inString: boolean;
  /** Current property key for value contexts, otherwise null. */
  key: string | null;
  /** Keys already present in the current object (for filtering suggestions). */
  existingKeys: string[];
  /** Enclosing object ranges, used to recover the current entity's `uid.type`. */
  enclosingObjects: JsonObjectRange[];
}

interface ObjectContainer {
  kind: 'object';
  path: string[];
  start: number;
  state: 'key' | 'colon' | 'value' | 'comma';
  currentKey: string | null;
  existingKeys: Set<string>;
}

interface ArrayContainer {
  kind: 'array';
  path: string[];
  start: number;
  state: 'value' | 'comma';
  index: number;
}

type Container = ObjectContainer | ArrayContainer;

const EMPTY_CONTEXT: JsonCompletionContext = {
  kind: 'none',
  path: [],
  inString: false,
  key: null,
  existingKeys: [],
  enclosingObjects: [],
};

function isWhitespace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r';
}

/** Finds the index just past the matching closing delimiter, or text.length. */
function findContainerEnd(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      index += 1;
      while (index < text.length) {
        if (text[index] === '\\') {
          index += 2;
          continue;
        }
        if (text[index] === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return text.length;
}

function enclosingObjects(stack: Container[], text: string): JsonObjectRange[] {
  return stack
    .filter((container): container is ObjectContainer => container.kind === 'object')
    .map((container) => ({
      path: container.path,
      start: container.start,
      end: findContainerEnd(text, container.start, '{', '}'),
    }));
}

function contextForString(stack: Container[], text: string): JsonCompletionContext {
  const top = stack[stack.length - 1];
  if (!top) {
    return {
      kind: 'none',
      path: [],
      inString: true,
      key: null,
      existingKeys: [],
      enclosingObjects: [],
    };
  }

  if (top.kind === 'object' && top.state === 'key') {
    return {
      kind: 'key',
      path: top.path,
      inString: true,
      key: null,
      existingKeys: [...top.existingKeys],
      enclosingObjects: enclosingObjects(stack, text),
    };
  }
  if (
    (top.kind === 'object' && top.state === 'value') ||
    (top.kind === 'array' && top.state === 'value')
  ) {
    return {
      kind: 'value',
      path: top.path,
      inString: true,
      key: top.kind === 'object' ? top.currentKey : null,
      existingKeys: top.kind === 'object' ? [...top.existingKeys] : [],
      enclosingObjects: enclosingObjects(stack, text),
    };
  }
  return { ...EMPTY_CONTEXT, inString: true, enclosingObjects: enclosingObjects(stack, text) };
}

function childPathForObject(stack: Container[], key: string | null): string[] {
  const top = stack[stack.length - 1];
  if (!top) return [];
  if (top.kind === 'object') {
    return [...top.path, key ?? top.currentKey ?? ''];
  }
  return [...top.path, String(top.index)];
}

function beginValue(stack: Container[], key: string | null): string[] {
  const top = stack[stack.length - 1];
  if (!top) return [];
  const path = childPathForObject(stack, key);
  if (top.kind === 'object') {
    top.state = 'comma';
    top.currentKey = null;
  } else {
    top.state = 'comma';
    top.index += 1;
  }
  return path;
}

function consumeString(stack: Container[], value: string): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  if (top.kind === 'object') {
    if (top.state === 'key') {
      top.currentKey = value;
      top.existingKeys.add(value);
      top.state = 'colon';
    } else if (top.state === 'value') {
      top.state = 'comma';
      top.currentKey = null;
    }
    return;
  }
  if (top.state === 'value') {
    top.state = 'comma';
    top.index += 1;
  }
}

/**
 * Computes the JSON completion context at a 0-based offset.
 */
export function getJsonCompletionContext(text: string, offset: number): JsonCompletionContext {
  const stack: Container[] = [];
  let index = 0;

  while (index < offset) {
    const char = text[index];
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }

    if (char === '"') {
      const start = index;
      index += 1;
      let closed = false;
      while (index < offset) {
        if (text[index] === '\\') {
          index += 2;
          continue;
        }
        if (text[index] === '"') {
          index += 1;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) return contextForString(stack, text);
      consumeString(stack, text.slice(start + 1, index - 1));
      continue;
    }

    if (char === '{' || char === '[') {
      const top = stack[stack.length - 1];
      let path: string[];
      if (!top) {
        path = [];
      } else {
        path = beginValue(stack, top.kind === 'object' ? top.currentKey : null);
      }
      if (char === '{') {
        stack.push({
          kind: 'object',
          path,
          start: index,
          state: 'key',
          currentKey: null,
          existingKeys: new Set(),
        });
      } else {
        stack.push({ kind: 'array', path, start: index, state: 'value', index: 0 });
      }
      index += 1;
      continue;
    }

    if (char === '}' || char === ']') {
      const top = stack[stack.length - 1];
      if ((char === '}' && top?.kind === 'object') || (char === ']' && top?.kind === 'array')) {
        stack.pop();
      }
      index += 1;
      continue;
    }

    if (char === ',') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'object' && top.state === 'comma') {
        top.state = 'key';
      } else if (top?.kind === 'array' && top.state === 'comma') {
        top.state = 'value';
      }
      index += 1;
      continue;
    }

    if (char === ':') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'object' && top.state === 'colon') {
        top.state = 'value';
      }
      index += 1;
      continue;
    }

    // Primitive value (number, true, false, null).
    const top = stack[stack.length - 1];
    if (
      top &&
      ((top.kind === 'object' && top.state === 'value') ||
        (top.kind === 'array' && top.state === 'value'))
    ) {
      let end = index;
      while (end < offset && !isWhitespace(text[end]) && !',}]'.includes(text[end])) {
        end += 1;
      }
      if (end === index) {
        index += 1;
        continue;
      }
      if (top.kind === 'object') {
        top.state = 'comma';
        top.currentKey = null;
      } else {
        top.state = 'comma';
        top.index += 1;
      }
      index = end;
      continue;
    }

    index += 1;
  }

  const top = stack[stack.length - 1];
  if (!top) return EMPTY_CONTEXT;

  if (top.kind === 'object' && top.state === 'key') {
    return {
      kind: 'key',
      path: top.path,
      inString: false,
      key: null,
      existingKeys: [...top.existingKeys],
      enclosingObjects: enclosingObjects(stack, text),
    };
  }
  if (
    (top.kind === 'object' && top.state === 'value') ||
    (top.kind === 'array' && top.state === 'value')
  ) {
    return {
      kind: 'value',
      path: top.path,
      inString: false,
      key: top.kind === 'object' ? top.currentKey : null,
      existingKeys: top.kind === 'object' ? [...top.existingKeys] : [],
      enclosingObjects: enclosingObjects(stack, text),
    };
  }
  return {
    kind: 'none',
    path: top.path,
    inString: false,
    key: null,
    existingKeys: top.kind === 'object' ? [...top.existingKeys] : [],
    enclosingObjects: enclosingObjects(stack, text),
  };
}

/** Recovers the `uid.type` (object or string form) from the enclosing entity. */
export function currentEntityType(text: string, context: JsonCompletionContext): string | null {
  const entityObject = context.enclosingObjects.find((object) => object.path.length === 1);
  if (!entityObject) return null;
  const objectText = text.slice(entityObject.start, entityObject.end);
  const match =
    /"uid"\s*:\s*\{[^{}]*?"type"\s*:\s*"([^"]+)"/.exec(objectText) ??
    /"uid"\s*:\s*"([^"]+)"/.exec(objectText);
  return match?.[1] ?? null;
}
