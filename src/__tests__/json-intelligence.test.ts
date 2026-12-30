import cedarWasmNode from '@cedar-policy/cedar-wasm/nodejs';
import { describe, expect, it, vi } from 'vitest';

import { parseJsonDocument } from '../core/json/parser.js';
import { getJsonCompletionContext } from '../languages/json-context.js';
import { buildJsonHover } from '../languages/json-hover.js';
import { buildJsonCompletions } from '../languages/json-intelligence.js';
import {
  extensionArgumentExample,
  JSON_SCHEMA_NON_RECORD_TYPE_VALUES,
} from '../languages/json-schema-constants.js';
import {
  ENTITY_OBJECT_KEYS,
  extensionFunctionForType,
  extensionTypeForFunction,
  extensionTypeName,
  isEntityListValueContext,
  JSON_SCHEMA_EXTENSION_FUNCTIONS,
  JSON_SCHEMA_EXTENSION_VALUES,
  JSON_SCHEMA_PRIMITIVE_NAME_VALUES,
  KEY_INSERT_ORDER,
  schemaNameKinds,
} from '../languages/json-schema-data.js';
import {
  collectSchemaNames,
  findScopedModelDeclaration,
  mergeSchemaNamesWithModel,
  schemaNamespaceFromPath,
} from '../languages/json-schema-names.js';
import {
  resolveJsonModeValueContext,
  resolveSchemaJsonValueContext,
} from '../languages/json-schema-value-context.js';
import { POLICY_EXTENSION_FUNCTIONS } from '../languages/policy-language-data.js';
import { type CedarSchemaModel, normalizeCedarSchema } from '../languages/schema-model.js';

vi.mock('../core/json/parser.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/json/parser.js')>();
  return { ...actual, parseJsonDocument: vi.fn(actual.parseJsonDocument) };
});

vi.mock('../languages/json-schema-names.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../languages/json-schema-names.js')>();
  return {
    ...actual,
    collectSchemaNames: vi.fn(actual.collectSchemaNames),
    mergeSchemaNamesWithModel: vi.fn(actual.mergeSchemaNamesWithModel),
  };
});

vi.mock('../languages/json-schema-value-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../languages/json-schema-value-context.js')>();
  return {
    ...actual,
    resolveJsonModeValueContext: vi.fn(actual.resolveJsonModeValueContext),
    resolveSchemaJsonValueContext: vi.fn(actual.resolveSchemaJsonValueContext),
  };
});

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
  checkParseSchemaJsonStr(json: string): string | { type: string; errors?: unknown[] };
  checkParseEntitiesJsonStr(json: string): string | { type: string; errors?: unknown[] };
};

function wasmValidation(
  check: (json: string) => string | { type: string; errors?: unknown[] },
  json: string,
): { type: string; errors?: unknown[] } {
  const raw = check(json);
  return typeof raw === 'string' ? (JSON.parse(raw) as { type: string; errors?: unknown[] }) : raw;
}

function isValidSchema(schema: unknown): boolean {
  return wasmValidation(cedar.checkParseSchemaJsonStr, JSON.stringify(schema)).type === 'success';
}

function isValidEntities(entities: unknown): boolean {
  return (
    wasmValidation(cedar.checkParseEntitiesJsonStr, JSON.stringify({ entities })).type === 'success'
  );
}

interface SimpleRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

function offsetFromPosition(text: string, lineNumber: number, column: number): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let index = 0; index < lineNumber - 1; index += 1) {
    offset += (lines[index]?.length ?? 0) + 1;
  }
  return offset + column - 1;
}

/** Applies a completion item's range/insertText contract to the document text. */
function applyCompletion(
  text: string,
  item: ReturnType<typeof buildJsonCompletions>[number],
): string {
  const itemRange = item.range as SimpleRange;
  const start = offsetFromPosition(text, itemRange.startLineNumber, itemRange.startColumn);
  const end = offsetFromPosition(text, itemRange.endLineNumber, itemRange.endColumn);
  const insertText = typeof item.insertText === 'string' ? item.insertText : '';
  return text.slice(0, start) + insertText + text.slice(end);
}

const schemaModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      User: {
        shape: {
          type: 'Record',
          attributes: {
            age: { type: 'Long' },
            department: { type: 'String' },
          },
        },
      },
      Photo: {
        shape: { type: 'Record', attributes: { caption: { type: 'String' } } },
      },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['Photo'],
          context: {
            type: 'Record',
            attributes: {
              attrLong: { type: 'Long' },
              attrString: { type: 'String' },
            },
          },
        },
      },
    },
  },
});

const hierarchyModel = normalizeCedarSchema({
  Other: {
    entityTypes: { Admin: { shape: { type: 'Record', attributes: {} } } },
    actions: {},
  },
  App: {
    entityTypes: {
      Group: { enum: ['g1', 'g2'] },
      UserGroup: {
        memberOfTypes: ['Group'],
        shape: { type: 'Record', attributes: {} },
      },
      User: {
        memberOfTypes: ['UserGroup'],
        shape: { type: 'Record', attributes: {} },
      },
      Photo: { shape: { type: 'Record', attributes: {} } },
    },
    actions: {},
  },
});

const stringUidModel = normalizeCedarSchema({
  '': {
    entityTypes: {
      Group: { enum: ['g1', 'g2'] },
      User: {
        memberOfTypes: ['Group'],
        shape: { type: 'Record', attributes: { department: { type: 'String' } } },
        tags: { type: 'Record', attributes: { env: { type: 'String' } } },
      },
    },
    actions: {},
  },
  App: {
    entityTypes: {
      User: {
        memberOfTypes: ['Group'],
        shape: { type: 'Record', attributes: { title: { type: 'String' } } },
        tags: { type: 'Record', attributes: { tier: { type: 'String' } } },
      },
    },
    actions: {},
  },
});

const recordsDefinition = {
  type: 'Set',
  element: {
    type: 'Record',
    attributes: {
      label: { type: 'String' },
      nested: { type: 'Record', attributes: { flag: { type: 'Boolean' } } },
    },
  },
};

const setRecordModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      User: { shape: { type: 'Record', attributes: { records: recordsDefinition } } },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: [],
          context: {
            type: 'Record',
            attributes: { records: recordsDefinition },
          },
        },
      },
    },
  },
});

const escapingModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      User: {
        shape: {
          type: 'Record',
          attributes: { 'weird"name': { type: 'String' } },
        },
      },
      Group: { enum: ['a"b', 'c\\d', 'line\nbreak'] },
    },
    actions: {},
  },
});

const commonModel = normalizeCedarSchema({
  App: {
    commonTypes: {
      ReusedContext: {
        type: 'Record',
        attributes: { is_authenticated: { type: 'Boolean' } },
      },
    },
    entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
    actions: {},
  },
});

const linkedSchemaModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      Folder: {
        shape: {
          type: 'Record',
          attributes: { name: { type: 'String' } },
        },
      },
      Extra: {
        shape: {
          type: 'Record',
          attributes: { extraAttr: { type: 'String' } },
        },
      },
    },
    commonTypes: {
      FolderInfo: {
        type: 'Record',
        attributes: { folder: { type: 'Entity', name: 'Folder' } },
      },
    },
    actions: {
      manage: {
        appliesTo: { principalTypes: ['Folder'], resourceTypes: ['Folder'] },
      },
    },
  },
});

const valueModel = normalizeCedarSchema({
  Other: {
    entityTypes: { Admin: { shape: { type: 'Record', attributes: {} } } },
    actions: {},
  },
  App: {
    commonTypes: {
      Profile: {
        type: 'Record',
        attributes: {
          owner: { type: 'Entity', name: 'User' },
          ip: { type: 'ipaddr' },
        },
      },
    },
    entityTypes: {
      Group: { enum: ['g1', 'g2'] },
      User: { shape: { type: 'Record', attributes: {} } },
      Doc: {
        shape: {
          type: 'Record',
          attributes: {
            owner: { type: 'Entity', name: 'User' },
            group: { type: 'Entity', name: 'Group' },
            groupEoc: { type: 'EntityOrCommon', name: 'Group' },
            ip: { type: 'ipaddr' },
            ext: { type: 'Extension', name: 'decimal' },
            owners: { type: 'Set', element: { type: 'Entity', name: 'User' } },
            groups: { type: 'Set', element: { type: 'Entity', name: 'Group' } },
            profiles: {
              type: 'Set',
              element: {
                type: 'Record',
                attributes: {
                  owner: { type: 'Entity', name: 'User' },
                  group: { type: 'Entity', name: 'Group' },
                  ip: { type: 'ipaddr' },
                },
              },
            },
            nested: {
              type: 'Record',
              attributes: {
                group: { type: 'Entity', name: 'Group' },
                ip: { type: 'ipaddr' },
                deep: { type: 'Record', attributes: { owner: { type: 'Entity', name: 'User' } } },
              },
            },
            profile: { type: 'Profile' },
          },
        },
        tags: {
          type: 'Record',
          attributes: {
            g: { type: 'Entity', name: 'Group' },
            ip: { type: 'ipaddr' },
          },
        },
      },
      Tagged: {
        shape: { type: 'Record', attributes: {} },
        tags: { type: 'Entity', name: 'Group' },
      },
      TagSet: {
        shape: { type: 'Record', attributes: {} },
        tags: { type: 'Set', element: { type: 'Entity', name: 'Group' } },
      },
      NoTags: { shape: { type: 'Record', attributes: { a: { type: 'String' } } } },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['Doc'],
          context: {
            type: 'Record',
            attributes: {
              owner: { type: 'Entity', name: 'User' },
              group: { type: 'Entity', name: 'Group' },
              ip: { type: 'ipaddr' },
              ext: { type: 'Extension', name: 'decimal' },
              owners: { type: 'Set', element: { type: 'Entity', name: 'Group' } },
              nested: {
                type: 'Record',
                attributes: {
                  owner: { type: 'Entity', name: 'User' },
                  ip: { type: 'ipaddr' },
                },
              },
            },
          },
        },
      },
    },
  },
});

function completions(
  mode:
    | { type: 'json' }
    | { type: 'schema' }
    | { type: 'entities' }
    | { type: 'context'; action: { actionType: string; id: string } },
  textWithCursor: string,
  model: CedarSchemaModel | null = schemaModel,
) {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  const text = textWithCursor.replace(MARKER, '');
  return buildJsonCompletions({ mode, schemaModel: model, text, offset, range, kinds });
}

function labels(items: ReturnType<typeof completions>): string[] {
  return items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
}

function documentation(item: ReturnType<typeof completions>[number]): string {
  const doc = item.documentation;
  if (!doc) return '';
  return typeof doc === 'string' ? doc : doc.value;
}

function itemForLabel(
  items: ReturnType<typeof completions>,
  label: string,
): ReturnType<typeof completions>[number] {
  const item = items.find((candidate) => labels([candidate])[0] === label);
  expect(item, `completion ${label}`).toBeDefined();
  return item!;
}

/** Runs completion at the marker, accepts `label`, and returns the edited text. */
function acceptCompletion(
  mode:
    | { type: 'json' }
    | { type: 'schema' }
    | { type: 'entities' }
    | { type: 'context'; action: { actionType: string; id: string } },
  textWithCursor: string,
  label: string,
  model: CedarSchemaModel | null = schemaModel,
): string {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  const text = textWithCursor.replace(MARKER, '');
  const items = buildJsonCompletions({ mode, schemaModel: model, text, offset, range, kinds });
  return applyCompletion(text, itemForLabel(items, label));
}

function hoverAt(
  mode:
    | { type: 'schema' }
    | { type: 'entities' }
    | { type: 'context'; action: { actionType: string; id: string } },
  text: string,
  needle: string,
  model = schemaModel,
) {
  const offset = text.indexOf(needle) + Math.floor(needle.length / 2);
  return buildJsonHover({ mode, schemaModel: model, text, offset, range });
}

function hoverAtCursor(
  mode:
    | { type: 'schema' }
    | { type: 'entities' }
    | { type: 'context'; action: { actionType: string; id: string } },
  textWithCursor: string,
  model: CedarSchemaModel | null = schemaModel,
) {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  const text = textWithCursor.replace(MARKER, '');
  return buildJsonHover({ mode, schemaModel: model, text, offset, range });
}

function markdown(hover: ReturnType<typeof buildJsonHover>): string {
  return String(hover?.contents[0]?.value ?? '');
}

describe('Cedar JSON editor completions', () => {
  it('suggests context attributes and filters existing keys', () => {
    const mode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };
    expect(labels(completions(mode, '{‸'))).toEqual(['attrLong', 'attrString']);
    expect(labels(completions(mode, '{ "‸'))).toEqual(['attrLong', 'attrString']);
    expect(labels(completions(mode, '{ "attrLong": 55, "‸'))).toEqual(['attrString']);
    expect(completions(mode, '{‸')[0].insertText).toBe('"attrLong": ');
    // An unterminated key literal replaces from its opening quote and closes
    // the quote.
    expect(completions(mode, '{ "‸')[0].insertText).toBe('"attrLong"');
    expect(completions(mode, '{"attrLong": 55‸')).toEqual([]);
  });

  it('does not fall back to another namespace when the context action is unknown', () => {
    const wrong = {
      type: 'context' as const,
      action: { actionType: 'Action', id: 'read' },
    };
    expect(labels(completions(wrong, '{‸'))).toEqual([]);
    const unknown = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'nope' },
    };
    expect(labels(completions(unknown, '{‸'))).toEqual([]);
  });

  it('suggests entity structure, uid fields, and schema attributes', () => {
    const mode = { type: 'entities' as const };
    expect(labels(completions(mode, '[{"‸'))).toEqual(['uid', 'attrs', 'parents', 'tags']);
    expect(labels(completions(mode, '[{"uid":{"‸'))).toEqual(['type', 'id']);
    expect(labels(completions(mode, '[{"uid":{"type":"App::User"},"attrs":{"‸'))).toEqual([
      'age',
      'department',
    ]);
    expect(labels(completions(mode, '[{"uid":{"type":"App::User"},"attrs":{"age": 1, "‸'))).toEqual(
      ['department'],
    );
    expect(labels(completions(mode, '[{"uid":{"type":"App::User‸'))).toEqual([
      'App::Photo',
      'App::User',
    ]);
    expect(labels(completions(mode, '[{"uid":{"type":"‸'))).toEqual(['App::Photo', 'App::User']);
    expect(completions(mode, '[{"uid":{"type":"‸')[0].insertText).toBe('"App::Photo"');
    expect(completions(mode, '[{"uid":{"type":‸')[0].insertText).toBe('"App::Photo"');
  });

  it('resolves entity attributes, parents, and tags from string-form UIDs', () => {
    const mode = { type: 'entities' as const };
    const comp = (text: string) => labels(completions(mode, text, stringUidModel));

    expect(comp('[{"uid":"User::\\"alice\\"","attrs":{"‸')).toEqual(['department']);
    expect(comp('[{"uid":"App::User","attrs":{"‸')).toEqual(['title']);
    expect(comp('[{"uid":"User::\\"alice\\"","attrs":{},"parents":[{"type":"‸')).toEqual(['Group']);
    expect(
      comp('[{"uid":"User::\\"alice\\"","attrs":{},"parents":[{"type":"Group","id":"‸'),
    ).toEqual(['g1', 'g2']);
    expect(comp('[{"uid":"User::\\"alice\\"","attrs":{},"tags":{"t":{"‸')).toEqual(['env']);
    expect(comp('[{"uid":"App::User","attrs":{},"tags":{"t":{"‸')).toEqual(['tier']);
  });

  it('documents entity and shared keys with mode-neutral wording', () => {
    const mode = { type: 'entities' as const };
    const entityKeys = completions(mode, '[{"‸');
    expect(documentation(itemForLabel(entityKeys, 'uid'))).toContain('Entity UID object');
    expect(documentation(itemForLabel(entityKeys, 'attrs'))).toContain('Entity attributes');
    expect(documentation(itemForLabel(entityKeys, 'parents'))).toContain('parent entity UIDs');
    const tagsDoc = documentation(itemForLabel(entityKeys, 'tags'));
    // The shared table must describe both entity documents and schemas.
    expect(tagsDoc).toContain('tag values keyed by tag name in entities');
    expect(tagsDoc).toContain('tag type specification in schemas');
    expect(tagsDoc).not.toContain('**Entity tags**');

    const uidKeys = completions(mode, '[{"uid":{"‸');
    const typeDoc = documentation(itemForLabel(uidKeys, 'type'));
    expect(typeDoc).toContain('Cedar type kind or name');
    expect(typeDoc).toContain('in entity UIDs it names the entity type');
    expect(typeDoc).toContain('inside `memberOf` it names the action entity type');
    const idDoc = documentation(itemForLabel(uidKeys, 'id'));
    expect(idDoc).toContain('Entity id string');
    expect(idDoc).toContain('parent action id');
  });

  it('resolves entities by exact name only, never by short-name fallback', () => {
    const mode = { type: 'entities' as const };
    expect(labels(completions(mode, '[{"uid":{"type":"User"},"attrs":{"‸'))).toEqual([]);
    expect(labels(completions(mode, '[{"uid":{"type":"User"},"attrs":{"age":1,"‸'))).toEqual([]);
  });

  it('reads the top-level uid from the AST instead of a nested attribute named uid', () => {
    const mode = { type: 'entities' as const };
    const text = '[{"attrs":{"uid":{"type":"App::Photo"}},"uid":{"type":"App::User"},"attrs":{"‸';
    expect(labels(completions(mode, text))).toEqual(['age', 'department']);
  });

  it('falls back to all entity attributes when the entity type is not known', () => {
    const items = completions({ type: 'entities' }, '[{"attrs":{"‸');
    expect(labels(items)).toEqual(expect.arrayContaining(['age', 'caption', 'department']));
  });

  it('extracts schema names and namespace paths from a namespace map only', () => {
    const index = collectSchemaNames(
      '{"actions":{"entityTypes":{"User":{}},"actions":{"read":{}}},' +
        '"":{"commonTypes":{"C":{}}},"App":{"entityTypes":{"Photo":{"shape":{"type":"Record"}}',
    );
    expect(index.namespaces.get('actions')).toEqual({
      entityTypes: ['User'],
      actions: ['read'],
      commonTypes: [],
    });
    expect(index.namespaces.get('')).toEqual({
      entityTypes: [],
      actions: [],
      commonTypes: ['C'],
    });
    expect(index.namespaces.get('App')).toEqual({
      entityTypes: ['Photo'],
      actions: [],
      commonTypes: [],
    });
    expect(schemaNamespaceFromPath(['actions', 'entityTypes', 'User'])).toBe('actions');
    expect(schemaNamespaceFromPath(['', 'commonTypes', 'C'])).toBe('');
    expect(schemaNamespaceFromPath(['App'])).toBe('App');
    // Paths that walk into root keys without a namespace wrapper are not schemas.
    expect(schemaNamespaceFromPath(['entityTypes', 'User'])).toBeNull();
    expect(schemaNamespaceFromPath(['actions', 'User'])).toBeNull();
    expect(schemaNamespaceFromPath([])).toBeNull();

    // An unwrapped root object is not indexed as a schema root.
    expect(
      collectSchemaNames('{"entityTypes":{"User":{}},"actions":{"read":{}}}').namespaces.size,
    ).toBe(0);
  });

  it('classifies every shared non-record type vocabulary entry as non-record', () => {
    for (const type of JSON_SCHEMA_NON_RECORD_TYPE_VALUES) {
      const index = collectSchemaNames(JSON.stringify({ App: { commonTypes: { T: { type } } } }));
      expect(index.commonTypeKinds.get('App::T'), type).toBe('non-record');
    }
    const recordIndex = collectSchemaNames(
      JSON.stringify({ App: { commonTypes: { R: { type: 'Record', attributes: {} } } } }),
    );
    expect(recordIndex.commonTypeKinds.get('App::R')).toBe('record');
  });

  it('splits model names at the last namespace separator when merging', () => {
    const nestedModel = normalizeCedarSchema({
      'Other::Nested': {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        commonTypes: { Shared: { type: 'Record', attributes: {} } },
        actions: {},
      },
    });
    const merged = mergeSchemaNamesWithModel(collectSchemaNames('{}'), nestedModel);
    expect(merged.namespaces.get('Other::Nested')).toEqual({
      entityTypes: ['User'],
      actions: [],
      commonTypes: ['Shared'],
    });
  });

  it('extracts schema names around JSONC comments', () => {
    const mode = { type: 'schema' as const };
    const index = collectSchemaNames(
      '// { ignored before root\n{"App":{/* } */"entityTypes":{"User":{}},"actions":{"read":{}}}}',
    );
    expect(index.namespaces.get('App')).toEqual({
      entityTypes: ['User'],
      actions: ['read'],
      commonTypes: [],
    });

    // Comment before the root `{`, with braces inside the comment.
    expect(
      labels(
        completions(
          mode,
          '/* } misleading */ {"App":{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸',
          null,
        ),
      ),
    ).toEqual(['User']);
    // Line comment hiding the `entityTypes` key (comment contains a `}`).
    expect(
      labels(
        completions(
          mode,
          '{"App":{// } hidden\n"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸',
          null,
        ),
      ),
    ).toEqual(['User']);
    // Block comment between members, and a line comment before `memberOfTypes`.
    expect(
      labels(completions(mode, '{"App":{/* } */"entityTypes":{"User":{"memberOfTypes":["‸', null)),
    ).toEqual(['User']);
    expect(
      labels(
        completions(mode, '{"App":{"entityTypes":{"User":{// } hidden\n"memberOfTypes":["‸', null),
      ),
    ).toEqual(['User']);
  });

  it('suggests wrapped Cedar JSON schema namespace and definition keys', () => {
    const mode = { type: 'schema' as const };
    expect(labels(completions(mode, '{"App":{‸', null))).toEqual([
      'entityTypes',
      'actions',
      'commonTypes',
      'annotations',
    ]);
    expect(labels(completions(mode, '{"":{‸', null))).toEqual([
      'entityTypes',
      'actions',
      'commonTypes',
    ]);
    // Unwrapped root form is not a schema root and offers no entity keys.
    expect(labels(completions(mode, '{"entityTypes":{"User":{"‸', null))).toEqual([]);
    expect(labels(completions(mode, '{"App":{"entityTypes":{"User":{"‸', null))).toEqual([
      'shape',
      'enum',
      'memberOfTypes',
      'tags',
      'annotations',
      'external',
    ]);
    expect(labels(completions(mode, '{"App":{"actions":{"read":{"‸', null))).toEqual([
      'appliesTo',
      'memberOf',
      'annotations',
      'external',
    ]);
    expect(labels(completions(mode, '{"App":{"actions":{"read":{"appliesTo":{"‸', null))).toEqual([
      'principalTypes',
      'resourceTypes',
      'context',
    ]);
    expect(labels(completions(mode, '{"App":{"entityTypes":{"User":{"shape":{"‸', null))).toEqual([
      'type',
      'attributes',
    ]);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"attributes":{"department":{‸',
          null,
        ),
      ),
    ).toEqual(['type', 'attributes', 'element', 'name', 'annotations', 'required']);
    expect(labels(completions(mode, '{"App":{"commonTypes":{"Dept":{‸', null))).toEqual([
      'type',
      'attributes',
      'element',
      'name',
      'annotations',
    ]);
  });

  it('does not build the schema name index for schema key completion', () => {
    const collectSpy = vi.mocked(collectSchemaNames);
    const mergeSpy = vi.mocked(mergeSchemaNamesWithModel);
    const mode = { type: 'schema' as const };
    collectSpy.mockClear();
    mergeSpy.mockClear();

    // Key suggestions depend only on the structural path, never on names.
    expect(labels(completions(mode, '{"App":{‸', null))).toEqual([
      'entityTypes',
      'actions',
      'commonTypes',
      'annotations',
    ]);
    expect(labels(completions(mode, '{"App":{"entityTypes":{"User":{"‸', null))).toEqual([
      'shape',
      'enum',
      'memberOfTypes',
      'tags',
      'annotations',
      'external',
    ]);
    expect(collectSpy).not.toHaveBeenCalled();
    expect(mergeSpy).not.toHaveBeenCalled();

    // Value suggestions still build and merge the name index once per request.
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸', null)),
    ).toEqual(['User']);
    expect(collectSpy).toHaveBeenCalledTimes(1);
    expect(mergeSpy).toHaveBeenCalledTimes(1);
  });

  it('does not build the schema name index for boolean schema value completion', () => {
    const collectSpy = vi.mocked(collectSchemaNames);
    const mergeSpy = vi.mocked(mergeSchemaNamesWithModel);
    const mode = { type: 'schema' as const };
    collectSpy.mockClear();
    mergeSpy.mockClear();

    // Boolean values are inserted unquoted and never consult schema names.
    const attributeRequired = completions(
      mode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"String","required":‸}}}}}}}',
      null,
    );
    expect(labels(attributeRequired)).toEqual(['true', 'false']);
    const actionExternal = completions(
      mode,
      '{"App":{"entityTypes":{"User":{"external":‸}}}',
      null,
    );
    expect(labels(actionExternal)).toEqual(['true', 'false']);
    expect(collectSpy).not.toHaveBeenCalled();
    expect(mergeSpy).not.toHaveBeenCalled();

    // Name-based value suggestions still build and merge the index once.
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸', null)),
    ).toEqual(['User']);
    expect(collectSpy).toHaveBeenCalledTimes(1);
    expect(mergeSpy).toHaveBeenCalledTimes(1);
  });

  it('removes the unwrapped root schema form and supports namespaces named like root keys', () => {
    const mode = { type: 'schema' as const };
    expect(labels(completions(mode, '{‸', null))).toEqual([]);
    expect(labels(completions(mode, '{"‸', null))).toEqual([]);
    expect(labels(completions(mode, '{"actions":{"admin":{"‸', null))).toEqual([]);
    // Namespace-level key completion (a namespace may be named `actions`).
    expect(labels(completions(mode, '{"actions":{‸', null))).toEqual([
      'entityTypes',
      'actions',
      'commonTypes',
      'annotations',
    ]);
    expect(labels(completions(mode, '{"actions":{"entityTypes":{"User":{"‸', null))).toEqual([
      'shape',
      'enum',
      'memberOfTypes',
      'tags',
      'annotations',
      'external',
    ]);
    // `entityTypes` as a namespace name, not as a root key.
    expect(labels(completions(mode, '{"entityTypes":{"actions":{"read":{"‸', null))).toEqual([
      'appliesTo',
      'memberOf',
      'annotations',
      'external',
    ]);
    // `actions` as a namespace name with a nested entity type.
    expect(
      labels(
        completions(
          mode,
          '{"actions":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"‸',
          null,
        ),
      ),
    ).toEqual([]);
    expect(
      labels(completions(mode, '{"actions":{"actions":{"read":{"memberOf":[{"‸', null)),
    ).toEqual(['type', 'id']);
  });

  it('supports namespaces named like schema root keys in the model and completion', () => {
    const actionsModel = normalizeCedarSchema({
      actions: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { department: { type: 'String' } },
            },
          },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: [],
              context: {
                type: 'Record',
                attributes: { ctx: { type: 'String' } },
              },
            },
          },
        },
      },
    });
    expect(actionsModel.entityTypes.map((entity) => entity.name)).toEqual(['actions::User']);
    expect(actionsModel.actions.map((action) => action.fullName)).toEqual([
      'actions::Action::"read"',
    ]);
    expect(actionsModel.namespaces).toEqual(['actions']);

    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'actions::Action', id: 'read' },
    };
    expect(labels(completions(contextMode, '{‸', actionsModel))).toEqual(['ctx']);
    expect(
      labels(
        completions(
          { type: 'entities' },
          '[{"uid":{"type":"actions::User","id":"u"},"attrs":{"‸',
          actionsModel,
        ),
      ),
    ).toEqual(['department']);
    expect(
      labels(
        completions(
          { type: 'schema' },
          '{"actions":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸',
          null,
        ),
      ),
    ).toEqual(expect.arrayContaining(['Bool', 'ipaddr', 'Record']));
  });

  it('filters mutually exclusive entity and action keys', () => {
    const mode = { type: 'schema' as const };
    const entityPrefix = '{"App":{"entityTypes":{"User":{';
    expect(labels(completions(mode, `${entityPrefix}"external":true,"‸`, null))).toEqual([
      'memberOfTypes',
      'annotations',
    ]);
    expect(labels(completions(mode, `${entityPrefix}"enum":["G1"],"‸`, null))).toEqual([
      'annotations',
    ]);
    expect(
      labels(
        completions(mode, `${entityPrefix}"shape":{"type":"Record","attributes":{}},"‸`, null),
      ),
    ).toEqual(['memberOfTypes', 'tags', 'annotations']);
    expect(
      labels(completions(mode, `${entityPrefix}"external":true,"memberOfTypes":["User"],"‸`, null)),
    ).toEqual(['annotations']);
    // Cedar rejects `enum` on an entity that also declares `memberOfTypes`.
    expect(labels(completions(mode, `${entityPrefix}"memberOfTypes":["User"],"‸`, null))).toEqual([
      'shape',
      'tags',
      'annotations',
      'external',
    ]);

    const actionPrefix = '{"App":{"actions":{"read":{';
    expect(labels(completions(mode, `${actionPrefix}"external":true,"‸`, null))).toEqual([
      'memberOf',
      'annotations',
    ]);
    expect(
      labels(completions(mode, `${actionPrefix}"appliesTo":{"principalTypes":[],"‸`, null)),
    ).toEqual(['resourceTypes', 'context']);
    expect(
      labels(
        completions(
          mode,
          `${actionPrefix}"appliesTo":{"principalTypes":[],"resourceTypes":[],"‸`,
          null,
        ),
      ),
    ).toEqual(['context']);
    expect(
      labels(
        completions(
          mode,
          `${actionPrefix}"appliesTo":{"principalTypes":[],"resourceTypes":[]},"‸`,
          null,
        ),
      ),
    ).toEqual(['memberOf', 'annotations']);
  });

  it('treats only external:true as external for mutual-exclusion filtering', () => {
    const mode = { type: 'schema' as const };
    const entityPrefix = '{"App":{"entityTypes":{"User":{';
    expect(labels(completions(mode, `${entityPrefix}"external":false,"‸`, null))).toEqual([
      'shape',
      'enum',
      'memberOfTypes',
      'tags',
      'annotations',
    ]);
    expect(
      labels(
        completions(
          mode,
          `${entityPrefix}"external":false,"shape":{"type":"Record","attributes":{}},"‸`,
          null,
        ),
      ),
    ).toEqual(['memberOfTypes', 'tags', 'annotations']);
    const actionPrefix = '{"App":{"actions":{"read":{';
    expect(labels(completions(mode, `${actionPrefix}"external":false,"‸`, null))).toEqual([
      'appliesTo',
      'memberOf',
      'annotations',
    ]);
    expect(labels(completions(mode, `${actionPrefix}"external":true,"‸`, null))).toEqual([
      'memberOf',
      'annotations',
    ]);
    // A non-boolean external value keeps the conservative pre-existing behavior.
    expect(labels(completions(mode, `${entityPrefix}"external":"maybe","‸`, null))).toEqual([
      'memberOfTypes',
      'annotations',
    ]);

    // The combinations previously hidden by external:false validate with cedar-wasm.
    expect(
      isValidSchema({
        App: {
          entityTypes: {
            User: {
              external: false,
              shape: { type: 'Record', attributes: {} },
              tags: { type: 'String' },
            },
          },
          actions: {},
        },
      }),
    ).toBe(true);
    expect(
      isValidSchema({
        App: {
          entityTypes: {},
          actions: {
            read: {
              external: false,
              appliesTo: {
                principalTypes: [],
                resourceTypes: [],
                context: { type: 'Record', attributes: {} },
              },
            },
          },
        },
      }),
    ).toBe(true);
  });

  it('does not apply schema keyword candidates inside user-named key maps', () => {
    const mode = { type: 'schema' as const };
    expect(labels(completions(mode, '{"App":{"entityTypes":{"type":"‸"}}', null))).toEqual([]);
    expect(labels(completions(mode, '{"App":{"actions":{"type":"‸"}}', null))).toEqual([]);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"type":"‸"}}}}}',
          null,
        ),
      ),
    ).toEqual([]);
    for (const key of ['name', 'required', 'attributes', 'annotations']) {
      const text = `{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"${key}":"‸"}}}}}}`;
      expect(labels(completions(mode, text, null)), key).toEqual([]);
    }
    // Attribute/common declarations named `type` still have their own type object.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"type":{"type":"‸"}}}}}}',
          null,
        ),
      ),
    ).toEqual(expect.arrayContaining(['String', 'Record', 'Bool']));
    expect(
      labels(completions(mode, '{"App":{"commonTypes":{"type":{"type":"‸"}}}}', null)),
    ).toEqual(expect.arrayContaining(['String', 'Record']));
    // Attribute named `attributes`: its own type object is a type position, but
    // its nested `attributes` map is user-named.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"attributes":{"type":"‸"}}}}}}',
          null,
        ),
      ),
    ).toEqual(expect.arrayContaining(['String', 'Record']));
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"attributes":{"type":"Record","attributes":{"type":"‸"}}}}}}}}',
          null,
        ),
      ),
    ).toEqual([]);

    // cedar-wasm accepts legal user-named maps and attributes.
    expect(
      isValidSchema({
        App: {
          entityTypes: {
            type: { shape: { type: 'Record', attributes: {} } },
            attributes: { shape: { type: 'Record', attributes: {} } },
            User: {
              shape: {
                type: 'Record',
                attributes: {
                  type: { type: 'String' },
                  name: { type: 'String' },
                  required: { type: 'Boolean' },
                  attributes: {
                    type: 'Record',
                    attributes: { '0': { type: 'String' }, '': { type: 'String' } },
                  },
                  annotations: { type: 'String' },
                },
              },
            },
          },
          actions: {
            type: {
              appliesTo: {
                principalTypes: [],
                resourceTypes: [],
                context: { type: 'Record', attributes: {} },
              },
            },
          },
        },
      }),
    ).toBe(true);
  });

  it('prefers attribute-specific keys for attributes named shape or context', () => {
    const mode = { type: 'schema' as const };
    const attributeKeys = ['type', 'attributes', 'element', 'name', 'annotations', 'required'];
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"shape":{"‸',
          null,
        ),
      ),
    ).toEqual(attributeKeys);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"context":{"‸',
          null,
        ),
      ),
    ).toEqual(attributeKeys);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"tags":{"‸',
          null,
        ),
      ),
    ).toEqual(attributeKeys);
    // A selected scalar type leaves only annotations/required for the attribute.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"context":{"type":"String","‸',
          null,
        ),
      ),
    ).toEqual(['annotations', 'required']);
    // Entities/actions/common types can be named like keyword maps themselves.
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"attributes":{"shape":{"‸', null)),
    ).toEqual(['type', 'attributes']);
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"attributes":{"tags":{"‸', null)),
    ).toEqual(['type', 'attributes', 'element', 'name']);
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"attributes":{"annotations":{"‸', null)),
    ).toEqual([]);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"commonTypes":{"attributes":{"type":"Record","attributes":{"‸',
          null,
        ),
      ),
    ).toEqual([]);
    // Other keyword names can also be attribute names, including inside action
    // contexts where an enclosing `appliesTo` exists.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"annotations":{"‸',
          null,
        ),
      ),
    ).toEqual(attributeKeys);
    // A type value inside an attribute named `annotations` is still a type.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"annotations":{"type":"‸',
          null,
        ),
      ),
    ).toEqual(expect.arrayContaining(['String', 'Bool', 'ipaddr']));
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"attributes":{"‸',
          null,
        ),
      ),
    ).toEqual(attributeKeys);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"actions":{"read":{"appliesTo":{"context":{"type":"Record","attributes":{"appliesTo":{"‸',
          null,
        ),
      ),
    ).toEqual(attributeKeys);
  });

  it('treats an attribute named annotations under a common type named attributes as a type object', () => {
    const mode = { type: 'schema' as const };
    const prefix =
      '{"App":{"commonTypes":{"attributes":{"type":"Record","attributes":{"annotations":{';
    expect(labels(completions(mode, `${prefix}‸}}}}}}`, null))).toEqual([
      'type',
      'attributes',
      'element',
      'name',
      'annotations',
      'required',
    ]);
    expect(labels(completions(mode, `${prefix}"type":"‸"}}}}}}`, null))).toEqual(
      expect.arrayContaining(['String', 'Record', 'Bool', 'ipaddr']),
    );
    expect(
      labels(completions(mode, `${prefix}"type":"Entity","name":"‸"}}}}}}`, commonModel)),
    ).toEqual(expect.arrayContaining(['User']));

    // A real annotations map on a common type named `attributes` stays
    // free-form: no schema keyword or type suggestions.
    const annotationsMap = '{"App":{"commonTypes":{"attributes":{"annotations":{';
    expect(labels(completions(mode, `${annotationsMap}‸}}}}`, null))).toEqual([]);
    expect(labels(completions(mode, `${annotationsMap}"type":"‸"}}}}`, null))).toEqual([]);
  });

  it('narrows type-object keys from the selected type', () => {
    const mode = { type: 'schema' as const };
    const attributePrefix =
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{';
    expect(labels(completions(mode, `${attributePrefix}"type":"Record","‸`, null))).toEqual([
      'attributes',
      'annotations',
      'required',
    ]);
    expect(labels(completions(mode, `${attributePrefix}"type":"Set","‸`, null))).toEqual([
      'element',
      'annotations',
      'required',
    ]);
    expect(labels(completions(mode, `${attributePrefix}"type":"Entity","‸`, null))).toEqual([
      'name',
      'annotations',
      'required',
    ]);
    expect(labels(completions(mode, `${attributePrefix}"type":"String","‸`, null))).toEqual([
      'annotations',
      'required',
    ]);
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","‸', null)),
    ).toEqual(['attributes']);
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"User":{"shape":{"type":"Reused","‸', null)),
    ).toEqual([]);
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"User":{"tags":{"type":"Entity","‸', null)),
    ).toEqual(['name']);
  });

  it('suggests type values including Bool, extensions, and declared common types', () => {
    const mode = { type: 'schema' as const };
    const typeValues = labels(
      completions(
        mode,
        '{"App":{"commonTypes":{"Dept":{"type":"String"},"Reused":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸',
        null,
      ),
    );
    expect(typeValues).toEqual([
      'String',
      'Long',
      'Boolean',
      'Bool',
      'Set',
      'Record',
      'Entity',
      'EntityOrCommon',
      'Extension',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
      'Dept',
      'Reused',
    ]);
    expect(typeValues).not.toContain('User');

    const contextTypeValues = labels(
      completions(
        mode,
        '{"App":{"commonTypes":{"Ctx":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"actions":{"read":{"appliesTo":{"context":{"type":"‸',
        null,
      ),
    );
    // Shapes and contexts require a record type: Record, EntityOrCommon, and
    // record-typed common types are valid there.
    expect(contextTypeValues).toEqual(['Record', 'EntityOrCommon', 'Ctx']);

    const shapeTypeValues = labels(
      completions(
        mode,
        '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"‸',
        null,
      ),
    );
    expect(shapeTypeValues).toEqual(['Record', 'EntityOrCommon', 'R']);

    // Record-typed aliases and EntityOrCommon aliases pointing at a record
    // common type are valid shape types too; non-record common types are not.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Alias":{"type":"Base"},"ViaEoc":{"type":"EntityOrCommon","name":"Base"},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"‸',
          null,
        ),
      ),
    ).toEqual(['Record', 'EntityOrCommon', 'Base', 'Alias', 'ViaEoc']);

    // Record-typed common types declared in another namespace stay qualified.
    expect(
      labels(
        completions(
          mode,
          '{"Other":{"commonTypes":{"Shared":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"entityTypes":{},"actions":{}},"App":{"entityTypes":{"User":{"shape":{"type":"‸',
          null,
        ),
      ),
    ).toEqual(['Record', 'EntityOrCommon', 'Other::Shared']);

    // A current-namespace non-record common type shadows a same-named root
    // record common type, so `R` must not be offered as a valid shape type.
    expect(
      labels(
        completions(
          mode,
          '{"":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{},"actions":{}},"App":{"commonTypes":{"R":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"‸',
          null,
        ),
      ),
    ).toEqual(['Record', 'EntityOrCommon']);

    // Record-typed common types known only from the supplied model are offered.
    expect(
      labels(completions(mode, '{"App":{"entityTypes":{"User":{"shape":{"type":"‸', commonModel)),
    ).toEqual(['Record', 'EntityOrCommon', 'ReusedContext']);

    // EntityOrCommon names for shapes/contexts are limited to record commons.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"EntityOrCommon","name":"‸',
          null,
        ),
      ),
    ).toEqual(['R']);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"EntityOrCommon","‸',
          null,
        ),
      ),
    ).toEqual(['name']);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"actions":{"read":{"appliesTo":{"context":{"type":"EntityOrCommon","‸',
          null,
        ),
      ),
    ).toEqual(['name']);

    // Other namespaces' common types are referenced with a namespace qualifier.
    expect(
      labels(
        completions(
          mode,
          '{"Other":{"commonTypes":{"Shared":{"type":"String"}},"actions":{}},"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸',
          null,
        ),
      ),
    ).toContain('Other::Shared');

    // Entity/common names from a supplied schema model fill in declarations
    // that are missing from the JSON being edited.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸',
          commonModel,
        ),
      ),
    ).toEqual(expect.arrayContaining(['ReusedContext', 'Bool', 'ipaddr']));
  });

  it('offers only cedar-wasm-valid shape and context type candidates', () => {
    const mode = { type: 'schema' as const };
    const commonTypes = {
      Base: { type: 'Record', attributes: {} },
      Alias: { type: 'Base' },
      ViaEoc: { type: 'EntityOrCommon', name: 'Base' },
      Text: { type: 'String' },
    };
    const shapeValues = labels(
      completions(
        mode,
        '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Alias":{"type":"Base"},"ViaEoc":{"type":"EntityOrCommon","name":"Base"},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"‸',
        null,
      ),
    );
    expect(shapeValues).toEqual(['Record', 'EntityOrCommon', 'Base', 'Alias', 'ViaEoc']);
    for (const value of shapeValues) {
      const shape =
        value === 'Record'
          ? { type: 'Record', attributes: {} }
          : value === 'EntityOrCommon'
            ? { type: value, name: 'Base' }
            : { type: value };
      expect(
        isValidSchema({
          App: { commonTypes, entityTypes: { User: { shape } }, actions: {} },
        }),
        value,
      ).toBe(true);
    }
    const contextValues = labels(
      completions(
        mode,
        '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Alias":{"type":"Base"},"ViaEoc":{"type":"EntityOrCommon","name":"Base"},"Text":{"type":"String"}},"actions":{"read":{"appliesTo":{"context":{"type":"‸',
        null,
      ),
    );
    expect(contextValues).toEqual(['Record', 'EntityOrCommon', 'Base', 'Alias', 'ViaEoc']);
    for (const value of contextValues) {
      const context =
        value === 'Record'
          ? { type: 'Record', attributes: {} }
          : value === 'EntityOrCommon'
            ? { type: value, name: 'Base' }
            : { type: value };
      expect(
        isValidSchema({
          App: {
            commonTypes,
            entityTypes: {},
            actions: {
              read: {
                appliesTo: { principalTypes: [], resourceTypes: [], context },
              },
            },
          },
        }),
        value,
      ).toBe(true);
    }
    // EntityOrCommon name candidates for shapes are record-typed common types.
    const shapeNameValues = labels(
      completions(
        mode,
        '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Alias":{"type":"Base"},"ViaEoc":{"type":"EntityOrCommon","name":"Base"},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"EntityOrCommon","name":"‸',
        null,
      ),
    );
    expect(shapeNameValues).toEqual(['Base', 'Alias', 'ViaEoc']);
    for (const name of shapeNameValues) {
      expect(
        isValidSchema({
          App: {
            commonTypes,
            entityTypes: { User: { shape: { type: 'EntityOrCommon', name } } },
            actions: {},
          },
        }),
        name,
      ).toBe(true);
    }
  });

  it('offers EntityOrCommon for shapes and contexts and narrows keys and names after it', () => {
    const mode = { type: 'schema' as const };
    const shapePrefix =
      '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":';
    const contextPrefix =
      '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"actions":{"read":{"appliesTo":{"context":';
    const typeValues = ['Record', 'EntityOrCommon', 'Base'];

    expect(labels(completions(mode, `${shapePrefix}{"type":"‸`, null))).toEqual(typeValues);
    expect(labels(completions(mode, `${contextPrefix}{"type":"‸`, null))).toEqual(typeValues);

    // Accepting EntityOrCommon narrows the type object to `name`, whose
    // candidates stay limited to record-typed common types.
    const acceptedShape = acceptCompletion(
      mode,
      `${shapePrefix}{"type":"‸"}`,
      'EntityOrCommon',
      null,
    );
    expect(acceptedShape).toContain('"type":"EntityOrCommon"');
    for (const prefix of [shapePrefix, contextPrefix]) {
      expect(labels(completions(mode, `${prefix}{"type":"EntityOrCommon","‸`, null))).toEqual([
        'name',
      ]);
      expect(
        labels(completions(mode, `${prefix}{"type":"EntityOrCommon","name":"‸`, null)),
      ).toEqual(['Base']);
    }
  });

  it('suggests name values from the selected type', () => {
    const mode = { type: 'schema' as const };
    const schemaPrefix =
      '{"Other":{"entityTypes":{"Admin":{}},"actions":{}},' +
      '"App":{"commonTypes":{"Reused":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{';
    expect(
      labels(completions(mode, `${schemaPrefix}"owner":{"type":"Entity","name":"‸`, null)),
    ).toEqual(['Other::Admin', 'User']);
    expect(
      labels(completions(mode, `${schemaPrefix}"ip":{"type":"Extension","name":"‸`, null)),
    ).toEqual(['ipaddr', 'decimal', 'datetime', 'duration']);
    expect(
      labels(completions(mode, `${schemaPrefix}"owner":{"type":"EntityOrCommon","name":"‸`, null)),
    ).toEqual([
      'Other::Admin',
      'User',
      'Reused',
      'String',
      'Long',
      'Bool',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    expect(labels(completions(mode, `${schemaPrefix}"owner":{"name":"‸`, null))).toEqual([
      'Other::Admin',
      'User',
      'Reused',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    expect(
      labels(completions(mode, `${schemaPrefix}"owner":{"type":"Entity","name":"‸`, null)),
    ).not.toContain('Reused');
    // Free-form annotations never receive name/type suggestions.
    expect(labels(completions(mode, '{"App":{"annotations":{"name":"‸', null))).toEqual([]);

    // Entity names from a supplied schema model are merged into current JSON names.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"‸',
          schemaModel,
        ),
      ),
    ).toEqual(['User', 'Photo']);
  });

  it('classifies allowed schema name kinds from position and sibling type', () => {
    expect(schemaNameKinds('shape', 'EntityOrCommon')).toEqual(['recordCommon']);
    expect(schemaNameKinds('context', 'EntityOrCommon')).toEqual(['recordCommon']);
    expect(schemaNameKinds('shape', 'Entity')).toEqual([]);
    expect(schemaNameKinds('context', undefined)).toEqual([]);
    expect(schemaNameKinds('general', 'Entity')).toEqual(['entity']);
    expect(schemaNameKinds('general', 'Extension')).toEqual(['extension']);
    expect(schemaNameKinds('general', 'EntityOrCommon')).toEqual([
      'entity',
      'common',
      'extension',
      'primitive',
    ]);
    expect(schemaNameKinds('general', undefined)).toEqual(['entity', 'common', 'extension']);
    expect(schemaNameKinds('general', 'Record')).toEqual(['entity', 'common', 'extension']);
    // `Boolean` is never an EntityOrCommon name; completion and hover share
    // this list so they cannot drift apart.
    expect(JSON_SCHEMA_PRIMITIVE_NAME_VALUES).toEqual(['String', 'Long', 'Bool']);
  });

  it('shares name-kind rules between completion and hover', () => {
    const schemaMode = { type: 'schema' as const };
    const generalBase =
      '{"Other":{"entityTypes":{"Admin":{}},"actions":{}},' +
      '"App":{"commonTypes":{"Reused":{"type":"Record","attributes":{}},"Text":{"type":"String"}},' +
      '"entityTypes":{"User":{"shape":{"type":"Record","attributes":{';
    const generalSuffix = '}}}}}}}';
    const entityNamePrefix = `${generalBase}"owner":{"type":"Entity","name":"`;
    const extensionNamePrefix = `${generalBase}"ip":{"type":"Extension","name":"`;
    const entityOrCommonNamePrefix = `${generalBase}"owner":{"type":"EntityOrCommon","name":"`;
    const untypedNamePrefix = `${generalBase}"owner":{"name":"`;
    const hoverName = (prefix: string, value: string) =>
      hoverAtCursor(schemaMode, `${prefix}‸${value}"${generalSuffix}`, null);

    // Entity names: entity types only.
    expect(labels(completions(schemaMode, `${entityNamePrefix}‸`, null))).toEqual([
      'Other::Admin',
      'User',
    ]);
    expect(markdown(hoverName(entityNamePrefix, 'User'))).toContain(
      'Cedar JSON schema entity type',
    );
    expect(hoverName(entityNamePrefix, 'Reused')).toBeNull();
    expect(hoverName(entityNamePrefix, 'ipaddr')).toBeNull();
    expect(hoverName(entityNamePrefix, 'Bool')).toBeNull();
    expect(hoverName(entityNamePrefix, 'Boolean')).toBeNull();

    // Extension names: extension types only.
    expect(labels(completions(schemaMode, `${extensionNamePrefix}‸`, null))).toEqual([
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    expect(markdown(hoverName(extensionNamePrefix, 'ipaddr'))).toContain(
      'Cedar JSON schema extension type',
    );
    expect(hoverName(extensionNamePrefix, 'User')).toBeNull();
    expect(hoverName(extensionNamePrefix, 'Reused')).toBeNull();
    expect(hoverName(extensionNamePrefix, 'Bool')).toBeNull();
    expect(hoverName(extensionNamePrefix, 'Boolean')).toBeNull();

    // EntityOrCommon names: entities, commons, non-Boolean primitives, and
    // extensions, with matching hover docs.
    expect(labels(completions(schemaMode, `${entityOrCommonNamePrefix}‸`, null))).toEqual([
      'Other::Admin',
      'User',
      'Reused',
      'Text',
      'String',
      'Long',
      'Bool',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    expect(markdown(hoverName(entityOrCommonNamePrefix, 'User'))).toContain(
      'Cedar JSON schema entity type',
    );
    expect(markdown(hoverName(entityOrCommonNamePrefix, 'Reused'))).toContain(
      'Common type declared in this schema',
    );
    expect(markdown(hoverName(entityOrCommonNamePrefix, 'Text'))).toContain(
      'Common type declared in this schema',
    );
    expect(markdown(hoverName(entityOrCommonNamePrefix, 'String'))).toContain('Cedar string type');
    expect(markdown(hoverName(entityOrCommonNamePrefix, 'Bool'))).toContain('alias of `Boolean`');
    expect(markdown(hoverName(entityOrCommonNamePrefix, 'ipaddr'))).toContain(
      'Cedar JSON schema extension type',
    );
    expect(hoverName(entityOrCommonNamePrefix, 'Boolean')).toBeNull();

    // No sibling type: entities, commons, and extensions; no primitives.
    expect(labels(completions(schemaMode, `${untypedNamePrefix}‸`, null))).toEqual([
      'Other::Admin',
      'User',
      'Reused',
      'Text',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
    ]);
    expect(markdown(hoverName(untypedNamePrefix, 'User'))).toContain(
      'Cedar JSON schema entity type',
    );
    expect(markdown(hoverName(untypedNamePrefix, 'Reused'))).toContain(
      'Common type declared in this schema',
    );
    expect(markdown(hoverName(untypedNamePrefix, 'ipaddr'))).toContain(
      'Cedar JSON schema extension type',
    );
    expect(hoverName(untypedNamePrefix, 'Bool')).toBeNull();
    expect(hoverName(untypedNamePrefix, 'String')).toBeNull();
    expect(hoverName(untypedNamePrefix, 'Boolean')).toBeNull();

    // General `type` values keep their full vocabulary and docs.
    const generalTypePrefix = `${generalBase}"x":{"type":"`;
    expect(labels(completions(schemaMode, `${generalTypePrefix}‸`, null))).toEqual([
      'String',
      'Long',
      'Boolean',
      'Bool',
      'Set',
      'Record',
      'Entity',
      'EntityOrCommon',
      'Extension',
      'ipaddr',
      'decimal',
      'datetime',
      'duration',
      'Reused',
      'Text',
    ]);
    expect(
      markdown(hoverAtCursor(schemaMode, `${generalTypePrefix}‸Boolean"${generalSuffix}`, null)),
    ).toContain('Cedar boolean type');
    expect(
      markdown(hoverAtCursor(schemaMode, `${generalTypePrefix}‸Reused"${generalSuffix}`, null)),
    ).toContain('Common type declared in this schema');

    // Shape type objects: EntityOrCommon names are record-typed common types.
    const shapeBase =
      '{"App":{"commonTypes":{"Base":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"entityTypes":{"User":{"shape":';
    const shapeSuffix = '}}}}}';
    const shapeEntityOrCommonPrefix = `${shapeBase}{"type":"EntityOrCommon","name":"`;
    const shapeHover = (prefix: string, value: string) =>
      hoverAtCursor(schemaMode, `${prefix}‸${value}"${shapeSuffix}`, null);
    expect(labels(completions(schemaMode, `${shapeEntityOrCommonPrefix}‸`, null))).toEqual([
      'Base',
    ]);
    expect(markdown(shapeHover(shapeEntityOrCommonPrefix, 'Base'))).toContain(
      'Common type declared in this schema',
    );
    expect(shapeHover(shapeEntityOrCommonPrefix, 'Text')).toBeNull();
    expect(shapeHover(shapeEntityOrCommonPrefix, 'User')).toBeNull();
    expect(shapeHover(shapeEntityOrCommonPrefix, 'Bool')).toBeNull();
    expect(shapeHover(shapeEntityOrCommonPrefix, 'Boolean')).toBeNull();
    expect(shapeHover(shapeEntityOrCommonPrefix, 'ipaddr')).toBeNull();

    // Entity, Extension, and omitted sibling types are refused for shapes.
    for (const fragment of [
      '{"type":"Entity","name":"',
      '{"type":"Extension","name":"',
      '{"name":"',
    ]) {
      const prefix = `${shapeBase}${fragment}`;
      expect(labels(completions(schemaMode, `${prefix}‸`, null)), fragment).toEqual([]);
      expect(shapeHover(prefix, 'Base'), fragment).toBeNull();
      expect(shapeHover(prefix, 'User'), fragment).toBeNull();
      expect(shapeHover(prefix, 'ipaddr'), fragment).toBeNull();
    }

    const shapeTypePrefix = `${shapeBase}{"type":"`;
    expect(labels(completions(schemaMode, `${shapeTypePrefix}‸`, null))).toEqual([
      'Record',
      'EntityOrCommon',
      'Base',
    ]);
    expect(markdown(shapeHover(shapeTypePrefix, 'Record'))).toContain('Cedar record type');
    expect(markdown(shapeHover(shapeTypePrefix, 'EntityOrCommon'))).toContain('For entity shapes');
    expect(markdown(shapeHover(shapeTypePrefix, 'Base'))).toContain(
      'Common type declared in this schema',
    );
    expect(shapeHover(shapeTypePrefix, 'Bool')).toBeNull();

    // Action context type objects follow the same name-kind rules.
    const contextBase =
      '{"App":{"commonTypes":{"Ctx":{"type":"Record","attributes":{}},"Text":{"type":"String"}},"actions":{"read":{"appliesTo":{"context":';
    const contextSuffix = '}}}}}}';
    const contextEntityOrCommonPrefix = `${contextBase}{"type":"EntityOrCommon","name":"`;
    const contextHover = (prefix: string, value: string) =>
      hoverAtCursor(schemaMode, `${prefix}‸${value}"${contextSuffix}`, null);
    expect(labels(completions(schemaMode, `${contextEntityOrCommonPrefix}‸`, null))).toEqual([
      'Ctx',
    ]);
    expect(markdown(contextHover(contextEntityOrCommonPrefix, 'Ctx'))).toContain(
      'Common type declared in this schema',
    );
    expect(contextHover(contextEntityOrCommonPrefix, 'Text')).toBeNull();
    expect(contextHover(contextEntityOrCommonPrefix, 'User')).toBeNull();
    expect(contextHover(contextEntityOrCommonPrefix, 'Bool')).toBeNull();
    expect(contextHover(contextEntityOrCommonPrefix, 'Boolean')).toBeNull();
    expect(contextHover(contextEntityOrCommonPrefix, 'ipaddr')).toBeNull();

    for (const fragment of [
      '{"type":"Entity","name":"',
      '{"type":"Extension","name":"',
      '{"name":"',
    ]) {
      const prefix = `${contextBase}${fragment}`;
      expect(labels(completions(schemaMode, `${prefix}‸`, null)), fragment).toEqual([]);
      expect(contextHover(prefix, 'Ctx'), fragment).toBeNull();
      expect(contextHover(prefix, 'User'), fragment).toBeNull();
      expect(contextHover(prefix, 'ipaddr'), fragment).toBeNull();
    }

    const contextTypePrefix = `${contextBase}{"type":"`;
    expect(labels(completions(schemaMode, `${contextTypePrefix}‸`, null))).toEqual([
      'Record',
      'EntityOrCommon',
      'Ctx',
    ]);
    expect(markdown(contextHover(contextTypePrefix, 'Record'))).toContain('Cedar record type');
    expect(markdown(contextHover(contextTypePrefix, 'EntityOrCommon'))).toContain(
      'For entity shapes',
    );
    expect(markdown(contextHover(contextTypePrefix, 'Ctx'))).toContain(
      'Common type declared in this schema',
    );
    expect(contextHover(contextTypePrefix, 'Bool')).toBeNull();

    // Unwrapped roots are not schemas: completion offers nothing there, and
    // hover no longer documents static builtins/extensions the completion
    // refuses.
    const unwrappedNamePrefix =
      '{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"EntityOrCommon","name":"';
    const unwrappedNameSuffix = '}}}}}}';
    expect(labels(completions(schemaMode, `${unwrappedNamePrefix}‸`, null))).toEqual([]);
    expect(
      hoverAtCursor(schemaMode, `${unwrappedNamePrefix}‸ipaddr"${unwrappedNameSuffix}`, null),
    ).toBeNull();
    const unwrappedTypePrefix = '{"entityTypes":{"User":{"shape":{"type":"';
    expect(labels(completions(schemaMode, `${unwrappedTypePrefix}‸`, null))).toEqual([]);
    expect(hoverAtCursor(schemaMode, `${unwrappedTypePrefix}‸Record"}}}}`, null)).toBeNull();
  });

  it('suggests boolean values for required and external flags', () => {
    const mode = { type: 'schema' as const };
    const requiredText =
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":‸';
    expect(labels(completions(mode, requiredText, null))).toEqual(['true', 'false']);
    expect(completions(mode, requiredText, null)[0].insertText).toBe('true');

    const externalText = '{"App":{"entityTypes":{"User":{"external":‸';
    expect(labels(completions(mode, externalText, null))).toEqual(['true', 'false']);
    expect(completions(mode, externalText, null)[0].insertText).toBe('true');

    const quotedExternal = '{"App":{"actions":{"read":{"external":"‸';
    expect(labels(completions(mode, quotedExternal, null))).toEqual(['true', 'false']);
    expect(completions(mode, quotedExternal, null)[0].insertText).toBe('true');

    // Inside a string the completion replaces the whole quoted token, so the
    // result is the JSON boolean `true`, not the string `"true"`.
    const emptyQuoted = acceptCompletion(
      mode,
      '{"App":{"entityTypes":{"User":{"external":"‸"}},"actions":{}}}',
      'true',
      null,
    );
    expect(emptyQuoted).toBe('{"App":{"entityTypes":{"User":{"external":true}},"actions":{}}}');
    expect(emptyQuoted).not.toContain('"true"');
    expect(isValidSchema(JSON.parse(emptyQuoted))).toBe(true);

    const typedQuoted = acceptCompletion(
      mode,
      '{"App":{"entityTypes":{"User":{"external":"tr‸"}},"actions":{}}}',
      'true',
      null,
    );
    expect(typedQuoted).toBe('{"App":{"entityTypes":{"User":{"external":true}},"actions":{}}}');
    expect(isValidSchema(JSON.parse(typedQuoted))).toBe(true);
    // Monaco filters by the text from the replacement range start (the opening
    // quote) to the cursor, so in-string boolean filterText includes it.
    const typedQuotedItems = completions(
      mode,
      '{"App":{"entityTypes":{"User":{"external":"tr‸"}},"actions":{}}}',
      null,
    );
    expect(itemForLabel(typedQuotedItems, 'true').filterText).toBe('"true');
    expect(itemForLabel(typedQuotedItems, 'false').filterText).toBe('"false');
    const spacedQuotedItems = completions(
      mode,
      '{"App":{"entityTypes":{"User":{"external":" tr‸"}},"actions":{}}}',
      null,
    );
    expect(itemForLabel(spacedQuotedItems, 'true').filterText).toBe('" true');

    const closedQuoted = acceptCompletion(
      mode,
      '{"App":{"entityTypes":{"User":{"external":"fal‸se"}},"actions":{}}}',
      'true',
      null,
    );
    expect(closedQuoted).toBe('{"App":{"entityTypes":{"User":{"external":true}},"actions":{}}}');
    expect(isValidSchema(JSON.parse(closedQuoted))).toBe(true);

    const requiredFalse = acceptCompletion(
      mode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":"‸"}}}}},"actions":{}}}',
      'false',
      null,
    );
    expect(requiredFalse).toBe(
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":false}}}}},"actions":{}}}',
    );
    expect(isValidSchema(JSON.parse(requiredFalse))).toBe(true);

    // Annotation values that happen to use these key names are not booleans.
    expect(labels(completions(mode, '{"App":{"annotations":{"required":"‸', null))).toEqual([]);
    expect(labels(completions(mode, '{"App":{"annotations":{"external":"‸', null))).toEqual([]);
  });

  it('clamps unterminated boolean string ranges to the caret', () => {
    const mode = { type: 'schema' as const };
    // An unterminated string literal consumes everything to end of input, so
    // its lexer span ends at EOF. Accepting a boolean must replace only the
    // quoted prefix up to the caret and leave the trailing closers intact.
    const unterminatedEntity =
      '{"App":{"actions":{},"entityTypes":{"User":{"external":"fal' + MARKER + '}}}}';
    const entityResult = acceptCompletion(mode, unterminatedEntity, 'true', null);
    expect(entityResult).toBe('{"App":{"actions":{},"entityTypes":{"User":{"external":true}}}}');
    expect(isValidSchema(JSON.parse(entityResult))).toBe(true);

    const unterminatedRequired =
      '{"App":{"actions":{},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":"fal' +
      MARKER +
      '}}}}}}}';
    const requiredResult = acceptCompletion(mode, unterminatedRequired, 'false', null);
    expect(requiredResult).toBe(
      '{"App":{"actions":{},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":false}}}}}}}',
    );
    expect(isValidSchema(JSON.parse(requiredResult))).toBe(true);

    // Terminated tokens still replace through their closing quote and preserve
    // following sibling members.
    const terminatedWithSibling =
      '{"App":{"actions":{},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":"fal' +
      MARKER +
      'se","annotations":{"doc":"x"}}}}}}}}';
    const terminatedResult = acceptCompletion(mode, terminatedWithSibling, 'true', null);
    expect(terminatedResult).toBe(
      '{"App":{"actions":{},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","required":true,"annotations":{"doc":"x"}}}}}}}}',
    );
    expect(isValidSchema(JSON.parse(terminatedResult))).toBe(true);

    // Non-boolean string values replace from the opening quote through the
    // caret with a closed JSON string, so an unterminated type value keeps
    // trailing braces intact and produces valid JSON.
    const unterminatedType =
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"Str' + MARKER + '}}}}';
    const typeResult = acceptCompletion(mode, unterminatedType, 'String', null);
    expect(typeResult).toBe(
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"String"}}}}',
    );
    expect(typeResult.endsWith('"}}}}')).toBe(true);
    expect(isValidSchema(JSON.parse(typeResult))).toBe(true);

    const terminatedType =
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"Str' + MARKER + 'ing"}}}}';
    const terminatedTypeResult = acceptCompletion(mode, terminatedType, 'String', null);
    expect(terminatedTypeResult).toBe(
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"String"}}}}',
    );
    expect(isValidSchema(JSON.parse(terminatedTypeResult))).toBe(true);
  });

  it('closes unterminated string values with quoted literals while preserving trailing closers', () => {
    const schemaMode = { type: 'schema' as const };
    const entityMode = { type: 'entities' as const };

    // At end of input the inserted literal closes the string; appending the
    // missing braces yields a valid schema.
    const eofType = acceptCompletion(
      schemaMode,
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"Str' + MARKER,
      'String',
      null,
    );
    expect(eofType).toBe(
      '{"App":{"actions":{},"entityTypes":{},"commonTypes":{"R":{"type":"String"',
    );
    expect(isValidSchema(JSON.parse(eofType + '}}}}'))).toBe(true);

    // A schema name value before trailing closers keeps the closers outside
    // the inserted literal.
    const nameSchema = {
      App: {
        actions: {},
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { owner: { type: 'Entity', name: 'User' } },
            },
          },
        },
      },
    };
    const nameValid = JSON.stringify(nameSchema);
    const nameSource = nameValid.replace('"name":"User"', `"name":"Us${MARKER}`);
    const nameItems = completions(schemaMode, nameSource, null);
    expect(itemForLabel(nameItems, 'User').filterText).toBe('"User');
    expect(acceptCompletion(schemaMode, nameSource, 'User', null)).toBe(nameValid);
    expect(isValidSchema(nameSchema)).toBe(true);

    // Extension names use the same quoted-literal contract.
    const extensionSchema = {
      App: {
        actions: {},
        entityTypes: {
          User: { shape: { type: 'Record', attributes: { ip: { type: 'ipaddr' } } } },
        },
      },
    };
    const extensionValid = JSON.stringify(extensionSchema);
    const extensionSource = extensionValid.replace('"type":"ipaddr"', `"type":"ipad${MARKER}`);
    expect(acceptCompletion(schemaMode, extensionSource, 'ipaddr', null)).toBe(extensionValid);
    expect(isValidSchema(extensionSchema)).toBe(true);

    // Common type names use the same quoted-literal contract.
    const commonSchema = {
      App: {
        actions: {},
        commonTypes: { Reused: { type: 'Record', attributes: {} } },
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { ctx: { type: 'EntityOrCommon', name: 'Reused' } },
            },
          },
        },
      },
    };
    const commonValid = JSON.stringify(commonSchema);
    const commonSource = commonValid.replace('"name":"Reused"', `"name":"Reu${MARKER}`);
    expect(acceptCompletion(schemaMode, commonSource, 'Reused', null)).toBe(commonValid);
    expect(isValidSchema(commonSchema)).toBe(true);

    // Entity UID type and enum-id values before trailing closers.
    const entityTypeValid = JSON.stringify([
      { attrs: {}, parents: [], uid: { id: 'u', type: 'App::User' } },
    ]);
    const entityTypeSource = entityTypeValid.replace(
      '"type":"App::User"',
      `"type":"App::Us${MARKER}`,
    );
    expect(acceptCompletion(entityMode, entityTypeSource, 'App::User')).toBe(entityTypeValid);
    expect(isValidEntities(JSON.parse(entityTypeValid))).toBe(true);

    const enumValid = JSON.stringify([
      { attrs: {}, parents: [], uid: { type: 'App::Group', id: 'g1' } },
    ]);
    const enumSource = enumValid.replace('"id":"g1"', `"id":"g${MARKER}`);
    expect(acceptCompletion(entityMode, enumSource, 'g1', hierarchyModel)).toBe(enumValid);
    expect(isValidEntities(JSON.parse(enumValid))).toBe(true);
  });

  it('escapes unterminated in-string enum values and key completions', () => {
    const entityMode = { type: 'entities' as const };
    const unterminatedId =
      '[{"attrs":{},"parents":[],"uid":{"type":"App::Group","id":"' + MARKER + '}}]';

    // Enum values are inserted as quoted JSON string literals, escaping
    // quotes, backslashes, and control characters.
    const idItems = completions(entityMode, unterminatedId, escapingModel);
    expect(idItems.map((item) => item.insertText)).toEqual([
      '"a\\"b"',
      '"c\\\\d"',
      '"line\\nbreak"',
    ]);
    for (const value of ['a"b', 'c\\d', 'line\nbreak']) {
      const result = acceptCompletion(entityMode, unterminatedId, value, escapingModel);
      expect(result).toBe(
        `[{"attrs":{},"parents":[],"uid":{"type":"App::Group","id":${JSON.stringify(value)}}}]`,
      );
      expect(JSON.parse(result)).toEqual([
        { attrs: {}, parents: [], uid: { type: 'App::Group', id: value } },
      ]);
      expect(isValidEntities(JSON.parse(result))).toBe(true);
    }

    // Terminated literals keep content-only insertion.
    const terminatedId = '[{"attrs":{},"parents":[],"uid":{"type":"App::Group","id":"a\\"‸"}}]';
    expect(
      itemForLabel(completions(entityMode, terminatedId, escapingModel), 'a"b').insertText,
    ).toBe('a\\"b');
    const terminatedResult = acceptCompletion(entityMode, terminatedId, 'a"b', escapingModel);
    expect(terminatedResult).toBe(
      '[{"attrs":{},"parents":[],"uid":{"type":"App::Group","id":"a\\"b"}}]',
    );
    expect(isValidEntities(JSON.parse(terminatedResult))).toBe(true);

    // Key completion closes the quote before preserved content after the caret.
    const keySource =
      '[{"uid":{"type":"App::User","id":"u"},"parents":[],"attrs":{"dep' + MARKER + ': 1}}]';
    const keyItems = completions(entityMode, keySource);
    expect(itemForLabel(keyItems, 'department').insertText).toBe('"department"');
    expect(itemForLabel(keyItems, 'department').filterText).toBe('"department');
    expect(acceptCompletion(entityMode, keySource, 'department')).toBe(
      '[{"uid":{"type":"App::User","id":"u"},"parents":[],"attrs":{"department": 1}}]',
    );

    // Escaped attribute names are quoted and escaped the same way.
    const escapedKeySource =
      '[{"uid":{"type":"App::User","id":"u"},"parents":[],"attrs":{"weird\\"' + MARKER + ': 1}}]';
    const escapedKeyResult = acceptCompletion(
      entityMode,
      escapedKeySource,
      'weird"name',
      escapingModel,
    );
    expect(escapedKeyResult).toBe(
      '[{"uid":{"type":"App::User","id":"u"},"parents":[],"attrs":{"weird\\"name": 1}}]',
    );
    expect(JSON.parse(escapedKeyResult)).toEqual([
      { attrs: { 'weird"name': 1 }, parents: [], uid: { type: 'App::User', id: 'u' } },
    ]);
    expect(isValidEntities(JSON.parse(escapedKeyResult))).toBe(true);
  });

  it('infers schema entity/action names for schema-mode value completion', () => {
    const mode = { type: 'schema' as const };
    expect(
      labels(
        completions(
          mode,
          '{"Other":{"entityTypes":{"Admin":{}},"actions":{"manage":{}}},"App":{"entityTypes":{"User":{},"Photo":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸',
          null,
        ),
      ),
    ).toEqual(['Other::Admin', 'User', 'Photo']);

    expect(
      labels(
        completions(
          mode,
          '{"Other":{"entityTypes":{"Admin":{}},"actions":{"manage":{}}},"App":{"entityTypes":{"User":{"memberOfTypes":["‸',
          null,
        ),
      ),
    ).toEqual(['Other::Admin', 'User']);

    expect(
      labels(
        completions(
          mode,
          '{"":{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸',
          null,
        ),
      ),
    ).toEqual(['User']);

    expect(
      labels(
        completions(
          mode,
          '{"actions":{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸',
          null,
        ),
      ),
    ).toEqual(['User']);

    // An action may itself be named `actions`; self-exclusion still applies.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"actions":{"actions":{},"read":{},"admin":{"memberOf":[{"type":"Action","id":"‸',
          null,
        ),
      ),
    ).toEqual(['actions', 'read']);
  });

  it('anchors entity-list value and key contexts to structural positions', () => {
    const mode = { type: 'schema' as const };
    const model = normalizeCedarSchema({
      App: {
        entityTypes: { User: {} },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['App::User'],
              resourceTypes: ['App::User'],
            },
          },
        },
      },
    });

    // Real structural entity lists still complete entity types.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸"]}}},"actions":{}}',
          model,
        ),
      ),
    ).toEqual(['User']);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸"]}}}}}',
          model,
        ),
      ),
    ).toEqual(['User']);
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"resourceTypes":["‸"]}}}}}',
          model,
        ),
      ),
    ).toEqual(['User']);

    // User-named record attributes must not be mistaken for the structural
    // memberOfTypes array or appliesTo lists.
    const userMemberOfTypes = JSON.stringify({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                entityTypes: {
                  type: 'Record',
                  attributes: { memberOfTypes: { type: '__CURSOR__' } },
                },
              },
            },
          },
        },
        actions: {},
      },
    }).replace('__CURSOR__', MARKER);
    const memberOfTypesLabels = labels(completions(mode, userMemberOfTypes, model));
    expect(memberOfTypesLabels).toContain('String');
    expect(memberOfTypesLabels).not.toContain('User');

    const userPrincipalTypes = JSON.stringify({
      App: {
        entityTypes: { User: { appliesTo: { principalTypes: ['__CURSOR__'] } } },
        actions: {},
      },
    }).replace('__CURSOR__', MARKER);
    expect(labels(completions(mode, userPrincipalTypes, model))).not.toContain('User');

    const contextsAt = (textWithCursor: string) =>
      getJsonCompletionContext(textWithCursor.replace(MARKER, ''), textWithCursor.indexOf(MARKER));

    // Key positions: only structural `actions.*.appliesTo` and entity
    // `memberOfTypes` paths count as entity lists.
    expect(
      isEntityListValueContext(
        contextsAt('{"App":{"entityTypes":{"User":{"memberOfTypes":‸}},"actions":{}}}'),
      ),
    ).toBe(true);
    expect(
      isEntityListValueContext(
        contextsAt('{"App":{"actions":{"read":{"appliesTo":{"principalTypes":‸}}}}}'),
      ),
    ).toBe(true);
    expect(
      isEntityListValueContext(
        contextsAt(
          '{"App":{"entityTypes":{"User":{"shape":{"attributes":{"appliesTo":{"principalTypes":‸}}}}}}}',
        ),
      ),
    ).toBe(false);
  });

  it('filters memberOf type and id completion by namespace and excludes self', () => {
    const mode = { type: 'schema' as const };
    const prefix =
      '{"Other":{"entityTypes":{},"actions":{"manage":{}}},' +
      '"":{"entityTypes":{},"actions":{"rootGroup":{}}},' +
      '"App":{"entityTypes":{},"actions":{"read":{},"write":{},"admin":{"memberOf":[{';
    expect(labels(completions(mode, `${prefix}"type":"‸`, null))).toEqual([
      'App::Action',
      'Action',
      'Other::Action',
    ]);
    expect(labels(completions(mode, `${prefix}"id":"‸`, null))).toEqual([
      'read',
      'write',
      'rootGroup',
    ]);
    expect(labels(completions(mode, `${prefix}"type":"Action","id":"‸`, null))).toEqual([
      'read',
      'write',
      'rootGroup',
    ]);
    expect(labels(completions(mode, `${prefix}"type":"App::Action","id":"‸`, null))).toEqual([
      'read',
      'write',
    ]);
    expect(labels(completions(mode, `${prefix}"type":"Other::Action","id":"‸`, null))).toEqual([
      'manage',
    ]);
    expect(labels(completions(mode, `${prefix}"type":"Missing::Action","id":"‸`, null))).toEqual(
      [],
    );

    // Explicit unqualified Action resolves current-then-root, not root only.
    expect(
      labels(
        completions(
          mode,
          '{"App":{"entityTypes":{},"actions":{"read":{},"admin":{"memberOf":[{"type":"Action","id":"‸',
          null,
        ),
      ),
    ).toEqual(['read']);

    // The in-progress root action is excluded from root action ids.
    expect(
      labels(completions(mode, '{"":{"actions":{"rootGroup":{"memberOf":[{"id":"‸', null)),
    ).toEqual([]);

    // A namespace with no actions contributes no action type.
    expect(
      labels(
        completions(
          mode,
          '{"Empty":{"actions":{}},"App":{"actions":{"admin":{"memberOf":[{"type":"‸',
          null,
        ),
      ),
    ).toEqual(['App::Action']);
  });

  it('escapes schema action ids inserted inside a JSON string', () => {
    const mode = { type: 'schema' as const };
    const items = completions(
      mode,
      '{"App":{"actions":{"a\\"b":{},"admin":{"memberOf":[{"id":"‸',
      null,
    );
    expect(labels(items)).toEqual(['a"b']);
    expect(items[0].insertText).toBe('"a\\"b"');
    expect(JSON.parse(String(items[0].insertText))).toBe('a"b');
  });

  it('replaces whole in-string tokens so typed prefixes are not duplicated', () => {
    const schemaMode = { type: 'schema' as const };
    const entityMode = { type: 'entities' as const };

    // Entity UID type prefix: base includes attrs/parents so cedar-wasm can
    // parse the resulting entity document.
    const uidText = acceptCompletion(
      entityMode,
      '[{"uid":{"type":"App::Us‸","id":"u"},"attrs":{},"parents":[]}]',
      'App::User',
    );
    expect(uidText).toBe('[{"uid":{"type":"App::User","id":"u"},"attrs":{},"parents":[]}]');
    expect(isValidEntities(JSON.parse(uidText))).toBe(true);

    // Parent action memberOf type prefix.
    const memberOfText = acceptCompletion(
      schemaMode,
      '{"App":{"entityTypes":{},"actions":{"read":{"appliesTo":{"principalTypes":[],"resourceTypes":[],"context":{"type":"Record","attributes":{}}}},"admin":{"memberOf":[{"type":"App::‸","id":"read"}]}}}}',
      'App::Action',
      null,
    );
    expect(memberOfText).toContain('"memberOf":[{"type":"App::Action","id":"read"}]');
    expect(isValidSchema(JSON.parse(memberOfText))).toBe(true);

    // principalTypes prefix from another namespace.
    const principalText = acceptCompletion(
      schemaMode,
      '{"Other":{"entityTypes":{"Admin":{"shape":{"type":"Record","attributes":{}}}},"actions":{}},"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}}},"actions":{"read":{"appliesTo":{"principalTypes":["Other::Ad‸"],"resourceTypes":[],"context":{"type":"Record","attributes":{}}}}}}}',
      'Other::Admin',
      null,
    );
    expect(principalText).toContain('"principalTypes":["Other::Admin"]');
    expect(isValidSchema(JSON.parse(principalText))).toBe(true);

    // Entity name prefix in a type object.
    const entityNameText = acceptCompletion(
      schemaMode,
      '{"Other":{"entityTypes":{"Admin":{"shape":{"type":"Record","attributes":{}}}},"actions":{}},"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"Other::Ad‸"}}}}},"actions":{}}}',
      'Other::Admin',
      null,
    );
    expect(entityNameText).toContain('"name":"Other::Admin"');
    expect(isValidSchema(JSON.parse(entityNameText))).toBe(true);

    // Attribute key content (typed prefix inside a closed key string).
    const attrKeyText = acceptCompletion(
      entityMode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"dep‸":"x"},"parents":[]}]',
      'department',
    );
    expect(attrKeyText).toBe(
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"department":"x"},"parents":[]}]',
    );
    expect(isValidEntities(JSON.parse(attrKeyText))).toBe(true);

    // Schema key content (typed prefix inside a closed key string).
    const schemaKeyText = acceptCompletion(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"sh‸":{}}}}}',
      'shape',
      null,
    );
    expect(schemaKeyText).toBe('{"App":{"entityTypes":{"User":{"shape":{}}}}}');
    expect(() => JSON.parse(schemaKeyText)).not.toThrow();
  });

  it('suggests nested context and entity attribute keys from record/common types', () => {
    const nestedModel = normalizeCedarSchema({
      App: {
        commonTypes: {
          Person: {
            type: 'Record',
            attributes: {
              name: { type: 'String' },
              profile: {
                type: 'Record',
                attributes: { bio: { type: 'String' } },
              },
            },
          },
          Ctx: {
            type: 'Record',
            attributes: {
              auth: { type: 'Boolean' },
              photo: {
                type: 'Record',
                attributes: { file_size: { type: 'Long' } },
              },
            },
          },
        },
        entityTypes: {
          User: { shape: { type: 'Person' } },
          Group: { enum: ['G1', 'G2'] },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: [],
              context: { type: 'Ctx' },
            },
          },
        },
      },
    });
    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };
    expect(labels(completions(contextMode, '{"photo":{"‸', nestedModel))).toEqual(['file_size']);
    expect(labels(completions(contextMode, '{"photo":{"file_size":1,"‸', nestedModel))).toEqual([]);

    const entityMode = { type: 'entities' as const };
    expect(
      labels(
        completions(entityMode, '[{"uid":{"type":"App::User"},"attrs":{"profile":{"‸', nestedModel),
      ),
    ).toEqual(['bio']);
    expect(
      labels(
        completions(
          entityMode,
          '[{"uid":{"type":"App::User"},"attrs":{"profile":{"bio":"x","‸',
          nestedModel,
        ),
      ),
    ).toEqual([]);
    expect(
      labels(completions(entityMode, '[{"uid":{"type":"App::Group","id":"‸', nestedModel)),
    ).toEqual(['G1', 'G2']);
    expect(labels(completions(entityMode, '[{"uid":{"type":"Group","id":"‸', nestedModel))).toEqual(
      [],
    );
  });

  it('resolves Set<Record> element attributes for entity and context completion', () => {
    const entityMode = { type: 'entities' as const };
    const entityPrefix = '[{"uid":{"type":"App::User","id":"u"},"attrs":{"records":[';
    expect(labels(completions(entityMode, `${entityPrefix}{"‸`, setRecordModel))).toEqual([
      'label',
      'nested',
    ]);
    expect(labels(completions(entityMode, `${entityPrefix}{"nested":{"‸`, setRecordModel))).toEqual(
      ['flag'],
    );
    expect(
      labels(completions(entityMode, `${entityPrefix}{"label":"x","‸`, setRecordModel)),
    ).toEqual(['nested']);

    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };
    expect(labels(completions(contextMode, '{"records":[{"‸', setRecordModel))).toEqual([
      'label',
      'nested',
    ]);
    expect(labels(completions(contextMode, '{"records":[{"nested":{"‸', setRecordModel))).toEqual([
      'flag',
    ]);
  });

  it('escapes attribute names and enum values inserted inside JSON strings', () => {
    const mode = { type: 'entities' as const };
    const inStringKey = completions(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"‸',
      escapingModel,
    );
    expect(labels(inStringKey)).toEqual(['weird"name']);
    expect(inStringKey[0].insertText).toBe('"weird\\"name"');

    const outsideStringKey = completions(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{‸',
      escapingModel,
    );
    expect(outsideStringKey[0].insertText).toBe('"weird\\"name": ');

    const enumItems = completions(mode, '[{"uid":{"type":"App::Group","id":"‸', escapingModel);
    expect(labels(enumItems)).toEqual(['a"b', 'c\\d', 'line\nbreak']);
    const expectedInsert = ['"a\\"b"', '"c\\\\d"', '"line\\nbreak"'];
    expect(enumItems.map((item) => item.insertText)).toEqual(expectedInsert);
    for (const [index, value] of ['a"b', 'c\\d', 'line\nbreak'].entries()) {
      expect(JSON.parse(String(enumItems[index].insertText))).toBe(value);
    }
  });

  it('filters parent completion to direct and transitive memberOfTypes', () => {
    const mode = { type: 'entities' as const };
    const userPrefix = '[{"uid":{"type":"App::User","id":"u"},"parents":[';
    expect(labels(completions(mode, `${userPrefix}{"type":"‸`, hierarchyModel))).toEqual([
      'App::UserGroup',
      'App::Group',
    ]);
    // Unknown current entity type keeps all entity types.
    expect(labels(completions(mode, '[{"parents":[{"type":"‸', hierarchyModel))).toEqual([
      'App::Group',
      'App::Photo',
      'App::User',
      'App::UserGroup',
      'Other::Admin',
    ]);
    // A known entity with no memberOfTypes cannot have any parents.
    expect(
      labels(
        completions(
          mode,
          '[{"uid":{"type":"App::Photo","id":"p"},"parents":[{"type":"‸',
          hierarchyModel,
        ),
      ),
    ).toEqual([]);
    // Parent ids complete enum values for the selected parent type.
    expect(
      labels(completions(mode, `${userPrefix}{"type":"App::Group","id":"‸`, hierarchyModel)),
    ).toEqual(['g1', 'g2']);
    // Disallowed parent types (and their enum ids) are not offered.
    expect(
      labels(
        completions(
          mode,
          '[{"uid":{"type":"App::Photo","id":"p"},"parents":[{"type":"App::Group","id":"‸',
          hierarchyModel,
        ),
      ),
    ).toEqual([]);
    expect(
      labels(
        completions(
          mode,
          '[{"uid":{"type":"App::Photo","id":"p"},"parents":[{"type":"‸',
          hierarchyModel,
        ),
      ),
    ).toEqual([]);
  });

  it('completes record and enum tag values', () => {
    const tagsModel = normalizeCedarSchema({
      App: {
        commonTypes: {
          TagRecord: {
            type: 'Record',
            attributes: {
              env: { type: 'String' },
              region: { type: 'String' },
            },
          },
          TagColor: { type: 'Entity', name: 'Color' },
        },
        entityTypes: {
          User: {
            shape: { type: 'Record', attributes: {} },
            tags: { type: 'TagRecord' },
          },
          Group: {
            shape: { type: 'Record', attributes: {} },
            tags: { type: 'TagColor' },
          },
          Color: { enum: ['red', 'blue'] },
        },
        actions: {},
      },
    });
    const entityLabels = (textWithCursor: string) =>
      labels(completions({ type: 'entities' }, textWithCursor, tagsModel));
    expect(
      entityLabels('[{"uid":{"type":"App::User","id":"u"},"attrs":{},"tags":{"env":{"‸'),
    ).toEqual(['env', 'region']);
    expect(
      entityLabels(
        '[{"uid":{"type":"App::User","id":"u"},"attrs":{},"tags":{"env":{"env":"prod","‸',
      ),
    ).toEqual(['region']);
    expect(
      entityLabels('[{"uid":{"type":"App::Group","id":"g"},"attrs":{},"tags":{"env":{‸'),
    ).toEqual(['type', 'id']);
    expect(
      entityLabels(
        '[{"uid":{"type":"App::Group","id":"g"},"attrs":{},"tags":{"env":{"type":"App::Color","id":"‸',
      ),
    ).toEqual(['red', 'blue']);
    expect(entityLabels('[{"uid":{"type":"App::User","id":"u"},"attrs":{"‸')).toEqual([]);
  });

  it('returns no suggestions for plain JSON mode or non-key positions', () => {
    expect(completions({ type: 'json' }, '{ "‸')).toEqual([]);
    expect(
      completions({ type: 'schema' }, '{"App":{"entityTypes":{"User":{"shape":{"type":"Record"‸'),
    ).toEqual([]);
  });

  it('orders structural keys independently of earlier completion subsets', async () => {
    const marker = '‸';
    const fullEntityText = '{"App":{"entityTypes":{"User":{"‸';
    const filteredEntityText = '{"App":{"entityTypes":{"User":{"external":true,"‸';
    const schemaSortTexts = (
      build: typeof import('../languages/json-intelligence.js'),
      textWithCursor: string,
    ): Record<string, string | undefined> => {
      const offset = textWithCursor.indexOf(marker);
      const items = build.buildJsonCompletions({
        mode: { type: 'schema' },
        schemaModel: null,
        text: textWithCursor.replace(marker, ''),
        offset,
        range,
        kinds,
      });
      return Object.fromEntries(
        items.map((item) => [
          typeof item.label === 'string' ? item.label : item.label.label,
          item.sortText,
        ]),
      );
    };

    // A filtered list (only mutually exclusive keys) must not change the
    // canonical ranks later used for the full key list in another document.
    vi.resetModules();
    const freshData = await import('../languages/json-schema-data.js');
    for (const key of ['shape', 'uid', 'memberOfTypes', 'annotations', 'external', '__extn']) {
      expect(freshData.KEY_INSERT_ORDER.has(key), key).toBe(true);
    }

    vi.resetModules();
    const filteredFirst = await import('../languages/json-intelligence.js');
    schemaSortTexts(filteredFirst, filteredEntityText);
    const afterFiltered = schemaSortTexts(filteredFirst, fullEntityText);

    vi.resetModules();
    const fullFirst = await import('../languages/json-intelligence.js');
    const afterFull = schemaSortTexts(fullFirst, fullEntityText);

    expect(afterFiltered).toEqual(afterFull);
    const entityKeys = labels(completions({ type: 'entities' }, '[{"‸', null));
    expect(entityKeys).toEqual([...ENTITY_OBJECT_KEYS]);
    const entityRanks = entityKeys.map((key) => KEY_INSERT_ORDER.get(key) ?? -1);
    expect(entityRanks).not.toContain(-1);
    expect(entityRanks).toEqual([...entityRanks].sort((left, right) => left - right));
  });

  it('maps in-string completion ranges across LF, CRLF, and lone CR line breaks', () => {
    const mode = { type: 'schema' as const };
    for (const eol of ['\n', '\r\n', '\r']) {
      const text = `{"App":{${eol}"entityTypes":{"User":{"sh":{}}}}}`;
      const contentStart = text.indexOf('"sh"') + 1;
      const items = buildJsonCompletions({
        mode,
        schemaModel: null,
        text,
        offset: contentStart + 2,
        range,
        kinds,
      });
      expect(labels(items), JSON.stringify(eol)).toContain('shape');
      expect(itemForLabel(items, 'shape').range, JSON.stringify(eol)).toEqual({
        startLineNumber: 2,
        startColumn: 25,
        endLineNumber: 2,
        endColumn: 27,
      });
    }
  });
});

describe('Cedar JSON editor hover', () => {
  it('parses the document once per hover request', () => {
    const parseSpy = vi.mocked(parseJsonDocument);
    const schemaMode = { type: 'schema' as const };

    parseSpy.mockClear();
    // Schema hover: context, name index, and sibling type all reuse one parse.
    const schemaHover = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"attributes":{"type":"Record","attributes":{"annotations":{"type":"Entity","name":"‸User"}}}}}}',
      commonModel,
    );
    expect(markdown(schemaHover)).toContain('**Entity type** `App::User`');
    expect(parseSpy).toHaveBeenCalledTimes(1);

    parseSpy.mockClear();
    // Entity hover: current entity type and attribute lookup reuse one parse.
    const entityHover = hoverAtCursor(
      { type: 'entities' },
      '[{"uid":{"type":"App::User"},"attrs":{"department":"‸Eng"}}]',
      schemaModel,
    );
    expect(markdown(entityHover)).toContain('department');
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it('does not build the schema name index for action memberOf hover', () => {
    const collectSpy = vi.mocked(collectSchemaNames);
    const mergeSpy = vi.mocked(mergeSchemaNamesWithModel);
    const schemaMode = { type: 'schema' as const };
    collectSpy.mockClear();
    mergeSpy.mockClear();

    // Sanity check that the spies wrap the real index build for schema hover.
    const entityHover = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸User"]}}}}',
      null,
    );
    expect(markdown(entityHover)).toContain('Cedar JSON schema entity type');
    expect(collectSpy).toHaveBeenCalledTimes(1);
    expect(mergeSpy).toHaveBeenCalledTimes(1);

    collectSpy.mockClear();
    mergeSpy.mockClear();
    for (const text of [
      '{"App":{"entityTypes":{},"actions":{"read":{},"admin":{"memberOf":[{"type":"‸App::Action"}]}}}}',
      '{"App":{"entityTypes":{},"actions":{"read":{},"admin":{"memberOf":[{"type":"Action","id":"‸read"}]}}}}',
    ]) {
      expect(hoverAtCursor(schemaMode, text, null), text).toBeNull();
    }
    expect(collectSpy).not.toHaveBeenCalled();
    expect(mergeSpy).not.toHaveBeenCalled();
  });

  it('does not build the schema name index for schema value hover outside type positions', () => {
    const collectSpy = vi.mocked(collectSchemaNames);
    const mergeSpy = vi.mocked(mergeSchemaNamesWithModel);
    const parseSpy = vi.mocked(parseJsonDocument);
    const schemaMode = { type: 'schema' as const };
    collectSpy.mockClear();
    mergeSpy.mockClear();
    parseSpy.mockClear();

    const nonTypeValues = [
      // Enum entries, arbitrary strings, and arbitrary arrays are not schema names.
      '{"App":{"entityTypes":{"Group":{"enum":["‸G1"]}}}}',
      '{"App":{"entityTypes":{"User":{"description":"‸String"}}}}',
      '{"App":{"entityTypes":{"User":{"unknownList":["‸x"]}}}}',
      // Annotation values and action memberOf ids are guarded before the index.
      '{"App":{"annotations":{"doc":"‸String"}}}',
      '{"App":{"entityTypes":{},"actions":{"read":{},"admin":{"memberOf":[{"type":"Action","id":"‸read"}]}}}}',
    ];
    for (const text of nonTypeValues) {
      expect(hoverAtCursor(schemaMode, text, null), text).toBeNull();
    }
    expect(collectSpy).not.toHaveBeenCalled();
    expect(mergeSpy).not.toHaveBeenCalled();
    expect(parseSpy).toHaveBeenCalledTimes(nonTypeValues.length);

    // Type/name and entity-list values still build the index once.
    collectSpy.mockClear();
    mergeSpy.mockClear();
    const typeHover = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"b":{"type":"‸Bool"}}}}}}}',
      null,
    );
    expect(markdown(typeHover)).toContain('Cedar JSON schema type');
    expect(collectSpy).toHaveBeenCalledTimes(1);
    expect(mergeSpy).toHaveBeenCalledTimes(1);
  });

  it('resolves hover value contexts lazily and reuses context attributes', () => {
    const resolveEntitiesSpy = vi.mocked(resolveJsonModeValueContext);
    const resolveContextSpy = vi.mocked(resolveSchemaJsonValueContext);
    const entityMode = { type: 'entities' as const };
    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };

    // Entity attribute, tag, and uid key hovers never need value resolution.
    resolveEntitiesSpy.mockClear();
    resolveContextSpy.mockClear();
    const attributeKey = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"‸owner":{"__entity":{"type":"App::User","id":"u"}}}}]',
      valueModel,
    );
    expect(markdown(attributeKey)).toContain('**Attribute** `owner`');
    const tagKey = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"‸g":{"__entity":{"type":"App::Group","id":"g1"}}}}]',
      valueModel,
    );
    expect(markdown(tagKey)).toContain('**Entity tags** `App::Doc`');
    expect(
      hoverAtCursor(entityMode, '[{"uid":{"ty‸pe":"App::User","id":"u"}}]', valueModel),
    ).toBeNull();
    // Ordinary attribute values and primitive tag values are handled by
    // attribute/tag hover without resolving a wrapper context.
    const attributeValue = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"department":"Eng‸ineering"}}]',
      schemaModel,
    );
    expect(markdown(attributeValue)).toContain('**Attribute** `department`');
    const tagValue = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":"‸x"}}]',
      valueModel,
    );
    expect(markdown(tagValue)).toContain('**Entity tags** `App::Tagged`');
    expect(resolveEntitiesSpy).not.toHaveBeenCalled();
    expect(resolveContextSpy).not.toHaveBeenCalled();

    // Entity/extension wrapper values still resolve exactly once.
    const wrapperType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"owner":{"__entity":{"type":"‸App::User","id":"u"}}}}]',
      valueModel,
    );
    expect(markdown(wrapperType)).toContain('**Entity type** `App::User`');
    expect(resolveEntitiesSpy).toHaveBeenCalledTimes(1);
    resolveEntitiesSpy.mockClear();
    const wrapperArg = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"ip","arg":"‸1.1.1.1"}}}}]',
      valueModel,
    );
    expect(markdown(wrapperArg)).toContain('**Cedar extension argument** `1.1.1.1`');
    expect(resolveEntitiesSpy).toHaveBeenCalledTimes(1);

    // Context mode computes the action's context attributes once and reuses
    // them instead of resolving the action twice.
    const countActionLookups = (model: CedarSchemaModel) => {
      let lookups = 0;
      const proxy = new Proxy(model, {
        get(target, property, receiver) {
          if (property === 'actions') lookups += 1;
          return Reflect.get(target, property, receiver);
        },
      });
      return { model: proxy, lookups: () => lookups };
    };

    resolveContextSpy.mockClear();
    const keyLookup = countActionLookups(schemaModel);
    const contextKey = hoverAtCursor(contextMode, '{"‸attrLong": 55}', keyLookup.model);
    expect(markdown(contextKey)).toContain('**Attribute** `attrLong`');
    expect(resolveContextSpy).not.toHaveBeenCalled();
    expect(keyLookup.lookups()).toBe(1);

    const valueLookup = countActionLookups(schemaModel);
    const contextValue = hoverAtCursor(contextMode, '{"attrLong": 5‸5}', valueLookup.model);
    expect(markdown(contextValue)).toContain('**Attribute** `attrLong`');
    expect(resolveContextSpy).not.toHaveBeenCalled();
    expect(valueLookup.lookups()).toBe(1);

    const wrapperLookup = countActionLookups(valueModel);
    const contextWrapper = hoverAtCursor(
      contextMode,
      '{"group":{"__entity":{"type":"App::Group","id":"‸g1"}}}',
      wrapperLookup.model,
    );
    expect(markdown(contextWrapper)).toContain('**Enum value** `g1`');
    expect(resolveContextSpy).toHaveBeenCalledTimes(1);
    expect(wrapperLookup.lookups()).toBe(1);
  });

  it('classifies direct entity/extension objects through one wrapper helper', () => {
    const entityType = { kind: 'entity' as const, name: 'App::User' };
    const extensionType = { kind: 'extension' as const, name: 'ipaddr' };
    const commonEntity = { kind: 'common' as const, name: 'App::Owner', resolved: entityType };
    const commonExtension = { kind: 'common' as const, name: 'App::Ip', resolved: extensionType };

    // Key and value positions agree: direct entity objects (including via a
    // common-type alias, which resolves to the same type info) are classified
    // through `valueWrapperKind`.
    for (const [typeInfo, expected] of [
      [entityType, entityType],
      [commonEntity, entityType],
    ] as const) {
      expect(
        resolveSchemaJsonValueContext({ root: { typeInfo }, path: [], key: null, kind: 'key' }),
      ).toEqual({
        typeInfo: expected,
        attributes: null,
        direct: 'entity',
        expectsWrapper: 'entity',
      });
      expect(
        resolveSchemaJsonValueContext({
          root: { typeInfo },
          path: [],
          key: 'type',
          kind: 'value',
        }),
      ).toEqual({ typeInfo: expected, attributes: null, direct: 'entity' });
    }
    for (const [typeInfo, expected] of [
      [extensionType, extensionType],
      [commonExtension, extensionType],
    ] as const) {
      expect(
        resolveSchemaJsonValueContext({ root: { typeInfo }, path: [], key: null, kind: 'key' }),
      ).toEqual({
        typeInfo: expected,
        attributes: null,
        direct: 'extension',
        expectsWrapper: 'extension',
      });
      expect(
        resolveSchemaJsonValueContext({
          root: { typeInfo },
          path: [],
          key: 'fn',
          kind: 'value',
        }),
      ).toEqual({ typeInfo: expected, attributes: null, direct: 'extension' });
    }

    // EntityOrCommon and common-alias attributes resolve to an entity or
    // extension type before direct-object detection, so both branches see the
    // same kind as `resolveTypeInfo(resolved.typeInfo)`.
    const model = normalizeCedarSchema({
      App: {
        commonTypes: {
          OwnerAlias: { type: 'Entity', name: 'User' },
          IpAlias: { type: 'ipaddr' },
        },
        entityTypes: {
          User: { shape: { type: 'Record', attributes: {} } },
          Doc: {
            shape: {
              type: 'Record',
              attributes: {
                owner: { type: 'Entity', name: 'User' },
                entityOrCommon: { type: 'EntityOrCommon', name: 'User' },
                ownerAlias: { type: 'OwnerAlias' },
                ip: { type: 'ipaddr' },
                ipAlias: { type: 'IpAlias' },
              },
            },
          },
        },
        actions: {},
      },
    });
    const doc = model.entityTypes.find((entity) => entity.name === 'App::Doc');
    if (!doc) throw new Error('missing App::Doc');
    for (const name of ['owner', 'entityOrCommon', 'ownerAlias']) {
      const value = resolveSchemaJsonValueContext({
        root: { attributes: doc.attributes },
        path: [name],
        key: 'type',
        kind: 'value',
      });
      expect(value?.attributes, name).toBeNull();
      expect(value?.direct, name).toBe('entity');
      expect(value?.typeInfo?.kind, name).toBe('entity');
      expect(
        resolveSchemaJsonValueContext({
          root: { attributes: doc.attributes },
          path: [name],
          key: null,
          kind: 'key',
        })?.expectsWrapper,
        name,
      ).toBe('entity');
    }
    for (const name of ['ip', 'ipAlias']) {
      const value = resolveSchemaJsonValueContext({
        root: { attributes: doc.attributes },
        path: [name],
        key: 'fn',
        kind: 'value',
      });
      expect(value?.attributes, name).toBeNull();
      expect(value?.direct, name).toBe('extension');
      expect(value?.typeInfo?.kind, name).toBe('extension');
    }

    // Records and unknown types are not direct entity/extension objects.
    const recordType = { kind: 'record' as const, attributes: [] };
    const recordResolution = resolveSchemaJsonValueContext({
      root: { typeInfo: recordType },
      path: [],
      key: null,
      kind: 'key',
    });
    expect(recordResolution?.attributes).toEqual([]);
    expect(recordResolution?.direct).toBeUndefined();
    expect(recordResolution?.expectsWrapper).toBeUndefined();

    const unknownType = { kind: 'unknown' as const };
    expect(
      resolveSchemaJsonValueContext({
        root: { typeInfo: unknownType },
        path: [],
        key: null,
        kind: 'key',
      })?.direct,
    ).toBeUndefined();
    expect(
      resolveSchemaJsonValueContext({
        root: { typeInfo: unknownType },
        path: [],
        key: 'type',
        kind: 'value',
      }),
    ).toEqual({ typeInfo: unknownType, attributes: null });

    // Wrapper objects keep their existing classification for common aliases.
    expect(
      resolveSchemaJsonValueContext({
        root: { typeInfo: commonEntity },
        path: ['__entity'],
        key: 'type',
        kind: 'value',
      }),
    ).toMatchObject({ wrapper: 'entity', attributes: null });
    expect(
      resolveSchemaJsonValueContext({
        root: { typeInfo: commonExtension },
        path: ['__extn'],
        key: 'fn',
        kind: 'value',
      }),
    ).toMatchObject({ wrapper: 'extension', attributes: null });
  });

  it('documents entity, context, and enum values through JSON hover', () => {
    const entitiesMode = { type: 'entities' as const };
    const entityText =
      '[{"uid":{"type":"App::User","id":"alice"},"attrs":{"department":"Engineering"}}]';

    const keyHover = hoverAt(entitiesMode, entityText, 'department');
    expect(markdown(keyHover)).toContain('**Attribute** `department`');
    expect(markdown(keyHover)).toContain('String');

    const valueHover = hoverAt(entitiesMode, entityText, 'Engineering');
    expect(markdown(valueHover)).toContain('**Attribute** `department`');

    const typeHover = hoverAt(entitiesMode, entityText, 'App::User');
    expect(markdown(typeHover)).toContain('**Entity type** `App::User`');

    const enumModel = normalizeCedarSchema({
      App: {
        entityTypes: { Group: { enum: ['G1', 'G2'] } },
        actions: {},
      },
    });
    const enumText = '[{"uid":{"type":"App::Group","id":"G1"},"parents":[]}]';
    const enumHover = hoverAt(entitiesMode, enumText, 'G1', enumModel);
    expect(markdown(enumHover)).toContain('**Enum value** `G1`');
    expect(markdown(enumHover)).toContain('App::Group');

    const wrongTypeText = '[{"uid":{"type":"Group","id":"G1"},"parents":[]}]';
    expect(hoverAt(entitiesMode, wrongTypeText, 'Group', enumModel)).toBeNull();
    expect(hoverAt(entitiesMode, wrongTypeText, 'G1', enumModel)).toBeNull();

    // Enum ids that are not declared for the entity do not get enum docs.
    const badEnumText = '[{"uid":{"type":"App::Group","id":"G9"},"parents":[]}]';
    expect(hoverAt(entitiesMode, badEnumText, 'G9', enumModel)).toBeNull();

    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };
    const contextText = '{"attrLong": 55}';
    const contextHover = hoverAt(contextMode, contextText, 'attrLong');
    expect(markdown(contextHover)).toContain('**Attribute** `attrLong`');
    expect(markdown(contextHover)).toContain('Long');

    const tagModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { department: { type: 'String' } },
            },
            tags: { type: 'String' },
          },
        },
        actions: {},
      },
    });
    const tagText = '[{"uid":{"type":"App::User","id":"alice"},"attrs":{},"tags":{"env":"prod"}}]';
    const tagKeyHover = hoverAt(entitiesMode, tagText, 'env', tagModel);
    expect(markdown(tagKeyHover)).toContain('**Entity tags** `App::User`');
    expect(markdown(tagKeyHover)).toContain('String');
    const tagValueHover = hoverAt(entitiesMode, tagText, 'prod', tagModel);
    expect(markdown(tagValueHover)).toContain('**Entity tags** `App::User`');

    expect(hoverAt({ type: 'schema' }, entityText, 'department')).toBeNull();
  });

  it('documents entity attributes, tags, and parents for string-form UIDs', () => {
    const mode = { type: 'entities' as const };
    const attributeHover = hoverAtCursor(
      mode,
      '[{"uid":"User::\\"alice\\"","attrs":{"‸department":"Eng"}}]',
      stringUidModel,
    );
    expect(markdown(attributeHover)).toContain('**Attribute** `department`');

    const tagsHover = hoverAtCursor(
      mode,
      '[{"uid":"App::User","attrs":{},"tags":{"env":"‸prod"}}]',
      stringUidModel,
    );
    expect(markdown(tagsHover)).toContain('**Entity tags** `App::User`');

    const parentHover = hoverAtCursor(
      mode,
      '[{"uid":"User::\\"alice\\"","attrs":{},"parents":[{"type":"‸Group","id":"g1"}]}]',
      stringUidModel,
    );
    expect(markdown(parentHover)).toContain('**Entity type** `Group`');
  });

  it('filters parent UID hover to allowed ancestor types and enum ids', () => {
    const mode = { type: 'entities' as const };
    const allowed = hoverAtCursor(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"parents":[{"type":"‸App::UserGroup","id":"g"}]}]',
      hierarchyModel,
    );
    expect(markdown(allowed)).toContain('**Entity type** `App::UserGroup`');

    const transitive = hoverAtCursor(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"parents":[{"type":"‸App::Group","id":"g1"}]}]',
      hierarchyModel,
    );
    expect(markdown(transitive)).toContain('**Entity type** `App::Group`');

    const disallowed = hoverAtCursor(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"parents":[{"type":"‸Other::Admin","id":"a"}]}]',
      hierarchyModel,
    );
    expect(disallowed).toBeNull();

    const enumAllowed = hoverAtCursor(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"parents":[{"type":"App::Group","id":"‸g1"}]}]',
      hierarchyModel,
    );
    expect(markdown(enumAllowed)).toContain('**Enum value** `g1`');
    expect(markdown(enumAllowed)).toContain('App::Group');

    const enumDisallowed = hoverAtCursor(
      mode,
      '[{"uid":{"type":"App::Photo","id":"p"},"parents":[{"type":"App::Group","id":"‸g1"}]}]',
      hierarchyModel,
    );
    expect(enumDisallowed).toBeNull();

    const enumInvalid = hoverAtCursor(
      mode,
      '[{"uid":{"type":"App::User","id":"u"},"parents":[{"type":"App::Group","id":"‸nope"}]}]',
      hierarchyModel,
    );
    expect(enumInvalid).toBeNull();

    // An unknown current entity type does not filter parent hover.
    const unknownCurrent = hoverAtCursor(
      mode,
      '[{"uid":{"type":"Missing","id":"u"},"parents":[{"type":"‸Other::Admin","id":"a"}]}]',
      hierarchyModel,
    );
    expect(markdown(unknownCurrent)).toContain('**Entity type** `Other::Admin`');
  });

  it('resolves Set<Record> element attributes for entity and context hover', () => {
    const entityMode = { type: 'entities' as const };
    const nestedFlag = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"records":[{"nested":{"‸flag":true}}]}}]',
      setRecordModel,
    );
    expect(markdown(nestedFlag)).toContain('**Attribute** `flag`');
    expect(markdown(nestedFlag)).toContain('Boolean');

    const elementLabel = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"records":[{"‸label":"x"}]}}]',
      setRecordModel,
    );
    expect(markdown(elementLabel)).toContain('**Attribute** `label`');
    expect(markdown(elementLabel)).toContain('String');

    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };
    const contextFlag = hoverAtCursor(
      contextMode,
      '{"records":[{"nested":{"‸flag":true}}]}',
      setRecordModel,
    );
    expect(markdown(contextFlag)).toContain('**Attribute** `flag`');
    expect(markdown(contextFlag)).toContain('Boolean');
  });

  it('does not document attributes through an unknown context action', () => {
    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'Action', id: 'read' },
    };
    expect(hoverAtCursor(contextMode, '{"attr‸Long": 55}', schemaModel)).toBeNull();
  });

  it('documents wrapped Cedar JSON schema keys, types, names, and common types', () => {
    const schemaMode = { type: 'schema' as const };

    const enumKey = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"Group":{"en‸um":["G1"],"annotations":{}}}}}',
      null,
    );
    expect(markdown(enumKey)).toContain('Cedar JSON schema key');
    expect(markdown(enumKey)).toContain('Enumerated entity values');

    const requiredKey = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"a":{"type":"String","requi‸red":false}}}}}}}',
      null,
    );
    expect(markdown(requiredKey)).toContain('Whether the attribute is required');

    const tagsKey = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}},"ta‸gs":{"type":"String"}}}}}',
      null,
    );
    expect(markdown(tagsKey)).toContain('tag type specification in schemas');
    expect(markdown(tagsKey)).toContain('tag values keyed by tag name in entities');
    expect(markdown(tagsKey)).not.toContain('**Entity tags**');

    const typeKey = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"ty‸pe":"String"}}}}}}}',
      null,
    );
    expect(markdown(typeKey)).toContain('Cedar type kind or name');
    expect(markdown(typeKey)).toContain('in entity UIDs it names the entity type');
    expect(markdown(typeKey)).toContain('inside `memberOf` it names the action entity type');

    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","additionalAttri‸butes":false,"attributes":{}}}}}}',
        null,
      ),
    ).toBeNull();

    const emptyNamespaceKey = hoverAtCursor(schemaMode, '{"":{"entity‸Types":{}}}', null);
    expect(markdown(emptyNamespaceKey)).toContain('Entity type definitions');

    const boolType = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"b":{"type":"‸Bool"}}}}}}}',
      null,
    );
    expect(markdown(boolType)).toContain('Cedar JSON schema type');
    expect(markdown(boolType)).toContain('alias of `Boolean`');

    const extensionType = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"ip":{"type":"‸ipaddr"}}}}}}}',
      null,
    );
    expect(markdown(extensionType)).toContain('Cedar JSON schema type');
    expect(markdown(extensionType)).toContain('IP address');

    const commonFromJson = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"ReusedContext":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"ctx":{"type":"‸ReusedContext"}}}}}}}',
      null,
    );
    expect(markdown(commonFromJson)).toContain('Cedar JSON schema type');
    expect(markdown(commonFromJson)).toContain('Common type declared in this schema');

    const commonSchema =
      '{"App":{"commonTypes":{"ReusedContext":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"ctx":{"type":"‸ReusedContext"}}}}}}}';
    const commonFromModel = hoverAtCursor(schemaMode, commonSchema, commonModel);
    expect(markdown(commonFromModel)).toContain('**Common type** `App::ReusedContext`');

    // A common type known only from the supplied schema model still gets docs.
    const commonOnlyFromModel = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"ctx":{"type":"‸ReusedContext"}}}}}}}',
      commonModel,
    );
    expect(markdown(commonOnlyFromModel)).toContain('**Common type** `App::ReusedContext`');

    const entityName = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"‸User"}}}}}}}',
      commonModel,
    );
    expect(markdown(entityName)).toContain('**Entity type** `App::User`');

    const entityNameStructural = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"‸User"}}}}}}}',
      null,
    );
    expect(markdown(entityNameStructural)).toContain('Cedar JSON schema entity type');
    expect(markdown(entityNameStructural)).toContain('User');

    const extensionName = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"ip":{"type":"Extension","name":"‸ipaddr"}}}}}}}',
      null,
    );
    expect(markdown(extensionName)).toContain('Cedar JSON schema extension type');
    expect(markdown(extensionName)).toContain('ipaddr');

    const entityOrCommonBuiltin = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"b":{"type":"EntityOrCommon","name":"‸Bool"}}}}}}}',
      null,
    );
    expect(markdown(entityOrCommonBuiltin)).toContain('alias of `Boolean`');

    const entityOrCommonEntity = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"EntityOrCommon","name":"‸User"}}}}}}}',
      commonModel,
    );
    expect(markdown(entityOrCommonEntity)).toContain('**Entity type** `App::User`');

    const entityListValue = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸User"]}}}}',
      commonModel,
    );
    expect(markdown(entityListValue)).toContain('**Entity type** `App::User`');

    const entityListValueStructural = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸User"]}}}}',
      null,
    );
    expect(markdown(entityListValueStructural)).toContain('Cedar JSON schema entity type');
  });

  it('prefers declared common and entity names over built-ins in schema hover', () => {
    const schemaMode = { type: 'schema' as const };
    // cedar-wasm rejects reserved primitive/kind basenames (`String`, `Bool`,
    // `Boolean`, `Long`, `Record`, ...) as common-type declarations but allows
    // extension names, so extension names are the valid common-shadowing case.
    const commonShadowModel = normalizeCedarSchema({
      App: {
        actions: {},
        commonTypes: {
          ipaddr: { type: 'Set', element: { type: 'Long' } },
          decimal: { type: 'Set', element: { type: 'Long' } },
          X: { type: 'Record', attributes: {} },
        },
        entityTypes: {
          ipaddr: { shape: { type: 'Record', attributes: {} } },
          X: { shape: { type: 'Record', attributes: {} } },
          User: { shape: { type: 'Record', attributes: {} } },
        },
      },
    });
    const entityShadowModel = normalizeCedarSchema({
      App: {
        actions: {},
        entityTypes: {
          ipaddr: { shape: { type: 'Record', attributes: {} } },
          String: { shape: { type: 'Record', attributes: {} } },
          User: { shape: { type: 'Record', attributes: {} } },
        },
      },
    });

    // Direct `type` values: a declared common type shadows built-in/extension
    // docs for the same name.
    const directIpaText =
      '{"App":{"actions":{},"commonTypes":{"ipaddr":{"type":"Set","element":{"type":"Long"}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸ipaddr"}}}}}}}';
    expect(isValidSchema(JSON.parse(directIpaText.replace(MARKER, '')))).toBe(true);
    expect(markdown(hoverAtCursor(schemaMode, directIpaText, null))).toContain(
      'Common type declared in this schema',
    );
    expect(markdown(hoverAtCursor(schemaMode, directIpaText, commonShadowModel))).toContain(
      '**Common type** `App::ipaddr`',
    );

    const directDecimalText =
      '{"App":{"actions":{},"commonTypes":{"decimal":{"type":"Set","element":{"type":"Long"}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸decimal"}}}}}}}';
    expect(isValidSchema(JSON.parse(directDecimalText.replace(MARKER, '')))).toBe(true);
    expect(markdown(hoverAtCursor(schemaMode, directDecimalText, commonShadowModel))).toContain(
      '**Common type** `App::decimal`',
    );

    // Unshadowed built-ins and extensions keep their existing docs.
    const plainIpaText =
      '{"App":{"actions":{},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸ipaddr"}}}}}}}';
    expect(markdown(hoverAtCursor(schemaMode, plainIpaText, null))).toContain(
      'Cedar IP address extension type',
    );
    const directStringText =
      '{"App":{"actions":{},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸String"}}}}}}}';
    // An entity type named `String` is not a direct `type` value.
    expect(markdown(hoverAtCursor(schemaMode, directStringText, entityShadowModel))).toContain(
      'Cedar string type',
    );

    // `name` values: common, then entity, then primitive, then extension.
    const commonIpaNameText =
      '{"App":{"actions":{},"commonTypes":{"ipaddr":{"type":"Set","element":{"type":"Long"}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"EntityOrCommon","name":"‸ipaddr"}}}}}}}';
    expect(isValidSchema(JSON.parse(commonIpaNameText.replace(MARKER, '')))).toBe(true);
    expect(markdown(hoverAtCursor(schemaMode, commonIpaNameText, null))).toContain(
      'Common type declared in this schema',
    );
    expect(markdown(hoverAtCursor(schemaMode, commonIpaNameText, commonShadowModel))).toContain(
      '**Common type** `App::ipaddr`',
    );

    const entityIpaNameText =
      '{"App":{"actions":{},"entityTypes":{"ipaddr":{"shape":{"type":"Record","attributes":{}}},"User":{"shape":{"type":"Record","attributes":{"x":{"type":"EntityOrCommon","name":"‸ipaddr"}}}}}}}';
    expect(isValidSchema(JSON.parse(entityIpaNameText.replace(MARKER, '')))).toBe(true);
    expect(markdown(hoverAtCursor(schemaMode, entityIpaNameText, null))).toContain(
      'Cedar JSON schema entity type',
    );
    expect(markdown(hoverAtCursor(schemaMode, entityIpaNameText, entityShadowModel))).toContain(
      '**Entity type** `App::ipaddr`',
    );

    const entityStringNameText =
      '{"App":{"actions":{},"entityTypes":{"String":{"shape":{"type":"Record","attributes":{}}},"User":{"shape":{"type":"Record","attributes":{"x":{"type":"EntityOrCommon","name":"‸String"}}}}}}}';
    expect(isValidSchema(JSON.parse(entityStringNameText.replace(MARKER, '')))).toBe(true);
    expect(markdown(hoverAtCursor(schemaMode, entityStringNameText, entityShadowModel))).toContain(
      '**Entity type** `App::String`',
    );

    // When both a common type and an entity type share a name, the common
    // type wins in `EntityOrCommon` name position.
    const commonEntityText =
      '{"App":{"actions":{},"commonTypes":{"X":{"type":"Record","attributes":{}}},"entityTypes":{"X":{"shape":{"type":"Record","attributes":{}}},"User":{"shape":{"type":"Record","attributes":{"x":{"type":"EntityOrCommon","name":"‸X"}}}}}}}';
    expect(isValidSchema(JSON.parse(commonEntityText.replace(MARKER, '')))).toBe(true);
    expect(markdown(hoverAtCursor(schemaMode, commonEntityText, commonShadowModel))).toContain(
      '**Common type** `App::X`',
    );
  });

  it('documents locally-declared externals from the linked schema model in schema hover', () => {
    const schemaMode = { type: 'schema' as const };
    // A primary schema references a linked definition through a local
    // `external` entity declaration; hover resolves the linked shape.
    const externalEntityList = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"Folder":{"external":true},"User":{"shape":{"type":"Record","attributes":{}}}},"actions":{"read":{"appliesTo":{"principalTypes":["User"],"resourceTypes":["‸Folder"]}}}}}',
      linkedSchemaModel,
    );
    expect(markdown(externalEntityList)).toContain('**Entity type** `App::Folder`');
    expect(markdown(externalEntityList)).toContain('Attributes:');
    expect(markdown(externalEntityList)).toContain('name');

    const externalEntityName = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"Folder":{"external":true},"User":{"shape":{"type":"Record","attributes":{"folder":{"type":"Entity","name":"‸Folder"}}}}}}}',
      linkedSchemaModel,
    );
    expect(markdown(externalEntityName)).toContain('**Entity type** `App::Folder`');
    expect(markdown(externalEntityName)).toContain('name');

    // A current-document common type gets full type info from the resolved
    // model (the linked definition resolves its external entity).
    const currentCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"FolderInfo":{"type":"Record","attributes":{"folder":{"type":"Entity","name":"Folder"}}}},"entityTypes":{"Folder":{"external":true},"User":{"shape":{"type":"Record","attributes":{"info":{"type":"‸FolderInfo"}}}}}}}',
      linkedSchemaModel,
    );
    expect(markdown(currentCommon)).toContain('**Common type** `App::FolderInfo`');
    expect(markdown(currentCommon)).toContain('folder');

    // Current-document inference still resolves declarations absent from the
    // supplied model.
    const documentOnlyEntity = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"Local":{},"Holder":{"memberOfTypes":["‸Local"]}}}}',
      linkedSchemaModel,
    );
    expect(markdown(documentOnlyEntity)).toContain('Cedar JSON schema entity type');
    expect(markdown(documentOnlyEntity)).toContain('Local');
  });

  it('does not mislabel strings outside schema type positions as types', () => {
    const schemaMode = { type: 'schema' as const };
    expect(
      hoverAtCursor(schemaMode, '{"App":{"entityTypes":{"Group":{"enum":["‸String"]}}}}', null),
    ).toBeNull();
    expect(hoverAtCursor(schemaMode, '{"App":{"annotations":{"doc":"‸String"}}}', null)).toBeNull();
    expect(
      hoverAtCursor(schemaMode, '{"App":{"annotations":{"type":"‸String"}}}', null),
    ).toBeNull();
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸String"],"resourceTypes":[]}}}}}',
        null,
      ),
    ).toBeNull();
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{},"actions":{"read":{"appliesTo":{"principalTypes":[],"resourceTypes":[]}},"admin":{"memberOf":[{"type":"‸App::Action"}]}}}}',
        null,
      ),
    ).toBeNull();
    // Attribute names that collide with schema keywords do not get key docs.
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"ty‸pe":{"type":"String"}}}}}}}',
        null,
      ),
    ).toBeNull();
    // Entity/action names that collide with keyword-named maps still get docs.
    const entityNamedAttributes = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"attributes":{"sh‸ape":{"type":"Record","attributes":{}}}}}}',
      null,
    );
    expect(markdown(entityNamedAttributes)).toContain('Cedar JSON schema key');
    expect(markdown(entityNamedAttributes)).toContain('Entity attribute shape');
    const entityNamedAnnotations = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"annotations":{"enum‸":["G1"]}}}}',
      null,
    );
    expect(markdown(entityNamedAnnotations)).toContain('Enumerated entity values');
    const attributeNamedAnnotations = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"annotations":{"ty‸pe":"String"}}}}}}}',
      null,
    );
    expect(markdown(attributeNamedAnnotations)).toContain('Cedar JSON schema key');
    expect(markdown(attributeNamedAnnotations)).toContain('Cedar type kind or name');
    const typeInsideAttributeNamedAnnotations = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"annotations":{"type":"‸Bool"}}}}}}}',
      null,
    );
    expect(markdown(typeInsideAttributeNamedAnnotations)).toContain('alias of `Boolean`');
    // An actual annotations map still suppresses type/name hover.
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"annotations":{"type":"‸String"}}}}}',
        null,
      ),
    ).toBeNull();
  });

  it('escapes markdown in schema entity and common type fallbacks', () => {
    const schemaMode = { type: 'schema' as const };
    const weirdName = 'We`ird*';

    const entityHover = hoverAtCursor(
      schemaMode,
      `{"App":{"entityTypes":{"${weirdName}":{"shape":{"type":"Record","attributes":{}}},"User":{"memberOfTypes":["‸${weirdName}"]}}}}`,
      null,
    );
    // The fence grows to two backticks; a backslash cannot escape a backtick
    // inside a Markdown inline-code span.
    expect(markdown(entityHover)).toBe('**Cedar JSON schema entity type** ``We`ird*``');
    expect(markdown(entityHover)).not.toContain('\\`');

    const commonHover = hoverAtCursor(
      schemaMode,
      `{"App":{"commonTypes":{"${weirdName}":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸${weirdName}"}}}}}}}`,
      null,
    );
    expect(markdown(commonHover)).toBe(
      '**Cedar JSON schema type** ``We`ird*``\n\nCommon type declared in this schema.',
    );
    expect(markdown(commonHover)).toContain('Common type declared in this schema');
    expect(markdown(commonHover)).not.toContain('\\`');
  });

  it('documents an attribute named annotations under a common type named attributes', () => {
    const schemaMode = { type: 'schema' as const };
    const prefix =
      '{"App":{"commonTypes":{"attributes":{"type":"Record","attributes":{"annotations":{';
    expect(markdown(hoverAtCursor(schemaMode, `${prefix}"ty‸pe":"String"}}}}}}`, null))).toContain(
      'Cedar type kind or name',
    );
    expect(markdown(hoverAtCursor(schemaMode, `${prefix}"type":"‸Bool"}}}}}}`, null))).toContain(
      'alias of `Boolean`',
    );
    expect(
      markdown(
        hoverAtCursor(schemaMode, `${prefix}"type":"Entity","name":"‸User"}}}}}}`, commonModel),
      ),
    ).toContain('**Entity type** `App::User`');

    // A real annotations map on a common type named `attributes` still
    // suppresses schema key/type documentation.
    const annotationsMap = '{"App":{"commonTypes":{"attributes":{"annotations":{';
    expect(hoverAtCursor(schemaMode, `${annotationsMap}"type":"‸String"}}}}}`, null)).toBeNull();
    expect(hoverAtCursor(schemaMode, `${annotationsMap}"ty‸pe":"String"}}}}}`, null)).toBeNull();
  });

  it('suppresses hover in every annotations map position', () => {
    const schemaMode = { type: 'schema' as const };
    for (const text of [
      '{"App":{"annotations":{"doc":"‸String"}}}',
      '{"App":{"annotations":{"ty‸pe":"String"}}}',
      '{"App":{"entityTypes":{"User":{"annotations":{"type":"‸String"}}}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"String","annotations":{"doc":"‸String"}}}}}}}}',
      '{"App":{"commonTypes":{"C":{"type":"Record","attributes":{},"annotations":{"ty‸pe":"String"}}}}}',
    ]) {
      expect(hoverAtCursor(schemaMode, text, null), text).toBeNull();
    }
  });

  it('documents only record-valid shape and context types', () => {
    const schemaMode = { type: 'schema' as const };
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"shape":{"type":"‸Bool"}}}}}',
        null,
      ),
    ).toBeNull();
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"shape":{"type":"‸String"}}}}}',
        null,
      ),
    ).toBeNull();
    const shapeRecord = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"‸Record"}}}}}',
      null,
    );
    expect(markdown(shapeRecord)).toContain('Cedar JSON schema type');
    expect(markdown(shapeRecord)).toContain('Record');
    const shapeCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"‸R"}}}}}',
      null,
    );
    expect(markdown(shapeCommon)).toContain('Common type declared in this schema');
    const shapeQualifiedCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"‸App::R"}}}}}',
      null,
    );
    expect(markdown(shapeQualifiedCommon)).toContain('Common type declared in this schema');
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"commonTypes":{"Text":{"type":"String"}},"entityTypes":{"User":{"shape":{"type":"‸Text"}}}}}',
        null,
      ),
    ).toBeNull();
    const shapeEntityOrCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"‸EntityOrCommon"}}}}}',
      null,
    );
    expect(markdown(shapeEntityOrCommon)).toContain('name');
    const shapeEntityOrCommonName = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"EntityOrCommon","name":"‸R"}}}}}',
      null,
    );
    expect(markdown(shapeEntityOrCommonName)).toContain('Common type declared in this schema');
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"shape":{"type":"EntityOrCommon","name":"‸User"}}}}}',
        null,
      ),
    ).toBeNull();
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"actions":{"read":{"appliesTo":{"context":{"type":"‸Bool"}}}}}}',
        null,
      ),
    ).toBeNull();
    const contextCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"Ctx":{"type":"Record","attributes":{}}},"actions":{"read":{"appliesTo":{"context":{"type":"‸Ctx"}}}}}}',
      null,
    );
    expect(markdown(contextCommon)).toContain('Common type declared in this schema');
    const contextEntityOrCommonName = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"Ctx":{"type":"Record","attributes":{}}},"actions":{"read":{"appliesTo":{"context":{"type":"EntityOrCommon","name":"‸Ctx"}}}}}}',
      null,
    );
    expect(markdown(contextEntityOrCommonName)).toContain('Common type declared in this schema');
  });

  it('does not document user-named values as schema types or names', () => {
    const schemaMode = { type: 'schema' as const };
    const userNamedValues = [
      '{"App":{"entityTypes":{"type":"‸String"}}}',
      '{"App":{"actions":{"type":"‸String"}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"type":"‸String"}}}}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"name":"‸String"}}}}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"required":"‸String"}}}}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"attributes":"‸String"}}}}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"annotations":"‸String"}}}}}}',
    ];
    for (const text of userNamedValues) {
      expect(hoverAtCursor(schemaMode, text, null), text).toBeNull();
    }
    // Declarations named like keywords still get type docs inside their own
    // type object.
    for (const text of [
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"type":{"type":"‸String"}}}}}}}',
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"attributes":{"type":"‸String"}}}}}}}',
      '{"App":{"commonTypes":{"type":{"type":"‸String"}}}}',
    ]) {
      expect(markdown(hoverAtCursor(schemaMode, text, null)), text).toContain(
        'Cedar JSON schema type',
      );
    }
  });

  it('documents current-namespace qualified entity and common names', () => {
    const schemaMode = { type: 'schema' as const };
    const entityNameText =
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"‸App::User"}}}}}}}';
    expect(markdown(hoverAtCursor(schemaMode, entityNameText, commonModel))).toContain(
      '**Entity type** `App::User`',
    );
    expect(markdown(hoverAtCursor(schemaMode, entityNameText, null))).toContain(
      'Cedar JSON schema entity type',
    );
    const principalText =
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}}},"actions":{"read":{"appliesTo":{"principalTypes":["‸App::User"],"resourceTypes":[]}}}}}';
    expect(markdown(hoverAtCursor(schemaMode, principalText, commonModel))).toContain(
      '**Entity type** `App::User`',
    );
    expect(markdown(hoverAtCursor(schemaMode, principalText, null))).toContain(
      'Cedar JSON schema entity type',
    );
    const commonQualified = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"Reused":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸App::Reused"}}}}}}}',
      null,
    );
    expect(markdown(commonQualified)).toContain('Common type declared in this schema');
    const commonQualifiedModel = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸App::ReusedContext"}}}}}}}',
      commonModel,
    );
    expect(markdown(commonQualifiedModel)).toContain('**Common type** `App::ReusedContext`');
    // A qualified name for a declaration that does not exist stays unresolved.
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸Other::User"]}}}}',
        commonModel,
      ),
    ).toBeNull();
  });

  it('resolves unqualified entity and common names in the current namespace before the root', () => {
    const schemaMode = { type: 'schema' as const };
    const shadowModel = normalizeCedarSchema({
      '': {
        commonTypes: {
          R: { type: 'Record', attributes: { rootOnly: { type: 'String' } } },
          RootOnlyCommon: { type: 'Record', attributes: { rootOnly: { type: 'String' } } },
        },
        entityTypes: {
          User: {
            shape: { type: 'Record', attributes: { rootOnly: { type: 'String' } } },
          },
          RootOnlyEntity: {
            shape: { type: 'Record', attributes: { rootOnly: { type: 'String' } } },
          },
        },
        actions: {},
      },
      App: {
        commonTypes: {
          R: { type: 'Record', attributes: { appOnly: { type: 'String' } } },
        },
        entityTypes: {
          User: {
            shape: { type: 'Record', attributes: { appOnly: { type: 'String' } } },
          },
        },
        actions: {},
      },
    });

    // Entity hover: unqualified "User" inside App resolves to App::User.
    const entityList = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸User"]}}}}',
      shadowModel,
    );
    expect(markdown(entityList)).toContain('**Entity type** `App::User`');
    expect(markdown(entityList)).toContain('appOnly');
    expect(markdown(entityList)).not.toContain('rootOnly');

    // Entity name position and the root namespace keep their explicit targets.
    const entityName = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"‸User"}}}}}}}',
      shadowModel,
    );
    expect(markdown(entityName)).toContain('**Entity type** `App::User`');
    const rootEntity = hoverAtCursor(
      schemaMode,
      '{"":{"entityTypes":{"User":{"memberOfTypes":["‸User"]}}}}',
      shadowModel,
    );
    expect(markdown(rootEntity)).toContain('**Entity type** `User`');
    expect(markdown(rootEntity)).toContain('rootOnly');

    // Root fallback still applies when the current namespace declares nothing.
    const fallbackEntity = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"memberOfTypes":["‸RootOnlyEntity"]}}}}',
      shadowModel,
    );
    expect(markdown(fallbackEntity)).toContain('**Entity type** `RootOnlyEntity`');
    expect(markdown(fallbackEntity)).toContain('rootOnly');
    const fallbackCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸RootOnlyCommon"}}}}}}}',
      shadowModel,
    );
    expect(markdown(fallbackCommon)).toContain('**Common type** `RootOnlyCommon`');
    expect(markdown(fallbackCommon)).toContain('rootOnly');

    // Common hover: unqualified "R" inside App resolves to App::R as a general
    // type and as a record-valid shape type.
    const generalCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸R"}}}}}}}',
      shadowModel,
    );
    expect(markdown(generalCommon)).toContain('**Common type** `App::R`');
    expect(markdown(generalCommon)).toContain('appOnly');
    const shapeCommon = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"‸R"}}}}}',
      shadowModel,
    );
    expect(markdown(shapeCommon)).toContain('**Common type** `App::R`');
    expect(markdown(shapeCommon)).toContain('appOnly');
    const entityOrCommonName = hoverAtCursor(
      schemaMode,
      '{"App":{"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"EntityOrCommon","name":"‸R"}}}}}',
      shadowModel,
    );
    expect(markdown(entityOrCommonName)).toContain('**Common type** `App::R`');
  });

  it('does not resolve prototype keys or names as schema docs', () => {
    const schemaMode = { type: 'schema' as const };
    for (const name of ['constructor', 'toString', '__proto__']) {
      // Structural key hover has no doc for a non-keyword.
      expect(
        hoverAtCursor(schemaMode, `{"App":{"entityTypes":{"User":{"${name}‸":{}}}}}`, null),
        `${name} key`,
      ).toBeNull();
      // General type position does not leak an Object.prototype member.
      expect(
        hoverAtCursor(
          schemaMode,
          `{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸${name}"}}}}}}}`,
          null,
        ),
        `${name} type`,
      ).toBeNull();
      // A declaration with the same name is still resolved as a common type.
      const declared = hoverAtCursor(
        schemaMode,
        `{"App":{"commonTypes":{"${name}":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸${name}"}}}}}}}`,
        null,
      );
      expect(markdown(declared), `${name} declared`).toContain(
        'Common type declared in this schema',
      );
    }
  });

  it('documents schema names around JSONC comments', () => {
    const schemaMode = { type: 'schema' as const };
    const common = hoverAtCursor(
      schemaMode,
      '// { misleading }\n{"App":{/* } */"commonTypes":{"R":{"type":"Record","attributes":{}}},"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"‸R"}}}}}}}',
      null,
    );
    expect(markdown(common)).toContain('Common type declared in this schema');
    const entity = hoverAtCursor(
      schemaMode,
      '{"App":{// } hidden\n"entityTypes":{"User":{"memberOfTypes":["‸User"]}}}}',
      null,
    );
    expect(markdown(entity)).toContain('Cedar JSON schema entity type');
  });

  it('does not document Boolean as an EntityOrCommon name', () => {
    const schemaMode = { type: 'schema' as const };
    const boolType = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"b":{"type":"‸Boolean"}}}}}}}',
      null,
    );
    expect(markdown(boolType)).toContain('Cedar boolean type');
    expect(
      hoverAtCursor(
        schemaMode,
        '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"b":{"type":"EntityOrCommon","name":"‸Boolean"}}}}}}}',
        null,
      ),
    ).toBeNull();
    const boolName = hoverAtCursor(
      schemaMode,
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"b":{"type":"EntityOrCommon","name":"‸Bool"}}}}}}}',
      null,
    );
    expect(markdown(boolName)).toContain('alias of `Boolean`');
  });

  it('does not render undefined docs for an extension without a documentation entry', () => {
    const schemaMode = { type: 'schema' as const };
    const extensionValues = JSON_SCHEMA_EXTENSION_VALUES as string[];
    const temporary = 'tempUndocumentedExtension';
    // Extension names derive from the policy table while docs are hand-written;
    // a temporary name simulates a future extension without a doc entry.
    const schemaText = `{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"x":{"type":"Extension","name":"‸${temporary}"}}}}}}}`;
    extensionValues.push(temporary);
    try {
      // The temporary name is visible to schema completion, so the null hover
      // below is due to the missing doc entry rather than an unknown name.
      expect(labels(completions(schemaMode, schemaText, null))).toContain(temporary);
      expect(hoverAtCursor(schemaMode, schemaText, null)).toBeNull();
    } finally {
      const index = extensionValues.lastIndexOf(temporary);
      if (index !== -1) extensionValues.splice(index, 1);
    }
  });
});

describe('JSON data-mode value completion and hover', () => {
  const entityMode = { type: 'entities' as const };
  const contextMode = {
    type: 'context' as const,
    action: { actionType: 'App::Action', id: 'read' },
  };
  const docPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{';
  const tagRecordPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"t":{';
  const tagEntityPrefix = '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":{';
  const tagSetPrefix = '[{"uid":{"type":"App::TagSet","id":"t"},"attrs":{},"tags":{"t":[';
  const valueCompletions = (mode: typeof entityMode | typeof contextMode, textWithCursor: string) =>
    completions(mode, textWithCursor, valueModel);

  const primitiveModel = normalizeCedarSchema({
    App: {
      commonTypes: {
        AliasString: { type: 'String' },
        AliasBool: { type: 'Bool' },
        Nested: {
          type: 'Record',
          attributes: {
            flag: { type: 'Boolean' },
            note: { type: 'String' },
          },
        },
      },
      entityTypes: {
        User: {
          shape: {
            type: 'Record',
            attributes: {
              age: { type: 'Long' },
              department: { type: 'String' },
              active: { type: 'Boolean' },
              verified: { type: 'Bool' },
              aliased: { type: 'AliasString' },
              aliasedBool: { type: 'AliasBool' },
              qualified: { type: '__cedar::String' },
              names: { type: 'Set', element: { type: 'String' } },
              counts: { type: 'Set', element: { type: 'Long' } },
              flags: { type: 'Set', element: { type: 'Boolean' } },
              meta: { type: 'Nested' },
              owner: { type: 'Entity', name: 'User' },
              ip: { type: 'ipaddr' },
              mystery: { type: 'Bogus' },
            },
          },
          tags: {
            type: 'Record',
            attributes: {
              env: { type: 'String' },
              count: { type: 'Long' },
            },
          },
        },
        PrimitiveTagged: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'String' },
        },
      },
      actions: {
        read: {
          appliesTo: {
            principalTypes: ['User'],
            resourceTypes: [],
            context: {
              type: 'Record',
              attributes: {
                age: { type: 'Long' },
                department: { type: 'String' },
                active: { type: 'Boolean' },
                aliased: { type: 'AliasString' },
                names: { type: 'Set', element: { type: 'String' } },
                owner: { type: 'Entity', name: 'User' },
                ip: { type: 'ipaddr' },
              },
            },
          },
        },
      },
    },
  });

  const extensionArgModel = normalizeCedarSchema({
    App: {
      commonTypes: {
        IpAlias: { type: '__cedar::ipaddr' },
        DecimalAlias: { type: 'decimal' },
      },
      entityTypes: {
        Doc: {
          shape: {
            type: 'Record',
            attributes: {
              ip: { type: 'ipaddr' },
              decimal: { type: 'decimal' },
              date: { type: 'datetime' },
              span: { type: 'duration' },
              qualifiedIp: { type: '__cedar::ipaddr' },
              aliasedIp: { type: 'IpAlias' },
              aliasedDecimal: { type: 'DecimalAlias' },
              mystery: { type: 'Bogus' },
            },
          },
          tags: {
            type: 'Record',
            attributes: {
              ip: { type: 'ipaddr' },
              qualifiedIp: { type: '__cedar::ipaddr' },
              mystery: { type: 'Bogus' },
            },
          },
        },
        IpTagged: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'ipaddr' },
        },
      },
      actions: {
        read: {
          appliesTo: {
            principalTypes: ['Doc'],
            resourceTypes: [],
            context: {
              type: 'Record',
              attributes: {
                ip: { type: 'ipaddr' },
                decimal: { type: 'decimal' },
                qualifiedIp: { type: '__cedar::ipaddr' },
                mystery: { type: 'Bogus' },
              },
            },
          },
        },
      },
    },
  });

  const recordTagModel = normalizeCedarSchema({
    App: {
      commonTypes: {
        TagRecord: {
          type: 'Record',
          attributes: {
            env: { type: 'String' },
            type: { type: 'String' },
            nested: {
              type: 'Record',
              attributes: {
                flag: { type: 'Boolean' },
                id: { type: 'Long' },
                note: { type: 'String' },
              },
            },
            labels: {
              type: 'Set',
              element: {
                type: 'Record',
                attributes: {
                  name: { type: 'String' },
                  type: { type: 'String' },
                },
              },
            },
            kind: { type: 'Entity', name: 'Group' },
          },
        },
        AliasTags: { type: 'TagRecord' },
        AliasNested: {
          type: 'Record',
          attributes: {
            note: { type: 'String' },
            id: { type: 'Long' },
          },
        },
      },
      entityTypes: {
        Group: { enum: ['g1', 'g2'] },
        User: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'TagRecord' },
        },
        AliasUser: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'AliasTags' },
        },
        NestedUser: {
          shape: { type: 'Record', attributes: {} },
          tags: {
            type: 'Record',
            attributes: {
              nested: { type: 'AliasNested' },
            },
          },
        },
        SetUser: {
          shape: { type: 'Record', attributes: {} },
          tags: {
            type: 'Set',
            element: {
              type: 'Record',
              attributes: {
                label: { type: 'String' },
                type: { type: 'String' },
              },
            },
          },
        },
        EntityTag: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'Entity', name: 'Group' },
        },
        PrimitiveTag: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'String' },
        },
        ExtensionTag: {
          shape: { type: 'Record', attributes: {} },
          tags: { type: 'ipaddr' },
        },
      },
      actions: {},
    },
  });

  it('completes entity-typed attribute values through __entity and direct UID objects', () => {
    const wrapper = valueCompletions(entityMode, `${docPrefix}"owner":‸`);
    expect(labels(wrapper)).toEqual(['__entity']);
    expect(wrapper[0].insertText).toBe('{"__entity": {"type": "App::User", "id": ""}}');
    expect(wrapper[0].detail).toBe('entity value');

    const openKey = valueCompletions(entityMode, `${docPrefix}"owner":{‸`);
    expect(labels(openKey)).toEqual(['__entity']);
    expect(openKey[0].insertText).toBe('"__entity": ');

    expect(labels(valueCompletions(entityMode, `${docPrefix}"owner":{"__entity":{‸`))).toEqual([
      'type',
      'id',
    ]);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"owner":{"__entity":{"type":"‸`)),
    ).toEqual(['App::User']);
    expect(
      labels(
        valueCompletions(entityMode, `${docPrefix}"owner":{"__entity":{"type":"App::User","‸`),
      ),
    ).toEqual(['id']);
    expect(
      labels(
        valueCompletions(entityMode, `${docPrefix}"owner":{"__entity":{"type":"App::User","id":"‸`),
      ),
    ).toEqual([]);

    // Declared entity/enum types fix the wrapper type and supply enum ids.
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"group":{"__entity":{"type":"‸`)),
    ).toEqual(['App::Group']);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"group":{"__entity":{"id":"‸`)),
    ).toEqual(['g1', 'g2']);
    expect(
      labels(
        valueCompletions(
          entityMode,
          `${docPrefix}"group":{"__entity":{"type":"App::Group","id":"‸`,
        ),
      ),
    ).toEqual(['g1', 'g2']);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"groupEoc":{"__entity":{"type":"‸`)),
    ).toEqual(['App::Group']);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"groupEoc":{"__entity":{"id":"‸`)),
    ).toEqual(['g1', 'g2']);

    // Direct UID objects are also accepted by Cedar and are completed in place.
    expect(labels(valueCompletions(entityMode, `${docPrefix}"group":{‸`))).toEqual(['__entity']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"group":{"type":"‸`))).toEqual([
      'App::Group',
    ]);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"group":{"id":"‸`))).toEqual([
      'g1',
      'g2',
    ]);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"group":{"type":"App::Group","‸`)),
    ).toEqual(['id']);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"group":{"type":"App::Group","id":"‸`)),
    ).toEqual(['g1', 'g2']);
  });

  it('resolves entity-typed values through common types, nested records, sets, and tags', () => {
    expect(labels(valueCompletions(entityMode, `${docPrefix}"profile":{"owner":‸`))).toEqual([
      '__entity',
    ]);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"profiles":[{"owner":‸`))).toEqual([
      '__entity',
    ]);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"nested":{"group":{‸`))).toEqual([
      '__entity',
    ]);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"nested":{"group":{"__entity":{"type":"‸`)),
    ).toEqual(['App::Group']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"nested":{"deep":{"owner":‸`))).toEqual(
      ['__entity'],
    );

    const setWrapper = valueCompletions(entityMode, `${docPrefix}"owners":[‸`);
    expect(labels(setWrapper)).toEqual(['__entity']);
    expect(setWrapper[0].insertText).toBe('{"__entity": {"type": "App::User", "id": ""}}');
    expect(labels(valueCompletions(entityMode, `${docPrefix}"owners":[{"‸`))).toEqual(['__entity']);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"owners":[{"__entity":{"type":"‸`)),
    ).toEqual(['App::User']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"owners":[{"type":"‸`))).toEqual([
      'App::User',
    ]);
    expect(
      labels(
        valueCompletions(
          entityMode,
          `${docPrefix}"groups":[{"__entity":{"type":"App::Group","id":"‸`,
        ),
      ),
    ).toEqual(['g1', 'g2']);

    // Record tag values resolve their entity/extension attributes.
    expect(labels(valueCompletions(entityMode, `${tagRecordPrefix}‸`))).toEqual(['g', 'ip']);
    expect(labels(valueCompletions(entityMode, `${tagRecordPrefix}"g":‸`))).toEqual(['__entity']);
    expect(
      labels(valueCompletions(entityMode, `${tagRecordPrefix}"g":{"__entity":{"type":"‸`)),
    ).toEqual(['App::Group']);
    expect(
      labels(
        valueCompletions(
          entityMode,
          `${tagRecordPrefix}"g":{"__entity":{"type":"App::Group","id":"‸`,
        ),
      ),
    ).toEqual(['g1', 'g2']);
    expect(labels(valueCompletions(entityMode, `${tagRecordPrefix}"g":{"type":"‸`))).toEqual([
      'App::Group',
    ]);
    expect(labels(valueCompletions(entityMode, `${tagRecordPrefix}"g":{"id":"‸`))).toEqual([
      'g1',
      'g2',
    ]);

    // Entity tags keep the direct UID key behavior and support wrappers.
    expect(labels(valueCompletions(entityMode, `${tagEntityPrefix}‸`))).toEqual(['type', 'id']);
    expect(labels(valueCompletions(entityMode, `${tagEntityPrefix}"__entity":{‸`))).toEqual([
      'type',
      'id',
    ]);
    expect(labels(valueCompletions(entityMode, `${tagEntityPrefix}"__entity":{"type":"‸`))).toEqual(
      ['App::Group'],
    );
    expect(
      labels(
        valueCompletions(entityMode, `${tagEntityPrefix}"__entity":{"type":"App::Group","id":"‸`),
      ),
    ).toEqual(['g1', 'g2']);
    expect(labels(valueCompletions(entityMode, `${tagEntityPrefix}"type":"‸`))).toEqual([
      'App::Group',
    ]);
    expect(labels(valueCompletions(entityMode, `${tagEntityPrefix}"id":"‸`))).toEqual(['g1', 'g2']);
    expect(
      labels(
        valueCompletions(
          entityMode,
          '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":‸',
        ),
      ),
    ).toEqual(['__entity']);

    // Set<Entity> tags.
    expect(labels(valueCompletions(entityMode, `${tagSetPrefix}‸`))).toEqual(['__entity']);
    expect(labels(valueCompletions(entityMode, `${tagSetPrefix}"__entity":{"type":"‸`))).toEqual([
      'App::Group',
    ]);
    expect(
      labels(
        valueCompletions(entityMode, `${tagSetPrefix}"__entity":{"type":"App::Group","id":"‸`),
      ),
    ).toEqual(['g1', 'g2']);
  });

  it('completes extension-typed values through __extn and direct objects', () => {
    const ipWrapper = valueCompletions(entityMode, `${docPrefix}"ip":‸`);
    expect(labels(ipWrapper)).toEqual(['__extn']);
    expect(ipWrapper[0].insertText).toBe('{"__extn": {"fn": "ip", "arg": ""}}');
    expect(ipWrapper[0].detail).toBe('extension value');

    expect(labels(valueCompletions(entityMode, `${docPrefix}"ext":‸`))).toEqual(['__extn']);
    expect(valueCompletions(entityMode, `${docPrefix}"ext":‸`)[0].insertText).toBe(
      '{"__extn": {"fn": "decimal", "arg": ""}}',
    );
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ip":{‸`))).toEqual(['__extn']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ip":{"__extn":{‸`))).toEqual([
      'fn',
      'arg',
    ]);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ip":{"__extn":{"fn":"‸`))).toEqual([
      'ip',
    ]);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ext":{"__extn":{"fn":"‸`))).toEqual([
      'decimal',
    ]);
    expect(
      labels(valueCompletions(entityMode, `${docPrefix}"ext":{"__extn":{"fn":"decimal","‸`)),
    ).toEqual(['arg']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ext":{"fn":"‸`))).toEqual(['decimal']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ip":{"fn":"‸`))).toEqual(['ip']);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"ext":{"fn":"decimal","‸`))).toEqual([
      'arg',
    ]);
    expect(labels(valueCompletions(entityMode, `${docPrefix}"nested":{"ip":‸`))).toEqual([
      '__extn',
    ]);
    expect(labels(valueCompletions(entityMode, `${tagRecordPrefix}"ip":‸`))).toEqual(['__extn']);
  });

  it('normalizes __cedar:: extension types for completion and hover', () => {
    expect(extensionTypeName({ kind: 'extension', name: '__cedar::ipaddr' })).toBe('ipaddr');
    expect(
      extensionTypeName({
        kind: 'common',
        name: 'Alias',
        resolved: { kind: 'extension', name: '__cedar::decimal' },
      }),
    ).toBe('decimal');

    const qualifiedModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          Doc: {
            shape: {
              type: 'Record',
              attributes: {
                ip: { type: '__cedar::ipaddr' },
                eocIp: { type: 'EntityOrCommon', name: '__cedar::ipaddr' },
              },
            },
            tags: { type: 'Record', attributes: { ip: { type: '__cedar::ipaddr' } } },
          },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['Doc'],
              resourceTypes: ['Doc'],
              context: { type: 'Record', attributes: { ip: { type: '__cedar::ipaddr' } } },
            },
          },
        },
      },
    });
    const complete = (mode: typeof entityMode | typeof contextMode, textWithCursor: string) =>
      completions(mode, textWithCursor, qualifiedModel);
    const entityPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{';
    const tagsRecordPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"t":{';

    for (const attribute of ['ip', 'eocIp']) {
      // The wrapper insertion uses the qualified type's unqualified function,
      // not an empty `fn` or the full function list.
      const wrapper = complete(entityMode, `${entityPrefix}"${attribute}":‸`);
      expect(labels(wrapper), attribute).toEqual(['__extn']);
      expect(wrapper[0].insertText, attribute).toBe('{"__extn": {"fn": "ip", "arg": ""}}');
      expect(
        labels(complete(entityMode, `${entityPrefix}"${attribute}":{"__extn":{"fn":"‸`)),
        attribute,
      ).toEqual(['ip']);
      expect(
        labels(complete(entityMode, `${entityPrefix}"${attribute}":{"fn":"‸`)),
        attribute,
      ).toEqual(['ip']);
    }
    // Qualified extension types in tag records and action context values.
    const tagWrapper = complete(entityMode, `${tagsRecordPrefix}"ip":‸`);
    expect(labels(tagWrapper)).toEqual(['__extn']);
    expect(tagWrapper[0].insertText).toBe('{"__extn": {"fn": "ip", "arg": ""}}');
    expect(labels(complete(entityMode, `${tagsRecordPrefix}"ip":{"__extn":{"fn":"‸`))).toEqual([
      'ip',
    ]);
    const contextWrapper = complete(contextMode, '{"ip":‸');
    expect(labels(contextWrapper)).toEqual(['__extn']);
    expect(contextWrapper[0].insertText).toBe('{"__extn": {"fn": "ip", "arg": ""}}');
    expect(labels(complete(contextMode, '{"ip":{"__extn":{"fn":"‸'))).toEqual(['ip']);

    // Unknown/omitted fn falls back to the declared extension documentation.
    const wrapperFallback = hoverAtCursor(
      entityMode,
      `${entityPrefix}"ip":{"__extn":{"fn":"unknown","arg":"‸1.1.1.1"}}}}]`,
      qualifiedModel,
    );
    expect(markdown(wrapperFallback)).toContain('Extension type: `ipaddr`');
    expect(markdown(wrapperFallback)).toContain('IP address');
    expect(markdown(wrapperFallback)).not.toContain('__cedar::');
    const directFallback = hoverAtCursor(
      entityMode,
      `${entityPrefix}"ip":{"fn":"unknown","arg":"‸1.1.1.1"}}}]`,
      qualifiedModel,
    );
    expect(markdown(directFallback)).toContain('Extension type: `ipaddr`');
    expect(markdown(directFallback)).not.toContain('__cedar::');
    const tagFallback = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"t":{"ip":{"__extn":{"fn":"unknown","arg":"‸1.1.1.1"}}}}}]',
      qualifiedModel,
    );
    expect(markdown(tagFallback)).toContain('Extension type: `ipaddr`');
    expect(markdown(tagFallback)).not.toContain('__cedar::');
  });

  it('completes context-typed values using the selected action', () => {
    const ctx = (textWithCursor: string) => labels(valueCompletions(contextMode, textWithCursor));
    expect(ctx('{"owner":‸')).toEqual(['__entity']);
    expect(ctx('{"owner":{‸')).toEqual(['__entity']);
    expect(ctx('{"owner":{"__entity":{‸')).toEqual(['type', 'id']);
    expect(ctx('{"owner":{"__entity":{"type":"‸')).toEqual(['App::User']);
    expect(ctx('{"group":{"__entity":{"type":"‸')).toEqual(['App::Group']);
    expect(ctx('{"group":{"__entity":{"id":"‸')).toEqual(['g1', 'g2']);
    expect(ctx('{"group":{"type":"‸')).toEqual(['App::Group']);
    expect(ctx('{"group":{"id":"‸')).toEqual(['g1', 'g2']);
    expect(ctx('{"ip":‸')).toEqual(['__extn']);
    expect(ctx('{"ext":{"__extn":{"fn":"‸')).toEqual(['decimal']);
    expect(ctx('{"owners":[‸')).toEqual(['__entity']);
    expect(ctx('{"nested":{"owner":‸')).toEqual(['__entity']);
    expect(ctx('{"nested":{"ip":‸')).toEqual(['__extn']);

    const wrongAction = { type: 'context' as const, action: { actionType: 'Action', id: 'read' } };
    expect(labels(completions(wrongAction, '{"owner":‸', valueModel))).toEqual([]);
  });

  it('omits tags for entities without a declared tags type', () => {
    expect(
      labels(completions(entityMode, '[{"uid":{"type":"App::NoTags","id":"n"},"‸', valueModel)),
    ).toEqual(['attrs', 'parents']);
    expect(
      labels(completions(entityMode, '[{"uid":{"type":"App::Doc","id":"d"},"‸', valueModel)),
    ).toEqual(['attrs', 'parents', 'tags']);
    // Unknown entity types keep all entity object keys.
    expect(
      labels(completions(entityMode, '[{"uid":{"type":"Missing","id":"m"},"‸', valueModel)),
    ).toEqual(['attrs', 'parents', 'tags']);
    expect(labels(completions(entityMode, '[{"‸', valueModel))).toEqual([
      'uid',
      'attrs',
      'parents',
      'tags',
    ]);
  });

  it('suppresses completion inside JSON comments', () => {
    expect(
      valueCompletions(entityMode, '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{} // comment ‸'),
    ).toEqual([]);
    expect(
      valueCompletions(
        entityMode,
        '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{/* comment ‸ */}}]',
      ),
    ).toEqual([]);
    expect(valueCompletions(contextMode, '{"owner": 1} // comment ‸')).toEqual([]);
  });

  it('documents entity and enum values in __entity/direct UID attributes', () => {
    const entityWrapperType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"owner":{"__entity":{"type":"‸App::User","id":"u"}}}}]',
      valueModel,
    );
    expect(markdown(entityWrapperType)).toContain('**Entity type** `App::User`');

    const enumWrapperId = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"group":{"__entity":{"type":"App::Group","id":"‸g1"}}}}]',
      valueModel,
    );
    expect(markdown(enumWrapperId)).toContain('**Enum value** `g1`');
    expect(markdown(enumWrapperId)).toContain('App::Group');

    const badEnumId = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"group":{"__entity":{"type":"App::Group","id":"‸g9"}}}}]',
      valueModel,
    );
    expect(badEnumId).toBeNull();

    const directType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"group":{"type":"‸App::Group","id":"g1"}}}]',
      valueModel,
    );
    expect(markdown(directType)).toContain('**Entity type** `App::Group`');
    const directId = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"group":{"type":"App::Group","id":"‸g1"}}}]',
      valueModel,
    );
    expect(markdown(directId)).toContain('**Enum value** `g1`');

    const setWrapperType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"owners":[{"__entity":{"type":"‸App::User","id":"u"}}]}}]',
      valueModel,
    );
    expect(markdown(setWrapperType)).toContain('**Entity type** `App::User`');

    const nestedType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"nested":{"group":{"__entity":{"type":"‸App::Group","id":"g1"}}}}}]',
      valueModel,
    );
    expect(markdown(nestedType)).toContain('**Entity type** `App::Group`');

    const tagRecordType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"t":{"g":{"__entity":{"type":"‸App::Group","id":"g1"}}}}}]',
      valueModel,
    );
    expect(markdown(tagRecordType)).toContain('**Entity type** `App::Group`');

    const tagEntityId = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":{"__entity":{"type":"App::Group","id":"‸g1"}}}}]',
      valueModel,
    );
    expect(markdown(tagEntityId)).toContain('**Enum value** `g1`');
    const tagEntityDirectType = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":{"type":"‸App::Group","id":"g1"}}}]',
      valueModel,
    );
    expect(markdown(tagEntityDirectType)).toContain('**Entity type** `App::Group`');
    // Primitive tag values still fall back to the entity's tags docs.
    const primitiveTag = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":"‸x"}}]',
      valueModel,
    );
    expect(markdown(primitiveTag)).toContain('**Entity tags** `App::Tagged`');

    const contextWrapperType = hoverAtCursor(
      contextMode,
      '{"owner":{"__entity":{"type":"‸App::User","id":"u"}}}',
      valueModel,
    );
    expect(markdown(contextWrapperType)).toContain('**Entity type** `App::User`');
    const contextWrapperId = hoverAtCursor(
      contextMode,
      '{"group":{"__entity":{"type":"App::Group","id":"‸g1"}}}',
      valueModel,
    );
    expect(markdown(contextWrapperId)).toContain('**Enum value** `g1`');

    // Attribute key/value hover is unchanged around entity values.
    const attributeKey = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"‸owner":{"__entity":{"type":"App::User","id":"u"}}}}]',
      valueModel,
    );
    expect(markdown(attributeKey)).toContain('**Attribute** `owner`');
  });

  it('uses the declared type of the matching wrapper branch for value hover', () => {
    // Entity wrapper: the declared entity type (Group) decides enum ids even
    // when the wrapper's own `type` names a different entity type.
    const declaredEntityId = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"group":{"__entity":{"type":"App::User","id":"‸g1"}}}}]',
      valueModel,
    );
    expect(markdown(declaredEntityId)).toContain('**Enum value** `g1`');
    expect(markdown(declaredEntityId)).toContain('App::Group');

    // Extension wrapper: an unknown fn falls back to the declared extension
    // type (decimal), never to an entity lookup.
    const declaredExtensionArg = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ext":{"__extn":{"fn":"unknown","arg":"‸1.5"}}}}]',
      valueModel,
    );
    expect(markdown(declaredExtensionArg)).toContain('Extension type: `decimal`');
  });

  it('documents extension values in __extn and direct objects', () => {
    const fnHover = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"‸ip","arg":"1.1.1.1"}}}}]',
      valueModel,
    );
    expect(markdown(fnHover)).toContain('**Cedar extension type** `ipaddr`');
    expect(markdown(fnHover)).toContain('Function: `ip`');

    const decimalFn = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ext":{"__extn":{"fn":"‸decimal","arg":"1.5"}}}}]',
      valueModel,
    );
    expect(markdown(decimalFn)).toContain('**Cedar extension type** `decimal`');

    const argHover = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"ip","arg":"‸1.1.1.1"}}}}]',
      valueModel,
    );
    expect(markdown(argHover)).toContain('**Cedar extension argument** `1.1.1.1`');
    expect(markdown(argHover)).toContain('ipaddr');

    const directFn = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"fn":"‸ip","arg":"1.1.1.1"}}}]',
      valueModel,
    );
    expect(markdown(directFn)).toContain('**Cedar extension type** `ipaddr`');

    const contextFn = hoverAtCursor(
      contextMode,
      '{"ip":{"__extn":{"fn":"‸ip","arg":"1.1.1.1"}}}',
      valueModel,
    );
    expect(markdown(contextFn)).toContain('**Cedar extension type** `ipaddr`');
    const contextArg = hoverAtCursor(
      contextMode,
      '{"ip":{"__extn":{"fn":"ip","arg":"‸1.1.1.1"}}}',
      valueModel,
    );
    expect(markdown(contextArg)).toContain('**Cedar extension argument** `1.1.1.1`');
  });

  it('does not resolve prototype names as extension functions', () => {
    expect(extensionFunctionForType('ipaddr')).toBe('ip');
    expect(extensionTypeForFunction('ip')).toBe('ipaddr');
    for (const name of ['constructor', 'toString', '__proto__']) {
      expect(extensionFunctionForType(name), name).toBeUndefined();
      expect(extensionTypeForFunction(name), name).toBeUndefined();

      const fnHover = hoverAtCursor(
        entityMode,
        `[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"‸${name}","arg":"1.1.1.1"}}}}]`,
        valueModel,
      );
      expect(markdown(fnHover), name).toContain('**Cedar extension type** `ipaddr`');
      expect(markdown(fnHover), name).not.toContain('native code');
      expect(markdown(fnHover), name).not.toContain('function Object');

      const argHover = hoverAtCursor(
        entityMode,
        `[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"${name}","arg":"‸1.1.1.1"}}}}]`,
        valueModel,
      );
      expect(markdown(argHover), name).toContain('**Cedar extension argument** `1.1.1.1`');
      expect(markdown(argHover), name).toContain('ipaddr');
      expect(markdown(argHover), name).not.toContain('native code');
      expect(markdown(argHover), name).not.toContain('function Object');
    }
  });

  it('escapes markdown in extension argument hover', () => {
    const argWithBacktick = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"ip","arg":"1‸`1*"}}}}]',
      valueModel,
    );
    expect(markdown(argWithBacktick)).toContain('**Cedar extension argument** ``1`1*``');
    expect(markdown(argWithBacktick)).not.toContain('\\`');

    const fnWithBacktick = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"i`p*","arg":"1.1.1.‸1.1"}}}}]',
      valueModel,
    );
    expect(markdown(fnWithBacktick)).toContain('(function ``i`p*``)');
    expect(markdown(fnWithBacktick)).not.toContain('\\`');

    const unknownTypeModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          Doc: { shape: { type: 'Record', attributes: { ip: { type: 'Bogus' } } } },
        },
        actions: {},
      },
    });
    const fnOnly = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"i`p*","arg":"1.1.1.‸1.1"}}}}]',
      unknownTypeModel,
    );
    expect(markdown(fnOnly)).toContain('Extension function: ``i`p*``');
    expect(markdown(fnOnly)).not.toContain('\\`');

    const weirdTypeModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          Doc: {
            shape: {
              type: 'Record',
              attributes: { ext: { type: 'Extension', name: 'ip`addr*' } },
            },
          },
        },
        actions: {},
      },
    });
    const typeNameHover = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ext":{"__extn":{"fn":"i`p*","arg":"1.1.1.‸1.1"}}}}]',
      weirdTypeModel,
    );
    expect(markdown(typeNameHover)).toContain('Extension type: ``ip`addr*`` (function ``i`p*``)');
    expect(markdown(typeNameHover)).not.toContain('\\`');
  });

  it('derives extension names and functions from one shared mapping', () => {
    expect(JSON_SCHEMA_EXTENSION_VALUES).toEqual(
      POLICY_EXTENSION_FUNCTIONS.map((fn) => fn.returns),
    );
    expect(JSON_SCHEMA_EXTENSION_FUNCTIONS).toEqual(
      POLICY_EXTENSION_FUNCTIONS.map((fn) => fn.name),
    );
    expect(JSON_SCHEMA_EXTENSION_VALUES).toEqual(['ipaddr', 'decimal', 'datetime', 'duration']);
    expect(JSON_SCHEMA_EXTENSION_FUNCTIONS).toEqual(['ip', 'decimal', 'datetime', 'duration']);
    for (const [index, type] of JSON_SCHEMA_EXTENSION_VALUES.entries()) {
      const fn = JSON_SCHEMA_EXTENSION_FUNCTIONS[index]!;
      expect(extensionFunctionForType(type), type).toBe(fn);
      expect(extensionTypeForFunction(fn), fn).toBe(type);
    }
    expect(extensionFunctionForType(undefined)).toBeUndefined();
    expect(extensionTypeForFunction(undefined)).toBeUndefined();
  });

  it('suppresses hover inside JSON comments', () => {
    expect(
      hoverAtCursor(
        entityMode,
        '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"owner":{"__entity":{"type":"App::User","id":"u"}}}}] // owner‸',
        valueModel,
      ),
    ).toBeNull();
    expect(
      hoverAtCursor(
        entityMode,
        '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{/* owner‸ */}}]',
        valueModel,
      ),
    ).toBeNull();
  });

  it('does not apply entity UID hover to context attributes named uid or parents', () => {
    const uidContextModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: { shape: { type: 'Record', attributes: {} } },
          Group: { enum: ['g1', 'g2'] },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: [],
              context: {
                type: 'Record',
                attributes: {
                  meta: {
                    type: 'Record',
                    attributes: {
                      uid: {
                        type: 'Record',
                        attributes: { type: { type: 'String' }, id: { type: 'String' } },
                      },
                      parents: {
                        type: 'Set',
                        element: {
                          type: 'Record',
                          attributes: { type: { type: 'String' }, id: { type: 'String' } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const contextUid = hoverAtCursor(
      contextMode,
      '{"meta":{"uid":{"type":"‸App::User","id":"u"}}}',
      uidContextModel,
    );
    expect(markdown(contextUid)).toContain('**Attribute** `type`');
    expect(markdown(contextUid)).not.toContain('**Entity type**');

    const contextId = hoverAtCursor(
      contextMode,
      '{"meta":{"uid":{"type":"App::User","id":"‸u"}}}',
      uidContextModel,
    );
    expect(markdown(contextId)).toContain('**Attribute** `id`');

    const contextParent = hoverAtCursor(
      contextMode,
      '{"meta":{"parents":[{"type":"‸App::User","id":"u"}]}}',
      uidContextModel,
    );
    expect(markdown(contextParent)).toContain('**Attribute** `type`');
    expect(markdown(contextParent)).not.toContain('**Entity type**');

    // Without matching context attributes, the entity UID hover must not leak in.
    expect(
      hoverAtCursor(contextMode, '{"meta":{"uid":{"type":"‸App::User","id":"u"}}}', valueModel),
    ).toBeNull();
    expect(
      hoverAtCursor(
        contextMode,
        '{"meta":{"parents":[{"type":"‸App::User","id":"u"}]}}',
        valueModel,
      ),
    ).toBeNull();

    // Entities mode still documents its own top-level UID fields.
    const entityUid = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"‸App::User","id":"u"}}]',
      uidContextModel,
    );
    expect(markdown(entityUid)).toContain('**Entity type** `App::User`');
  });

  it('completes and documents numeric and empty attribute names', () => {
    const edgeNameModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                '0': { type: 'Record', attributes: { nested: { type: 'String' } } },
                '': { type: 'Record', attributes: { inner: { type: 'String' } } },
              },
            },
          },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: [],
              context: {
                type: 'Record',
                attributes: {
                  '0': { type: 'Record', attributes: { nested: { type: 'String' } } },
                  '': { type: 'Record', attributes: { inner: { type: 'String' } } },
                },
              },
            },
          },
        },
      },
    });
    const entityPrefix = '[{"uid":{"type":"App::User","id":"u"},"attrs":';

    expect(labels(completions(entityMode, `${entityPrefix}{"0":{"‸`, edgeNameModel))).toEqual([
      'nested',
    ]);
    expect(
      labels(completions(entityMode, `${entityPrefix}{"0":{"nested":"x","‸`, edgeNameModel)),
    ).toEqual([]);
    expect(labels(completions(entityMode, `${entityPrefix}{"":{"‸`, edgeNameModel))).toEqual([
      'inner',
    ]);
    expect(
      labels(completions(entityMode, `${entityPrefix}{"":{"inner":"x","‸`, edgeNameModel)),
    ).toEqual([]);
    expect(labels(completions(entityMode, `${entityPrefix}{"‸`, edgeNameModel))).toEqual(['', '0']);
    expect(labels(completions(contextMode, '{"0":{"‸', edgeNameModel))).toEqual(['nested']);
    expect(labels(completions(contextMode, '{"":{"‸', edgeNameModel))).toEqual(['inner']);

    expect(
      markdown(hoverAtCursor(entityMode, `${entityPrefix}{"‸0":{"nested":"x"}}}]`, edgeNameModel)),
    ).toContain('**Attribute** `0`');
    const emptyKeyHover = hoverAtCursor(
      entityMode,
      `${entityPrefix}{"‸":{"inner":"x"}}}]`,
      edgeNameModel,
    );
    expect(markdown(emptyKeyHover)).toContain('**Attribute**');
    expect(
      markdown(hoverAtCursor(entityMode, `${entityPrefix}{"":{"inner":"‸x"}}}]`, edgeNameModel)),
    ).toContain('**Attribute** `inner`');
    expect(
      markdown(hoverAtCursor(entityMode, `${entityPrefix}{"0":{"nested":"‸x"}}}]`, edgeNameModel)),
    ).toContain('**Attribute** `nested`');
    expect(markdown(hoverAtCursor(contextMode, '{"0":{"nested":"‸x"}}', edgeNameModel))).toContain(
      '**Attribute** `nested`',
    );
    expect(markdown(hoverAtCursor(contextMode, '{"":{"inner":"‸x"}}', edgeNameModel))).toContain(
      '**Attribute** `inner`',
    );

    // cedar-wasm accepts numeric and empty attribute names.
    expect(
      isValidSchema({
        App: {
          entityTypes: {
            User: {
              shape: {
                type: 'Record',
                attributes: {
                  '0': { type: 'String' },
                  '': { type: 'String' },
                },
              },
            },
          },
          actions: {},
        },
      }),
    ).toBe(true);
  });

  it('suggests primitive literal templates outside JSON strings', () => {
    const entityPrefix = '[{"uid":{"type":"App::User","id":"u"},"attrs":{';
    const tagPrefix = '[{"uid":{"type":"App::User","id":"u"},"attrs":{},"tags":{"t":{';
    const prim = (textWithCursor: string) =>
      completions(entityMode, textWithCursor, primitiveModel);
    const ctx = (textWithCursor: string) =>
      completions(contextMode, textWithCursor, primitiveModel);

    expect(labels(prim(`${entityPrefix}"department":‸`))).toEqual(['""']);
    const stringItem = itemForLabel(prim(`${entityPrefix}"department":‸`), '""');
    expect(stringItem.insertText).toBe('""');
    expect(stringItem.filterText).toBe('""');
    expect(stringItem.detail).toBe('string literal');

    expect(labels(prim(`${entityPrefix}"age":‸`))).toEqual(['0']);
    const longItem = itemForLabel(prim(`${entityPrefix}"age":‸`), '0');
    expect(longItem.insertText).toBe('0');
    expect(longItem.filterText).toBe('0');
    expect(longItem.detail).toBe('long literal');

    for (const attribute of ['active', 'verified', 'aliasedBool']) {
      const items = prim(`${entityPrefix}"${attribute}":‸`);
      expect(labels(items), attribute).toEqual(['true', 'false']);
      expect(
        items.every((item) => item.detail === 'boolean'),
        attribute,
      ).toBe(true);
      expect(
        items.map((item) => item.insertText),
        attribute,
      ).toEqual(['true', 'false']);
    }
    expect(labels(prim(`${entityPrefix}"aliased":‸`))).toEqual(['""']);
    expect(labels(prim(`${entityPrefix}"qualified":‸`))).toEqual(['""']);

    // Nested records, Set<primitive> elements, and tag values resolve primitives.
    expect(labels(prim(`${entityPrefix}"meta":{"flag":‸`))).toEqual(['true', 'false']);
    expect(labels(prim(`${entityPrefix}"meta":{"note":‸`))).toEqual(['""']);
    expect(labels(prim(`${entityPrefix}"names":[‸`))).toEqual(['""']);
    expect(labels(prim(`${entityPrefix}"counts":[‸`))).toEqual(['0']);
    expect(labels(prim(`${entityPrefix}"flags":[‸`))).toEqual(['true', 'false']);
    expect(labels(prim(`${tagPrefix}"env":‸`))).toEqual(['""']);
    expect(labels(prim(`${tagPrefix}"count":‸`))).toEqual(['0']);

    // A primitive tag type suggests its literal at the tag value slot.
    expect(
      labels(prim('[{"uid":{"type":"App::PrimitiveTagged","id":"t"},"attrs":{},"tags":{"t":‸')),
    ).toEqual(['""']);

    // Context attributes and Set elements use the same primitive rules.
    expect(labels(ctx('{"department":‸'))).toEqual(['""']);
    expect(labels(ctx('{"age":‸'))).toEqual(['0']);
    expect(labels(ctx('{"active":‸'))).toEqual(['true', 'false']);
    expect(labels(ctx('{"aliased":‸'))).toEqual(['""']);
    expect(labels(ctx('{"names":[‸'))).toEqual(['""']);

    // Entity/extension wrappers keep their existing behavior, and record, set,
    // and unknown values still offer no literal template.
    expect(labels(prim(`${entityPrefix}"owner":‸`))).toEqual(['__entity']);
    expect(labels(prim(`${entityPrefix}"ip":‸`))).toEqual(['__extn']);
    expect(labels(ctx('{"owner":‸'))).toEqual(['__entity']);
    expect(labels(ctx('{"ip":‸'))).toEqual(['__extn']);
    for (const attribute of ['meta', 'names', 'mystery']) {
      expect(labels(prim(`${entityPrefix}"${attribute}":‸`)), attribute).toEqual([]);
    }

    // In-string primitive values offer no suggestions (extension argument
    // examples are the only in-string value suggestions).
    expect(labels(prim(`${entityPrefix}"department":"‸`))).toEqual([]);
    expect(labels(prim(`${entityPrefix}"age":"‸`))).toEqual([]);
    expect(labels(prim(`${entityPrefix}"active":"‸`))).toEqual([]);
    expect(labels(prim(`${tagPrefix}"env":"‸`))).toEqual([]);
    expect(labels(ctx('{"department":"‸'))).toEqual([]);

    // Top-level UID type/id behavior is untouched by primitive literals.
    const uidType = labels(prim('[{"uid":{"type":‸'));
    expect(uidType).toEqual(expect.arrayContaining(['App::User']));
    expect(uidType).not.toContain('""');
    expect(labels(prim('[{"uid":{"id":‸'))).toEqual([]);
    expect(labels(prim('[{"uid":{"type":"App::User","id":‸'))).toEqual([]);

    // Inserted literals are valid Cedar entity JSON for their declared types.
    for (const [attribute, label] of [
      ['department', '""'],
      ['age', '0'],
      ['active', 'true'],
      ['verified', 'false'],
      ['aliased', '""'],
    ] as const) {
      const item = itemForLabel(prim(`${entityPrefix}"${attribute}":‸`), label);
      const json = `[{"uid":{"type":"App::User","id":"u"},"attrs":{"${attribute}":${String(item.insertText)}},"parents":[]}]`;
      expect(isValidEntities(JSON.parse(json)), attribute).toBe(true);
    }
  });

  it('suggests extension argument examples from fn and declared type', () => {
    const entityPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{';
    const tagPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"t":{';
    const ipTagPrefix = '[{"uid":{"type":"App::IpTagged","id":"t"},"attrs":{},"tags":{"t":';
    const ext = (textWithCursor: string) =>
      completions(entityMode, textWithCursor, extensionArgModel);
    const ctx = (textWithCursor: string) =>
      completions(contextMode, textWithCursor, extensionArgModel);
    const expectExample = (items: ReturnType<typeof completions>, example: string) => {
      expect(labels(items)).toEqual([example]);
      const item = itemForLabel(items, example);
      expect(item.detail).toBe('extension argument example');
      expect(item.insertText).toBe(JSON.stringify(example));
      return item;
    };

    // Wrapper and direct extension objects, with sibling fn and declared fallback.
    expectExample(ext(`${entityPrefix}"ip":{"__extn":{"fn":"ip","arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"ip":{"fn":"ip","arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"decimal":{"__extn":{"fn":"decimal","arg":‸`), '1.5');
    expectExample(ext(`${entityPrefix}"decimal":{"fn":"decimal","arg":‸`), '1.5');
    expectExample(ext(`${entityPrefix}"date":{"__extn":{"fn":"datetime","arg":‸`), '2024-01-01');
    expectExample(ext(`${entityPrefix}"span":{"__extn":{"fn":"duration","arg":‸`), '1h');

    // Missing or unknown sibling fn falls back to the declared extension type.
    expectExample(ext(`${entityPrefix}"ip":{"__extn":{"arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"ip":{"arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"decimal":{"__extn":{"fn":"bogus","arg":‸`), '1.5');
    expectExample(ext(`${entityPrefix}"date":{"fn":"bogus","arg":‸`), '2024-01-01');

    // __cedar::-qualified and common-aliased extension types normalize.
    expectExample(ext(`${entityPrefix}"qualifiedIp":{"__extn":{"arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"qualifiedIp":{"__extn":{"fn":"bogus","arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"qualifiedIp":{"fn":"ip","arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"aliasedIp":{"arg":‸`), '127.0.0.1');
    expectExample(ext(`${entityPrefix}"aliasedDecimal":{"__extn":{"fn":"bogus","arg":‸`), '1.5');

    // Unknown fn with an unknown declared type has no example; a recognized
    // sibling fn still resolves when the declared type is unknown.
    expect(labels(ext(`${entityPrefix}"mystery":{"__extn":{"fn":"bogus","arg":‸`))).toEqual([]);
    expect(labels(ext(`${entityPrefix}"mystery":{"fn":"bogus","arg":‸`))).toEqual([]);
    expectExample(ext(`${entityPrefix}"mystery":{"__extn":{"fn":"ip","arg":‸`), '127.0.0.1');

    // Context, record-tag, and tag-type paths share the same argument rules.
    expectExample(ctx('{"ip":{"__extn":{"fn":"ip","arg":‸'), '127.0.0.1');
    expectExample(ctx('{"ip":{"__extn":{"arg":‸'), '127.0.0.1');
    expectExample(ctx('{"ip":{"fn":"ip","arg":‸'), '127.0.0.1');
    expectExample(ctx('{"decimal":{"fn":"decimal","arg":‸'), '1.5');
    expectExample(ctx('{"qualifiedIp":{"__extn":{"fn":"bogus","arg":‸'), '127.0.0.1');
    expect(labels(ctx('{"mystery":{"__extn":{"fn":"bogus","arg":‸'))).toEqual([]);
    expectExample(ext(`${tagPrefix}"ip":{"__extn":{"fn":"ip","arg":‸`), '127.0.0.1');
    expectExample(ext(`${tagPrefix}"ip":{"arg":‸`), '127.0.0.1');
    expectExample(ext(`${tagPrefix}"qualifiedIp":{"__extn":{"fn":"bogus","arg":‸`), '127.0.0.1');
    expect(labels(ext(`${tagPrefix}"mystery":{"__extn":{"fn":"bogus","arg":‸`))).toEqual([]);
    expectExample(ext(`${ipTagPrefix}{"__extn":{"fn":"ip","arg":‸`), '127.0.0.1');
    expectExample(ext(`${ipTagPrefix}{"arg":‸`), '127.0.0.1');

    // Arguments are JSON string values: content-only inside a terminated
    // string and a closed literal when the string is unterminated.
    const terminatedSource =
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"ip","arg":"‸"}}}}]';
    const terminated = ext(terminatedSource);
    expect(labels(terminated)).toEqual(['127.0.0.1']);
    expect(itemForLabel(terminated, '127.0.0.1').insertText).toBe('127.0.0.1');
    expect(itemForLabel(terminated, '127.0.0.1').filterText).toBe('127.0.0.1');

    const unterminatedSource =
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"ip","arg":"12‸';
    const unterminated = ext(unterminatedSource);
    expect(labels(unterminated)).toEqual(['127.0.0.1']);
    expect(itemForLabel(unterminated, '127.0.0.1').insertText).toBe('"127.0.0.1"');
    expect(itemForLabel(unterminated, '127.0.0.1').filterText).toBe('"127.0.0.1');
    expect(acceptCompletion(entityMode, unterminatedSource, '127.0.0.1', extensionArgModel)).toBe(
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{"ip":{"__extn":{"fn":"ip","arg":"127.0.0.1"',
    );

    // Examples are derived from the shared policy extension signatures.
    expect(POLICY_EXTENSION_FUNCTIONS.map((info) => extensionArgumentExample(info.name))).toEqual([
      '127.0.0.1',
      '1.5',
      '2024-01-01',
      '1h',
    ]);
    for (const info of POLICY_EXTENSION_FUNCTIONS) {
      expect(extensionArgumentExample(info.name), info.name).toBe(
        info.signature.slice(info.name.length + 2, -2),
      );
    }
    expect(extensionArgumentExample('bogus')).toBeUndefined();
  });

  it('documents wrapper and direct value keys without overriding attributes', () => {
    const docPrefix = '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{';
    const entityHover = (textWithCursor: string) =>
      hoverAtCursor(entityMode, textWithCursor, valueModel);
    const contextHover = (textWithCursor: string) =>
      hoverAtCursor(contextMode, textWithCursor, valueModel);

    const entityWrapperKey = entityHover(
      `${docPrefix}"owner":{"‸__entity":{"type":"App::User","id":"u"`,
    );
    expect(markdown(entityWrapperKey)).toContain('**Cedar JSON value key** `__entity`');
    expect(markdown(entityWrapperKey)).toContain('Entity value wrapper');
    expect(markdown(entityWrapperKey)).toContain('App::User');

    const entityTypeKey = entityHover(
      `${docPrefix}"owner":{"__entity":{"‸type":"App::User","id":"u"`,
    );
    expect(markdown(entityTypeKey)).toContain('**Cedar JSON value key** `type`');
    expect(markdown(entityTypeKey)).toContain('Declared entity type: `App::User`');

    const entityIdKey = entityHover(
      `${docPrefix}"group":{"__entity":{"type":"App::Group","‸id":"g1"`,
    );
    expect(markdown(entityIdKey)).toContain('**Cedar JSON value key** `id`');
    expect(markdown(entityIdKey)).toContain('Allowed ids: `g1`, `g2`');

    const directTypeKey = entityHover(`${docPrefix}"owner":{"‸type":"App::User","id":"u"`);
    expect(markdown(directTypeKey)).toContain('**Cedar JSON value key** `type`');
    const directIdKey = entityHover(`${docPrefix}"group":{"type":"App::Group","‸id":"g1"`);
    expect(markdown(directIdKey)).toContain('**Cedar JSON value key** `id`');

    const extensionWrapperKey = entityHover(`${docPrefix}"ip":{"‸__extn":{"fn":"ip","arg":""`);
    expect(markdown(extensionWrapperKey)).toContain('**Cedar JSON value key** `__extn`');
    expect(markdown(extensionWrapperKey)).toContain('Expected extension type: `ipaddr`');

    const wrapperFnKey = entityHover(`${docPrefix}"ip":{"__extn":{"‸fn":"ip","arg":"1.1.1.1"`);
    expect(markdown(wrapperFnKey)).toContain('**Cedar JSON value key** `fn`');
    expect(markdown(wrapperFnKey)).toContain('Declared extension type: `ipaddr` (function `ip`)');
    const wrapperArgKey = entityHover(`${docPrefix}"ip":{"__extn":{"fn":"ip","‸arg":"1.1.1.1"`);
    expect(markdown(wrapperArgKey)).toContain('**Cedar JSON value key** `arg`');

    const directFnKey = entityHover(`${docPrefix}"ip":{"‸fn":"ip","arg":"1.1.1.1"`);
    expect(markdown(directFnKey)).toContain('**Cedar JSON value key** `fn`');
    const directArgKey = entityHover(`${docPrefix}"ip":{"fn":"ip","‸arg":"1.1.1.1"`);
    expect(markdown(directArgKey)).toContain('**Cedar JSON value key** `arg`');

    // Context mode shares the same wrapper/direct classification.
    expect(markdown(contextHover('{"owner":{"‸__entity":{"type":"App::User","id":"u"'))).toContain(
      '**Cedar JSON value key** `__entity`',
    );
    expect(markdown(contextHover('{"owner":{"__entity":{"‸type":"App::User","id":"u"'))).toContain(
      '**Cedar JSON value key** `type`',
    );
    expect(
      markdown(contextHover('{"group":{"__entity":{"type":"App::Group","‸id":"g1"')),
    ).toContain('Allowed ids: `g1`, `g2`');
    expect(markdown(contextHover('{"ip":{"‸__extn":{"fn":"ip","arg":""'))).toContain(
      '**Cedar JSON value key** `__extn`',
    );
    expect(markdown(contextHover('{"ip":{"__extn":{"‸fn":"ip","arg":"1.1.1.1"'))).toContain(
      '**Cedar JSON value key** `fn`',
    );
    expect(markdown(contextHover('{"ip":{"‸fn":"ip","arg":"1.1.1.1"'))).toContain(
      '**Cedar JSON value key** `fn`',
    );

    // Entity-typed tag values and wrappers use the same value-key docs.
    const tagWrapperKey = entityHover(
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":{"‸__entity":{"type":"App::Group","id":"g1"',
    );
    expect(markdown(tagWrapperKey)).toContain('**Cedar JSON value key** `__entity`');
    expect(markdown(tagWrapperKey)).toContain('App::Group');
    const tagTypeKey = entityHover(
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":{"__entity":{"‸type":"App::Group","id":"g1"',
    );
    expect(markdown(tagTypeKey)).toContain('**Cedar JSON value key** `type`');
    const tagDirectTypeKey = entityHover(
      '[{"uid":{"type":"App::Tagged","id":"t"},"attrs":{},"tags":{"t":{"‸type":"App::Group","id":"g1"',
    );
    expect(markdown(tagDirectTypeKey)).toContain('**Cedar JSON value key** `type`');
    const tagFnKey = entityHover(
      '[{"uid":{"type":"App::Doc","id":"d"},"attrs":{},"tags":{"t":{"ip":{"__extn":{"‸fn":"ip","arg":"1.1.1.1"',
    );
    expect(markdown(tagFnKey)).toContain('**Cedar JSON value key** `fn`');

    // Attributes named type/id still win over wrapper-key docs.
    const namedAttributeModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                type: { type: 'String' },
                id: { type: 'Long' },
              },
            },
          },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: [],
              context: {
                type: 'Record',
                attributes: {
                  type: { type: 'String' },
                  id: { type: 'Long' },
                },
              },
            },
          },
        },
      },
    });
    const resolveModeSpy = vi.mocked(resolveJsonModeValueContext);
    resolveModeSpy.mockClear();
    const entityTypeAttribute = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"‸type":"x","id":1}}]',
      namedAttributeModel,
    );
    expect(markdown(entityTypeAttribute)).toContain('**Attribute** `type`');
    expect(markdown(entityTypeAttribute)).not.toContain('Cedar JSON value key');
    const entityIdAttribute = hoverAtCursor(
      entityMode,
      '[{"uid":{"type":"App::User","id":"u"},"attrs":{"type":"x","‸id":1}}]',
      namedAttributeModel,
    );
    expect(markdown(entityIdAttribute)).toContain('**Attribute** `id`');
    const contextTypeAttribute = hoverAtCursor(
      contextMode,
      '{"‸type":"x","id":1}',
      namedAttributeModel,
    );
    expect(markdown(contextTypeAttribute)).toContain('**Attribute** `type`');
    expect(markdown(contextTypeAttribute)).not.toContain('Cedar JSON value key');
    const contextIdAttribute = hoverAtCursor(
      contextMode,
      '{"type":"x","‸id":1}',
      namedAttributeModel,
    );
    expect(markdown(contextIdAttribute)).toContain('**Attribute** `id`');
    // Attribute key hovers answer before any value-context resolution.
    expect(resolveModeSpy).not.toHaveBeenCalled();
  });

  it('documents record-tag attribute keys and primitive values', () => {
    const tagObjectPrefix = '[{"uid":{"type":"App::User","id":"u"},"attrs":{},"tags":{"t":{';
    const recordTagHover = (textWithCursor: string) =>
      hoverAtCursor(entityMode, textWithCursor, recordTagModel);

    const envKey = recordTagHover(`${tagObjectPrefix}"‸env":"prod"`);
    expect(markdown(envKey)).toContain('**Attribute** `env`');
    expect(markdown(envKey)).toContain('String');
    expect(markdown(envKey)).not.toContain('**Entity tags**');

    const nestedFlagKey = recordTagHover(`${tagObjectPrefix}"nested":{"‸flag":true`);
    expect(markdown(nestedFlagKey)).toContain('**Attribute** `flag`');
    expect(markdown(nestedFlagKey)).toContain('Boolean');

    // Set<Record> tag elements resolve through string array-index segments.
    const setElementKey = recordTagHover(`${tagObjectPrefix}"labels":[{"‸name":"x"`);
    expect(markdown(setElementKey)).toContain('**Attribute** `name`');
    const setElementTypeKey = recordTagHover(`${tagObjectPrefix}"labels":[{"‸type":"x"`);
    expect(markdown(setElementTypeKey)).toContain('**Attribute** `type`');
    expect(markdown(setElementTypeKey)).not.toContain('Cedar JSON value key');

    // A Set<Record> tag value type uses the same index-aware attribute lookup.
    const setTagPrefix = '[{"uid":{"type":"App::SetUser","id":"u"},"attrs":{},"tags":{"t":[';
    expect(markdown(recordTagHover(`${setTagPrefix}{"‸label":"x"`))).toContain(
      '**Attribute** `label`',
    );
    expect(markdown(recordTagHover(`${setTagPrefix}{"‸type":"x"`))).toContain(
      '**Attribute** `type`',
    );
    expect(markdown(recordTagHover(`${setTagPrefix}{"label":"‸x"`))).toContain(
      '**Attribute** `label`',
    );

    // Common-type aliases for both the tag type and nested record attributes.
    expect(
      markdown(
        hoverAtCursor(
          entityMode,
          '[{"uid":{"type":"App::AliasUser","id":"u"},"attrs":{},"tags":{"t":{"‸env":"prod"',
          recordTagModel,
        ),
      ),
    ).toContain('**Attribute** `env`');
    expect(
      markdown(
        hoverAtCursor(
          entityMode,
          '[{"uid":{"type":"App::NestedUser","id":"u"},"attrs":{},"tags":{"t":{"nested":{"‸note":"x"',
          recordTagModel,
        ),
      ),
    ).toContain('**Attribute** `note`');

    // Direct primitive attribute values show attribute docs, including booleans.
    const envValue = recordTagHover(`${tagObjectPrefix}"env":"pro‸d"`);
    expect(markdown(envValue)).toContain('**Attribute** `env`');
    const flagValue = recordTagHover(`${tagObjectPrefix}"nested":{"flag":‸true`);
    expect(markdown(flagValue)).toContain('**Attribute** `flag`');

    // Tag attributes named type/id still win over wrapper-key and tag docs.
    const typeAttribute = recordTagHover(`${tagObjectPrefix}"‸type":"x"`);
    expect(markdown(typeAttribute)).toContain('**Attribute** `type`');
    expect(markdown(typeAttribute)).not.toContain('Cedar JSON value key');
    const nestedIdAttribute = recordTagHover(`${tagObjectPrefix}"nested":{"‸id":1`);
    expect(markdown(nestedIdAttribute)).toContain('**Attribute** `id`');

    // Top-level tag names and primitive/entity/extension tag values keep the
    // generic entity-tags docs.
    expect(
      markdown(recordTagHover('[{"uid":{"type":"App::User","id":"u"},"attrs":{},"tags":{"‸t":{')),
    ).toContain('**Entity tags** `App::User`');
    for (const entityType of ['App::PrimitiveTag', 'App::EntityTag', 'App::ExtensionTag']) {
      const tagValueHover = recordTagHover(
        `[{"uid":{"type":"${entityType}","id":"t"},"attrs":{},"tags":{"t":‸`,
      );
      expect(markdown(tagValueHover), entityType).toContain(`**Entity tags** \`${entityType}\``);
    }
    expect(
      markdown(
        recordTagHover(
          '[{"uid":{"type":"App::PrimitiveTag","id":"t"},"attrs":{},"tags":{"t":"‸x"}}]',
        ),
      ),
    ).toContain('**Entity tags** `App::PrimitiveTag`');

    // Wrapper value/key docs win inside entity-typed record tag attributes.
    const wrapperValue = recordTagHover(
      `${tagObjectPrefix}"kind":{"__entity":{"type":"‸App::Group","id":"g1"`,
    );
    expect(markdown(wrapperValue)).toContain('**Entity type** `App::Group`');
    const wrapperTypeKey = recordTagHover(
      `${tagObjectPrefix}"kind":{"__entity":{"‸type":"App::Group","id":"g1"`,
    );
    expect(markdown(wrapperTypeKey)).toContain('**Cedar JSON value key** `type`');
    expect(markdown(wrapperTypeKey)).not.toContain('**Entity tags**');

    // Record-tag attribute lookup does not call the value-context resolvers.
    const resolveEntitiesSpy = vi.mocked(resolveJsonModeValueContext);
    const resolveValueSpy = vi.mocked(resolveSchemaJsonValueContext);
    resolveEntitiesSpy.mockClear();
    resolveValueSpy.mockClear();
    expect(markdown(recordTagHover(`${tagObjectPrefix}"‸env":"prod"`))).toContain(
      '**Attribute** `env`',
    );
    expect(resolveEntitiesSpy).not.toHaveBeenCalled();
    expect(resolveValueSpy).not.toHaveBeenCalled();
  });
});

describe('scoped schema model declaration lookup', () => {
  it('resolves unqualified names in the current namespace before the root', () => {
    const root = { name: 'R', namespace: '' };
    const scoped = { name: 'App::R', namespace: 'App' };
    const items = [root, scoped];

    expect(findScopedModelDeclaration(items, 'App', 'R')).toBe(scoped);
    expect(findScopedModelDeclaration(items, 'App', 'App::R')).toBe(scoped);
    expect(findScopedModelDeclaration(items, 'Other', 'R')).toBe(root);
    expect(findScopedModelDeclaration(items, '', 'R')).toBe(root);
    expect(findScopedModelDeclaration(items, null, 'R')).toBe(root);
    expect(findScopedModelDeclaration(items, 'App', 'Missing')).toBeUndefined();
  });
});
