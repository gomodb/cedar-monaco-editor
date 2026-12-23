import { describe, expect, it } from 'vitest';

import {
  findAction,
  findEntityType,
  getContextAttributes,
  getEntityAttributes,
  normalizeCedarSchema,
  parseJsonSchemaInput,
  resolveActionScope,
  schemaInputKey,
} from '../languages/schema-model.js';

const rawSchema = {
  App: {
    commonTypes: {
      Department: { type: 'String' },
    },
    entityTypes: {
      User: {
        shape: {
          type: 'Record',
          attributes: {
            age: { type: 'Long' },
            department: { type: 'EntityOrCommon', name: 'Department', required: false },
          },
        },
        memberOfTypes: ['Group'],
        tags: { type: 'String' },
        annotations: { note: 'A user' },
      },
      Group: {
        shape: { type: 'Record', attributes: {} },
      },
      Photo: {
        shape: { type: 'Record', attributes: { caption: { type: 'String' } } },
      },
      Color: { enum: ['red', 'blue'] },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['Photo'],
          context: {
            type: 'Record',
            attributes: { attrLong: { type: 'Long' } },
          },
        },
        memberOf: [],
        annotations: { doc: 'Read photos' },
      },
      write: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['Photo'],
        },
        memberOf: [{ type: 'Action', id: 'read' }],
      },
      admin: {
        appliesTo: {
          principalTypes: [],
          resourceTypes: [],
        },
        memberOf: [{ type: 'Action', id: 'write' }],
      },
    },
  },
};

const model = normalizeCedarSchema(rawSchema);

describe('Cedar schema model', () => {
  it('flattens namespaces, common types, enums, tags, and actions', () => {
    expect(model.namespaces).toEqual(['App']);
    expect(model.entityTypes.map((entity) => entity.name)).toEqual([
      'App::Color',
      'App::Group',
      'App::Photo',
      'App::User',
    ]);

    const user = findEntityType(model, 'App::User');
    expect(user).toMatchObject({
      name: 'App::User',
      memberOfTypes: ['App::Group'],
      tags: 'String',
      annotations: { note: 'A user' },
    });
    expect(user?.attributes).toEqual([
      { name: 'age', type: 'Long', required: true, annotations: undefined },
      {
        name: 'department',
        type: 'Department (String)',
        required: false,
        annotations: undefined,
      },
    ]);

    const color = findEntityType(model, 'App::Color');
    expect(color?.enumValues).toEqual(['red', 'blue']);
    expect(color?.attributes).toEqual([]);

    const read = findAction(model, 'App::Action', 'read');
    expect(read).toMatchObject({
      id: 'read',
      actionType: 'App::Action',
      fullName: 'App::Action::"read"',
      principalTypes: ['App::User'],
      resourceTypes: ['App::Photo'],
      annotations: { doc: 'Read photos' },
    });
    expect(read?.contextAttributes).toEqual([
      { name: 'attrLong', type: 'Long', required: true, annotations: undefined },
    ]);
    expect(findAction(model, 'Action', 'read')).toBe(read);
  });

  it('parses cedarJson locally and leaves Cedar text schemas for the worker', () => {
    expect(parseJsonSchemaInput('entity User;')).toBeNull();
    expect(parseJsonSchemaInput({ type: 'cedarFormat', value: 'entity User;' })).toBeNull();
    expect(schemaInputKey({ type: 'cedarFormat', value: 'entity User;' })).toBe(
      'cedarFormat:entity User;',
    );
    expect(
      parseJsonSchemaInput({ type: 'cedarJson', value: JSON.stringify(rawSchema) })?.actions,
    ).toHaveLength(3);
    expect(parseJsonSchemaInput(JSON.stringify(rawSchema))?.entityTypes).toHaveLength(4);
    expect(parseJsonSchemaInput('{not json')).toBeNull();
  });

  it('resolves action groups to descendant actions and scopes attributes', () => {
    const groupActions = resolveActionScope(model, [{ actionType: 'App::Action', id: 'read' }]);
    expect(groupActions.map((action) => action.id)).toEqual(['admin', 'read', 'write']);
    expect(
      resolveActionScope(model, [{ actionType: 'App::Action', id: 'admin' }]).map(
        (action) => action.id,
      ),
    ).toEqual(['admin']);

    const readActions = resolveActionScope(model, [{ actionType: 'App::Action', id: 'read' }]);
    expect(
      getEntityAttributes(model, readActions, 'principal').map((attribute) => attribute.name),
    ).toEqual(['age', 'department']);
    expect(
      getEntityAttributes(model, readActions, 'resource').map((attribute) => attribute.name),
    ).toEqual(['caption']);
    expect(getContextAttributes(model, readActions).map((attribute) => attribute.name)).toEqual([
      'attrLong',
    ]);

    // A known action with no appliesTo must not fall back to unrelated types.
    const adminActions = resolveActionScope(model, [{ actionType: 'App::Action', id: 'admin' }]);
    expect(getEntityAttributes(model, adminActions, 'principal')).toEqual([]);

    // With no action scope, entity attributes fall back to all entity types and
    // context attributes to all actions.
    expect(getEntityAttributes(model, [], 'resource').map((attribute) => attribute.name)).toEqual([
      'age',
      'caption',
      'department',
    ]);
    expect(getContextAttributes(model, []).map((attribute) => attribute.name)).toEqual([
      'attrLong',
    ]);
  });
});
