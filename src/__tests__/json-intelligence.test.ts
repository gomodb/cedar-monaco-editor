import { describe, expect, it } from 'vitest';

import { buildJsonHover } from '../languages/json-hover.js';
import { buildJsonCompletions } from '../languages/json-intelligence.js';
import { type CedarSchemaModel, normalizeCedarSchema } from '../languages/schema-model.js';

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
    expect(completions(mode, '{ "‸')[0].insertText).toBe('attrLong');
    expect(completions(mode, '{"attrLong": 55‸')).toEqual([]);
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
    expect(completions(mode, '[{"uid":{"type":"‸')[0].insertText).toBe('App::Photo');
    expect(completions(mode, '[{"uid":{"type":‸')[0].insertText).toBe('"App::Photo"');
  });

  it('falls back to all entity attributes when the entity type is not known', () => {
    const items = completions({ type: 'entities' }, '[{"attrs":{"‸');
    expect(labels(items)).toEqual(expect.arrayContaining(['age', 'caption', 'department']));
  });

  it('suggests Cedar JSON schema keys and type values', () => {
    const mode = { type: 'schema' as const };
    expect(labels(completions(mode, '{"App":{‸'))).toEqual([
      'entityTypes',
      'actions',
      'commonTypes',
      'annotations',
    ]);
    expect(labels(completions(mode, '{"App":{"entityTypes":{"User":{"‸'))).toEqual([
      'shape',
      'enum',
      'memberOfTypes',
      'tags',
      'annotations',
      'external',
    ]);
    expect(labels(completions(mode, '{"App":{"actions":{"read":{"‸'))).toEqual([
      'appliesTo',
      'memberOf',
      'annotations',
      'external',
    ]);
    const appliesToItems = labels(completions(mode, '{"App":{"actions":{"read":{"appliesTo":{"‸'));
    expect(appliesToItems).toEqual(['principalTypes', 'resourceTypes', 'context']);
    expect(labels(completions(mode, '{"App":{"entityTypes":{"User":{"shape":{"‸'))).toEqual([
      'type',
      'attributes',
      'additionalAttributes',
    ]);
    expect(
      labels(
        completions(mode, '{"App":{"entityTypes":{"User":{"shape":{"attributes":{"department":{‸'),
      ),
    ).toEqual(expect.arrayContaining(['type', 'required', 'annotations']));
    const typeValues = labels(completions(mode, '{"App":{"commonTypes":{"Dept":{"type":"‸'));
    expect(typeValues).toEqual(
      expect.arrayContaining(['String', 'Long', 'Boolean', 'Record', 'Entity']),
    );
  });

  it('completes root-schema structural keys and external flags', () => {
    const mode = { type: 'schema' as const };
    expect(labels(completions(mode, '{"actions":{},"‸', null))).toEqual([
      'entityTypes',
      'commonTypes',
      'annotations',
    ]);
    expect(labels(completions(mode, '{"entityTypes":{"User":{"‸', null))).toEqual([
      'shape',
      'enum',
      'memberOfTypes',
      'tags',
      'annotations',
      'external',
    ]);
    expect(labels(completions(mode, '{"actions":{"admin":{"‸', null))).toEqual([
      'appliesTo',
      'memberOf',
      'annotations',
      'external',
    ]);
    expect(labels(completions(mode, '{"actions":{"admin":{"memberOf":[{"‸', null))).toEqual([
      'type',
      'id',
    ]);
    expect(labels(completions(mode, '{"entityTypes":{"User":{"shape":{"‸', null))).toEqual([
      'type',
      'attributes',
      'additionalAttributes',
    ]);
  });

  it('infers schema entity/action names for schema-mode value completion', () => {
    const mode = { type: 'schema' as const };
    const namespacePrefix =
      '{"Other":{"entityTypes":{"Admin":{}},"actions":{"manage":{}}},' +
      '"App":{"entityTypes":{"User":{},"Photo":{}},"actions":{"read":{},"write":{},"admin":{"memberOf":[{"type":"';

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

    expect(labels(completions(mode, `${namespacePrefix}‸`, null))).toEqual([
      'App::Action',
      'Other::Action',
    ]);

    expect(labels(completions(mode, `${namespacePrefix}App::Action","id":"‸`, null))).toEqual([
      'read',
      'write',
      'admin',
    ]);

    expect(
      labels(
        completions(
          mode,
          '{"entityTypes":{"User":{}},"actions":{"read":{},"admin":{"memberOf":[{"type":"Action","id":"‸',
          null,
        ),
      ),
    ).toEqual(['read', 'admin']);

    expect(
      labels(
        completions(
          mode,
          '{"entityTypes":{"User":{}},"actions":{"read":{"appliesTo":{"principalTypes":["‸',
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

    expect(
      labels(
        completions(
          mode,
          '{"actions":{"actions":{},"read":{},"admin":{"memberOf":[{"type":"Action","id":"‸',
          null,
        ),
      ),
    ).toEqual(['actions', 'read', 'admin']);

    expect(labels(completions(mode, `${namespacePrefix}Action","id":"‸`, null))).toEqual([]);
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

  it('documents entity, context, and enum values through JSON hover', () => {
    const entitiesMode = { type: 'entities' as const };
    const entityText =
      '[{"uid":{"type":"App::User","id":"alice"},"attrs":{"department":"Engineering"}}]';
    const hoverAt = (
      mode:
        | { type: 'schema' }
        | { type: 'entities' }
        | { type: 'context'; action: { actionType: string; id: string } },
      text: string,
      needle: string,
      model = schemaModel,
    ) => {
      const offset = text.indexOf(needle) + Math.floor(needle.length / 2);
      return buildJsonHover({ mode, schemaModel: model, text, offset, range });
    };

    const keyHover = hoverAt(entitiesMode, entityText, 'department');
    expect(String(keyHover?.contents[0]?.value)).toContain('**Attribute** `department`');
    expect(String(keyHover?.contents[0]?.value)).toContain('String');

    const valueHover = hoverAt(entitiesMode, entityText, 'Engineering');
    expect(String(valueHover?.contents[0]?.value)).toContain('**Attribute** `department`');

    const typeHover = hoverAt(entitiesMode, entityText, 'App::User');
    expect(String(typeHover?.contents[0]?.value)).toContain('**Entity type** `App::User`');

    const enumModel = normalizeCedarSchema({
      App: {
        entityTypes: { Group: { enum: ['G1', 'G2'] } },
        actions: {},
      },
    });
    const enumText = '[{"uid":{"type":"App::Group","id":"G1"},"parents":[]}]';
    const enumHover = hoverAt(entitiesMode, enumText, 'G1', enumModel);
    expect(String(enumHover?.contents[0]?.value)).toContain('**Enum value** `G1`');
    expect(String(enumHover?.contents[0]?.value)).toContain('App::Group');

    const wrongTypeText = '[{"uid":{"type":"Group","id":"G1"},"parents":[]}]';
    expect(hoverAt(entitiesMode, wrongTypeText, 'Group', enumModel)).toBeNull();
    expect(hoverAt(entitiesMode, wrongTypeText, 'G1', enumModel)).toBeNull();

    const contextMode = {
      type: 'context' as const,
      action: { actionType: 'App::Action', id: 'read' },
    };
    const contextText = '{"attrLong": 55}';
    const contextHover = hoverAt(contextMode, contextText, 'attrLong');
    expect(String(contextHover?.contents[0]?.value)).toContain('**Attribute** `attrLong`');
    expect(String(contextHover?.contents[0]?.value)).toContain('Long');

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
    expect(String(tagKeyHover?.contents[0]?.value)).toContain('**Entity tags** `App::User`');
    expect(String(tagKeyHover?.contents[0]?.value)).toContain('String');
    const tagValueHover = hoverAt(entitiesMode, tagText, 'prod', tagModel);
    expect(String(tagValueHover?.contents[0]?.value)).toContain('**Entity tags** `App::User`');

    expect(hoverAt({ type: 'schema' }, entityText, 'department')).toBeNull();

    const schemaText =
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{}}}}}}';
    const schemaKeyHover = buildJsonHover({
      mode: { type: 'schema' },
      schemaModel: null,
      text: schemaText,
      offset: schemaText.indexOf('entityTypes') + 2,
      range,
    });
    expect(String(schemaKeyHover?.contents[0]?.value)).toContain('Cedar JSON schema key');
    expect(String(schemaKeyHover?.contents[0]?.value)).toContain('Entity type definitions');
    const schemaTypeHover = buildJsonHover({
      mode: { type: 'schema' },
      schemaModel: null,
      text: schemaText,
      offset: schemaText.indexOf('Record') + 2,
      range,
    });
    expect(String(schemaTypeHover?.contents[0]?.value)).toContain('Cedar JSON schema type');
    expect(String(schemaTypeHover?.contents[0]?.value)).toContain('Record');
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
});
