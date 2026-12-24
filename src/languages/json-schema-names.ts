/**
 * Tolerant name extraction for Cedar JSON schema completion.
 *
 * The JSON document is often incomplete while the user types, so this scans
 * object members while skipping nested containers/strings instead of requiring
 * valid JSON. It only recovers schema namespace, entity-type, and action names.
 */

const SCHEMA_ROOT_KEYS = new Set(['entityTypes', 'actions', 'commonTypes', 'annotations']);

export interface SchemaNamespaceNames {
  entityTypes: string[];
  actions: string[];
}

export interface SchemaNameIndex {
  namespaces: Map<string, SchemaNamespaceNames>;
  /** True when the document uses the root schema object (no namespace key). */
  rootSchema: boolean;
}

interface ObjectMember {
  key: string;
  valueStart: number;
}

function skipWhitespace(text: string, index: number): number {
  let cursor = index;
  while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
  return cursor;
}

function readJsonString(text: string, start: number): { value: string; end: number } | undefined {
  if (text[start] !== '"') return undefined;
  let cursor = start + 1;
  while (cursor < text.length) {
    if (text[cursor] === '\\') {
      cursor += 2;
      continue;
    }
    if (text[cursor] === '"') {
      const raw = text.slice(start, cursor + 1);
      try {
        return { value: JSON.parse(raw) as string, end: cursor + 1 };
      } catch {
        return { value: text.slice(start + 1, cursor), end: cursor + 1 };
      }
    }
    cursor += 1;
  }
  return undefined;
}

function findMatchingContainer(
  text: string,
  start: number,
  open: '{' | '[',
  close: '}' | ']',
): number {
  let depth = 0;
  let cursor = start;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === '"') {
      const string = readJsonString(text, cursor);
      if (!string) return text.length;
      cursor = string.end;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return cursor + 1;
    }
    cursor += 1;
  }
  return text.length;
}

function findValueEnd(text: string, start: number): number {
  const char = text[start];
  if (char === '{') return findMatchingContainer(text, start, '{', '}');
  if (char === '[') return findMatchingContainer(text, start, '[', ']');
  if (char === '"') return readJsonString(text, start)?.end ?? text.length;
  let cursor = start;
  while (cursor < text.length && !/[\s,}\]]/.test(text[cursor])) cursor += 1;
  return Math.max(cursor, start + 1);
}

function scanObjectMembers(text: string, openIndex: number): ObjectMember[] {
  if (text[openIndex] !== '{') return [];
  const members: ObjectMember[] = [];
  let cursor = openIndex + 1;
  while (cursor < text.length) {
    cursor = skipWhitespace(text, cursor);
    while (cursor < text.length && text[cursor] === ',') {
      cursor = skipWhitespace(text, cursor + 1);
    }
    if (cursor >= text.length || text[cursor] === '}') break;
    const key = readJsonString(text, cursor);
    if (!key) break;
    cursor = skipWhitespace(text, key.end);
    if (text[cursor] !== ':') break;
    const valueStart = skipWhitespace(text, cursor + 1);
    if (valueStart >= text.length) break;
    const valueEnd = findValueEnd(text, valueStart);
    if (valueEnd <= valueStart) break;
    members.push({ key: key.value, valueStart });
    cursor = valueEnd;
  }
  return members;
}

function memberKeys(text: string, members: ObjectMember[], key: string): string[] {
  const member = members.find((candidate) => candidate.key === key);
  if (!member || text[member.valueStart] !== '{') return [];
  return scanObjectMembers(text, member.valueStart).map((entry) => entry.key);
}

function indexNamespace(
  namespaces: Map<string, SchemaNamespaceNames>,
  namespace: string,
  members: ObjectMember[],
  text: string,
): void {
  const entityTypes = memberKeys(text, members, 'entityTypes');
  const actions = memberKeys(text, members, 'actions');
  if (entityTypes.length > 0 || actions.length > 0) {
    namespaces.set(namespace, { entityTypes, actions });
  }
}

function looksLikeNamespaceObject(text: string, member: ObjectMember): boolean {
  if (text[member.valueStart] !== '{') return false;
  const children = scanObjectMembers(text, member.valueStart);
  return children.length > 0 && children.every((child) => SCHEMA_ROOT_KEYS.has(child.key));
}

/** Extracts namespace/entity/action names from a possibly incomplete schema. */
export function collectSchemaNames(text: string): SchemaNameIndex {
  const namespaces = new Map<string, SchemaNamespaceNames>();
  const rootStart = text.indexOf('{');
  if (rootStart === -1) return { namespaces, rootSchema: false };
  const rootMembers = scanObjectMembers(text, rootStart);
  const rootSchema = rootMembers.some(
    (member) =>
      (member.key === 'entityTypes' || member.key === 'actions' || member.key === 'commonTypes') &&
      !looksLikeNamespaceObject(text, member),
  );
  if (rootSchema) {
    indexNamespace(namespaces, '', rootMembers, text);
    return { namespaces, rootSchema };
  }
  for (const member of rootMembers) {
    if (text[member.valueStart] !== '{') continue;
    indexNamespace(namespaces, member.key, scanObjectMembers(text, member.valueStart), text);
  }
  return { namespaces, rootSchema };
}

/**
 * Maps a JSON schema completion container path to its current namespace.
 * A namespace may itself be named like a schema root key (e.g. `actions`), so
 * root-schema detection uses the parsed document shape rather than the path
 * alone.
 */
export function schemaNamespaceFromPath(index: SchemaNameIndex, path: string[]): string | null {
  if (path.length === 0) return null;
  if (path[0] === '') return '';
  if (!SCHEMA_ROOT_KEYS.has(path[0])) return path[0];
  if (index.rootSchema) return '';
  return index.namespaces.has(path[0]) ? path[0] : '';
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/**
 * Entity types usable in the current namespace: local names stay unqualified,
 * root names stay unqualified, and other namespaces are qualified.
 */
export function schemaEntityTypeValues(index: SchemaNameIndex, namespace: string | null): string[] {
  if (namespace === null) return [];
  const values: string[] = [];
  for (const [name, definitions] of index.namespaces) {
    if (name === namespace || name === '') {
      values.push(...definitions.entityTypes);
    } else {
      values.push(...definitions.entityTypes.map((entity) => `${name}::${entity}`));
    }
  }
  return unique(values);
}

/** Action entity types usable for `memberOf` objects. */
export function schemaActionTypeValues(index: SchemaNameIndex, namespace: string | null): string[] {
  const values = new Set<string>();
  if (namespace !== null) {
    const local = index.namespaces.get(namespace);
    if (local?.actions.length) {
      values.add(namespace === '' ? 'Action' : `${namespace}::Action`);
    }
  }
  for (const [name, definitions] of index.namespaces) {
    if (!definitions.actions.length) continue;
    values.add(name === '' ? 'Action' : `${name}::Action`);
  }
  return values.size > 0 ? [...values] : ['Action'];
}

/** Action ids, filtered by the explicit `type` when one is already selected. */
export function schemaActionIdValues(
  index: SchemaNameIndex,
  namespace: string | null,
  selectedType?: string,
): string[] {
  if (selectedType) {
    const targetNamespace = selectedType.endsWith('::Action')
      ? selectedType.slice(0, -'::Action'.length)
      : '';
    const selected = index.namespaces.get(targetNamespace);
    return selected?.actions.length ? unique(selected.actions) : [];
  }
  const values: string[] = [];
  if (namespace !== null) {
    values.push(...(index.namespaces.get(namespace)?.actions ?? []));
  }
  for (const definitions of index.namespaces.values()) {
    values.push(...definitions.actions);
  }
  return unique(values);
}
