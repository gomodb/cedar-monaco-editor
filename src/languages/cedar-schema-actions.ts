import { stripComments } from './cedar-schema-lex.js';

export interface SchemaActionDeclaration {
  id: string;
  namespace: string;
}

interface ActionToken {
  kind: 'word' | 'string' | 'punct';
  value: string;
}

function tokenize(source: string): ActionToken[] {
  const tokens: ActionToken[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (char === '"') {
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === '\\') {
          index += 2;
          continue;
        }
        if (source[index] === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      const raw = source.slice(start, index);
      let value: string;
      try {
        value = JSON.parse(raw) as string;
      } catch {
        value = raw.slice(1, -1);
      }
      tokens.push({ kind: 'string', value });
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (end < source.length) {
        if (/[A-Za-z0-9_]/.test(source[end])) {
          end += 1;
          continue;
        }
        if (
          source[end] === ':' &&
          source[end + 1] === ':' &&
          /[A-Za-z_]/.test(source[end + 2] ?? '')
        ) {
          end += 2;
          while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end += 1;
          continue;
        }
        break;
      }
      tokens.push({ kind: 'word', value: source.slice(index, end) });
      index = end;
      continue;
    }
    tokens.push({ kind: 'punct', value: char });
    index += 1;
  }
  return tokens;
}

/** Collects action declarations with their enclosing namespace for UID completion. */
export function collectActionDeclarations(text: string): SchemaActionDeclaration[] {
  const tokens = tokenize(stripComments(text));
  const declarations: SchemaActionDeclaration[] = [];
  const namespaces: Array<{ name: string; depth: number }> = [];
  let depth = 0;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === 'word' && token.value === 'namespace') {
      const name = tokens[index + 1]?.kind === 'word' ? tokens[index + 1].value : '';
      const open = tokens[index + 2];
      if (name && open?.kind === 'punct' && open.value === '{') {
        depth += 1;
        namespaces.push({ name, depth });
        index += 2;
        continue;
      }
    }
    if (token.kind === 'word' && token.value === 'action') {
      let cursor = index + 1;
      const ids: string[] = [];
      while (tokens[cursor]?.kind === 'string') {
        ids.push(tokens[cursor].value);
        cursor += 1;
        if (tokens[cursor]?.kind === 'punct' && tokens[cursor].value === ',') {
          cursor += 1;
          continue;
        }
        break;
      }
      if (ids.length > 0) {
        const namespace = namespaces.length > 0 ? namespaces[namespaces.length - 1].name : '';
        for (const id of ids) declarations.push({ id, namespace });
        index = cursor - 1;
        continue;
      }
    }
    if (token.kind === 'punct' && token.value === '{') {
      depth += 1;
    } else if (token.kind === 'punct' && token.value === '}') {
      depth -= 1;
      while (namespaces.length > 0 && depth < namespaces[namespaces.length - 1].depth) {
        namespaces.pop();
      }
    }
  }
  return declarations;
}
