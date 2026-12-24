/** Shared lexical helpers for Cedar schema editor intelligence. */

/** Removes comments while preserving strings, so declarations in comments are ignored. */
export function stripComments(text: string): string {
  let result = '';
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      result += char;
      if (char === '\\') {
        result += text[index + 1] ?? '';
        index += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      result += '\n';
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) {
        index += 1;
      }
      index += 1;
      result += ' ';
      continue;
    }
    result += char;
  }
  return result;
}

export interface SchemaScanState {
  inComment: boolean;
  inString: boolean;
  stringStart: number | null;
}

export function scanState(text: string, limit: number): SchemaScanState {
  let inString = false;
  let stringStart: number | null = null;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < limit; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') {
        inString = false;
        stringStart = null;
      }
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      stringStart = index;
    }
  }

  return { inComment: inLineComment || inBlockComment, inString, stringStart };
}

/** Classifies a cursor inside an `@annotation(...)` call, ignoring strings/comments. */
export function annotationArgumentContext(text: string, offset: number): 'start' | 'inside' | null {
  const openParens: number[] = [];
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < offset; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '(') openParens.push(index);
    else if (char === ')') openParens.pop();
  }

  if (inString || openParens.length === 0) return null;
  const open = openParens[openParens.length - 1];
  if (!/@([A-Za-z_]\w*)\s*$/.test(text.slice(0, open))) return null;
  return text.slice(open + 1, offset).trim() === '' ? 'start' : 'inside';
}

export interface SchemaStringRange {
  /** Offset of the opening quote. */
  start: number;
  /** Offset just past the closing quote. */
  end: number;
  contentStart: number;
  contentEnd: number;
  value: string;
}

function decodeSchemaString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/** Returns the string literal containing `offset`, including annotation strings. */
export function stringAtOffset(text: string, offset: number): SchemaStringRange | null {
  let inString = false;
  let start = -1;
  let index = 0;
  while (index < offset) {
    const char = text[index];
    if (char === '/' && text[index + 1] === '/') {
      while (index < offset && text[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2;
      while (index < offset && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }
    if (char === '"') {
      start = index;
      inString = true;
      index += 1;
      while (index < offset) {
        if (text[index] === '\\') {
          index += 2;
          continue;
        }
        if (text[index] === '"') {
          inString = false;
          start = -1;
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    index += 1;
  }
  if (!inString || start < 0) return null;

  let cursor = offset;
  while (cursor < text.length) {
    if (text[cursor] === '\\') {
      cursor += 2;
      continue;
    }
    if (text[cursor] === '"') {
      return {
        start,
        end: cursor + 1,
        contentStart: start + 1,
        contentEnd: cursor,
        value: decodeSchemaString(text.slice(start + 1, cursor)),
      };
    }
    cursor += 1;
  }
  return null;
}

/**
 * Returns the namespace enclosing `offset` (empty string at the schema root).
 * Handles comments, strings, qualified namespace names, and nested braces.
 */
export function namespaceAtOffset(text: string, offset: number): string {
  const stack: Array<string | null> = [];
  let pendingNamespace: string | null = null;
  let index = 0;

  const readPath = (start: number): { path: string; end: number } | undefined => {
    let end = start;
    while (end < offset && /[A-Za-z0-9_]/.test(text[end])) end += 1;
    if (end === start) return undefined;
    let path = text.slice(start, end);
    while (text.slice(end, end + 2) === '::') {
      const partStart = end + 2;
      let partEnd = partStart;
      while (partEnd < offset && /[A-Za-z0-9_]/.test(text[partEnd])) partEnd += 1;
      if (partEnd === partStart) break;
      path += text.slice(end, partEnd);
      end = partEnd;
    }
    return { path, end };
  };

  while (index < offset) {
    const char = text[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '/') {
      while (index < offset && text[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      index += 2;
      while (index < offset && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }
    if (char === '"') {
      pendingNamespace = null;
      index += 1;
      while (index < offset) {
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
    if (/[A-Za-z_]/.test(char)) {
      const path = readPath(index);
      if (!path) {
        index += 1;
        continue;
      }
      if (path.path === 'namespace') {
        let cursor = path.end;
        while (cursor < offset && /\s/.test(text[cursor])) cursor += 1;
        const name = readPath(cursor);
        if (name) {
          pendingNamespace = name.path;
          index = name.end;
          continue;
        }
      }
      pendingNamespace = null;
      index = path.end;
      continue;
    }
    if (char === '{') {
      stack.push(pendingNamespace);
      pendingNamespace = null;
      index += 1;
      continue;
    }
    if (char === '}') {
      stack.pop();
      pendingNamespace = null;
      index += 1;
      continue;
    }
    pendingNamespace = null;
    index += 1;
  }

  return stack.filter((entry): entry is string => entry !== null).join('::');
}
