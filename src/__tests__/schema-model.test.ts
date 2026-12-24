import { describe, expect, it } from 'vitest';

import {
  findAction,
  findAttributeAtPath,
  findEntityType,
  findNestedAttributes,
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
        memberOf: [{ id: 'read' }],
      },
      admin: {
        appliesTo: {
          principalTypes: [],
          resourceTypes: [],
        },
        memberOf: [{ id: 'write' }],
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
    expect(user?.attributes).toMatchObject([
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
    expect(read?.contextAttributes).toMatchObject([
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

  it('resolves common types as entity shapes/context and exposes nested record attributes', () => {
    const nestedModel = normalizeCedarSchema({
      App: {
        commonTypes: {
          Person: {
            type: 'Record',
            attributes: {
              name: { type: 'String' },
              address: {
                type: 'Record',
                attributes: { city: { type: 'String' } },
              },
            },
          },
          ReusedContext: {
            type: 'Record',
            attributes: {
              auth: { type: 'Boolean' },
              meta: {
                type: 'Record',
                attributes: {
                  photo: {
                    type: 'Record',
                    attributes: { file_size: { type: 'Long' } },
                  },
                },
              },
            },
          },
        },
        entityTypes: {
          Employee: { shape: { type: 'Person' } },
          User: {
            shape: {
              type: 'Record',
              attributes: {
                profile: { type: 'Person' },
                extra: {
                  type: 'Record',
                  attributes: {
                    flags: {
                      type: 'Record',
                      attributes: { active: { type: 'Boolean' } },
                    },
                  },
                },
              },
            },
          },
        },
        actions: {
          view: {
            appliesTo: {
              principalTypes: ['Employee'],
              resourceTypes: ['User'],
              context: { type: 'ReusedContext' },
            },
          },
        },
      },
    });

    expect(nestedModel.commonTypes.map((commonType) => commonType.name)).toEqual([
      'App::Person',
      'App::ReusedContext',
    ]);
    expect(
      nestedModel.commonTypes.find((commonType) => commonType.name === 'App::Person')?.type,
    ).toContain('Record {');
    expect(
      nestedModel.commonTypes.find((commonType) => commonType.name === 'App::ReusedContext')?.type,
    ).toContain('Record {');

    const employee = findEntityType(nestedModel, 'App::Employee');
    expect(employee?.attributes.map((attribute) => attribute.name)).toEqual(['address', 'name']);
    expect(employee?.attributes[0].type).toContain('Record { city: String }');
    expect(
      findNestedAttributes(employee?.attributes ?? [], ['address'])?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['city']);
    expect(findAttributeAtPath(employee?.attributes ?? [], ['address', 'city'])?.type).toBe(
      'String',
    );

    const user = findEntityType(nestedModel, 'App::User');
    expect(
      findNestedAttributes(user?.attributes ?? [], ['profile'])?.map((attribute) => attribute.name),
    ).toEqual(['address', 'name']);
    expect(findAttributeAtPath(user?.attributes ?? [], ['extra', 'flags', 'active'])?.type).toBe(
      'Boolean',
    );
    expect(findNestedAttributes(user?.attributes ?? [], ['missing'])).toBeNull();

    const view = findAction(nestedModel, 'App::Action', 'view');
    expect(view?.contextAttributes.map((attribute) => attribute.name)).toEqual(['auth', 'meta']);
    expect(
      findNestedAttributes(view?.contextAttributes ?? [], ['meta', 'photo'])?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['file_size']);

    const entityOrCommon = normalizeCedarSchema({
      App: {
        commonTypes: {
          Person: { type: 'Record', attributes: { age: { type: 'Long' } } },
        },
        entityTypes: {
          Employee: { shape: { type: 'EntityOrCommon', name: 'Person' } },
          Unknown: { shape: { type: 'EntityOrCommon', name: 'Missing' } },
        },
        actions: {},
      },
    });
    expect(
      findEntityType(entityOrCommon, 'App::Employee')?.attributes.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['age']);
    expect(findEntityType(entityOrCommon, 'App::Unknown')?.attributes).toEqual([]);
  });

  it('resolves unqualified root entity types and action types from namespaces', () => {
    const model = normalizeCedarSchema({
      '': {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { department: { type: 'String' } },
            },
          },
          Group: { shape: { type: 'Record', attributes: {} } },
        },
        actions: {
          rootGroup: {
            appliesTo: { principalTypes: ['User'], resourceTypes: ['Group'] },
          },
        },
      },
      App: {
        entityTypes: {
          Photo: {
            memberOfTypes: ['Group'],
            shape: { type: 'Record', attributes: {} },
          },
          Profile: {
            shape: {
              type: 'Record',
              attributes: { owner: { type: 'Entity', name: 'User' } },
            },
          },
        },
        actions: {
          read: {
            memberOf: [{ type: 'Action', id: 'rootGroup' }],
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['Photo'],
            },
          },
          write: {
            memberOf: [{ id: 'read' }],
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['Photo'],
            },
          },
        },
      },
    });

    expect(findEntityType(model, 'App::Photo')?.memberOfTypes).toEqual(['Group']);
    expect(findEntityType(model, 'App::Profile')?.attributes[0].type).toBe('User');
    const read = findAction(model, 'App::Action', 'read');
    expect(read?.principalTypes).toEqual(['User']);
    expect(read?.resourceTypes).toEqual(['App::Photo']);
    expect(read?.memberOf).toEqual(['Action::"rootGroup"']);
    expect(findAction(model, 'App::Action', 'write')?.memberOf).toEqual(['App::Action::"read"']);
    expect(
      getEntityAttributes(model, read ? [read] : [], 'principal').map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['department']);
    const rootGroup = findAction(model, 'Action', 'rootGroup');
    expect(rootGroup?.principalTypes).toEqual(['User']);
    expect(rootGroup?.resourceTypes).toEqual(['Group']);
  });

  it('preserves external entity/action declarations', () => {
    const model = normalizeCedarSchema({
      App: {
        entityTypes: {
          Group: { external: true },
          Team: { external: true, memberOfTypes: ['Group'] },
        },
        actions: { Read: { external: true } },
      },
    });
    expect(findEntityType(model, 'App::Team')).toMatchObject({
      external: true,
      memberOfTypes: ['App::Group'],
    });
    expect(findEntityType(model, 'App::Group')?.external).toBe(true);
    expect(findAction(model, 'App::Action', 'Read')?.external).toBe(true);
  });
});
