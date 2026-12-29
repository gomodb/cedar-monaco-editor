import cedarWasmNode from '@cedar-policy/cedar-wasm/nodejs';
import { describe, expect, it } from 'vitest';

import { type CedarNode, nodePathAtOffset, parseSchema } from '../core/cedar/index.js';
import {
  bareActionName as bareActionNameFromLeaf,
  isCedarIdentifier,
  RESERVED_IDENTIFIERS,
  SIMPLE_IDENTIFIER,
} from '../languages/cedar-identifiers.js';
import {
  actionRefTargetTypes,
  bareActionName,
  collectActionDeclarations,
  collectActionEntries,
  enclosingActionSelfKeys,
  schemaActionKey,
} from '../languages/cedar-schema-actions.js';
import { resolveAttributeInPath } from '../languages/cedar-schema-attribute-hover.js';
import { combinedTypeNameItems } from '../languages/cedar-schema-completion-items.js';
import {
  collectDeclaredAnnotations,
  collectDeclaredNames,
  toSchemaNameDeclaration,
  visibleSchemaNameSuggestions,
} from '../languages/cedar-schema-context.js';
import {
  classifySchemaReferenceScope,
  schemaTypeNameLookupFromModel,
  toSchemaNameDeclaration as toSchemaNameDeclarationFromCst,
} from '../languages/cedar-schema-cst.js';
import {
  classifySchemaHoverTarget,
  resolveSchemaHoverTarget,
} from '../languages/cedar-schema-hover-cst.js';
import {
  buildSchemaCompletions,
  buildSchemaHover,
  ensureCedarSchemaIntelligenceRegistered,
} from '../languages/cedar-schema-intelligence.js';
import { buildSchemaSymbolHover } from '../languages/cedar-schema-symbol-hover.js';
import { cedarSchemaMonarchLanguage } from '../languages/cedarschema.monarch.js';
import { splitQualifiedName } from '../languages/qualified-name.js';
import { bindSchemaIntelligence } from '../languages/schema-binding.js';
import { type CedarSchemaModel, normalizeCedarSchema } from '../languages/schema-model.js';
import type { SchemaInput } from '../types.js';

const MARKER = '‸';
const range = {
  startLineNumber: 1,
  startColumn: 1,
  endLineNumber: 1,
  endColumn: 1,
};

const kinds = {
  Keyword: 17,
  Class: 5,
  Function: 3,
  Property: 9,
  Variable: 4,
  Value: 12,
  TypeParameter: 25,
} as never;

const cedar = cedarWasmNode as unknown as {
  schemaToJsonWithResolvedTypes(text: string): {
    type: string;
    json?: unknown;
    errors?: unknown;
  };
};

function schemaResult(text: string): { type: string; json?: unknown; errors?: unknown } {
  return cedar.schemaToJsonWithResolvedTypes(text);
}

function modelFromSchema(text: string): CedarSchemaModel {
  const result = schemaResult(text);
  if (result.type !== 'success') {
    throw new Error(`Invalid test schema: ${JSON.stringify(result.errors)}`);
  }
  return normalizeCedarSchema(result.json);
}

function isValidSchema(text: string): boolean {
  return schemaResult(text).type === 'success';
}

function completionItems(
  textWithCursor: string,
  linkedModel: CedarSchemaModel | null = null,
): ReturnType<typeof buildSchemaCompletions> {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return buildSchemaCompletions(
    textWithCursor.replace(MARKER, ''),
    offset,
    range,
    kinds,
    linkedModel,
  );
}

function labels(textWithCursor: string, linkedModel: CedarSchemaModel | null = null): string[] {
  return completionItems(textWithCursor, linkedModel).map((item) =>
    typeof item.label === 'string' ? item.label : item.label.label,
  );
}

/** Minimal subsequence simulation of Monaco's completion filterText matching. */
function filterMatches(
  item: ReturnType<typeof completionItems>[number],
  typedWord: string,
): boolean {
  const filter = String(item.filterText ?? item.label).toLowerCase();
  let index = 0;
  for (const char of typedWord.toLowerCase()) {
    index = filter.indexOf(char, index);
    if (index === -1) return false;
    index += 1;
  }
  return true;
}

function offsetOf(
  text: string,
  needle: string,
  occurrence = 0,
  delta = 0,
): { start: number; offset: number; end: number } {
  let index = -1;
  let from = 0;
  for (let count = 0; count <= occurrence; count += 1) {
    index = text.indexOf(needle, from);
    expect(index, `needle ${JSON.stringify(needle)} #${occurrence}`).toBeGreaterThanOrEqual(0);
    from = index + 1;
  }
  const start = index;
  const end = index + needle.length;
  return {
    start,
    offset: delta === 0 ? start + Math.min(1, needle.length - 1) : start + delta,
    end,
  };
}

function targetAt(text: string, needle: string, occurrence = 0, delta = 0) {
  const { start, offset, end } = offsetOf(text, needle, occurrence, delta);
  return {
    offset,
    word: needle,
    lineNumber: 1,
    startColumn: start + 1,
    endColumn: end + 1,
  };
}

function hoverAt(
  text: string,
  needle: string,
  model: CedarSchemaModel,
  occurrence = 0,
  delta = 0,
): ReturnType<typeof buildSchemaSymbolHover> {
  return buildSchemaSymbolHover(model, text, targetAt(text, needle, occurrence, delta));
}

function hoverMarkdown(
  text: string,
  needle: string,
  model: CedarSchemaModel,
  occurrence = 0,
  delta = 0,
): string | undefined {
  const hover = hoverAt(text, needle, model, occurrence, delta);
  return hover ? String(hover.contents[0]?.value) : undefined;
}

describe('Cedar schema action and qualified-name helpers', () => {
  it('splits qualified names at the last :: and keeps unqualified names intact', () => {
    expect(splitQualifiedName('App::Sub::User')).toEqual({ namespace: 'App::Sub', name: 'User' });
    expect(splitQualifiedName('User')).toEqual({ namespace: '', name: 'User' });
    expect(splitQualifiedName('')).toEqual({ namespace: '', name: '' });
  });

  it('builds name declarations through the shared cst helper', () => {
    expect(toSchemaNameDeclaration('App::Sub::User')).toEqual({
      name: 'User',
      namespace: 'App::Sub',
      qualifiedName: 'App::Sub::User',
    });
    // `cedar-schema-context` re-exports the canonical cst helper.
    expect(toSchemaNameDeclaration).toBe(toSchemaNameDeclarationFromCst);
  });

  it('quotes bare action names that are not plain identifiers, including trailing newlines', () => {
    expect(bareActionName('read')).toBe('read');
    expect(bareActionName('read\n')).toBe('"read\\n"');
    expect(bareActionName('read ')).toBe('"read "');
    expect(bareActionName('true')).toBe('"true"');
    expect(bareActionName('g g')).toBe('"g g"');
    expect(bareActionName('__cedar')).toBe('"__cedar"');
  });

  it('resolves unqualified action reference target types current-first with root fallback', () => {
    expect(actionRefTargetTypes(undefined, '')).toEqual(['Action']);
    expect(actionRefTargetTypes('Action', '')).toEqual(['Action']);
    expect(actionRefTargetTypes('Action', 'App')).toEqual(['App::Action', 'Action']);
    expect(actionRefTargetTypes(undefined, 'App::Sub')).toEqual(['App::Sub::Action', 'Action']);
    // Qualified action types are absolute, regardless of the current namespace.
    expect(actionRefTargetTypes('Other::Action', 'App')).toEqual(['Other::Action']);
  });

  it('reuses an already-parsed document when collecting action declarations', () => {
    const text = 'namespace App { action "read"; }\naction "write";';
    const document = parseSchema(text);
    const expected = [
      {
        id: 'read',
        namespace: 'App',
        actionType: 'App::Action',
        fullName: 'App::Action::"read"',
      },
      { id: 'write', namespace: '', actionType: 'Action', fullName: 'Action::"write"' },
    ];
    expect(collectActionDeclarations(text)).toEqual(expected);
    expect(collectActionDeclarations(text, document)).toEqual(expected);
    expect(collectActionEntries(text, null, document)).toEqual(expected);
  });

  it('derives the enclosing action self key from the namespace when actionType is absent', () => {
    const selfKeysFor = (namespace?: string): Set<string> => {
      const actionId: CedarNode = {
        kind: 'actionId',
        span: { start: 0, end: 0 },
        text: '',
        children: [],
        attrs: { value: 'read' },
      };
      const actionDecl: CedarNode = {
        kind: 'actionDecl',
        span: { start: 0, end: 0 },
        text: '',
        children: [actionId],
        attrs: namespace === undefined ? { ids: 'read' } : { ids: 'read', namespace },
      };
      return enclosingActionSelfKeys([actionDecl, actionId]);
    };

    expect(selfKeysFor('App')).toEqual(new Set([schemaActionKey('App::Action', 'read')]));
    expect(selfKeysFor('App::Sub')).toEqual(new Set([schemaActionKey('App::Sub::Action', 'read')]));
    expect(selfKeysFor()).toEqual(new Set([schemaActionKey('Action', 'read')]));
    expect(selfKeysFor('App').has(schemaActionKey('Action', 'read'))).toBe(false);
  });
});

describe('Cedar identifier leaf helpers', () => {
  it('classifies bare identifiers and reserved words without schema intelligence', () => {
    expect(SIMPLE_IDENTIFIER.test('read')).toBe(true);
    expect(SIMPLE_IDENTIFIER.test('_read2')).toBe(true);
    expect(SIMPLE_IDENTIFIER.test('read\n')).toBe(false);
    expect(SIMPLE_IDENTIFIER.test('read ')).toBe(false);
    expect(SIMPLE_IDENTIFIER.test('g g')).toBe(false);
    expect(SIMPLE_IDENTIFIER.test('1read')).toBe(false);

    for (const reserved of [
      'true',
      'false',
      'if',
      'then',
      'else',
      'in',
      'like',
      'has',
      'is',
      '__cedar',
    ]) {
      expect(RESERVED_IDENTIFIERS.has(reserved), reserved).toBe(true);
    }
    expect(RESERVED_IDENTIFIERS.has('read')).toBe(false);

    expect(isCedarIdentifier('read')).toBe(true);
    expect(isCedarIdentifier('true')).toBe(false);
    expect(isCedarIdentifier('__cedar')).toBe(false);
    expect(isCedarIdentifier('read\n')).toBe(false);

    expect(bareActionNameFromLeaf('read')).toBe('read');
    expect(bareActionNameFromLeaf('true')).toBe('"true"');
    expect(bareActionNameFromLeaf('read\n')).toBe('"read\\n"');
    // Existing callers keep working through the cedar-schema-actions re-export.
    expect(bareActionName).toBe(bareActionNameFromLeaf);
  });
});

describe('Cedar schema combined type name items', () => {
  it('filters combined type names by reference scope', () => {
    const namespace = 'App';
    const entities = visibleSchemaNameSuggestions(
      [
        toSchemaNameDeclaration('EntityOnly'),
        toSchemaNameDeclaration('App::Thing'),
        toSchemaNameDeclaration('App::OnlyEntity'),
      ],
      namespace,
    );
    const commonTypes = visibleSchemaNameSuggestions(
      [
        toSchemaNameDeclaration('CommonOnly'),
        toSchemaNameDeclaration('App::Thing'),
        toSchemaNameDeclaration('App::OnlyCommon'),
      ],
      namespace,
    );
    const itemsFor = (scope: 'entity' | 'context' | 'type'): Array<[unknown, unknown]> =>
      combinedTypeNameItems(entities, commonTypes, range, kinds, namespace, scope).map((item) => [
        item.label,
        item.detail,
      ]);

    expect(itemsFor('context')).toEqual([
      ['CommonOnly', 'common type'],
      ['OnlyCommon', 'common type'],
      ['Thing', 'common type'],
    ]);
    expect(itemsFor('entity')).toEqual([
      ['EntityOnly', 'entity type'],
      ['OnlyEntity', 'entity type'],
      ['Thing', 'entity type'],
    ]);
    expect(itemsFor('type')).toEqual([
      ['CommonOnly', 'common type'],
      ['EntityOnly', 'entity type'],
      ['OnlyCommon', 'common type'],
      ['OnlyEntity', 'entity type'],
      ['Thing', 'common type'],
    ]);
  });

  it('keeps cross-namespace shadowing semantics in type scope', () => {
    const entities = visibleSchemaNameSuggestions(
      [toSchemaNameDeclaration('Thing'), toSchemaNameDeclaration('App::LocalEntity')],
      'App',
    );
    const commonTypes = visibleSchemaNameSuggestions(
      [toSchemaNameDeclaration('App::Thing'), toSchemaNameDeclaration('RootCommon')],
      'App',
    );
    const items = combinedTypeNameItems(entities, commonTypes, range, kinds, 'App', 'type');
    const details = new Map(items.map((item) => [item.label, item.detail]));
    // Local common type wins over the root entity with the same short name.
    expect(details.get('Thing')).toBe('common type');
    // A local entity type is a valid unqualified type reference (only common
    // types win over it at the same scope).
    expect(details.get('LocalEntity')).toBe('entity type');
    expect(details.get('RootCommon')).toBe('common type');
  });
});

describe('Cedar schema editor completions', () => {
  it('offers keywords, valid types, and declared names in general positions', () => {
    const items = labels('entity User {}\ntype Department = String;\naction "read" {};\n‸');
    expect(items).toEqual(
      expect.arrayContaining([
        'entity',
        'type',
        'appliesTo',
        'String',
        'external',
        'ipaddr',
        '__cedar::String',
      ]),
    );
    expect(items).toEqual(expect.arrayContaining(['User', 'Department']));
    for (const jsonOnly of ['Record', 'Entity', 'Extension']) {
      expect(items).not.toContain(jsonOnly);
    }
    expect(labels('// entity Commented\n‸')).not.toContain('Commented');
  });

  it('offers types and renamed names after a colon, without JSON-only types', () => {
    const items = labels('entity User { department: ‸');
    expect(items).toEqual(
      expect.arrayContaining([
        'String',
        'Long',
        'Bool',
        'Set',
        'ipaddr',
        'datetime',
        '__cedar::String',
        '__cedar::ipaddr',
      ]),
    );
    expect(items).toEqual(expect.arrayContaining(['User']));
    expect(items).not.toContain('entity');
    for (const jsonOnly of ['Record', 'Entity', 'Extension']) {
      expect(items).not.toContain(jsonOnly);
    }

    const setItem = completionItems('entity User { department: ‸').find(
      (item) => item.label === 'Set',
    );
    expect(setItem?.insertText).toBe('Set<${1:}>');
    expect(setItem?.insertTextRules).toBe(4);

    const recordItem = completionItems('entity User { department: ‸').find(
      (item) => item.label === '{',
    );
    expect(recordItem?.insertText).toBe('{ ${1:} }');
  });

  it('offers type-only suggestions after tags, =, and inside Set<', () => {
    for (const text of [
      'entity User tags ‸',
      'type C = ‸',
      'entity U { x: Set<‸',
      'entity U { x: Set<St‸',
      'entity U { x: St‸',
    ]) {
      const items = labels(text);
      expect(items, text).toEqual(
        expect.arrayContaining(['String', 'Long', 'Bool', 'Set', 'ipaddr']),
      );
      expect(items, text).not.toContain('entity');
      expect(items, text).not.toContain('namespace');
      expect(items, text).not.toContain('appliesTo');
      for (const jsonOnly of ['Record', 'Entity', 'Extension']) {
        expect(items, text).not.toContain(jsonOnly);
      }
    }
    // `entity U = ...` only accepts a record type in the Cedar grammar.
    expect(labels('entity U = ‸')).toEqual(['{']);
    expect(labels('entity U = { ‸')).toEqual([]);
  });

  it('does not treat a completed Set type as a type position after its closing >', () => {
    // `spanContainsOffset` is end-inclusive, so right after `>` the deepest
    // CST node is still the `setType`; accepting a type here would insert
    // `Set<String>Long`.
    expect(labels('entity U { x: Set<String>‸ }')).toEqual([]);
    expect(labels('entity U { x: Set<String>‸')).toEqual([]);
    expect(labels('entity U { x: Set<Set<String>>‸ }')).toEqual([]);
    // Inside `Set<` is still a type position.
    expect(labels('entity U { x: Set<‸')).toEqual(
      expect.arrayContaining(['String', 'Long', 'Bool', 'Set', 'ipaddr']),
    );
    expect(labels('entity U { x: Set<St‸')).toEqual(expect.arrayContaining(['String']));
    // The same rule applies to an appliesTo context type and its `Set<...>`.
    expect(labels('action "r" appliesTo { context: Set<String>‸ }')).toEqual([]);
    expect(labels('action "r" appliesTo { context: Set<‸')).toEqual(
      expect.arrayContaining(['String', 'Long', 'Bool', 'Set']),
    );
  });

  it('resolves types inside context Set nesting as general type positions', () => {
    const scopeAt = (text: string, needle: string, occurrence = 0) =>
      classifySchemaReferenceScope(
        nodePathAtOffset(parseSchema(text).root, offsetOf(text, needle, occurrence).offset),
      );

    // A direct `context:` type only names common types.
    expect(scopeAt('action "r" appliesTo { context: Foo };', 'Foo')).toBe('context');
    // Record, set, and attribute nesting under `contextType` are general type
    // positions: a type reference inside the set may name an entity.
    expect(scopeAt('action "r" appliesTo { context: Set<Foo> };', 'Foo')).toBe('type');
    expect(scopeAt('action "r" appliesTo { context: Set<{ a: Foo }> };', 'Foo')).toBe('type');
    expect(scopeAt('action "r" appliesTo { context: Set<Set<Foo>> };', 'Foo')).toBe('type');
    expect(scopeAt('action "r" appliesTo { context: { a: Set<Foo> } };', 'Foo')).toBe('type');
    // Entity positions stay entity-only.
    expect(scopeAt('action "r" appliesTo { principal: Foo };', 'Foo')).toBe('entity');
    expect(scopeAt('entity U in [Foo];', 'Foo')).toBe('entity');

    // Completion in a context `Set<...>` element offers entity and common
    // types (plus built-ins), while a direct `context:` stays common-only.
    const setElementLabels = labels(
      'entity Foo; type Ctx = {}; action "r" appliesTo { context: Set<‸',
    );
    expect(setElementLabels).toEqual(expect.arrayContaining(['Foo', 'Ctx', 'String']));
    expect(setElementLabels).not.toContain('entity');
    const setRecordElementLabels = labels(
      'entity Foo; type Ctx = {}; action "r" appliesTo { context: Set<{ a: ‸',
    );
    expect(setRecordElementLabels).toEqual(expect.arrayContaining(['Foo', 'Ctx', 'String']));
    const directContextLabels = labels(
      'entity Foo; type Ctx = {}; action "r" appliesTo { context: ‸',
    );
    expect(directContextLabels).toEqual(expect.arrayContaining(['{', 'Ctx']));
    expect(directContextLabels).not.toContain('Foo');
  });

  it('supports __cedar:: qualified types and suffixes', () => {
    const typeItems = labels('entity U { x: ‸');
    expect(typeItems).toEqual(
      expect.arrayContaining([
        '__cedar::String',
        '__cedar::Long',
        '__cedar::Bool',
        '__cedar::ipaddr',
        '__cedar::decimal',
        '__cedar::datetime',
        '__cedar::duration',
      ]),
    );
    expect(labels('entity U { x: __cedar::‸')).toEqual([
      'String',
      'Long',
      'Bool',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    const suffixItems = completionItems('entity U { x: __cedar::‸');
    expect(suffixItems.map((item) => [item.label, item.detail])).toEqual([
      ['String', 'Cedar type'],
      ['Long', 'Cedar type'],
      ['Bool', 'Cedar type'],
      ['ipaddr', 'Cedar extension type'],
      ['decimal', 'Cedar extension type'],
      ['datetime', 'Cedar extension type'],
      ['duration', 'Cedar extension type'],
    ]);
    const allTypeItems = completionItems('entity U { x: ‸');
    expect(allTypeItems.find((item) => item.label === 'String')?.detail).toBe('Cedar type');
    expect(allTypeItems.find((item) => item.label === '__cedar::String')?.detail).toBe(
      'qualified Cedar type',
    );
    expect(labels('entity U { x: __cedar‸')).toEqual(
      expect.arrayContaining(['__cedar::String', '__cedar::ipaddr']),
    );
    expect(labels('entity U { x: App::‸')).toEqual([]);
  });

  it('does not offer keyword soup at record attribute-key positions', () => {
    for (const text of [
      'entity U { ‸',
      'entity U { a: String, ‸',
      'entity U { na‸',
      'entity U { a: String ‸',
      'type C = { ‸',
      'type C = { a: String, ‸',
      'entity U { a: { ‸',
      'action "read" appliesTo { context: { ‸',
      'action "read" appliesTo { context: { a: String, ‸',
    ]) {
      expect(labels(text), text).toEqual([]);
    }
  });

  it('handles multi-name declarations, namespace action refs, and annotations', () => {
    expect(labels('entity UserA, UserB, UserC;\nentity Group in [‸')).toEqual(
      expect.arrayContaining(['UserA', 'UserB', 'UserC', 'Group']),
    );
    // Entity `in` lists only entity types; action refs never appear here.
    expect(labels('entity User;\naction "read" {};\nentity Group in [‸')).toEqual(
      expect.arrayContaining(['User', 'Group']),
    );
    expect(labels('entity User;\naction "read" {};\nentity Group in [‸')).not.toContain(
      'Action::"read"',
    );

    const rootActionIn = labels('action "read", "write";\naction "admin" in [‸');
    expect(rootActionIn).toEqual(
      expect.arrayContaining(['read', 'write', 'Action::"read"', 'Action::"write"']),
    );
    expect(rootActionIn).not.toContain('admin');
    expect(rootActionIn).not.toContain('Action::"admin"');

    const appActionIn = labels('namespace App { action "read" {}; action "write" in [‸');
    expect(appActionIn).toEqual(expect.arrayContaining(['read', 'App::Action::"read"']));
    expect(appActionIn).not.toContain('Action::"read"');
    expect(appActionIn).not.toContain('write');

    const mixedActionIn = labels(
      'namespace Other { action "other"; }\naction "root";\nnamespace App { action "read"; action "write" in [‸',
    );
    expect(mixedActionIn).toEqual(
      expect.arrayContaining([
        'read',
        'root',
        'App::Action::"read"',
        'Action::"root"',
        'Other::Action::"other"',
      ]),
    );
    expect(mixedActionIn).not.toContain('write');
    expect(mixedActionIn).not.toContain('Action::"write"');

    // Root context: other namespaces are qualified only, never bare.
    const rootActionInList = labels(
      'namespace App { action "read"; }\naction "root"; action "write" in [‸',
    );
    expect(rootActionInList).toEqual(
      expect.arrayContaining(['root', 'Action::"root"', 'App::Action::"read"']),
    );
    expect(rootActionInList).not.toContain('read');
    expect(rootActionInList).not.toContain('write');

    // Bare string names for ids that need quoting.
    const quotedActionIn = labels('action "g g";\naction "h";\naction "r" in [‸');
    expect(quotedActionIn).toEqual(
      expect.arrayContaining(['"g g"', 'h', 'Action::"g g"', 'Action::"h"']),
    );
    expect(quotedActionIn).not.toContain('r');

    expect(labels('@custom("x")\n@‸')).toEqual(expect.arrayContaining(['doc', 'custom']));
    expect(labels('@custom("x")\n@‸')).not.toContain('');
    expect(labels('@‸')).toContain('doc');
    expect(labels('@doc(‸')).toEqual(['"..."']);
    expect(labels('@doc("‸')).toEqual([]);
    expect(labels('@doc("a)" ‸')).toEqual([]);
    expect(labels('@doc("a)") entity ‸')).toEqual(expect.arrayContaining(['entity', 'String']));
    expect(labels('@doc("x") entity ‸')).toEqual(expect.arrayContaining(['entity', 'String']));
  });

  it('does not suggest the annotation currently being typed or empty names', () => {
    expect(labels('@d‸')).toEqual(['doc']);
    expect(labels('@custom("x") @d‸')).toEqual(expect.arrayContaining(['custom', 'doc']));
    expect(labels('@custom("x") @d‸')).not.toContain('d');
    expect(labels('@‸')).not.toContain('');
    expect(labels('type ‸')).not.toContain('');
    expect(labels('entity ‸')).not.toContain('');

    expect(collectDeclaredAnnotations('@custom("x")\n@')).toEqual(['custom', 'doc']);
    expect(collectDeclaredAnnotations('@d')).not.toContain('');
    expect(collectDeclaredNames('type ').commonTypes).toEqual([]);
    expect(collectDeclaredNames('entity U; type ').entities.map((entity) => entity.name)).toEqual([
      'U',
    ]);
    expect(collectDeclaredNames('entity U; type ').commonTypes).toEqual([]);
  });

  it('offers entity-only names in appliesTo principal/resource and record/common for context', () => {
    expect(
      labels('entity User {}\ntype Ctx = {};\naction "read" appliesTo { principal: ‸'),
    ).toEqual(['User']);
    expect(
      labels('entity User {}\ntype Ctx = {};\naction "read" appliesTo { principal: [‸'),
    ).toEqual(['User']);
    expect(labels('entity User {}\ntype Ctx = {};\naction "read" appliesTo { resource: ‸')).toEqual(
      ['User'],
    );
    expect(labels('entity User {}\ntype Ctx = {};\naction "read" appliesTo { context: ‸')).toEqual([
      '{',
      'Ctx',
    ]);
    expect(
      labels('entity User {}\ntype Ctx = {};\naction "read" appliesTo { context: ‸'),
    ).not.toContain('User');

    expect(
      labels(
        'namespace B { entity Thing; } entity Root; namespace A { entity Local; action "r" appliesTo { principal: ‸',
      ),
    ).toEqual(expect.arrayContaining(['B::Thing', 'Local', 'Root']));

    expect(
      labels(
        'namespace B { type Remote = {}; } namespace A { type Local = {}; action "r" appliesTo { context: ‸',
      ),
    ).toEqual(['{', 'B::Remote', 'Local']);

    // Inside a context record, appliesTo keys and keywords are not suggested.
    expect(labels('action "read" appliesTo { context: { ‸')).toEqual([]);
    expect(labels('action "read" appliesTo { context: { a: String, ‸')).toEqual([]);
    const contextAttrType = labels('action "read" appliesTo { context: { a: ‸');
    expect(contextAttrType).toEqual(expect.arrayContaining(['String', 'Long', 'Set']));
    expect(contextAttrType).not.toContain('principal');
    expect(contextAttrType).not.toContain('entity');
  });

  it('filters declared appliesTo keys and stops after the block closes', () => {
    expect(labels('action "read" appliesTo { ‸')).toEqual(['principal', 'resource', 'context']);
    expect(labels('entity User; action "read" appliesTo { principal: User, ‸')).toEqual([
      'resource',
      'context',
    ]);
    expect(labels('action "read" appliesTo { context: { a: String }, ‸')).toEqual([
      'principal',
      'resource',
    ]);
    expect(labels('action "read" appliesTo { context: { a: String } ‸')).toEqual([]);
    expect(labels('action "read" appliesTo { principal: User ‸')).toEqual([]);
    expect(
      labels('entity U; action "read" appliesTo { principal: User, resource: U }‸'),
    ).not.toEqual(expect.arrayContaining(['principal', 'resource', 'context']));
  });

  it('handles external and namespace headers', () => {
    expect(labels('external ‸')).toEqual(['entity', 'action']);
    expect(labels('external e‸')).toEqual(['entity', 'action']);
    expect(labels('external t‸')).toEqual(['entity', 'action']);
    expect(labels('@doc("x") external ‸')).toEqual(['entity', 'action']);
    expect(labels('external entity U; external ‸')).toEqual(['entity', 'action']);
    // A real (if invalid) declaration after `external` is not a keyword slot,
    // and punctuation positions keep their structural completion context.
    expect(labels('external type X = String; ‸')).not.toEqual(['entity', 'action']);
    expect(labels('external : ‸')).toEqual(expect.arrayContaining(['String', 'Long']));
    expect(labels('namespace ‸')).toEqual([]);
    expect(labels('namespace App ‸')).toEqual([]);
    expect(labels('namespace App { ‸')).toEqual(
      expect.arrayContaining(['entity', 'action', 'type']),
    );
  });

  it('suggests action refs in action in-values and only action refs', () => {
    const valueItems = labels('action "read" {};\naction "write" in ‸');
    expect(valueItems).toEqual(expect.arrayContaining(['read', 'Action::"read"']));
    expect(valueItems).not.toContain('write');
    expect(valueItems).not.toContain('Action::"write"');

    const stringItems = labels('action "read" {};\naction "write" in ["‸');
    expect(stringItems).toEqual(['read']);
    expect(labels('action "read" {};\naction "write" in ["re‸')).toEqual(['read']);

    // A decoded newline makes the id require quoting, even in bare action refs.
    const newlineItems = labels('action "read\\n"; action "write" in [‸');
    expect(newlineItems).toContain('"read\\n"');
    expect(newlineItems).toContain('Action::"read\\n"');
    expect(newlineItems).not.toContain('read');
  });

  it('suggests action refs filtered by the action UID type already written', () => {
    expect(labels('action "read" {};\naction "write" in [Action::"‸')).toEqual(['read']);
    expect(labels('namespace App { action "read"; action "write" in [Action::"‸')).toEqual([
      'read',
    ]);
    expect(
      labels(
        'namespace Other { action "other"; }\naction "root";\nnamespace App { action "read"; action "write" in [Action::"‸',
      ),
    ).toEqual(['read', 'root']);
    expect(
      labels(
        'namespace Other { action "other"; }\naction "root";\nnamespace App { action "read"; action "write" in [Other::Action::"‸',
      ),
    ).toEqual(['other']);
    expect(
      labels(
        'action "root";\nnamespace App { action "read"; action "write"; action "r" in [App::Action::"‸',
      ),
    ).toEqual(['read', 'write']);
    expect(labels('action "root";\naction "write" in [Action::"‸')).toEqual(['root']);

    // Inserting an action UID string rewrites only the id, escaping when needed.
    const insertions = completionItems('action "read"; action "write" in [Action::"‸');
    expect(insertions.map((item) => item.insertText)).toEqual(['read']);
    const quoted = completionItems('action "g g"; action "x" in [Action::"‸');
    expect(quoted.map((item) => item.insertText)).toEqual(['g g']);
    const escaped = completionItems('action "a\\"b"; action "x" in [Action::"‸');
    expect(escaped.map((item) => item.insertText)).toEqual(['a\\"b']);
  });

  it('supports namespace-prefix action refs after :: and bare refs', () => {
    expect(labels('namespace B { action "w"; } namespace A { action "r" in [B::‸')).toEqual([
      'Action::"w"',
    ]);
    expect(labels('namespace B { action "w"; } namespace A { action "r" in [B::Action::‸')).toEqual(
      ['"w"'],
    );
    expect(
      labels('namespace B { action "w"; } namespace A { action "read"; action "r" in [A::‸'),
    ).toEqual(['Action::"read"']);
  });

  it('qualifies declared names by namespace (current/root unqualified, others qualified)', () => {
    const items = labels(
      'namespace B { entity Thing; type Remote = {}; } entity Root; type RootType = {}; namespace A { entity Local; type LocalType = {}; entity U { t: ‸',
    );
    expect(items).toEqual(
      expect.arrayContaining(['Local', 'LocalType', 'Root', 'RootType', 'B::Thing', 'B::Remote']),
    );
    expect(items).not.toContain('Thing');
    expect(items).not.toContain('Remote');

    const rootItems = labels('namespace B { entity Thing; } entity Root; entity U { t: ‸');
    expect(rootItems).toEqual(expect.arrayContaining(['Root', 'U', 'B::Thing']));
    expect(rootItems).not.toContain('Thing');

    // Current-namespace declaration shadows the root fallback name.
    const shadowed = labels('entity Thing; namespace A { entity Thing; entity U { t: ‸');
    expect(shadowed.filter((label) => label === 'Thing')).toHaveLength(1);

    // Same short name in different namespaces stays fully qualified and distinct.
    const distinct = labels(
      'namespace B { entity Thing; } namespace C { entity Thing; } namespace A { entity U { t: ‸',
    );
    expect(distinct).toEqual(expect.arrayContaining(['B::Thing', 'C::Thing']));
    expect(distinct).not.toContain('Thing');

    // Entity `in` and appliesTo use the same qualification rules.
    const inItems = labels(
      'namespace B { entity Thing; } entity Root; namespace A { entity Local; entity U in [‸',
    );
    expect(inItems).toEqual(expect.arrayContaining(['Local', 'Root', 'B::Thing']));
    expect(inItems).not.toContain('Thing');

    const prefixItems = labels('namespace B { entity Thing; } namespace A { entity U { t: B::‸');
    expect(prefixItems).toEqual(['Thing']);

    // Partially typed qualified names replace only the last segment.
    expect(labels('namespace App { entity User; } entity U { x: App::User‸')).toEqual(['User']);
    expect(labels('namespace B { entity Thing; } namespace A { entity U { t: B::Thing‸')).toEqual([
      'Thing',
    ]);
    expect(labels('entity U { x: __cedar::String‸')).toEqual([
      'String',
      'Long',
      'Bool',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    expect(labels('namespace B { action "w"; } namespace A { action "r" in [B::Action‸')).toEqual([
      'Action::"w"',
    ]);
  });

  it('dedupes qualified-prefix type names, preferring common types over entities', () => {
    const both = completionItems(
      'namespace B { entity Thing; type Thing = {}; } namespace A { entity U { t: B::‸',
    );
    expect(both.map((item) => item.label)).toEqual(['Thing']);
    expect(both[0]?.detail).toBe('common type');

    // Common-only and entity-only namespaces keep their respective details.
    const commonOnly = completionItems(
      'namespace B { type Thing = {}; } namespace A { entity U { t: B::‸',
    );
    expect(commonOnly[0]?.detail).toBe('common type');
    const entityOnly = completionItems(
      'namespace B { entity Thing; } namespace A { entity U { t: B::‸',
    );
    expect(entityOnly[0]?.detail).toBe('entity type');
  });

  it('includes linked schema names with the same namespace qualification', () => {
    const linked = normalizeCedarSchema({
      App: {
        commonTypes: { RemoteCtx: { type: 'Record', attributes: {} } },
        entityTypes: { Folder: { shape: { type: 'Record', attributes: {} } } },
        actions: {
          read: {
            appliesTo: { principalTypes: ['Folder'], resourceTypes: ['Folder'] },
          },
        },
      },
    });

    expect(labels('namespace App { entity User in [‸', linked)).toEqual(['Folder', 'User']);
    expect(labels('namespace App { entity User in [‸', linked)).not.toContain(
      'App::Action::"read"',
    );

    const typeLabels = labels('namespace App { entity User { x: ‸', linked);
    expect(typeLabels).toEqual(
      expect.arrayContaining(['Folder', 'RemoteCtx', 'User', 'String', '__cedar::String']),
    );
    expect(typeLabels).not.toContain('App::Folder');
    expect(typeLabels).not.toContain('App::RemoteCtx');

    expect(labels('namespace App { action "r" in [Action::"‸', linked)).toEqual(['read']);
    // From the root namespace, linked App names are qualified.
    expect(labels('entity U in [‸', linked)).toEqual(['App::Folder', 'U']);
    const rootTypeLabels = labels('entity U { x: ‸', linked);
    expect(rootTypeLabels).toEqual(expect.arrayContaining(['App::Folder', 'App::RemoteCtx', 'U']));
    expect(labels('action "r" in [‸', linked)).toEqual(['App::Action::"read"']);
  });

  it('filters linked action ids by the written action UID type', () => {
    const linked = normalizeCedarSchema({
      A: { actions: { read: {} } },
      B: { actions: { linkedB: {} } },
    });
    expect(labels('namespace A { action "read"; action "r" in [B::Action::"‸', linked)).toEqual([
      'linkedB',
    ]);
    expect(labels('namespace A { action "read"; action "r" in [A::Action::"‸', linked)).toEqual([
      'read',
    ]);
    expect(labels('namespace A { action "r" in [Action::"‸', linked)).toEqual(['read']);
  });

  it('uses visible labels for qualified action completion filterText and filtering', () => {
    const barePrefix = completionItems(
      'namespace B { action "w"; } namespace A { action "r" in [B‸',
    );
    const qualifiedOther = barePrefix.find((item) => item.label === 'B::Action::"w"');
    expect(qualifiedOther).toBeDefined();
    expect(qualifiedOther?.filterText).toBe('B::Action::"w"');
    expect(qualifiedOther?.insertText).toBe('B::Action::"w"');
    expect(filterMatches(qualifiedOther!, 'B')).toBe(true);

    const typePrefix = completionItems(
      'namespace B { action "w"; } namespace A { action "r" in [B::Action‸',
    );
    const remainderItem = typePrefix.find((item) => item.label === 'Action::"w"');
    expect(remainderItem).toBeDefined();
    expect(remainderItem?.filterText).toBe('Action::"w"');
    expect(remainderItem?.insertText).toBe('Action::"w"');
    expect(remainderItem?.range).toEqual(range);
    expect(filterMatches(remainderItem!, 'Action')).toBe(true);

    const afterScope = completionItems(
      'namespace B { action "w"; } namespace A { action "r" in [B::‸',
    );
    const remainderAfterScope = afterScope.find((item) => item.label === 'Action::"w"');
    expect(remainderAfterScope?.filterText).toBe('Action::"w"');

    const rootItems = completionItems('action "root"; namespace A { action "x" in [‸');
    const rootQualified = rootItems.find((item) => item.label === 'Action::"root"');
    expect(rootQualified?.filterText).toBe('Action::"root"');
    expect(rootQualified?.insertText).toBe('Action::"root"');
    expect(filterMatches(rootQualified!, 'Action')).toBe(true);

    const typedAction = completionItems('action "root"; namespace A { action "x" in [Action‸');
    const typedRootItem = typedAction.find((item) => item.label === 'Action::"root"');
    expect(typedRootItem).toBeDefined();
    expect(filterMatches(typedRootItem!, 'Action')).toBe(true);

    // Every action-in item filters by its own visible label.
    for (const item of completionItems(
      'action "root"; namespace A { action "read"; action "x" in [‸',
    )) {
      expect(item.filterText).toBe(item.label);
    }
  });

  it('does not offer shadowed or self-resolving root action UIDs in a namespace', () => {
    const selfShadow = labels('action "read"; namespace App { action "read" in [‸');
    expect(selfShadow).not.toContain('Action::"read"');
    expect(selfShadow).not.toContain('read');
    expect(selfShadow).not.toContain('App::Action::"read"');

    const shadowed = labels('action "read"; namespace App { action "read"; action "write" in [‸');
    expect(shadowed).toEqual(expect.arrayContaining(['read', 'App::Action::"read"']));
    expect(shadowed).not.toContain('Action::"read"');
    expect(shadowed).not.toContain('write');

    const rootFallback = labels('action "read"; namespace App { action "w" in [‸');
    expect(rootFallback).toEqual(expect.arrayContaining(['read', 'Action::"read"']));

    // The same current-namespace shadowing applies inside action UID strings.
    expect(labels('action "read"; namespace App { action "read" in [Action::"‸')).toEqual([]);
    expect(
      labels('action "read"; namespace App { action "read"; action "write" in [Action::"‸'),
    ).toEqual(['read']);
    expect(labels('action "read"; namespace App { action "w" in [Action::"‸')).toEqual(['read']);
  });

  it('completes nested action namespaces after an action namespace prefix', () => {
    expect(
      labels('namespace App::Sub { action "read"; } namespace App { action "w" in [App::‸'),
    ).toEqual(['Sub::Action::"read"']);
    expect(
      labels('namespace App::Sub { action "read"; } namespace App { action "w" in [App::Sub::‸'),
    ).toEqual(['Action::"read"']);
    expect(
      labels('namespace App::Sub { action "read"; } namespace App { action "w" in [App::Su‸'),
    ).toEqual(['Sub::Action::"read"']);
  });

  it('completes actions in namespaces whose final segment is Action', () => {
    // `App::Action` is a namespace here, so after `App::Action::` the remaining
    // `Action::"id"` reference must still be offered even though no action type
    // is exactly `App::Action`.
    const appAction =
      'namespace App::Action { action "read"; } namespace App { action "w" in [App::Action::‸';
    expect(labels(appAction)).toEqual(['Action::"read"']);
    expect(
      isValidSchema(
        'namespace App::Action { action "read"; } namespace App { action "w" in [App::Action::Action::"read"]; }',
      ),
    ).toBe(true);
    // Once the namespace's action type is written, normal id completion applies.
    expect(
      labels(
        'namespace App::Action { action "read"; } namespace App { action "w" in [App::Action::Action::‸',
      ),
    ).toEqual(['"read"']);

    // Deeper namespaces under `App::Action` keep their remaining path, and the
    // action being declared stays excluded from the namespace fallback.
    expect(
      labels(
        'namespace App::Action::Sub { action "read"; } namespace App { action "w" in [App::Action::‸',
      ),
    ).toEqual(['Sub::Action::"read"']);
    expect(
      isValidSchema(
        'namespace App::Action::Sub { action "read"; } namespace App { action "w" in [App::Action::Sub::Action::"read"]; }',
      ),
    ).toBe(true);
    expect(
      labels('namespace App::Action { action "read"; action "write" in [App::Action::‸'),
    ).toEqual(['Action::"read"']);

    // Other namespaces are not collected by the fallback.
    expect(
      labels(
        'namespace Other { action "other"; } namespace App::Action { action "read"; } namespace App { action "w" in [App::Action::‸',
      ),
    ).toEqual(['Action::"read"']);

    // A root namespace named `Action` behaves the same way: after `Action::`
    // the remainder is `Action::"read"` (completing `Action::Action::"read"`).
    expect(labels('namespace Action { action "read"; } action "w" in [Action::‸')).toEqual([
      'Action::"read"',
    ]);
    expect(
      isValidSchema('namespace Action { action "read"; } action "w" in [Action::Action::"read"];'),
    ).toBe(true);
    expect(labels('namespace Action { action "read"; } action "w" in [Action::Action::‸')).toEqual([
      '"read"',
    ]);
    // Root `Action` ids and the root namespace's remaining reference coexist.
    expect(
      labels('action "root"; namespace Action { action "read"; } action "w" in [Action::‸'),
    ).toEqual(['"root"', 'Action::"read"']);
    // Self entries stay excluded in both the unqualified and namespace forms.
    const selfAction = labels('namespace Action { action "read"; action "write" in [Action::‸');
    expect(selfAction).toContain('"read"');
    expect(selfAction).toContain('Action::"read"');
    expect(selfAction).not.toContain('"write"');
    expect(selfAction).not.toContain('Action::"write"');
    // The fallback also reaches a root namespace `Action` from another namespace.
    expect(
      labels('namespace Action { action "read"; } namespace App { action "w" in [Action::‸'),
    ).toEqual(['Action::"read"']);

    // Normal `NS::Action` matching is unchanged: no namespace fallback exists.
    expect(
      labels('namespace App { action "read"; } namespace Other { action "w" in [App::Action::‸'),
    ).toEqual(['"read"']);
    // When an action type and a namespace share the name, both remainders are
    // offered: the type's ids followed by the namespace's remaining reference.
    expect(
      labels(
        'namespace App { action "read"; } namespace App::Action { action "x"; } namespace Other { action "w" in [App::Action::‸',
      ),
    ).toEqual(['"read"', 'Action::"x"']);
  });

  it('does not complete immediately after a closed string, list, or record token', () => {
    for (const text of [
      'action "read" {};\naction "w" in [Action::"read"‸]',
      'action "read" {};\naction "w" in [Action::"read"‸',
      'action "read" {};\naction "w" in ["read"‸]',
      'action "read" {};\naction "w" in ["read"‸',
      'action "read" {};\naction "w" in ["a"‸,',
      'action "read"‸; action "w";',
      'entity Color enum ["red"‸]',
      'entity Color enum ["red"‸];',
      '@doc("x"‸',
      '@doc( /* c */ "x"‸',
    ]) {
      expect(labels(text), text).toEqual([]);
    }

    // Incomplete action UIDs and in-string completions are unchanged.
    expect(labels('action "read" {};\naction "write" in ["re‸')).toEqual(['read']);
    expect(labels('action "read" {};\naction "write" in [Action::"‸')).toEqual(['read']);
    expect(labels('action "read" {};\naction "w" in [Action::"‸')).toEqual(['read']);
  });

  it('treats a closed declaration record as declaration level and closed lists as finished', () => {
    for (const text of [
      'entity U { a: String }‸',
      'type C = { a: String }‸',
      'entity U tags { a: String }‸',
      'entity U { a: String }‸;',
    ]) {
      expect(labels(text), text).toEqual(expect.arrayContaining(['entity', 'type']));
    }
    // A nested record is still inside the enclosing record.
    expect(labels('entity U { a: { b: String }‸')).toEqual([]);
    // Closed appliesTo principal/resource lists must not receive another entity.
    expect(labels('action "r" appliesTo { principal: [U]‸')).toEqual([]);
    // `in [...]` lists at declaration level fall back to general completion.
    const entityIn = labels('entity U in [U]‸');
    expect(entityIn).toEqual(expect.arrayContaining(['entity', 'type']));
    expect(entityIn).not.toContain('Action::"U"');
    const actionIn = labels('action "w" in [Action::"a"]‸');
    expect(actionIn).toEqual(expect.arrayContaining(['entity', 'type']));
    expect(actionIn).not.toContain('Action::"a"');
  });

  it('only treats namespace as a header when it starts a declaration', () => {
    const attrType = labels('entity U { namespace: ‸');
    expect(attrType).toEqual(expect.arrayContaining(['String', 'Long', 'Set']));
    expect(attrType).not.toContain('namespace');

    const refType = labels('type namespace = String; entity U { a: namespace‸');
    expect(refType).toEqual(expect.arrayContaining(['String', 'namespace']));

    const afterAnnotation = labels('@namespace("x") entity ‸');
    expect(afterAnnotation).toEqual(expect.arrayContaining(['entity', 'String']));

    const actionIn = labels('action namespace; action "w" in [namespace‸');
    expect(actionIn).toEqual(expect.arrayContaining(['namespace', 'Action::"namespace"']));
    expect(actionIn).not.toContain('entity');
    expect(actionIn).not.toContain('String');

    // Real headers still complete as namespace-name (no suggestions).
    expect(labels('namespace ‸')).toEqual([]);
    expect(labels('namespace App::‸')).toEqual([]);
    expect(labels('@doc("x") namespace ‸')).toEqual([]);
    expect(labels('@doc namespace ‸')).toEqual([]);
    expect(labels('@doc namespace App { ‸')).toEqual(expect.arrayContaining(['entity', 'type']));
    expect(labels('namespace namespace‸')).toEqual([]);
  });

  it('treats comments between an annotation paren and the cursor as an unstarted argument', () => {
    expect(labels('@doc( // c\n‸')).toEqual(['"..."']);
    expect(labels('@doc( /* c */‸')).toEqual(['"..."']);
    expect(labels('@doc( /* c */   ‸')).toEqual(['"..."']);
    expect(labels('@doc( /* c */ "x"‸')).toEqual([]);
    expect(labels('@doc( /* c */ "x‸')).toEqual([]);
  });

  it('labels the winning declaration for cross-namespace shadowed type completions', () => {
    const localEntity = completionItems(
      'type Thing = { a: String }; namespace App { entity Thing; entity U { x: ‸',
    );
    const localEntityItems = localEntity.filter((item) => item.label === 'Thing');
    expect(localEntityItems).toHaveLength(1);
    expect(localEntityItems[0]?.detail).toBe('entity type');

    const localCommon = completionItems(
      'entity Thing; namespace App { type Thing = { a: String }; entity U { x: ‸',
    );
    expect(localCommon.find((item) => item.label === 'Thing')?.detail).toBe('common type');

    const rootCommon = completionItems('type Thing = { a: String }; entity Thing; entity U { x: ‸');
    expect(rootCommon.find((item) => item.label === 'Thing')?.detail).toBe('common type');

    const localCommonOverLocalEntity = completionItems(
      'namespace App { type Thing = { a: String }; entity Thing; entity U { x: ‸',
    );
    expect(localCommonOverLocalEntity.find((item) => item.label === 'Thing')?.detail).toBe(
      'common type',
    );
  });

  it('produces completion insertions that validate with cedar-wasm', () => {
    const entityBase =
      'namespace B { entity Thing; } entity Root; namespace A { entity Local; entity U in [%]; }';
    const entityLabels = labels(
      'namespace B { entity Thing; } entity Root; namespace A { entity Local; entity U in [‸',
    );
    expect(entityLabels).toEqual(expect.arrayContaining(['B::Thing', 'Local', 'Root']));
    for (const label of entityLabels) {
      expect(isValidSchema(entityBase.replace('%', label)), label).toBe(true);
    }

    const actionBase =
      'namespace B { action "w"; } action "root"; namespace A { action "read"; action "x" in [%]; }';
    const actionLabels = labels(
      'namespace B { action "w"; } action "root"; namespace A { action "read"; action "x" in [‸',
    );
    expect(actionLabels).toEqual(
      expect.arrayContaining([
        'read',
        'root',
        'A::Action::"read"',
        'Action::"root"',
        'B::Action::"w"',
      ]),
    );
    for (const label of actionLabels) {
      expect(isValidSchema(actionBase.replace('%', label)), label).toBe(true);
    }

    for (const id of labels(
      'action "root"; namespace A { action "read"; action "x" in [Action::"‸',
    )) {
      expect(
        isValidSchema(
          `action "root"; namespace A { action "read"; action "x" in [Action::"${id}"]; }`,
        ),
        id,
      ).toBe(true);
    }

    const typeBase =
      'namespace B { entity Thing; type Remote = {}; } entity Root; type RootType = {}; namespace A { entity Local; type LocalType = {}; entity U { x: % }; }';
    const typeLabels = labels(
      'namespace B { entity Thing; type Remote = {}; } entity Root; type RootType = {}; namespace A { entity Local; type LocalType = {}; entity U { x: ‸',
    );
    for (const label of [
      'String',
      'Long',
      'Bool',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
      '__cedar::String',
      '__cedar::Long',
      '__cedar::Bool',
      '__cedar::ipaddr',
      '__cedar::decimal',
      '__cedar::datetime',
      '__cedar::duration',
      'Local',
      'LocalType',
      'B::Thing',
      'B::Remote',
      'Root',
      'RootType',
    ]) {
      expect(typeLabels, label).toContain(label);
      expect(isValidSchema(typeBase.replace('%', label)), label).toBe(true);
    }

    const principalBase =
      'namespace B { entity Thing; } entity Root; namespace A { entity Local; action "r" appliesTo { principal: %, resource: Local }; }';
    const principalLabels = labels(
      'namespace B { entity Thing; } entity Root; namespace A { entity Local; action "r" appliesTo { principal: ‸',
    );
    for (const label of principalLabels) {
      expect(isValidSchema(principalBase.replace('%', label)), label).toBe(true);
    }

    const contextBase =
      'type Ctx = { a: String }; entity User; action "r" appliesTo { principal: User, resource: User, context: % };';
    for (const label of labels(
      'type Ctx = { a: String }; entity User; action "r" appliesTo { principal: User, resource: User, context: ‸',
    )) {
      if (label === '{') continue;
      expect(isValidSchema(contextBase.replace('%', label)), label).toBe(true);
    }
  });

  it('reads linked declaration lists only in contexts that use them', () => {
    const countingLinkedModel = (): {
      model: CedarSchemaModel;
      reads: { entities: number; commonTypes: number; actions: number };
    } => {
      const reads = { entities: 0, commonTypes: 0, actions: 0 };
      const model = {
        get entityTypes() {
          reads.entities += 1;
          return [];
        },
        get commonTypes() {
          reads.commonTypes += 1;
          return [];
        },
        get actions() {
          reads.actions += 1;
          return [];
        },
      } as unknown as CedarSchemaModel;
      return { model, reads };
    };

    // Contexts that never offer declared names do not touch the linked model.
    for (const text of [
      'entity U { ‸',
      'action "read" appliesTo { ‸',
      'namespace ‸',
      'external ‸',
      '@‸',
      '@doc(x‸',
      '@doc(‸',
    ]) {
      const { model, reads } = countingLinkedModel();
      completionItems(text, model);
      expect(reads, text).toEqual({ entities: 0, commonTypes: 0, actions: 0 });
    }

    // Each name context reads only the declaration kind it can suggest.
    const entityIn = countingLinkedModel();
    expect(labels('entity U in [‸', entityIn.model)).toEqual(expect.arrayContaining(['U']));
    expect(entityIn.reads).toEqual({ entities: 1, commonTypes: 0, actions: 0 });

    const contextType = countingLinkedModel();
    expect(labels('action "r" appliesTo { context: ‸', contextType.model)).toEqual(
      expect.arrayContaining(['{']),
    );
    expect(contextType.reads).toEqual({ entities: 0, commonTypes: 1, actions: 0 });

    const type = countingLinkedModel();
    labels('entity U { x: ‸', type.model);
    expect(type.reads).toEqual({ entities: 1, commonTypes: 1, actions: 0 });

    // Action contexts read only the linked actions, not declaration lists.
    const actionIn = countingLinkedModel();
    labels('action "r" in [‸', actionIn.model);
    expect(actionIn.reads).toEqual({ entities: 0, commonTypes: 0, actions: 1 });

    const actionString = countingLinkedModel();
    labels('action "r" in ["‸', actionString.model);
    expect(actionString.reads).toEqual({ entities: 0, commonTypes: 0, actions: 1 });
  });
});

describe('Cedar schema editor hover', () => {
  it('documents keywords and built-in types but not JSON-only types', () => {
    const hover = buildSchemaHover('entity', 2, 1, 7);
    expect(String(hover?.contents[0]?.value)).toContain('Declares an entity type');
    const typeHover = buildSchemaHover('String', 3, 5, 11);
    expect(String(typeHover?.contents[0]?.value)).toContain('Cedar string type');
    expect(buildSchemaHover('User', 3, 5, 9)).toBeNull();
    const comment = '// entity';
    expect(buildSchemaHover('entity', 1, 4, 10, comment, comment.indexOf('entity') + 1)).toBeNull();
    for (const jsonOnly of ['Record', 'Entity', 'Extension']) {
      expect(buildSchemaHover(jsonOnly, 1, 1, 5)).toBeNull();
    }
    expect(String(buildSchemaHover('__cedar::String', 1, 1, 15)?.contents[0]?.value)).toContain(
      'Fully-qualified Cedar string type',
    );
  });

  it('classifies keyword, type-reference, symbol, and annotation targets from the CST', () => {
    const text =
      'entity U { type: String, context: Long, entity: Bool };\n@doc("qv") entity V;\n@entity("y") entity W;';
    const classification = (needle: string, occurrence = 0, delta = 0): string =>
      classifySchemaHoverTarget(text, offsetOf(text, needle, occurrence, delta).offset, needle);

    // Declaration keyword vs attribute names that collide with keywords.
    expect(classification('entity', 0)).toBe('keyword');
    expect(classification('type', 0)).toBe('symbol');
    expect(classification('context', 0)).toBe('symbol');
    expect(classification('entity', 1)).toBe('symbol');
    expect(classification('String', 0)).toBe('type-reference');
    // `@doc` / `@entity` annotation names have no docs and are ignored; their
    // strings are inert too.
    expect(classification('doc', 0)).toBe('none');
    expect(classification('qv', 0)).toBe('none');
    expect(classification('entity', 2)).toBe('keyword');
    expect(classification('entity', 3)).toBe('none');
    // Regular keywords remain keywords.
    expect(classification('entity', 4)).toBe('keyword');
  });
});

describe('Cedar schema symbol hover', () => {
  const text = `namespace App {
  // User mention in a comment
  type Ctx = {
    photo: {
      file_size: Long,
    },
  };
  @doc("User docs")
  entity User {
    department: String,
    nickname?: String,
    profile: {
      bio: String,
    },
  };
  entity Color enum ["red", "blue"];
  entity ColorA, ColorB enum ["green", "blue"];
  action "read" appliesTo {
    principal: User,
    resource: User,
    context: Ctx,
  };
  action "write" in [App::Action::"read"];
}`;
  const model = normalizeCedarSchema({
    App: {
      commonTypes: {
        Ctx: {
          type: 'Record',
          attributes: {
            photo: {
              type: 'Record',
              attributes: { file_size: { type: 'Long' } },
            },
          },
        },
      },
      entityTypes: {
        User: {
          shape: {
            type: 'Record',
            attributes: {
              department: { type: 'String' },
              nickname: { type: 'String', required: false },
              profile: {
                type: 'Record',
                attributes: { bio: { type: 'String' } },
              },
            },
          },
        },
        Color: { enum: ['red', 'blue'] },
        ColorA: { enum: ['green', 'blue'] },
        ColorB: { enum: ['green', 'blue'] },
      },
      actions: {
        read: {
          appliesTo: {
            principalTypes: ['User'],
            resourceTypes: ['User'],
            context: { type: 'Ctx' },
          },
        },
        write: { memberOf: [{ type: 'App::Action', id: 'read' }] },
      },
    },
  });

  function existingHoverText(needle: string, occurrence = 0): string | undefined {
    return hoverMarkdown(text, needle, model, occurrence);
  }

  it('documents entities, common types, namespaces, attributes, and actions', () => {
    expect(existingHoverText('User', 2)).toContain('**Entity type** `App::User`');
    expect(existingHoverText('User', 2)).toContain('department');
    expect(existingHoverText('Ctx', 1)).toContain('**Common type** `App::Ctx`');
    expect(existingHoverText('Ctx', 1)).toContain('Record');
    expect(existingHoverText('App')).toContain('**Namespace** `App`');
    expect(existingHoverText('App')).toContain('App::User');
    expect(existingHoverText('App')).toContain('App::Action::"read"');
    expect(existingHoverText('department')).toContain('**Attribute** `department`');
    expect(existingHoverText('department')).toContain('String');
    expect(existingHoverText('nickname')).toContain('**Attribute** `nickname`');
    expect(existingHoverText('nickname')).toContain('Optional attribute');
    expect(existingHoverText('bio')).toContain('**Attribute** `bio`');
    expect(existingHoverText('read')).toContain('**Action** `App::Action::"read"`');
    expect(existingHoverText('read', 1)).toContain('**Action** `App::Action::"read"`');
    expect(existingHoverText('red')).toContain('**Enum value** `red`');
    expect(existingHoverText('red')).toContain('App::Color');
    expect(existingHoverText('red')).toContain('blue');
    expect(existingHoverText('green')).toContain('**Enum value** `green`');
    // Multi-name enum declarations share one enum list; the first declared
    // name wins (matching attribute hover). Hovering a name resolves that name.
    expect(existingHoverText('green')).toContain('App::ColorA');
    expect(existingHoverText('ColorA')).toContain('**Entity type** `App::ColorA`');
    expect(existingHoverText('ColorB')).toContain('**Entity type** `App::ColorB`');
  });

  it('does not document comments, annotation strings, or unknown names', () => {
    expect(existingHoverText('User', 0)).toBeUndefined();
    expect(existingHoverText('User docs')).toBeUndefined();
    expect(
      buildSchemaSymbolHover(model, text, {
        offset: text.indexOf('MissingWord'),
        word: 'MissingWord',
        lineNumber: 1,
        startColumn: 1,
        endColumn: 12,
      }),
    ).toBeNull();
  });

  it('resolves unqualified and bare action refs current-namespace first then root', () => {
    const unqualified =
      'namespace App { entity User; action "read" appliesTo { principal: User, resource: User }; action "write" in [Action::"read"]; }';
    const unqualifiedModel = modelFromSchema(unqualified);
    expect(hoverMarkdown(unqualified, 'read', unqualifiedModel, 1)).toContain(
      '**Action** `App::Action::"read"`',
    );

    const bare =
      'namespace App { entity User; action "read" appliesTo { principal: User, resource: User }; action "write" in [read]; }';
    const bareModel = modelFromSchema(bare);
    expect(hoverMarkdown(bare, 'read', bareModel, 1)).toContain('**Action** `App::Action::"read"`');
    expect(classifySchemaHoverTarget(bare, offsetOf(bare, 'read', 1).offset, 'read')).toBe(
      'symbol',
    );

    const bareString =
      'namespace App { entity User; action "read" appliesTo { principal: User, resource: User }; action "write" in ["read"]; }';
    expect(hoverMarkdown(bareString, 'read', modelFromSchema(bareString), 1)).toContain(
      '**Action** `App::Action::"read"`',
    );

    const rootFallback =
      'action "read" appliesTo { principal: User, resource: User }; entity User;\nnamespace App { action "write" in [read]; }';
    expect(hoverMarkdown(rootFallback, 'read', modelFromSchema(rootFallback), 1)).toContain(
      '**Action** `Action::"read"`',
    );

    const currentFirst =
      'action "read"; namespace App { action "read"; action "write" in [read]; }';
    expect(hoverMarkdown(currentFirst, 'read', modelFromSchema(currentFirst), 2)).toContain(
      '**Action** `App::Action::"read"`',
    );

    const qualifiedOther =
      'namespace B { action "w"; } namespace A { action "r" in [B::Action::"w"]; }';
    expect(hoverMarkdown(qualifiedOther, 'w', modelFromSchema(qualifiedOther), 1)).toContain(
      '**Action** `B::Action::"w"`',
    );

    const qualifiedCurrent =
      'action "root"; namespace App { action "read"; action "w" in [App::Action::"read"]; }';
    expect(hoverMarkdown(qualifiedCurrent, 'read', modelFromSchema(qualifiedCurrent), 1)).toContain(
      '**Action** `App::Action::"read"`',
    );

    // Declaration-style action ids hover like references.
    const declaration = 'namespace App { action "read"; }';
    expect(hoverMarkdown(declaration, 'read', modelFromSchema(declaration), 0)).toContain(
      '**Action** `App::Action::"read"`',
    );
  });

  it('resolves type references by position (entity, context, other) like Cedar', () => {
    // Entity positions (`appliesTo` principal/resource, entity `in`) resolve
    // entity types only, even when a root common type shares the short name.
    const entityPositions =
      'type Thing = { a: String }; entity Thing; entity U; action "r" appliesTo { principal: Thing, resource: Thing }; entity V in [Thing];';
    const entityModel = modelFromSchema(entityPositions);
    expect(hoverMarkdown(entityPositions, 'Thing', entityModel, 2)).toContain(
      '**Entity type** `Thing`',
    );
    expect(hoverMarkdown(entityPositions, 'Thing', entityModel, 4)).toContain(
      '**Entity type** `Thing`',
    );

    // Direct `context:` resolves common types only (root common beats local entity).
    const contextText =
      'type Thing = { a: String }; namespace App { entity Thing; entity U; action "r" appliesTo { principal: Thing, resource: Thing, context: Thing }; }';
    const contextModel = modelFromSchema(contextText);
    expect(hoverMarkdown(contextText, 'Thing', contextModel, 2)).toContain(
      '**Entity type** `App::Thing`',
    );
    expect(hoverMarkdown(contextText, 'Thing', contextModel, 4)).toContain(
      '**Common type** `Thing`',
    );

    // A local common type beats a root entity type in direct context position.
    const localCommonContext =
      'entity Thing; namespace App { type Thing = { a: String }; entity U; action "r" appliesTo { principal: U, resource: U, context: Thing }; }';
    expect(
      hoverMarkdown(localCommonContext, 'Thing', modelFromSchema(localCommonContext), 2),
    ).toContain('**Common type** `App::Thing`');

    // Other type positions: local common → local entity → root common → root entity.
    const localEntityNested =
      'type Thing = { a: String }; namespace App { entity Thing; entity U { x: Thing }; }';
    expect(
      hoverMarkdown(localEntityNested, 'Thing', modelFromSchema(localEntityNested), 2),
    ).toContain('**Entity type** `App::Thing`');

    const localCommonNested =
      'namespace App { type Thing = { a: String }; entity Thing; entity U { x: Thing }; }';
    expect(
      hoverMarkdown(localCommonNested, 'Thing', modelFromSchema(localCommonNested), 2),
    ).toContain('**Common type** `App::Thing`');

    const rootCommonNested = 'type Thing = { a: String }; entity Thing; entity U { x: Thing };';
    expect(
      hoverMarkdown(rootCommonNested, 'Thing', modelFromSchema(rootCommonNested), 2),
    ).toContain('**Common type** `Thing`');

    // Entity `in` resolves entities only: a local common type does not shadow
    // the root entity type.
    const localCommonIn =
      'entity Thing; namespace App { type Thing = { a: String }; entity U in [Thing]; }';
    expect(hoverMarkdown(localCommonIn, 'Thing', modelFromSchema(localCommonIn), 2)).toContain(
      '**Entity type** `Thing`',
    );
  });

  it('resolves entity types inside context Set element types', () => {
    const setEntity = 'entity Foo; action "r" appliesTo { context: Set<Foo> };';
    const setEntityModel = modelFromSchema('entity Foo;');
    expect(hoverMarkdown(setEntity, 'Foo', setEntityModel, 1)).toContain('**Entity type** `Foo`');

    const setRecordEntity = 'entity Foo; action "r" appliesTo { context: Set<{ a: Foo }> };';
    expect(hoverMarkdown(setRecordEntity, 'Foo', setEntityModel, 1)).toContain(
      '**Entity type** `Foo`',
    );

    const setCommon = 'type Ctx = { a: String }; action "r" appliesTo { context: Set<Ctx> };';
    const setCommonModel = modelFromSchema('type Ctx = { a: String };');
    expect(hoverMarkdown(setCommon, 'Ctx', setCommonModel, 1)).toContain('**Common type** `Ctx`');

    // A direct `context:` type still resolves common types only, so an entity
    // reference in that position is not documented.
    const directEntity = 'entity Foo; action "r" appliesTo { context: Foo };';
    expect(hoverMarkdown(directEntity, 'Foo', setEntityModel, 1)).toBeUndefined();
  });

  it('documents action type words and namespace segments instead of whole paths', () => {
    const actionTypeText = 'action "read"; namespace App { action "w" in [Action::"read"]; }';
    const actionTypeModel = modelFromSchema(actionTypeText);
    expect(hoverMarkdown(actionTypeText, 'Action', actionTypeModel, 0)).toContain(
      '**Action type** `Action`',
    );
    expect(hoverMarkdown(actionTypeText, 'read', actionTypeModel, 1)).toContain(
      '**Action** `Action::"read"`',
    );

    const qualifiedText = 'namespace App { action "read"; action "w" in [App::Action::"read"]; }';
    const qualifiedModel = modelFromSchema(qualifiedText);
    expect(hoverMarkdown(qualifiedText, 'App::Action', qualifiedModel, 0, 0)).toContain(
      '**Namespace** `App`',
    );
    expect(hoverMarkdown(qualifiedText, 'App::Action', qualifiedModel, 0, 5)).toContain(
      '**Action type** `App::Action`',
    );

    const namespaceText = 'namespace App { entity User; entity X { u: App::User }; }';
    const namespaceModel = modelFromSchema(namespaceText);
    expect(hoverMarkdown(namespaceText, 'App::User', namespaceModel, 0, 0)).toContain(
      '**Namespace** `App`',
    );
    expect(hoverMarkdown(namespaceText, 'App::User', namespaceModel, 0, 5)).toContain(
      '**Entity type** `App::User`',
    );
    expect(hoverMarkdown(namespaceText, 'App', namespaceModel, 0)).toContain('**Namespace** `App`');
  });

  it('resolves unqualified Action type words to the referenced action type and rejects unknown types', () => {
    const currentNamespace = 'namespace App { action "read"; action "w" in [Action::"read"]; }';
    const currentHover = hoverMarkdown(
      currentNamespace,
      'Action',
      modelFromSchema(currentNamespace),
      0,
    );
    expect(currentHover).toContain('**Action type** `App::Action`');
    expect(currentHover).not.toContain('**Action type** `Action`');

    const rootFallback = 'action "read"; namespace App { action "w" in [Action::"read"]; }';
    expect(hoverMarkdown(rootFallback, 'Action', modelFromSchema(rootFallback), 0)).toContain(
      '**Action type** `Action`',
    );

    // Unknown ids fall back to the current namespace's `Action` type, then root.
    const unknownId = 'namespace App { action "read"; action "w" in [Action::"missing"]; }';
    const unknownIdModel = modelFromSchema('namespace App { action "read"; action "w"; }');
    expect(hoverMarkdown(unknownId, 'Action', unknownIdModel, 0)).toContain(
      '**Action type** `App::Action`',
    );
    const rootUnknownId = 'action "read"; namespace App { action "w" in [Action::"missing"]; }';
    const rootUnknownIdModel = modelFromSchema('action "read"; action "w";');
    expect(hoverMarkdown(rootUnknownId, 'Action', rootUnknownIdModel, 0)).toContain(
      '**Action type** `Action`',
    );

    // A qualified action type that does not exist must not show action docs.
    const unknownType = 'namespace App { action "read"; action "w" in [Foo::Action::"read"]; }';
    const knownModel = modelFromSchema('namespace App { action "read"; }');
    expect(
      buildSchemaSymbolHover(knownModel, unknownType, targetAt(unknownType, 'Action', 0)),
    ).toBeNull();
  });

  it('documents namespace prefixes and incomplete namespace paths', () => {
    const text = 'namespace App::Sub { entity U; } namespace A { entity X { u: App::Sub::U }; }';
    const model = modelFromSchema(text);
    const prefixHover = hoverMarkdown(text, 'App::Sub::U', model, 0, 0);
    expect(prefixHover).toContain('**Namespace prefix** `App`');
    expect(prefixHover).toContain('App::Sub');
    expect(prefixHover).not.toContain('**Entity type**');
    expect(hoverMarkdown(text, 'App::Sub::U', model, 0, 5)).toContain('**Namespace** `App::Sub`');
    expect(hoverMarkdown(text, 'App::Sub::U', model, 0, 10)).toContain(
      '**Entity type** `App::Sub::U`',
    );

    const header = 'namespace App::Sub { entity U; }';
    const headerModel = modelFromSchema(header);
    expect(hoverMarkdown(header, 'App::Sub', headerModel, 0, 0)).toContain(
      '**Namespace prefix** `App`',
    );
    expect(hoverMarkdown(header, 'App::Sub', headerModel, 0, 5)).toContain(
      '**Namespace** `App::Sub`',
    );

    // Incomplete `App::` / `App::Sub::` references treat the dangling prefix as
    // a namespace path rather than an entity/common type reference.
    const incompleteText =
      'namespace App::Sub { entity U; } namespace A { entity X { u: App:: }; }';
    const incompleteModel = modelFromSchema('namespace App::Sub { entity U; }');
    const incompletePrefix = hoverMarkdown(incompleteText, 'App:: ', incompleteModel, 0, 0);
    expect(incompletePrefix).toContain('**Namespace prefix** `App`');
    expect(incompletePrefix).toContain('App::Sub');
    expect(incompletePrefix).not.toContain('**Entity type**');

    const incompleteSubText =
      'namespace App::Sub { entity U; } namespace A { entity X { u: App::Sub:: }; }';
    expect(hoverMarkdown(incompleteSubText, 'App::Sub:: ', incompleteModel, 0, 5)).toContain(
      '**Namespace** `App::Sub`',
    );

    const incompleteActionText =
      'namespace App::Sub { action "read"; } namespace App { action "w" in [App::]; }';
    const actionModel = modelFromSchema('namespace App::Sub { action "read"; }');
    const incompleteActionHover = hoverMarkdown(incompleteActionText, 'App::]', actionModel, 0, 0);
    expect(incompleteActionHover).toContain('**Namespace prefix** `App`');
    expect(incompleteActionHover).not.toContain('**Action type**');
  });

  it('documents __cedar segments and qualified built-in/extension types', () => {
    const text = 'entity U { x: __cedar::String, y: __cedar::ipaddr };';
    const model = modelFromSchema(text);
    expect(hoverMarkdown(text, '__cedar', model, 0)).toContain('**Cedar built-in namespace**');
    expect(hoverMarkdown(text, 'String', model, 0)).toContain('Cedar string type');
    expect(hoverMarkdown(text, 'ipaddr', model, 0)).toContain('Cedar IP address extension type');
  });

  it('resolves attributes against their owning declaration rather than merging names', () => {
    const text = 'entity A { client: String };\nentity B { client?: Long };';
    const model = modelFromSchema(text);
    const required = hoverMarkdown(text, 'client', model, 0);
    expect(required).toContain('**Attribute** `client`');
    expect(required).toContain('Type: `String`');
    expect(required).not.toContain('Long');
    expect(required).not.toContain('Optional attribute');
    const optional = hoverMarkdown(text, 'client', model, 1);
    expect(optional).toContain('Type: `Long`');
    expect(optional).toContain('Optional attribute');
    expect(optional).not.toContain('String');
  });

  it('resolves shared multi-entity attributes to the first declared entity that carries them', () => {
    const text = 'entity A, B { shared: String, nested: { inner: Long } };';
    // Both declared names resolve: the first declared name wins.
    const bothModel = modelFromSchema(text);
    expect(hoverMarkdown(text, 'shared', bothModel, 0)).toContain('Type: `String`');
    expect(hoverMarkdown(text, 'inner', bothModel, 0)).toContain('Type: `Long`');

    // The first declared name is missing from the model (e.g. an external
    // entity): fall back to the next declared name that resolves.
    const secondOnlyModel = modelFromSchema('entity B { shared: Bool, nested: { inner: Bool } };');
    expect(hoverMarkdown(text, 'shared', secondOnlyModel, 0)).toContain('Type: `Bool`');
    expect(hoverMarkdown(text, 'inner', secondOnlyModel, 0)).toContain('Type: `Bool`');

    // The first declared name resolves but lacks the attribute: keep looking.
    const firstWithoutAttribute = modelFromSchema(
      'entity A { other: Long }; entity B { shared: Bool };',
    );
    expect(
      hoverMarkdown('entity A, B { shared: String };', 'shared', firstWithoutAttribute, 0),
    ).toContain('Type: `Bool`');

    // Tags paths ignore the entity shape and still fall through declared names.
    const tagsText = 'entity A, B tags { tag: String };';
    expect(hoverMarkdown(tagsText, 'tag', modelFromSchema(tagsText), 1)).toContain(
      'Type: `String`',
    );
    const tagsSecondOnly = modelFromSchema('entity B tags { tag: Bool };');
    expect(hoverMarkdown(tagsText, 'tag', tagsSecondOnly, 1)).toContain('Type: `Bool`');
  });

  it('supports string attribute names, annotations, action contexts, common types, and set records', () => {
    const stringAttrs = 'entity A { "name": String, "type": Long };\nentity B { type: Bool };';
    const stringModel = modelFromSchema(stringAttrs);
    expect(hoverMarkdown(stringAttrs, 'name', stringModel, 0)).toContain('**Attribute** `name`');
    expect(hoverMarkdown(stringAttrs, 'type', stringModel, 0)).toContain('Type: `Long`');
    expect(hoverMarkdown(stringAttrs, 'type', stringModel, 1)).toContain('Type: `Bool`');

    const annotated = 'entity U { @doc("attr docs") name: String };';
    const annotatedHover = hoverMarkdown(annotated, 'name', modelFromSchema(annotated), 0);
    expect(annotatedHover).toContain('**Attribute** `name`');
    expect(annotatedHover).toContain('Annotations:');
    expect(annotatedHover).toContain('attr docs');

    const contextText =
      'entity U; action "read" appliesTo { principal: U, resource: U, context: { photo: Long } };';
    expect(hoverMarkdown(contextText, 'photo', modelFromSchema(contextText), 0)).toContain(
      'Type: `Long`',
    );

    const commonText = 'type Ctx = { photo: { file_size: Long } }; entity U { c: Ctx };';
    const commonModel = modelFromSchema(commonText);
    expect(hoverMarkdown(commonText, 'file_size', commonModel, 0)).toContain('Type: `Long`');
    expect(hoverMarkdown(commonText, 'photo', commonModel, 0)).toContain('Record');

    const setText = 'entity U { xs: Set<{ a: String }> };';
    expect(hoverMarkdown(setText, 'a', modelFromSchema(setText), 0)).toContain('**Attribute** `a`');

    const setCommonText = 'type Inner = { a: String }; entity U { xs: Set<Inner> };';
    expect(hoverMarkdown(setCommonText, 'a', modelFromSchema(setCommonText), 0)).toContain(
      '**Attribute** `a`',
    );

    const tagsText = 'entity U tags { tag: String };';
    expect(hoverMarkdown(tagsText, 'tag', modelFromSchema(tagsText), 1)).toContain(
      '**Attribute** `tag`',
    );
  });

  it('keeps empty quoted attribute names in the positional attribute chain', () => {
    // Cedar accepts `""` as an attribute name; the CST records it as `attrs.name: ''`.
    const nestedEmpty = 'entity E { "": { a: String }, a: Long };';
    const nestedModel = modelFromSchema(nestedEmpty);
    // Hovering `a` resolves the nested attribute under `""`, not the top-level
    // sibling `a` that would line up if the empty segment were dropped.
    const nestedHover = hoverMarkdown(nestedEmpty, 'a', nestedModel, 0);
    expect(nestedHover).toContain('**Attribute** `a`');
    expect(nestedHover).toContain('Type: `String`');
    expect(nestedHover).not.toContain('Long');

    // The empty-name ancestor itself resolves.
    const ancestorHover = hoverMarkdown(nestedEmpty, '""', nestedModel, 0);
    expect(ancestorHover).toContain('**Attribute** ``');
    expect(ancestorHover).toContain('Record');

    // An empty-name leaf resolves directly.
    const emptyLeaf = 'entity E { "": String };';
    const emptyModel = modelFromSchema(emptyLeaf);
    const leafHover = hoverMarkdown(emptyLeaf, '""', emptyModel, 0);
    expect(leafHover).toContain('**Attribute** ``');
    expect(leafHover).toContain('Type: `String`');

    // Positional alignment: a model without the empty-name ancestor does not
    // fall back to the same-named root attribute.
    const rootOnlyModel = modelFromSchema('entity E { a: Long };');
    expect(hoverMarkdown(nestedEmpty, 'a', rootOnlyModel, 0)).toBeUndefined();

    // Shared `entity A, B` declarations still fall back to the next declared
    // name when the first entity is missing from the model.
    const sharedEmpty = 'entity A, B { "": { a: String } };';
    const secondOnlyModel = modelFromSchema('entity B { "": { a: String } };');
    expect(hoverMarkdown(sharedEmpty, 'a', secondOnlyModel, 0)).toContain('Type: `String`');

    // Mislabelled (non-string) attribute names are rejected, not coerced to
    // `''`; the remaining valid segments still resolve.
    const entityNameNode = {
      kind: 'entityName',
      span: { start: 0, end: 0 },
      text: 'E',
      children: [],
      attrs: { name: 'E' },
    };
    const invalidNamePath = [
      {
        kind: 'entityDecl',
        span: { start: 0, end: 0 },
        text: '',
        children: [entityNameNode],
        attrs: {},
      },
      {
        kind: 'attribute',
        span: { start: 0, end: 0 },
        text: '',
        children: [],
        attrs: { name: 42 },
      },
      {
        kind: 'attribute',
        span: { start: 0, end: 0 },
        text: '',
        children: [],
        attrs: { name: 'a' },
      },
    ] as unknown as CedarNode[];
    expect(resolveAttributeInPath(rootOnlyModel, invalidNamePath)?.name).toBe('a');
  });

  it('documents enum values by their decoded string token and rejects unknown values', () => {
    const text = 'entity Color enum ["hello world", "a\\"b"];';
    const model = modelFromSchema(text);
    const spaced = hoverMarkdown(text, 'hello world', model, 0);
    expect(spaced).toContain('**Enum value** `hello world`');
    expect(spaced).toContain('Entity type: `Color`');
    const escaped = hoverMarkdown(text, 'a\\"b', model, 0);
    expect(escaped).toContain('**Enum value** `a"b`');

    const mismatchText = 'entity Color enum ["red", "pink"];';
    const knownOnly = normalizeCedarSchema({
      '': { entityTypes: { Color: { enum: ['red', 'blue'] } }, actions: {} },
    });
    expect(hoverMarkdown(mismatchText, 'red', knownOnly, 0)).toContain('**Enum value** `red`');
    expect(hoverMarkdown(mismatchText, 'pink', knownOnly, 0)).toBeUndefined();
  });

  it('keeps symbols ahead of static docs for keyword-named attributes, annotations, and shadowed types', () => {
    const keywordAttrs = 'entity U { type: String, context: Long, entity: Bool };';
    const keywordModel = modelFromSchema(keywordAttrs);
    expect(hoverMarkdown(keywordAttrs, 'type', keywordModel, 0)).toContain('Type: `String`');
    expect(hoverMarkdown(keywordAttrs, 'context', keywordModel, 0)).toContain('Type: `Long`');
    expect(hoverMarkdown(keywordAttrs, 'entity', keywordModel, 1)).toContain('Type: `Bool`');
    for (const [name, occurrence] of [
      ['type', 0],
      ['context', 0],
      ['entity', 1],
    ] as const) {
      expect(
        classifySchemaHoverTarget(
          keywordAttrs,
          offsetOf(keywordAttrs, name, occurrence).offset,
          name,
        ),
      ).toBe('symbol');
    }

    const commonDoc = 'type doc = { a: String };\n@doc("x") entity U;';
    const commonDocModel = modelFromSchema(commonDoc);
    expect(hoverMarkdown(commonDoc, 'doc', commonDocModel, 0)).toContain('**Common type** `doc`');
    // The annotation name must not resolve to the same-named common type, and
    // is classified `none` so the provider skips symbol/model resolution.
    expect(hoverMarkdown(commonDoc, 'doc', commonDocModel, 1)).toBeUndefined();
    expect(classifySchemaHoverTarget(commonDoc, offsetOf(commonDoc, 'doc', 1).offset, 'doc')).toBe(
      'none',
    );

    const annotationEntity = '@entity("x") entity V;';
    const annotationModel = modelFromSchema(annotationEntity);
    expect(
      classifySchemaHoverTarget(
        annotationEntity,
        offsetOf(annotationEntity, 'entity', 0).offset,
        'entity',
      ),
    ).toBe('none');
    expect(hoverMarkdown(annotationEntity, 'entity', annotationModel, 0)).toBeUndefined();
    // Static keyword docs exist for `entity`; the `none` classification above is
    // what prevents them from answering the annotation name.
    expect(buildSchemaHover('entity', 1, 1, 7)).not.toBeNull();

    const entityString = 'entity String; entity U { x: String };';
    const entityStringModel = modelFromSchema(entityString);
    expect(hoverMarkdown(entityString, 'String', entityStringModel, 0)).toContain(
      '**Entity type** `String`',
    );
    expect(hoverMarkdown(entityString, 'String', entityStringModel, 1)).toContain(
      '**Entity type** `String`',
    );

    const shadowedPrimitive = '@doc("x") entity String { groups: Set<__cedar::String> };';
    const shadowedModel = modelFromSchema(shadowedPrimitive);
    expect(hoverMarkdown(shadowedPrimitive, 'String', shadowedModel, 0)).toContain(
      '**Entity type** `String`',
    );
    expect(hoverMarkdown(shadowedPrimitive, 'String', shadowedModel, 1)).toContain(
      'Cedar string type',
    );

    const commonIpaddr =
      'type ipaddr = { repr: String }; entity U { ip: ipaddr, raw: __cedar::ipaddr };';
    const ipaddrModel = modelFromSchema(commonIpaddr);
    expect(hoverMarkdown(commonIpaddr, 'ipaddr', ipaddrModel, 0)).toContain(
      '**Common type** `ipaddr`',
    );
    expect(hoverMarkdown(commonIpaddr, 'ipaddr', ipaddrModel, 1)).toContain(
      '**Common type** `ipaddr`',
    );
    expect(hoverMarkdown(commonIpaddr, 'ipaddr', ipaddrModel, 2)).toContain(
      'Cedar IP address extension type',
    );

    const commonVsAttr = 'type Name = { a: String }; entity U { Name: String };';
    const commonVsAttrModel = modelFromSchema(commonVsAttr);
    expect(hoverMarkdown(commonVsAttr, 'Name', commonVsAttrModel, 0)).toContain(
      '**Common type** `Name`',
    );
    expect(hoverMarkdown(commonVsAttr, 'Name', commonVsAttrModel, 1)).toContain(
      '**Attribute** `Name`',
    );

    const entityVsAttr = 'entity Name; entity U { Name: Long };';
    const entityVsAttrModel = modelFromSchema(entityVsAttr);
    expect(hoverMarkdown(entityVsAttr, 'Name', entityVsAttrModel, 0)).toContain(
      '**Entity type** `Name`',
    );
    expect(hoverMarkdown(entityVsAttr, 'Name', entityVsAttrModel, 1)).toContain(
      '**Attribute** `Name`',
    );
  });

  it('resolves enum values against the declaration under the cursor', () => {
    const separate = 'entity A enum ["red"]; entity B enum ["red"];';
    const separateModel = modelFromSchema(separate);
    expect(hoverMarkdown(separate, 'red', separateModel, 0)).toContain('Entity type: `A`');
    expect(hoverMarkdown(separate, 'red', separateModel, 1)).toContain('Entity type: `B`');

    // Multi-name declarations share one enum list: the first declared name
    // wins when it resolves, while entity-name hover still resolves the
    // hovered name.
    const multi = 'entity A, B enum ["red"];';
    const multiModel = modelFromSchema(multi);
    expect(hoverMarkdown(multi, 'red', multiModel, 0)).toContain('Entity type: `A`');
    expect(hoverMarkdown(multi, 'A', multiModel, 0)).toContain('**Entity type** `A`');
    expect(hoverMarkdown(multi, 'B', multiModel, 0)).toContain('**Entity type** `B`');

    // If the first declared name is unresolved (e.g. an external entity), or
    // resolves without the hovered value, fall through to the next declared
    // name that carries it.
    const secondOnly = normalizeCedarSchema({
      '': { entityTypes: { B: { enum: ['red'] } }, actions: {} },
    });
    expect(hoverMarkdown(multi, 'red', secondOnly, 0)).toContain('Entity type: `B`');

    const firstWithoutEnum = normalizeCedarSchema({
      '': {
        entityTypes: {
          A: { shape: { type: 'Record', attributes: {} } },
          B: { enum: ['red'] },
        },
        actions: {},
      },
    });
    expect(hoverMarkdown(multi, 'red', firstWithoutEnum, 0)).toContain('Entity type: `B`');

    const firstMissingValue = normalizeCedarSchema({
      '': {
        entityTypes: { A: { enum: ['blue'] }, B: { enum: ['red'] } },
        actions: {},
      },
    });
    expect(hoverMarkdown(multi, 'red', firstMissingValue, 0)).toContain('Entity type: `B`');
  });

  it('resolves entity-only references to entity declarations, never built-in types', () => {
    const actionText =
      'entity String; action "read" appliesTo { principal: String, resource: String };';
    const actionModel = modelFromSchema(actionText);
    expect(hoverMarkdown(actionText, 'String', actionModel, 1)).toContain(
      '**Entity type** `String`',
    );
    expect(hoverMarkdown(actionText, 'String', actionModel, 2)).toContain(
      '**Entity type** `String`',
    );

    const parentText = 'entity String; entity Child in [String];';
    expect(hoverMarkdown(parentText, 'String', modelFromSchema(parentText), 1)).toContain(
      '**Entity type** `String`',
    );

    // Built-in/extension names have no meaning at entity-only positions,
    // whether written bare or explicitly `__cedar::`-qualified.
    const knownModel = modelFromSchema('entity U;');
    expect(
      hoverMarkdown(
        'action "read" appliesTo { principal: String, resource: String };',
        'String',
        knownModel,
        0,
      ),
    ).toBeUndefined();
    expect(hoverMarkdown('entity Child in [String];', 'String', knownModel, 0)).toBeUndefined();
    expect(
      hoverMarkdown('entity Child in [__cedar::String];', 'String', knownModel, 0),
    ).toBeUndefined();
  });

  it('treats dangling action-reference prefixes structurally, even names ending in Action', () => {
    // `BasicAction::` is a namespace path, not the root `Action` type.
    const prefixed = 'namespace BasicAction { action "read"; } action "w" in [BasicAction::];';
    const prefixedModel = modelFromSchema('namespace BasicAction { action "read"; } action "w";');
    const prefixedHover = hoverMarkdown(prefixed, 'BasicAction', prefixedModel, 1);
    expect(prefixedHover).toContain('**Namespace** `BasicAction`');
    expect(prefixedHover).not.toContain('**Action type**');

    // An unknown dangling prefix gets no action-type fallback.
    const unknown = 'action "read"; namespace A { action "w" in [BasicAction::]; }';
    expect(
      hoverMarkdown(unknown, 'BasicAction', modelFromSchema('action "read";'), 0),
    ).toBeUndefined();

    // `App::` still resolves as a namespace path when it exists.
    const nested = 'namespace App::Sub { action "read"; } namespace A { action "w" in [App::]; }';
    const nestedModel = modelFromSchema('namespace App::Sub { action "read"; }');
    expect(hoverMarkdown(nested, 'App', nestedModel, 1)).toContain('**Namespace prefix** `App`');

    // `Action::` keeps its unqualified action-type docs (current → root).
    const actionPrefix = 'namespace App { action "read"; action "w" in [Action::]; }';
    const actionPrefixModel = modelFromSchema(
      'namespace App { action "read"; action "w" in [Action::"read"]; }',
    );
    expect(hoverMarkdown(actionPrefix, 'Action', actionPrefixModel, 0)).toContain(
      '**Action type** `App::Action`',
    );
    const rootActionPrefix = 'action "read"; namespace App { action "w" in [Action::]; }';
    expect(
      hoverMarkdown(rootActionPrefix, 'Action', modelFromSchema('action "read";'), 0),
    ).toContain('**Action type** `Action`');
  });

  it('treats only the namespace header path as namespace names when the block brace is missing', () => {
    const text = 'namespace App entity U;';
    const model = normalizeCedarSchema({
      App: {
        entityTypes: { U: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    });
    expect(hoverMarkdown(text, 'App', model, 0)).toContain('**Namespace** `App`');
    expect(hoverMarkdown(text, 'U', model, 0)).toContain('**Entity type** `App::U`');
    expect(hoverMarkdown(text, 'entity', model, 0)).toBeUndefined();

    const nested = 'namespace App::Sub entity U;';
    const nestedModel = normalizeCedarSchema({
      'App::Sub': {
        entityTypes: { U: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    });
    expect(hoverMarkdown(nested, 'Sub', nestedModel, 0)).toContain('**Namespace** `App::Sub`');
    expect(hoverMarkdown(nested, 'entity', nestedModel, 0)).toBeUndefined();
  });

  it('resolves target classes and symbol nodes through the shared CST resolver', () => {
    const text = [
      'namespace App {',
      '  type Ctx = { photo: String };',
      '  entity User { name: String, color: Color };',
      '  entity Color enum ["red"];',
      '  action "read" appliesTo { principal: User, resource: User, context: Ctx };',
      '  action "write" in [App::Action::"read"];',
      '}',
    ].join('\n');
    const document = parseSchema(text);
    const cases: Array<[string, number, string, string | undefined]> = [
      ['User', 0, 'symbol', 'entityName'],
      ['Ctx', 0, 'symbol', 'commonTypeName'],
      ['photo', 0, 'symbol', 'attribute'],
      ['Color', 1, 'symbol', 'entityName'],
      ['red', 0, 'symbol', 'enumValue'],
      ['read', 0, 'symbol', 'actionId'],
      ['read', 1, 'symbol', 'actionRef'],
      ['Action', 0, 'symbol', 'actionRef'],
      ['App', 0, 'symbol', 'namespaceName'],
      ['String', 0, 'type-reference', 'reference'],
      ['User', 1, 'type-reference', 'reference'],
      ['entity', 0, 'keyword', undefined],
    ];
    for (const [needle, occurrence, targetClass, symbolKind] of cases) {
      const { offset } = offsetOf(text, needle, occurrence);
      const resolution = resolveSchemaHoverTarget(document, offset, needle);
      expect(resolution.targetClass, `${needle}#${occurrence}`).toBe(targetClass);
      expect(resolution.symbol?.kind, `${needle}#${occurrence}`).toBe(symbolKind);
      // Classification is the same walk's answer, so the two cannot drift.
      expect(classifySchemaHoverTarget(text, offset, needle)).toBe(targetClass);
    }

    // String action references carry the string-token context the hover
    // builder needs to choose reference-id hover over word-segment hover.
    const stringRef = resolveSchemaHoverTarget(document, offsetOf(text, 'read', 1).offset, 'read');
    expect(stringRef.symbol).toMatchObject({ kind: 'actionRef', stringToken: true });

    // Annotation names and values remain inert.
    const annotationText = '@doc("User docs") entity User;';
    const annotationDocument = parseSchema(annotationText);
    expect(
      resolveSchemaHoverTarget(annotationDocument, offsetOf(annotationText, 'doc').offset, 'doc'),
    ).toMatchObject({ targetClass: 'none' });
    expect(
      resolveSchemaHoverTarget(
        annotationDocument,
        offsetOf(annotationText, 'User docs').offset,
        'User docs',
      ),
    ).toMatchObject({ targetClass: 'none' });
  });

  it('reuses the declaration lookup for the same schema model', () => {
    const lookup = schemaTypeNameLookupFromModel(model);
    expect(schemaTypeNameLookupFromModel(model)).toBe(lookup);
    expect(schemaTypeNameLookupFromModel(modelFromSchema('entity Other;'))).not.toBe(lookup);
  });
});

describe('Cedar schema hover provider', () => {
  interface HoverProvider {
    provideHover: (
      model: never,
      position: { lineNumber: number; column: number },
      token?: never,
    ) => PromiseLike<{ contents: Array<{ value: string }> } | null>;
  }

  function createHoverModel(text: string) {
    const model = {
      value: text,
      version: 1,
      disposed: false,
      getValue: () => model.value,
      getVersionId: () => model.version,
      isDisposed: () => model.disposed,
      getOffsetAt: (position: { column: number }) => position.column - 1,
      getWordAtPosition: (position: { lineNumber: number; column: number }) => {
        const line = model.value.split('\n')[position.lineNumber - 1] ?? '';
        let start = position.column - 1;
        while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1] ?? '')) start -= 1;
        let end = position.column - 1;
        while (end < line.length && /[A-Za-z0-9_]/.test(line[end] ?? '')) end += 1;
        return { word: line.slice(start, end), startColumn: start + 1, endColumn: end + 1 };
      },
    };
    return model;
  }

  function createHoverProvider(
    describeSchema: (
      schema: unknown,
      linkedSchemas?: unknown[],
    ) => Promise<Record<string, unknown> | null>,
    linkedSchemas: SchemaInput[] = [],
  ): {
    bind: (model: ReturnType<typeof createHoverModel>) => void;
    hover: HoverProvider;
  } {
    let hover: HoverProvider | undefined;
    const monaco = {
      languages: {
        CompletionItemKind: kinds,
        registerCompletionItemProvider: () => ({ dispose: () => {} }),
        registerHoverProvider: (language: string, provider: unknown) => {
          if (language === 'cedarschema') hover = provider as HoverProvider;
          return { dispose: () => {} };
        },
      },
    };
    ensureCedarSchemaIntelligenceRegistered(monaco as never);
    if (!hover) throw new Error('hover provider was not registered');
    return {
      bind: (model) =>
        bindSchemaIntelligence(model as never, {
          getSchema: () => undefined,
          getLinkedSchemas: () => linkedSchemas,
          getService: () =>
            ({
              getSnapshot: () => ({ isReady: true }),
              describeSchema,
            }) as never,
          isEnabled: () => true,
        }),
      hover,
    };
  }

  it('keeps static built-in type docs when an invalid schema yields no model', async () => {
    const text = 'entity U { s: String';
    const model = createHoverModel(text);
    const { bind, hover } = createHoverProvider(async () => null);
    bind(model);
    const result = await hover.provideHover(
      model as never,
      { lineNumber: 1, column: text.indexOf('String') + 1 },
      undefined,
    );
    expect(result).not.toBeNull();
    expect(result?.contents[0]?.value).toContain('Cedar string type');
  });

  it('suppresses static built-in docs for unresolved foreign-qualified type references', async () => {
    const foreignCases = [
      ['entity U { s: App::String };', 'String'],
      ['entity U { s: App::ipaddr };', 'ipaddr'],
      ['entity U { s: Other::Bool };', 'Bool'],
    ] as const;

    // An invalid schema yields no model, so only a bare-word static fallback
    // could wrongly answer with the built-in docs for the final segment.
    const invalidProvider = createHoverProvider(async () => null);
    for (const [text, word] of foreignCases) {
      const model = createHoverModel(text);
      invalidProvider.bind(model);
      await expect(
        invalidProvider.hover.provideHover(
          model as never,
          { lineNumber: 1, column: text.indexOf(word) + 1 },
          undefined,
        ),
      ).resolves.toBeNull();
    }

    // A model that does not declare the foreign name must not fall back either.
    let calls = 0;
    const text = foreignCases[0][0];
    const model = createHoverModel(text);
    const modelProvider = createHoverProvider(async () => {
      calls += 1;
      return schemaResult('entity U;').json as Record<string, unknown>;
    });
    modelProvider.bind(model);
    await expect(
      modelProvider.hover.provideHover(
        model as never,
        { lineNumber: 1, column: text.indexOf('String') + 1 },
        undefined,
      ),
    ).resolves.toBeNull();
    expect(calls).toBe(1);
  });

  it('keeps built-in docs for bare and __cedar-qualified types and resolves declared foreign types', async () => {
    const builtinProvider = createHoverProvider(async () => null);
    for (const [text, word] of [
      ['entity U { s: String };', 'String'],
      ['entity U { s: __cedar::String };', 'String'],
    ] as const) {
      const model = createHoverModel(text);
      builtinProvider.bind(model);
      const result = await builtinProvider.hover.provideHover(
        model as never,
        { lineNumber: 1, column: text.indexOf(word) + 1 },
        undefined,
      );
      expect(result?.contents[0]?.value).toContain('Cedar string type');
    }

    const declaredText = 'namespace App { entity String; } entity U { s: App::String };';
    const declaredModel = createHoverModel(declaredText);
    const declaredProvider = createHoverProvider(
      async () => schemaResult(declaredText).json as Record<string, unknown>,
    );
    declaredProvider.bind(declaredModel);
    const declaredResult = await declaredProvider.hover.provideHover(
      declaredModel as never,
      { lineNumber: 1, column: declaredText.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(declaredResult?.contents[0]?.value).toContain('**Entity type** `App::String`');
  });

  it('treats a trailing :: as a namespace path instead of built-in type docs', async () => {
    // `String::` is a dangling namespace prefix, so the schema model must answer
    // (namespace hover) rather than the bare primitive `String` static docs.
    const trailingText = 'namespace String { entity U; } entity E { s: String:: };';
    const validText = 'namespace String { entity U; } entity E { s: __cedar::String };';
    let calls = 0;
    const provider = createHoverProvider(async () => {
      calls += 1;
      return schemaResult(validText).json as Record<string, unknown>;
    });
    const model = createHoverModel(trailingText);
    provider.bind(model);
    const result = await provider.hover.provideHover(
      model as never,
      { lineNumber: 1, column: trailingText.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(calls).toBe(1);
    expect(result?.contents[0]?.value).toContain('**Namespace** `String`');
    expect(result?.contents[0]?.value).not.toContain('Cedar string type');

    // Without a matching namespace, the dangling prefix gets no primitive docs.
    const noNamespaceText = 'entity E { s: String:: };';
    const noNamespaceProvider = createHoverProvider(
      async () => schemaResult('entity E;').json as Record<string, unknown>,
    );
    const noNamespaceModel = createHoverModel(noNamespaceText);
    noNamespaceProvider.bind(noNamespaceModel);
    await expect(
      noNamespaceProvider.hover.provideHover(
        noNamespaceModel as never,
        { lineNumber: 1, column: noNamespaceText.indexOf('String') + 1 },
        undefined,
      ),
    ).resolves.toBeNull();

    // An ordinary unshadowed `String` still short-circuits to static docs
    // without loading the schema model.
    const staticText = 'entity U { s: String };';
    const staticModel = createHoverModel(staticText);
    let staticCalls = 0;
    const pending = new Promise<Record<string, unknown> | null>(() => {});
    const staticProvider = createHoverProvider(() => {
      staticCalls += 1;
      return pending;
    });
    staticProvider.bind(staticModel);
    const staticResult = await staticProvider.hover.provideHover(
      staticModel as never,
      { lineNumber: 1, column: staticText.indexOf('String') + 1 },
      undefined,
    );
    expect(staticCalls).toBe(0);
    expect(staticResult?.contents[0]?.value).toContain('Cedar string type');
  });

  it('short-circuits built-in type hover without loading the schema model', async () => {
    let calls = 0;
    const pending = new Promise<Record<string, unknown> | null>(() => {});
    const text = 'entity U { s: String };';
    const model = createHoverModel(text);
    const { bind, hover } = createHoverProvider(() => {
      calls += 1;
      return pending;
    });
    bind(model);
    const result = hover.provideHover(
      model as never,
      { lineNumber: 1, column: text.indexOf('String') + 1 },
      undefined,
    );
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(true);
    expect(calls).toBe(0);
    const hoverResult = await result;
    expect(hoverResult?.contents[0]?.value).toContain('Cedar string type');
  });

  it('resolves symbol hover when a declaration shadows a built-in type', async () => {
    const text = 'entity String; entity U { s: String };';
    const schemaJson = schemaResult(text).json as Record<string, unknown>;
    let calls = 0;
    const { bind, hover } = createHoverProvider(async () => {
      calls += 1;
      return schemaJson;
    });
    const model = createHoverModel(text);
    bind(model);
    const result = await hover.provideHover(
      model as never,
      { lineNumber: 1, column: text.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(calls).toBe(1);
    expect(result?.contents[0]?.value).toContain('**Entity type** `String`');
  });

  it('resolves common-type and namespace-scoped shadows of built-in types', async () => {
    const commonText = 'type ipaddr = { repr: String }; entity U { p: ipaddr };';
    const commonProvider = createHoverProvider(
      async () => schemaResult(commonText).json as Record<string, unknown>,
    );
    const commonModel = createHoverModel(commonText);
    commonProvider.bind(commonModel);
    const commonResult = await commonProvider.hover.provideHover(
      commonModel as never,
      { lineNumber: 1, column: commonText.lastIndexOf('ipaddr') + 1 },
      undefined,
    );
    expect(commonResult?.contents[0]?.value).toContain('**Common type** `ipaddr`');

    const namespaceText = 'namespace App { entity String; entity U { x: String }; }';
    const namespaceProvider = createHoverProvider(
      async () => schemaResult(namespaceText).json as Record<string, unknown>,
    );
    const namespaceModel = createHoverModel(namespaceText);
    namespaceProvider.bind(namespaceModel);
    const namespaceResult = await namespaceProvider.hover.provideHover(
      namespaceModel as never,
      { lineNumber: 1, column: namespaceText.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(namespaceResult?.contents[0]?.value).toContain('**Entity type** `App::String`');
  });

  it('resolves entity-only reference positions against entity declarations, not built-ins', async () => {
    const actionText = 'action "read" appliesTo { principal: String, resource: String };';
    const actionProvider = createHoverProvider(
      async () => schemaResult('entity U;').json as Record<string, unknown>,
    );
    const actionModel = createHoverModel(actionText);
    actionProvider.bind(actionModel);
    for (const offset of [actionText.indexOf('String'), actionText.lastIndexOf('String')]) {
      await expect(
        actionProvider.hover.provideHover(
          actionModel as never,
          { lineNumber: 1, column: offset + 1 },
          undefined,
        ),
      ).resolves.toBeNull();
    }

    const parentText = 'entity Child in [String];';
    const parentProvider = createHoverProvider(
      async () => schemaResult('entity U;').json as Record<string, unknown>,
    );
    const parentModel = createHoverModel(parentText);
    parentProvider.bind(parentModel);
    await expect(
      parentProvider.hover.provideHover(
        parentModel as never,
        { lineNumber: 1, column: parentText.indexOf('String') + 1 },
        undefined,
      ),
    ).resolves.toBeNull();

    // An unavailable model must not fall back to static built-in docs either.
    const unavailableProvider = createHoverProvider(async () => null);
    const unavailableModel = createHoverModel(actionText);
    unavailableProvider.bind(unavailableModel);
    await expect(
      unavailableProvider.hover.provideHover(
        unavailableModel as never,
        { lineNumber: 1, column: actionText.indexOf('String') + 1 },
        undefined,
      ),
    ).resolves.toBeNull();
  });

  it('resolves linked declarations that shadow built-in types', async () => {
    const currentText = 'entity U { s: String, p: ipaddr };';
    const linkedText = 'entity String;\ntype ipaddr = { repr: String };';
    const combined = schemaResult(`${linkedText}\n${currentText}`).json as Record<string, unknown>;
    let calls = 0;
    const provider = createHoverProvider(
      async (_schema, linkedSchemas) => {
        calls += 1;
        expect(linkedSchemas).toHaveLength(1);
        return combined;
      },
      [{ type: 'cedarFormat', value: linkedText }],
    );
    const model = createHoverModel(currentText);
    provider.bind(model);

    const stringResult = await provider.hover.provideHover(
      model as never,
      { lineNumber: 1, column: currentText.indexOf('String') + 1 },
      undefined,
    );
    expect(calls).toBe(1);
    expect(stringResult?.contents[0]?.value).toContain('**Entity type** `String`');

    const ipaddrResult = await provider.hover.provideHover(
      model as never,
      { lineNumber: 1, column: currentText.indexOf('ipaddr') + 1 },
      undefined,
    );
    expect(calls).toBe(2);
    expect(ipaddrResult?.contents[0]?.value).toContain('**Common type** `ipaddr`');
  });

  it('suppresses built-in docs for shadowed names when the schema model is unavailable', async () => {
    const provider = createHoverProvider(async () => null);
    for (const text of [
      'entity String; entity U { s: String',
      'entity String; entity U { s: String };',
      'type String = { a: Bool }; entity U { s: String };',
      'namespace App { entity String; entity U { s: String }; }',
    ]) {
      const model = createHoverModel(text);
      provider.bind(model);
      await expect(
        provider.hover.provideHover(
          model as never,
          { lineNumber: 1, column: text.lastIndexOf('String') + 1 },
          undefined,
        ),
        text,
      ).resolves.toBeNull();
    }

    // A linked schema that may declare String cannot be checked without its
    // model, so built-in docs are suppressed as well.
    const currentText = 'entity U { s: String };';
    const linkedText = 'entity String;';
    let linkedCalls = 0;
    const linkedProvider = createHoverProvider(
      async (_schema, linkedSchemas) => {
        linkedCalls += 1;
        expect(linkedSchemas).toHaveLength(1);
        return null;
      },
      [{ type: 'cedarFormat', value: linkedText }],
    );
    const linkedModel = createHoverModel(currentText);
    linkedProvider.bind(linkedModel);
    await expect(
      linkedProvider.hover.provideHover(
        linkedModel as never,
        { lineNumber: 1, column: currentText.indexOf('String') + 1 },
        undefined,
      ),
    ).resolves.toBeNull();
    expect(linkedCalls).toBe(1);

    // An unshadowed built-in name still gets static docs without a model.
    const unshadowedModel = createHoverModel(currentText);
    provider.bind(unshadowedModel);
    const unshadowedResult = await provider.hover.provideHover(
      unshadowedModel as never,
      { lineNumber: 1, column: currentText.indexOf('String') + 1 },
      undefined,
    );
    expect(unshadowedResult?.contents[0]?.value).toContain('Cedar string type');
  });

  it('suppresses built-ins for entity shadows in direct context types', async () => {
    // Cedar resolves type names by common type > entity type > primitive, and
    // a direct `context:` type must resolve to a record/common type. An entity
    // named `String` therefore shadows the primitive and makes `context:
    // String` invalid (cedar-wasm rejects both namespace and root cases), so
    // built-in documentation must not answer for the shadowed name.
    const namespaceText =
      'namespace App { entity String; entity U; action "r" appliesTo { principal: U, resource: U, context: String }; }';
    let namespaceCalls = 0;
    const namespaceProvider = createHoverProvider(async () => {
      namespaceCalls += 1;
      return null;
    });
    const namespaceModel = createHoverModel(namespaceText);
    namespaceProvider.bind(namespaceModel);
    const namespaceResult = await namespaceProvider.hover.provideHover(
      namespaceModel as never,
      { lineNumber: 1, column: namespaceText.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(namespaceCalls).toBe(1);
    expect(namespaceResult).toBeNull();

    // A root entity has the same shadowing effect.
    const rootText =
      'entity String; entity U; action "r" appliesTo { principal: U, resource: U, context: String };';
    let rootCalls = 0;
    const rootProvider = createHoverProvider(async () => {
      rootCalls += 1;
      return null;
    });
    const rootModel = createHoverModel(rootText);
    rootProvider.bind(rootModel);
    const rootResult = await rootProvider.hover.provideHover(
      rootModel as never,
      { lineNumber: 1, column: rootText.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(rootCalls).toBe(1);
    expect(rootResult).toBeNull();

    // An explicit `__cedar::String` bypasses shadowing and still documents the
    // built-in (the context position itself remains invalid for non-records).
    const explicitText =
      'entity String; entity U; action "r" appliesTo { principal: U, resource: U, context: __cedar::String };';
    let explicitCalls = 0;
    const explicitProvider = createHoverProvider(async () => {
      explicitCalls += 1;
      return null;
    });
    const explicitModel = createHoverModel(explicitText);
    explicitProvider.bind(explicitModel);
    const explicitResult = await explicitProvider.hover.provideHover(
      explicitModel as never,
      { lineNumber: 1, column: explicitText.lastIndexOf('String') + 1 },
      undefined,
    );
    expect(explicitCalls).toBe(0);
    expect(explicitResult?.contents[0]?.value).toContain('Cedar string type');
  });

  it('suppresses built-ins for linked entity shadows in direct context types', async () => {
    const currentText =
      'entity U; action "r" appliesTo { principal: U, resource: U, context: String };';
    const linkedText = 'entity String;';
    const combined = schemaResult(`${linkedText}\n${currentText}`).json as Record<string, unknown>;
    let calls = 0;
    const provider = createHoverProvider(
      async (_schema, linkedSchemas) => {
        calls += 1;
        expect(linkedSchemas).toHaveLength(1);
        return combined;
      },
      [{ type: 'cedarFormat', value: linkedText }],
    );
    const model = createHoverModel(currentText);
    provider.bind(model);
    const result = await provider.hover.provideHover(
      model as never,
      { lineNumber: 1, column: currentText.indexOf('String') + 1 },
      undefined,
    );
    expect(calls).toBe(1);
    expect(result).toBeNull();
  });

  it('resolves common-type shadows of built-ins in direct context types', async () => {
    const cases = [
      {
        text: 'type ipaddr = { repr: String }; entity U; action "r" appliesTo { principal: U, resource: U, context: ipaddr };',
        expected: '**Common type** `ipaddr`',
      },
      {
        text: 'namespace App { type ipaddr = { repr: String }; entity U; action "r" appliesTo { principal: U, resource: U, context: ipaddr }; }',
        expected: '**Common type** `App::ipaddr`',
      },
    ] as const;
    for (const { text, expected } of cases) {
      const provider = createHoverProvider(
        async () => schemaResult(text).json as Record<string, unknown>,
      );
      const model = createHoverModel(text);
      provider.bind(model);
      const result = await provider.hover.provideHover(
        model as never,
        { lineNumber: 1, column: text.lastIndexOf('ipaddr') + 1 },
        undefined,
      );
      expect(result?.contents[0]?.value, text).toContain(expected);
    }
  });

  it('resolves linked common-type shadows of built-ins in direct context types', async () => {
    const currentText =
      'entity U; action "r" appliesTo { principal: U, resource: U, context: ipaddr };';
    const linkedText = 'type ipaddr = { repr: String };';
    const combined = schemaResult(`${linkedText}\n${currentText}`).json as Record<string, unknown>;
    let calls = 0;
    const provider = createHoverProvider(
      async (_schema, linkedSchemas) => {
        calls += 1;
        expect(linkedSchemas).toHaveLength(1);
        return combined;
      },
      [{ type: 'cedarFormat', value: linkedText }],
    );
    const model = createHoverModel(currentText);
    provider.bind(model);
    const result = await provider.hover.provideHover(
      model as never,
      { lineNumber: 1, column: currentText.indexOf('ipaddr') + 1 },
      undefined,
    );
    expect(calls).toBe(1);
    expect(result?.contents[0]?.value).toContain('**Common type** `ipaddr`');
  });

  it('does not load the schema model for keyword targets without static docs', async () => {
    let calls = 0;
    const pending = new Promise<Record<string, unknown> | null>(() => {});
    const text = 'entity U; record';
    const model = createHoverModel(text);
    const { bind, hover } = createHoverProvider(() => {
      calls += 1;
      return pending;
    });
    bind(model);
    const result = hover.provideHover(
      model as never,
      { lineNumber: 1, column: text.indexOf('record') + 3 },
      undefined,
    );
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(true);
    expect(calls).toBe(0);
    await expect(result).resolves.toBeNull();
  });

  it('does not load the schema model for annotation names', async () => {
    let calls = 0;
    const pending = new Promise<Record<string, unknown> | null>(() => {});
    const provider = createHoverProvider(() => {
      calls += 1;
      return pending;
    });
    const cases = [
      ['type doc = { a: String }; @doc("x") entity U;', 'doc'],
      ['@entity("x") entity V;', 'entity'],
    ] as const;
    for (const [text, word] of cases) {
      const model = createHoverModel(text);
      provider.bind(model);
      // The annotation name starts immediately after `@`.
      const nameOffset = text.indexOf('@') + 1;
      const result = provider.hover.provideHover(
        model as never,
        { lineNumber: 1, column: nameOffset + 1 },
        undefined,
      );
      let settled = false;
      void result.then(() => {
        settled = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(settled, word).toBe(true);
      await expect(result, word).resolves.toBeNull();
    }
    expect(calls).toBe(0);
  });

  it('drops hover when the model changes while schema resolution is pending', async () => {
    let resolveSchema!: (value: Record<string, unknown> | null) => void;
    const pending = new Promise<Record<string, unknown> | null>((resolve) => {
      resolveSchema = resolve;
    });
    const text = 'entity U { s: User';
    const model = createHoverModel(text);
    const { bind, hover } = createHoverProvider(() => pending);
    bind(model);
    const result = hover.provideHover(
      model as never,
      { lineNumber: 1, column: text.indexOf('User') + 1 },
      undefined,
    );
    await Promise.resolve();
    model.value = `${text} }`;
    model.version += 1;
    resolveSchema(null);
    await expect(result).resolves.toBeNull();
  });
});

describe('Cedar schema Monarch highlighting', () => {
  type TokenAction =
    | string
    | {
        token?: string;
        cases?: Record<string, string>;
        next?: string;
        switchTo?: string;
      };
  type TokenizerRule = [RegExp, TokenAction] | { include: string };
  type RootRule = [RegExp, TokenAction];
  type Token = { text: string; token: string };

  const rootRules = cedarSchemaMonarchLanguage.tokenizer.root as unknown as RootRule[];
  const tokenizer = cedarSchemaMonarchLanguage.tokenizer as unknown as Record<
    string,
    TokenizerRule[]
  >;

  function stateRules(state: string, seen = new Set<string>()): RootRule[] {
    if (seen.has(state)) return [];
    seen.add(state);
    const rules: RootRule[] = [];
    for (const rule of tokenizer[state] ?? []) {
      if (Array.isArray(rule)) rules.push(rule as RootRule);
      else rules.push(...stateRules(rule.include.replace(/^@/, ''), seen));
    }
    return rules;
  }

  function expandNamedRegex(source: string): string {
    return source.replace(/@(\w+)/g, (match, name: string) => {
      const named = (cedarSchemaMonarchLanguage as Record<string, unknown>)[name];
      if (named instanceof RegExp) return `(?:${named.source})`;
      if (typeof named === 'string') return `(?:${named})`;
      return match;
    });
  }

  function firstMatchingRule(sample: string, state = 'root'): RootRule | undefined {
    return stateRules(state).find((rule) => {
      const regex = new RegExp(
        `^(?:${expandNamedRegex(rule[0].source)})`,
        rule[0].flags.replace(/[gy]/g, ''),
      );
      return regex.test(sample);
    });
  }

  interface ResolvedAction {
    token?: string;
    next?: string;
    switchTo?: string;
  }

  function tokenForCases(cases: Record<string, string>, matched: string): string | undefined {
    const word = matched.match(/^[A-Za-z_][A-Za-z0-9_]*/)?.[0] ?? matched;
    if (cases['@keywords'] !== undefined) {
      const keywords = cedarSchemaMonarchLanguage.keywords as string[];
      return keywords.includes(word) ? cases['@keywords'] : cases['@default'];
    }
    for (const [pattern, token] of Object.entries(cases)) {
      if (pattern === '@default') continue;
      if (pattern.split('|').includes(word)) return token;
    }
    return cases['@default'];
  }

  function resolveAction(action: TokenAction, matched: string): ResolvedAction {
    if (typeof action === 'string') return { token: action };
    return {
      token: action.cases ? tokenForCases(action.cases, matched) : action.token,
      next: action.next,
      switchTo: action.switchTo,
    };
  }

  function actionFor(sample: string, state = 'root'): ResolvedAction | undefined {
    const rule = firstMatchingRule(sample, state);
    return rule ? resolveAction(rule[1], sample) : undefined;
  }

  function tokenFor(sample: string, state = 'root'): string | undefined {
    return actionFor(sample, state)?.token;
  }

  function applyTransition(stack: string[], action: ResolvedAction): void {
    if (action.next === '@pop') stack.pop();
    else if (action.next === '@popall') stack.length = 1;
    else if (action.next) stack.push(action.next.replace(/^@/, ''));
    else if (action.switchTo) stack[stack.length - 1] = action.switchTo.replace(/^@/, '');
  }

  /** Minimal Monarch simulation: includes, cases, next/switchTo, and @pop. */
  function tokenizeSchema(text: string): Token[] {
    const stack = ['root'];
    const tokens: Token[] = [];
    let position = 0;
    for (let step = 0; position < text.length; step += 1) {
      if (step >= 10_000) throw new Error('tokenizer simulation made no progress');
      const state = stack[stack.length - 1]!;
      const sample = text.slice(position);
      let matched = false;
      for (const [regex, action] of stateRules(state)) {
        const anchored = new RegExp(
          `^(?:${expandNamedRegex(regex.source)})`,
          regex.flags.replace(/[gy]/g, ''),
        );
        const match = anchored.exec(sample);
        if (!match || match[0].length === 0) continue;
        matched = true;
        const resolved = resolveAction(action, match[0]);
        if (resolved.token === '@rematch') {
          applyTransition(stack, resolved);
          break;
        }
        if (resolved.token) tokens.push({ text: match[0], token: resolved.token });
        applyTransition(stack, resolved);
        position += match[0].length;
        break;
      }
      if (!matched) {
        tokens.push({ text: text[position]!, token: 'source' });
        position += 1;
      }
    }
    return tokens;
  }

  it('highlights @name annotations', () => {
    const annotationRule = rootRules.find(
      (rule) =>
        rule[0] instanceof RegExp &&
        rule[0].source === '@[A-Za-z_][A-Za-z0-9_]*' &&
        rule[1] === 'annotation',
    );
    expect(annotationRule).toBeDefined();
    expect(firstMatchingRule('@doc')?.[1]).toBe('annotation');
    expect(firstMatchingRule('@')).toBeDefined();
  });

  it('highlights keyword-named and contextual attributes as properties', () => {
    // `name:` is always a property in root, including appliesTo's keys and
    // other keyword-named attributes.
    for (const attr of [
      'principal',
      'resource',
      'context',
      'type',
      'tags',
      'enum',
      'in',
      'external',
      'namespace',
      'entity',
      'action',
      'appliesTo',
    ]) {
      expect(tokenFor(`${attr}:`), attr).toBe('variable.property');
    }
    // Outside appliesTo, contextual words are ordinary identifiers.
    for (const contextual of ['principal', 'resource', 'context']) {
      expect(tokenFor(contextual), contextual).toBe('identifier');
    }
    for (const keyword of [
      'namespace',
      'type',
      'entity',
      'action',
      'appliesTo',
      'in',
      'enum',
      'tags',
      'external',
    ]) {
      expect(tokenFor(keyword), keyword).toBe('keyword');
    }
    const keywords = cedarSchemaMonarchLanguage.keywords as string[];
    expect(keywords).toEqual(expect.arrayContaining(['appliesTo', 'namespace', 'entity']));
    for (const contextual of ['principal', 'resource', 'context']) {
      expect(keywords).not.toContain(contextual);
    }

    // `type Foo = { type: String };`: the declaration keyword is a keyword, but
    // the keyword-named record attribute is a property.
    expect(firstMatchingRule('type Foo = { type: String };')?.[1]).toMatchObject({
      cases: { '@keywords': 'keyword', '@default': 'identifier' },
    });
    expect(tokenFor('type')).toBe('keyword');
    expect(tokenFor('type:')).toBe('variable.property');
  });

  it('highlights appliesTo keys as keywords only inside the appliesTo block', () => {
    expect(actionFor('appliesTo')).toMatchObject({ token: 'keyword', next: '@appliesTo' });
    expect(actionFor('{', 'appliesTo')).toMatchObject({
      token: '@brackets',
      switchTo: '@appliesToBody',
    });
    for (const key of ['principal', 'resource', 'context']) {
      expect(tokenFor(`${key}:`, 'appliesToBody'), key).toBe('keyword');
      // Nested context record attributes and root properties stay properties.
      expect(tokenFor(`${key}:`, 'appliesToNested'), key).toBe('variable.property');
      expect(tokenFor(`${key}:`, 'root'), key).toBe('variable.property');
    }
  });

  it('tokenizes appliesTo keys as keywords while keyword-named attributes stay properties', () => {
    const tokens = tokenizeSchema(
      'action "read" appliesTo { principal: U, resource: U, context: { principal: String } }; entity U { context: Long, principal: String, resource: Bool };',
    );
    const contextual = tokens
      .filter((token) => ['principal', 'resource', 'context'].includes(token.text))
      .map((token) => [token.text, token.token]);
    expect(contextual).toEqual([
      ['principal', 'keyword'],
      ['resource', 'keyword'],
      ['context', 'keyword'],
      // Attribute inside the nested context record.
      ['principal', 'variable.property'],
      // Keyword-named attributes on the following entity declaration.
      ['context', 'variable.property'],
      ['principal', 'variable.property'],
      ['resource', 'variable.property'],
    ]);
  });

  it('highlights built-in types and __cedar qualified types without dead typeKeywords', () => {
    expect(cedarSchemaMonarchLanguage.typeKeywords).toBeUndefined();
    for (const valid of ['String', 'Long', 'Bool', 'Set']) {
      expect(firstMatchingRule(valid)?.[1]).toBe('type.identifier');
    }
    for (const jsonOnly of ['Record', 'Entity', 'Extension']) {
      expect(firstMatchingRule(jsonOnly)?.[1]).toBe('identifier');
    }

    const cedarRuleIndex = rootRules.findIndex(
      (rule) => rule[0] instanceof RegExp && rule[0].test('__cedar::ipaddr'),
    );
    const namespaceRuleIndex = rootRules.findIndex(
      (rule) => rule[0] instanceof RegExp && rule[0].test('App::User'),
    );
    expect(cedarRuleIndex).toBeGreaterThanOrEqual(0);
    expect(cedarRuleIndex).toBeLessThan(namespaceRuleIndex);
    expect(rootRules[cedarRuleIndex]?.[1]).toBe('type.identifier');
  });

  it('keeps comments and strings highlighted', () => {
    expect(firstMatchingRule('// comment')?.[1]).toBe('comment');
    const stringRule = firstMatchingRule('"hello"');
    expect(stringRule).toBeDefined();
    expect(stringRule?.[1]).toMatchObject({ token: 'string.quote', next: '@string' });
  });
});
