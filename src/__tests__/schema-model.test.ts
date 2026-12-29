import { describe, expect, it } from 'vitest';

import {
  actionMarkdown,
  attributeMarkdown,
  commonTypeMarkdown,
  entityMarkdown,
} from '../languages/schema-markdown.js';
import {
  extensionTypeName,
  findAction,
  findAttributeAtPath,
  findEntityType,
  findEntityTypeExact,
  findNestedAttributes,
  getContextAttributes,
  getEntityAttributes,
  normalizeCedarSchema,
  parseJsonSchemaInput,
  recordAttributes,
  resolveActionScope,
  schemaInputKey,
} from '../languages/schema-model.js';
import { cloneSchemaJson } from '../languages/schema-types.js';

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
    // `findAction` matches the action type exactly; an App action is not a
    // root `Action`.
    expect(findAction(model, 'Action', 'read')).toBeUndefined();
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

  it('matches actions and entity types by exact name only', () => {
    expect(findAction(model, 'App::Action', 'read')?.id).toBe('read');
    expect(findAction(model, 'Action', 'read')).toBeUndefined();
    expect(findAction(model, '', 'read')).toBeUndefined();

    const mixedNamespaces = normalizeCedarSchema({
      '': {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: { group: { appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] } } },
      },
      App: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } }, Photo: {} },
        actions: { read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } } },
      },
    });
    expect(findAction(mixedNamespaces, 'Action', 'group')?.fullName).toBe('Action::"group"');
    expect(findAction(mixedNamespaces, '', 'group')?.fullName).toBe('Action::"group"');
    expect(findAction(mixedNamespaces, 'Action', 'read')).toBeUndefined();
    expect(findAction(mixedNamespaces, 'App::Action', 'group')).toBeUndefined();
    expect(findAction(mixedNamespaces, 'App::Action', 'read')?.fullName).toBe(
      'App::Action::"read"',
    );

    // `findEntityType` keeps its unique short-name fallback for schema symbol
    // hover; `findEntityTypeExact` is exact-match only for policy/JSON consumers.
    expect(findEntityType(model, 'User')?.name).toBe('App::User');
    expect(findEntityTypeExact(model, 'User')).toBeUndefined();
    expect(findEntityTypeExact(model, 'App::User')?.name).toBe('App::User');
    expect(findEntityTypeExact(mixedNamespaces, 'User')?.name).toBe('User');
    expect(findEntityTypeExact(mixedNamespaces, 'App::User')?.name).toBe('App::User');
    expect(findEntityTypeExact(mixedNamespaces, 'Other::User')).toBeUndefined();
  });

  it('resolves EntityOrCommon builtins/extensions with common > entity > builtin priority', () => {
    const eocModel = normalizeCedarSchema({
      App: {
        commonTypes: {
          Shared: { type: 'Record', attributes: { fromCommon: { type: 'Long' } } },
        },
        entityTypes: {
          Shared: { shape: { type: 'Record', attributes: { fromEntity: { type: 'String' } } } },
          SharedEntity: {},
          Widget: {
            shape: {
              type: 'Record',
              attributes: {
                bool: { type: 'EntityOrCommon', name: 'Bool' },
                long: { type: 'EntityOrCommon', name: 'Long' },
                string: { type: 'EntityOrCommon', name: 'String' },
                ipaddr: { type: 'EntityOrCommon', name: 'ipaddr' },
                datetime: { type: 'EntityOrCommon', name: 'datetime' },
                decimal: { type: 'EntityOrCommon', name: 'decimal' },
                duration: { type: 'EntityOrCommon', name: 'duration' },
                qualified: { type: 'EntityOrCommon', name: '__cedar::String' },
                qualifiedIp: { type: 'EntityOrCommon', name: '__cedar::ipaddr' },
                commonOrEntity: { type: 'EntityOrCommon', name: 'Shared' },
                entityRef: { type: 'EntityOrCommon', name: 'SharedEntity' },
                unknown: { type: 'EntityOrCommon', name: 'Missing' },
              },
            },
          },
        },
        actions: {},
      },
    });
    const attributes = findEntityType(eocModel, 'App::Widget')?.attributes ?? [];
    const typeInfo = (name: string) =>
      attributes.find((attribute) => attribute.name === name)?.typeInfo;
    expect(typeInfo('bool')).toMatchObject({ kind: 'primitive', name: 'Bool' });
    expect(typeInfo('long')).toMatchObject({ kind: 'primitive', name: 'Long' });
    expect(typeInfo('string')).toMatchObject({ kind: 'primitive', name: 'String' });
    expect(typeInfo('ipaddr')).toMatchObject({ kind: 'extension', name: 'ipaddr' });
    expect(typeInfo('datetime')).toMatchObject({ kind: 'extension', name: 'datetime' });
    expect(typeInfo('decimal')).toMatchObject({ kind: 'extension', name: 'decimal' });
    expect(typeInfo('duration')).toMatchObject({ kind: 'extension', name: 'duration' });
    expect(typeInfo('qualified')).toMatchObject({ kind: 'primitive', name: '__cedar::String' });
    expect(typeInfo('qualifiedIp')).toMatchObject({ kind: 'extension', name: '__cedar::ipaddr' });
    expect(extensionTypeName(typeInfo('ipaddr'))).toBe('ipaddr');
    expect(extensionTypeName(typeInfo('datetime'))).toBe('datetime');
    expect(extensionTypeName(typeInfo('qualifiedIp'))).toBe('ipaddr');
    // Common type wins over an entity type with the same name.
    expect(typeInfo('commonOrEntity')).toMatchObject({ kind: 'common', name: 'Shared' });
    expect(
      recordAttributes(typeInfo('commonOrEntity'))?.map((attribute) => attribute.name),
    ).toEqual(['fromCommon']);
    expect(typeInfo('entityRef')).toMatchObject({ kind: 'entity', name: 'App::SharedEntity' });
    expect(typeInfo('unknown')).toMatchObject({ kind: 'unknown', name: 'Missing' });

    // An entity type shadowing a builtin wins for EntityOrCommon, while
    // `__cedar::` and direct builtin type names stay builtin.
    const shadowed = normalizeCedarSchema({
      App: {
        entityTypes: {
          String: {},
          User: {
            shape: {
              type: 'Record',
              attributes: {
                entityString: { type: 'EntityOrCommon', name: 'String' },
                qualifiedString: { type: 'EntityOrCommon', name: '__cedar::String' },
                directString: { type: 'String' },
              },
            },
          },
        },
        actions: {},
      },
    });
    const shadowedAttributes = findEntityType(shadowed, 'App::User')?.attributes ?? [];
    const shadowedType = (name: string) =>
      shadowedAttributes.find((attribute) => attribute.name === name)?.typeInfo;
    expect(shadowedType('entityString')).toMatchObject({ kind: 'entity', name: 'App::String' });
    expect(shadowedType('qualifiedString')).toMatchObject({
      kind: 'primitive',
      name: '__cedar::String',
    });
    expect(shadowedType('directString')).toMatchObject({ kind: 'primitive', name: 'String' });

    // A declared common type with the same name has the highest priority
    // (common > entity > builtin); Cedar itself reserves these common names,
    // but the model follows Cedar's documented disambiguation order.
    const commonShadowed = normalizeCedarSchema({
      App: {
        commonTypes: {
          String: { type: 'Record', attributes: { fromCommon: { type: 'Long' } } },
        },
        entityTypes: {
          String: { shape: { type: 'Record', attributes: { fromEntity: { type: 'String' } } } },
          User: {
            shape: {
              type: 'Record',
              attributes: { value: { type: 'EntityOrCommon', name: 'String' } },
            },
          },
        },
        actions: {},
      },
    });
    const commonShadowedValue = findEntityType(commonShadowed, 'App::User')?.attributes.find(
      (attribute) => attribute.name === 'value',
    )?.typeInfo;
    expect(commonShadowedValue).toMatchObject({ kind: 'common', name: 'String' });
    expect(recordAttributes(commonShadowedValue)?.map((attribute) => attribute.name)).toEqual([
      'fromCommon',
    ]);
  });

  it('resolves direct type names only for common and builtin/extension types', () => {
    const directModel = normalizeCedarSchema({
      App: {
        commonTypes: {
          Alias: { type: 'String' },
          Person: { type: 'Record', attributes: { name: { type: 'String' } } },
        },
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                commonAlias: { type: 'Alias' },
                commonRecord: { type: 'Person' },
                primitive: { type: 'String' },
                boolean: { type: 'Boolean' },
                extension: { type: 'ipaddr' },
                qualifiedPrimitive: { type: '__cedar::Long' },
                qualifiedExtension: { type: '__cedar::datetime' },
                entityOnly: { type: 'User' },
                missing: { type: 'Nope' },
                explicitEntity: { type: 'Entity', name: 'User' },
              },
            },
          },
        },
        actions: {},
      },
    });
    const attributes = findEntityType(directModel, 'App::User')?.attributes ?? [];
    const typeInfo = (name: string) =>
      attributes.find((attribute) => attribute.name === name)?.typeInfo;
    expect(typeInfo('commonAlias')).toMatchObject({ kind: 'common', name: 'Alias' });
    expect(typeInfo('commonRecord')).toMatchObject({ kind: 'common', name: 'Person' });
    expect(typeInfo('primitive')).toMatchObject({ kind: 'primitive', name: 'String' });
    expect(typeInfo('boolean')).toMatchObject({ kind: 'primitive', name: 'Boolean' });
    expect(typeInfo('extension')).toMatchObject({ kind: 'extension', name: 'ipaddr' });
    expect(typeInfo('qualifiedPrimitive')).toMatchObject({
      kind: 'primitive',
      name: '__cedar::Long',
    });
    expect(typeInfo('qualifiedExtension')).toMatchObject({
      kind: 'extension',
      name: '__cedar::datetime',
    });
    // Entity types must use `Entity` or `EntityOrCommon`; a direct entity-only
    // type name stays unknown (Cedar rejects it as `failed to resolve type`).
    expect(typeInfo('entityOnly')).toMatchObject({ kind: 'unknown', name: 'User' });
    expect(typeInfo('missing')).toMatchObject({ kind: 'unknown', name: 'Nope' });
    expect(typeInfo('explicitEntity')).toMatchObject({ kind: 'entity', name: 'App::User' });
  });

  it('resolves action memberOf targets in the current namespace first, then root', () => {
    const memberSchema = normalizeCedarSchema({
      '': {
        entityTypes: {},
        actions: { rootGroup: {}, grp: {} },
      },
      App: {
        entityTypes: {},
        actions: {
          grp: {},
          other: {},
          localOmitted: { memberOf: [{ id: 'grp' }] },
          localExplicitAction: { memberOf: [{ type: 'Action', id: 'grp' }] },
          rootOmitted: { memberOf: [{ id: 'rootGroup' }] },
          rootExplicitAction: { memberOf: [{ type: 'Action', id: 'rootGroup' }] },
          qualified: { memberOf: [{ type: 'Other::Action', id: 'grp' }] },
        },
      },
      Other: {
        entityTypes: {},
        actions: { grp: {} },
      },
    });
    expect(findAction(memberSchema, 'App::Action', 'localOmitted')?.memberOf).toEqual([
      'App::Action::"grp"',
    ]);
    expect(findAction(memberSchema, 'App::Action', 'localExplicitAction')?.memberOf).toEqual([
      'App::Action::"grp"',
    ]);
    expect(findAction(memberSchema, 'App::Action', 'rootOmitted')?.memberOf).toEqual([
      'Action::"rootGroup"',
    ]);
    expect(findAction(memberSchema, 'App::Action', 'rootExplicitAction')?.memberOf).toEqual([
      'Action::"rootGroup"',
    ]);
    expect(findAction(memberSchema, 'App::Action', 'qualified')?.memberOf).toEqual([
      'Other::Action::"grp"',
    ]);

    // App has other actions but not the target id: fall back to the root action.
    const rootFallback = normalizeCedarSchema({
      '': {
        entityTypes: {},
        actions: { grp: { appliesTo: { principalTypes: [], resourceTypes: [] } } },
      },
      App: {
        entityTypes: {},
        actions: {
          other: { appliesTo: { principalTypes: [], resourceTypes: [] } },
          read: { memberOf: [{ id: 'grp' }] },
          explicit: { memberOf: [{ type: 'Action', id: 'grp' }] },
          missing: { memberOf: [{ id: 'nope' }] },
        },
      },
    });
    expect(findAction(rootFallback, 'App::Action', 'read')?.memberOf).toEqual(['Action::"grp"']);
    expect(findAction(rootFallback, 'App::Action', 'explicit')?.memberOf).toEqual([
      'Action::"grp"',
    ]);
    expect(findAction(rootFallback, 'App::Action', 'missing')?.memberOf).toEqual([
      'App::Action::"nope"',
    ]);
  });

  it('renders escaped action ids with canonical Cedar string quoting', () => {
    const escaped = normalizeCedarSchema({
      App: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {
          'a"b': {
            appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] },
          },
          'c\\d': {
            memberOf: [{ id: 'a"b' }],
            appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] },
          },
          'e"f': {
            memberOf: [{ type: 'Action', id: 'c\\d' }],
            appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] },
          },
        },
      },
    });

    const parent = findAction(escaped, 'App::Action', 'a"b');
    const child = findAction(escaped, 'App::Action', 'c\\d');
    expect(parent?.fullName).toBe('App::Action::"a\\"b"');
    expect(child?.fullName).toBe('App::Action::"c\\\\d"');
    expect(child?.memberOf).toEqual(['App::Action::"a\\"b"']);
    expect(findAction(escaped, 'App::Action', 'e"f')?.memberOf).toEqual(['App::Action::"c\\\\d"']);

    // `memberOf` and `fullName` use the same quoting, so scope resolution still
    // matches escaped ids.
    expect(
      resolveActionScope(escaped, [{ actionType: 'App::Action', id: 'a"b', operator: 'in' }]).map(
        (action) => action.id,
      ),
    ).toEqual(['a"b', 'c\\d', 'e"f']);
    expect(
      resolveActionScope(escaped, [{ actionType: 'App::Action', id: 'a"b', operator: 'eq' }]).map(
        (action) => action.id,
      ),
    ).toEqual(['a"b']);
  });

  it('scopes actions by operator: eq is exact, in (or omitted) expands descendants', () => {
    const scopeModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { common: { type: 'String' }, adminOnly: { type: 'String' } },
            },
          },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['User'],
              context: { type: 'Record', attributes: { a: { type: 'Long' } } },
            },
          },
          readChild: {
            memberOf: [{ id: 'read' }],
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['User'],
              context: { type: 'Record', attributes: { b: { type: 'Long' } } },
            },
          },
          readGrandchild: {
            memberOf: [{ id: 'readChild' }],
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['User'],
              context: { type: 'Record', attributes: { c: { type: 'Long' } } },
            },
          },
          inspect: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['User'],
              context: { type: 'Record', attributes: { i: { type: 'Long' } } },
            },
          },
        },
      },
    });
    const ids = (references: Parameters<typeof resolveActionScope>[1]) =>
      resolveActionScope(scopeModel, references).map((action) => action.id);

    expect(ids([{ actionType: 'App::Action', id: 'read', operator: 'eq' }])).toEqual(['read']);
    expect(ids([{ actionType: 'App::Action', id: 'read', operator: 'in' }])).toEqual([
      'read',
      'readChild',
      'readGrandchild',
    ]);
    // Legacy callers omit the operator and keep the `in` semantics.
    expect(ids([{ actionType: 'App::Action', id: 'read' }])).toEqual([
      'read',
      'readChild',
      'readGrandchild',
    ]);
    expect(
      ids([
        { actionType: 'App::Action', id: 'read', operator: 'eq' },
        { actionType: 'App::Action', id: 'inspect', operator: 'eq' },
      ]),
    ).toEqual(['inspect', 'read']);
    expect(ids([{ actionType: 'Action', id: 'read', operator: 'in' }])).toEqual([]);
    expect(ids([{ actionType: 'App::Action', id: 'missing' }])).toEqual([]);
    expect(ids([])).toEqual([]);

    const eqScope = resolveActionScope(scopeModel, [
      { actionType: 'App::Action', id: 'read', operator: 'eq' },
    ]);
    expect(getContextAttributes(scopeModel, eqScope).map((attribute) => attribute.name)).toEqual([
      'a',
    ]);
    const inScope = resolveActionScope(scopeModel, [
      { actionType: 'App::Action', id: 'read', operator: 'in' },
    ]);
    expect(getContextAttributes(scopeModel, inScope).map((attribute) => attribute.name)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('treats the top level as a namespace map, including schema-key-like names', () => {
    const namespaced = normalizeCedarSchema({
      actions: {
        entityTypes: { Thing: { shape: { type: 'Record', attributes: { id: { type: 'Long' } } } } },
        actions: { read: { appliesTo: { principalTypes: ['Thing'], resourceTypes: ['Thing'] } } },
      },
      entityTypes: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
      '': {
        entityTypes: { Root: { shape: { type: 'Record', attributes: { x: { type: 'String' } } } } },
        actions: { rootRead: { appliesTo: { principalTypes: ['Root'], resourceTypes: ['Root'] } } },
      },
    });
    expect(namespaced.namespaces).toEqual(['actions', 'entityTypes', '']);
    expect(namespaced.entityTypes.map((entity) => entity.name)).toEqual([
      'actions::Thing',
      'entityTypes::User',
      'Root',
    ]);
    expect(findAction(namespaced, 'actions::Action', 'read')?.principalTypes).toEqual([
      'actions::Thing',
    ]);
    expect(findAction(namespaced, 'Action', 'rootRead')?.principalTypes).toEqual(['Root']);
    expect(findEntityTypeExact(namespaced, 'entityTypes::User')).toBeDefined();

    // An unwrapped legacy root object is not a namespace map: its keys become
    // namespace names, so no root declarations are produced.
    const unwrapped = normalizeCedarSchema({
      entityTypes: { User: { shape: { type: 'Record', attributes: { x: { type: 'String' } } } } },
      actions: { read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] } } },
      commonTypes: { Ctx: { type: 'Record', attributes: {} } },
    });
    expect(unwrapped.entityTypes).toEqual([]);
    expect(unwrapped.actions).toEqual([]);
    expect(unwrapped.commonTypes).toEqual([]);
    expect(unwrapped.namespaces).toEqual(['entityTypes', 'actions', 'commonTypes']);
  });

  it('renders attribute annotations in attribute markdown', () => {
    expect(
      attributeMarkdown({
        name: 'ip',
        type: 'ipaddr',
        required: true,
        annotations: { doc: 'IP *address* [v4]', note: 'x_y' },
      }),
    ).toBe(
      '**Attribute** `ip`\n\nType: `ipaddr`\n\nAnnotations:\n- `doc`: IP \\*address\\* \\[v4\\]\n- `note`: x\\_y',
    );
    expect(
      attributeMarkdown({
        name: 'nickname',
        type: 'String',
        required: false,
        annotations: { doc: 'Optional name' },
      }),
    ).toBe(
      '**Attribute** `nickname`\n\nType: `String`\n\nOptional attribute.\n\nAnnotations:\n- `doc`: Optional name',
    );
    expect(attributeMarkdown({ name: 'plain', type: 'Long', required: true })).toBe(
      '**Attribute** `plain`\n\nType: `Long`',
    );
  });

  it('renders annotations in entity, action, and common type markdown', () => {
    expect(
      entityMarkdown({
        name: 'App::User',
        attributes: [],
        memberOfTypes: [],
        annotations: { doc: 'Entity *doc*' },
      }),
    ).toBe(
      '**Entity type** `App::User`\n\nNo attributes.\n\nAnnotations:\n- `doc`: Entity \\*doc\\*',
    );
    expect(
      actionMarkdown({
        id: 'read',
        actionType: 'App::Action',
        fullName: 'App::Action::"read"',
        principalTypes: [],
        resourceTypes: [],
        contextAttributes: [],
        memberOf: [],
        annotations: { note: 'a_b' },
      }),
    ).toBe('**Action** `App::Action::"read"`\n\nAnnotations:\n- `note`: a\\_b');
    expect(
      commonTypeMarkdown({
        name: 'App::Ctx',
        type: 'Record {}',
        annotations: { doc: 'Ctx' },
      }),
    ).toBe('**Common type** `App::Ctx`\n\nType: `Record {}`\n\nAnnotations:\n- `doc`: Ctx');
    expect(entityMarkdown({ name: 'App::Plain', attributes: [], memberOfTypes: [] })).toBe(
      '**Entity type** `App::Plain`\n\nNo attributes.',
    );
  });

  it('fences inline code longer than backtick runs and preserves padding', () => {
    // Ordinary values keep the single-backtick fence byte-for-byte.
    expect(attributeMarkdown({ name: 'plain', type: 'Long', required: true })).toBe(
      '**Attribute** `plain`\n\nType: `Long`',
    );

    // Backticks cannot be backslash-escaped inside inline-code spans, so the
    // fence grows past the longest run; annotation keys use the same fence.
    expect(
      attributeMarkdown({
        name: 'a`b',
        type: 'Record `{}`',
        required: true,
        annotations: { 'k`ey': 'v`2' },
      }),
    ).toBe('**Attribute** ``a`b``\n\nType: `` Record `{}` ``\n\nAnnotations:\n- ``k`ey``: v\\`2');
    expect(attributeMarkdown({ name: 'a``b', type: 'String', required: true })).toBe(
      '**Attribute** ```a``b```\n\nType: `String`',
    );

    // Values starting/ending with a backtick or space are space-padded so
    // CommonMark strips the padding instead of user content.
    expect(attributeMarkdown({ name: '`edge`', type: 'String', required: true })).toBe(
      '**Attribute** `` `edge` ``\n\nType: `String`',
    );
    expect(attributeMarkdown({ name: ' edge ', type: 'String', required: true })).toBe(
      '**Attribute** `  edge  `\n\nType: `String`',
    );
    // All-space values are not padded because CommonMark would not strip them.
    expect(attributeMarkdown({ name: ' ', type: 'String', required: true })).toBe(
      '**Attribute** ` `\n\nType: `String`',
    );

    expect(
      entityMarkdown({
        name: 'App::Us`er',
        attributes: [],
        memberOfTypes: [],
        annotations: { 'k`1': 'v' },
      }),
    ).toBe('**Entity type** ``App::Us`er``\n\nNo attributes.\n\nAnnotations:\n- ``k`1``: v');
    expect(
      entityMarkdown({
        name: 'App::Color',
        enumValues: ['re`d', '`blue`'],
        attributes: [],
        memberOfTypes: [],
      }),
    ).toBe('**Entity type** `App::Color`\nValues: ``re`d``, `` `blue` ``');
    expect(
      actionMarkdown({
        id: 'read',
        actionType: 'App::Action',
        fullName: 'App::Action::"re`ad"',
        principalTypes: ['`P`'],
        resourceTypes: ['R``S'],
        contextAttributes: [],
        memberOf: [],
        annotations: { 'k`1': 'v' },
      }),
    ).toBe(
      '**Action** ``App::Action::"re`ad"``\n\nApplies to:\n- principal: `` `P` ``\n- resource: ```R``S```\n\nAnnotations:\n- ``k`1``: v',
    );
    expect(
      commonTypeMarkdown({
        name: 'App::C`tx',
        type: 'Record {`a`: String}',
        annotations: { 'k`1': 'v' },
      }),
    ).toBe(
      '**Common type** ``App::C`tx``\n\nType: ``Record {`a`: String}``\n\nAnnotations:\n- ``k`1``: v',
    );
  });
});

describe('Cedar schema JSON cloning', () => {
  it('deep-clones plain schema objects and arrays without sharing references', () => {
    const schema = {
      App: {
        commonTypes: { Ctx: { type: 'Record', attributes: { a: { type: 'Long' } } } },
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: { read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] } } },
      },
    };
    const clone = cloneSchemaJson(schema);
    expect(clone).toEqual(schema);
    expect(clone).not.toBe(schema);
    expect(clone.App).not.toBe(schema.App);
    expect(clone.App.commonTypes.Ctx.attributes.a).not.toBe(
      schema.App.commonTypes.Ctx.attributes.a,
    );
    clone.App.commonTypes.Ctx.attributes.a.type = 'String';
    expect(schema.App.commonTypes.Ctx.attributes.a.type).toBe('Long');

    const list = [{ a: 1 }];
    const listClone = cloneSchemaJson(list);
    expect(listClone).toEqual(list);
    expect(listClone).not.toBe(list);
    expect(listClone[0]).not.toBe(list[0]);
  });

  it('rejects undefined at the type level because it cannot round-trip through JSON', () => {
    // @ts-expect-error `undefined` is not an object; JSON.parse(JSON.stringify(undefined)) throws.
    expect(() => cloneSchemaJson(undefined)).toThrow();
  });
});
