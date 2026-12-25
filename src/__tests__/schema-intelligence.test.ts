import { describe, expect, it } from 'vitest';

import { parsePolicySet } from '../core/cedar/index.js';
import { inferPolicyExpressionType } from '../languages/policy-type-inference.js';
import { buildPolicyCompletions, buildPolicyHover } from '../languages/schema-intelligence.js';
import { normalizeCedarSchema } from '../languages/schema-model.js';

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
} as never;

function at(textWithCursor: string): { text: string; offset: number } {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return { text: textWithCursor.replace(MARKER, ''), offset };
}

const model = normalizeCedarSchema({
  App: {
    commonTypes: { Department: { type: 'String' } },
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
        annotations: { note: '<script>alert(1)</script>' },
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
            attributes: { attrLong: { type: 'Long' } },
          },
        },
      },
      write: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['Photo'],
        },
      },
    },
  },
});

const inferenceModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      User: {
        shape: {
          type: 'Record',
          attributes: {
            age: { type: 'Long' },
            srcIp: { type: 'ipaddr' },
            createdAt: { type: 'datetime' },
            manager: { type: 'Entity', name: 'User' },
            labels: { type: 'Set', element: { type: 'String' } },
          },
        },
        tags: { type: 'String' },
      },
    },
    actions: {
      read: {
        appliesTo: {
          principalTypes: ['User'],
          resourceTypes: ['User'],
          context: {
            type: 'Record',
            attributes: { auth: { type: 'Boolean' } },
          },
        },
      },
    },
  },
});

function completionLabels(textWithCursor: string): string[] {
  const { text, offset } = at(textWithCursor);
  return buildPolicyCompletions(model, text, offset, range, kinds).map((item) =>
    typeof item.label === 'string' ? item.label : item.label.label,
  );
}

describe('Schema-aware policy completions', () => {
  it('suggests entity types and action UIDs from schema', () => {
    expect(completionLabels('permit(‸')).toEqual(['principal', 'resource', 'action']);
    expect(completionLabels('permit(principal, action == App::Action::"re‸')).toEqual([
      'read',
      'write',
    ]);
    expect(completionLabels('permit(principal, action == App::Action::"‸')).toEqual([
      'read',
      'write',
    ]);
    expect(completionLabels('permit(principal, action == Action::"‸')).toEqual([]);
    expect(completionLabels('permit(principal is ‸')).toEqual(['App::Photo', 'App::User']);
    expect(completionLabels('permit(principal, action, resource) when { ‸')).toEqual(
      expect.arrayContaining([
        'permit',
        'App::User',
        'App::Action::"read"',
        '&&',
        '||',
        'ip',
        'decimal',
        'datetime',
        'duration',
      ]),
    );
  });

  it('scopes attributes to the current action and variable', () => {
    expect(
      completionLabels(
        'permit(principal, action == App::Action::"read", resource) when { principal.‸',
      ),
    ).toEqual(['age', 'department']);
    expect(
      completionLabels(
        'permit(principal, action == App::Action::"read", resource) when { resource.‸',
      ),
    ).toEqual(['caption']);
    expect(
      completionLabels(
        'permit(principal, action == App::Action::"read", resource) when { context.‸',
      ),
    ).toEqual(['attrLong']);
    expect(
      completionLabels(
        'permit(principal, action == App::Action::"read", resource) when { principal has ‸',
      ),
    ).toEqual(['age', 'department']);
  });

  it('falls back to scope variables/keywords without a schema and stays quiet elsewhere', () => {
    const scope = at('permit(‸');
    expect(
      buildPolicyCompletions(null, scope.text, scope.offset, range, kinds).map(
        (item) => item.label,
      ),
    ).toEqual(['principal', 'resource', 'action']);
    const attr = at('permit(principal, action, resource) when { principal.‸');
    expect(buildPolicyCompletions(null, attr.text, attr.offset, range, kinds)).toEqual([]);
  });
});

describe('Schema-aware policy hover', () => {
  const policy = [
    'permit(',
    '  principal is App::User,',
    '  action == App::Action::"read",',
    '  resource',
    ') when { principal.department == "x" };',
  ].join('\n');

  it('documents actions, attributes, and entity types', () => {
    const actionLine = '  action == App::Action::"read",';
    const actionLineNumber = 3;
    const action = buildPolicyHover(
      model,
      policy,
      policy.indexOf('App::Action::"read"') + 5,
      actionLine,
      actionLineNumber,
      actionLine.indexOf('read') + 1,
    );
    expect(String(action?.contents[0]?.value)).toContain('App::Action::"read"');
    expect(String(action?.contents[0]?.value)).toContain('App::User');

    const attrLine = ') when { principal.department == "x" };';
    const attr = buildPolicyHover(
      model,
      policy,
      policy.indexOf('principal.department') + 12,
      attrLine,
      5,
      attrLine.indexOf('department') + 1,
    );
    expect(String(attr?.contents[0]?.value)).toContain('department');
    expect(String(attr?.contents[0]?.value)).toContain('Department (String)');
    expect(String(attr?.contents[0]?.value)).toContain('Optional attribute');

    const fnLine = ') when { ip("127.0.0.1") == ip("127.0.0.1") };';
    const fnPolicy =
      'permit(principal, action, resource) when { ip("127.0.0.1") == ip("127.0.0.1") };';
    const fnHover = buildPolicyHover(
      model,
      fnPolicy,
      fnPolicy.indexOf('ip(') + 1,
      fnLine,
      1,
      fnLine.indexOf('ip(') + 1,
    );
    expect(String(fnHover?.contents[0]?.value)).toContain('Extension function');
    expect(String(fnHover?.contents[0]?.value)).toContain('ip');

    const ipEntityModel = normalizeCedarSchema({
      App: {
        entityTypes: { ip: { shape: { type: 'Record', attributes: {} } } },
        actions: {},
      },
    });
    const ipEntityLine = '  principal is ip,';
    const ipEntityPolicy = 'permit(principal is ip, action, resource);';
    const ipEntityHover = buildPolicyHover(
      ipEntityModel,
      ipEntityPolicy,
      ipEntityPolicy.indexOf('is ip') + 4,
      ipEntityLine,
      1,
      ipEntityLine.indexOf('is ip') + 4,
    );
    expect(String(ipEntityHover?.contents[0]?.value)).toContain('**Entity type**');
    expect(String(ipEntityHover?.contents[0]?.value)).not.toContain('Extension function');

    const entityLine = '  principal is App::User,';
    const entity = buildPolicyHover(
      model,
      policy,
      policy.indexOf('App::User') + 4,
      entityLine,
      2,
      entityLine.indexOf('App::User') + 1,
    );
    const entityMarkdown = String(entity?.contents[0]?.value);
    expect(entityMarkdown).toContain('Entity type');
    expect(entityMarkdown).toContain('Member of');
    expect(entityMarkdown).not.toContain('<script>');
    expect(entityMarkdown).toContain('\\<script\\>');
  });

  it('completes and documents nested record/common-type attributes', () => {
    const nestedModel = normalizeCedarSchema({
      App: {
        commonTypes: {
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
          User: {
            shape: {
              type: 'Record',
              attributes: {
                profile: {
                  type: 'Record',
                  attributes: {
                    address: {
                      type: 'Record',
                      attributes: { city: { type: 'String' } },
                    },
                    name: { type: 'String' },
                  },
                },
              },
            },
          },
          Photo: { shape: { type: 'Record', attributes: {} } },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['Photo'],
              context: { type: 'Ctx' },
            },
          },
        },
      },
    });

    const atPolicy = (textWithCursor: string) => {
      const offset = textWithCursor.indexOf(MARKER);
      const text = textWithCursor.replace(MARKER, '');
      return buildPolicyCompletions(nestedModel, text, offset, range, kinds).map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
    };

    const prefix = 'permit(principal, action == App::Action::"read", resource) when { ';
    expect(atPolicy(`${prefix}principal.profile.‸`)).toEqual(['address', 'name']);
    expect(atPolicy(`${prefix}principal.profile.address.‸`)).toEqual(['city']);
    expect(atPolicy(`${prefix}context.‸`)).toEqual(['auth', 'photo']);
    expect(atPolicy(`${prefix}context.photo.‸`)).toEqual(['file_size']);
    expect(atPolicy(`${prefix}principal.‸`)).toEqual(['profile']);

    const policy = `${prefix}context.photo.file_size == 1 };`;
    const hover = buildPolicyHover(
      nestedModel,
      policy,
      policy.indexOf('file_size') + 3,
      `when { context.photo.file_size == 1 };`,
      1,
      31,
    );
    expect(String(hover?.contents[0]?.value)).toContain('file_size');
    expect(String(hover?.contents[0]?.value)).toContain('Long');
  });

  it('completes enum entity EIDs and marks external declarations on hover', () => {
    const enumModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          Group: { enum: ['G1', 'G2'] },
          Team: { external: true },
        },
        actions: {
          Read: { external: true },
        },
      },
    });
    const atPolicy = (textWithCursor: string) => {
      const offset = textWithCursor.indexOf(MARKER);
      const text = textWithCursor.replace(MARKER, '');
      return buildPolicyCompletions(enumModel, text, offset, range, kinds).map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
    };
    expect(atPolicy('permit(principal is App::Group::"‸')).toEqual(['G1', 'G2']);
    expect(atPolicy('permit(principal is App::Group::"G‸')).toEqual(['G1', 'G2']);
    expect(atPolicy('permit(principal is Group::"‸')).toEqual([]);

    const eidLine = '  principal is App::Group::"G1",';
    const eidPolicy = 'permit(principal is App::Group::"G1", action, resource);';
    const eidHover = buildPolicyHover(
      enumModel,
      eidPolicy,
      eidPolicy.indexOf('G1') + 1,
      eidLine,
      1,
      eidLine.indexOf('G1') + 1,
    );
    expect(String(eidHover?.contents[0]?.value)).toContain('**Enum value** `G1`');
    expect(String(eidHover?.contents[0]?.value)).toContain('App::Group');

    const bareEidLine = '  principal is Group::"G1",';
    const bareEidPolicy = 'permit(principal is Group::"G1", action, resource);';
    expect(
      buildPolicyHover(
        enumModel,
        bareEidPolicy,
        bareEidPolicy.indexOf('G1') + 1,
        bareEidLine,
        1,
        bareEidLine.indexOf('G1') + 1,
      ),
    ).toBeNull();

    const entityLine = '  principal is App::Team,';
    const entityHover = buildPolicyHover(
      enumModel,
      'permit(principal is App::Team, action, resource);',
      'permit(principal is App::Team, action, resource);'.indexOf('App::Team') + 4,
      entityLine,
      1,
      entityLine.indexOf('App::Team') + 1,
    );
    expect(String(entityHover?.contents[0]?.value)).toContain('External declaration');

    const actionLine = '  action == App::Action::"Read",';
    const actionHover = buildPolicyHover(
      enumModel,
      'permit(principal, action == App::Action::"Read", resource);',
      'permit(principal, action == App::Action::"Read", resource);'.indexOf('App::Action') + 5,
      actionLine,
      1,
      actionLine.indexOf('Read') + 1,
    );
    expect(String(actionHover?.contents[0]?.value)).toContain('External declaration');
  });

  it('suggests extension methods after extension-typed attributes', () => {
    const extensionModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                srcIp: { type: 'ipaddr' },
                rate: { type: 'decimal' },
                createdAt: { type: 'datetime' },
                ttl: { type: 'duration' },
                // Deliberately collides with an ipaddr extension method name.
                isIpv4: { type: 'Boolean' },
              },
            },
          },
        },
        actions: {
          read: {
            appliesTo: { principalTypes: ['User'], resourceTypes: ['User'] },
          },
        },
      },
    });
    const labels = (textWithCursor: string) => {
      const { text, offset } = at(textWithCursor);
      return buildPolicyCompletions(extensionModel, text, offset, range, kinds).map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
    };
    expect(labels('permit(principal, action, resource) when { principal.srcIp.‸')).toEqual(
      expect.arrayContaining(['isIpv4', 'isIpv6', 'isInRange']),
    );
    expect(labels('permit(principal, action, resource) when { principal.rate.‸')).toEqual(
      expect.arrayContaining(['lessThan', 'lessThanOrEqual', 'greaterThanOrEqual']),
    );
    expect(labels('permit(principal, action, resource) when { principal.createdAt.‸')).toEqual(
      expect.arrayContaining(['offset', 'durationSince', 'toDate', 'toTime']),
    );
    expect(labels('permit(principal, action, resource) when { principal.ttl.‸')).toEqual(
      expect.arrayContaining(['toMilliseconds', 'toSeconds', 'toMinutes', 'toHours', 'toDays']),
    );
    expect(labels('permit(principal, action, resource) when { principal.age.‸')).toEqual([]);

    // Extension-function values and chained extension calls carry their result type.
    expect(labels('permit(principal, action, resource) when { ip("127.0.0.1").‸')).toEqual(
      expect.arrayContaining(['isIpv4', 'isIpv6', 'isInRange']),
    );
    expect(labels('permit(principal, action, resource) when { decimal("1.5").‸')).toEqual(
      expect.arrayContaining(['lessThan', 'lessThanOrEqual']),
    );
    expect(
      labels('permit(principal, action, resource) when { datetime("2024-01-01T00:00:00Z").‸'),
    ).toEqual(expect.arrayContaining(['offset', 'toDate', 'toTime']));
    expect(labels('permit(principal, action, resource) when { duration("1h").‸')).toEqual(
      expect.arrayContaining(['toMilliseconds', 'toSeconds']),
    );
    expect(
      labels(
        'permit(principal, action, resource) when { datetime("2024-01-01T00:00:00Z").offset(duration("1h")).‸',
      ),
    ).toEqual(expect.arrayContaining(['offset', 'toDate', 'toTime']));
    expect(
      labels(
        'permit(principal, action, resource) when { datetime("2024-01-01T00:00:00Z").toTime().‸',
      ),
    ).toEqual(expect.arrayContaining(['toMilliseconds', 'toSeconds']));
    expect(labels('permit(principal, action, resource) when { ip("127.0.0.1").isIpv4().‸')).toEqual(
      [],
    );
    expect(
      labels('permit(principal, action, resource) when { duration("1h").toSeconds().‸'),
    ).toEqual([]);

    // Schema attribute values followed by extension methods continue to infer.
    expect(
      labels(
        'permit(principal, action, resource) when { principal.createdAt.offset(duration("1h")).‸',
      ),
    ).toEqual(expect.arrayContaining(['offset', 'durationSince', 'toDate', 'toTime']));
    expect(
      labels(
        'permit(principal, action, resource) when { principal.createdAt.offset(duration("1h")).toDate().‸',
      ),
    ).toEqual(expect.arrayContaining(['offset', 'durationSince', 'toDate', 'toTime']));
    expect(
      labels('permit(principal, action, resource) when { principal.createdAt.toTime().‸'),
    ).toEqual(expect.arrayContaining(['toMilliseconds', 'toSeconds', 'toMinutes']));
    expect(
      labels(
        'permit(principal, action, resource) when { principal.createdAt.offset(duration("1h")).toTime().toHours().‸',
      ),
    ).toEqual([]);
    expect(labels('permit(principal, action, resource) when { principal.srcIp.isIpv4().‸')).toEqual(
      [],
    );

    const attributeChainPolicy =
      'permit(principal, action, resource) when { principal.createdAt.offset(duration("1h")).toDate() };';
    const attributeChainLine = ') when { principal.createdAt.offset(duration("1h")).toDate() };';
    const attributeChainHover = buildPolicyHover(
      extensionModel,
      attributeChainPolicy,
      attributeChainPolicy.indexOf('toDate') + 2,
      attributeChainLine,
      1,
      attributeChainLine.indexOf('toDate') + 2,
    );
    expect(String(attributeChainHover?.contents[0]?.value)).toContain(
      '**Extension method** `toDate`',
    );

    const attributeMethodPolicy =
      'permit(principal, action, resource) when { principal.createdAt.offset(duration("1h")) };';
    const attributeMethodLine = ') when { principal.createdAt.offset(duration("1h")) };';
    const attributeMethodHover = buildPolicyHover(
      extensionModel,
      attributeMethodPolicy,
      attributeMethodPolicy.indexOf('offset') + 2,
      attributeMethodLine,
      1,
      attributeMethodLine.indexOf('offset') + 2,
    );
    expect(String(attributeMethodHover?.contents[0]?.value)).toContain(
      '**Extension method** `offset`',
    );

    const callPolicy = 'permit(principal, action, resource) when { ip("127.0.0.1").isIpv4() };';
    const callLine = ') when { ip("127.0.0.1").isIpv4() };';
    const callHover = buildPolicyHover(
      extensionModel,
      callPolicy,
      callPolicy.indexOf('isIpv4') + 2,
      callLine,
      1,
      callLine.indexOf('isIpv4') + 2,
    );
    expect(String(callHover?.contents[0]?.value)).toContain('**Extension method** `isIpv4`');

    const chainPolicy =
      'permit(principal, action, resource) when { datetime("2024-01-01T00:00:00Z").offset(duration("1h")).toDate() };';
    const chainLine =
      ') when { datetime("2024-01-01T00:00:00Z").offset(duration("1h")).toDate() };';
    const chainHover = buildPolicyHover(
      extensionModel,
      chainPolicy,
      chainPolicy.indexOf('toDate') + 2,
      chainLine,
      1,
      chainLine.indexOf('toDate') + 2,
    );
    expect(String(chainHover?.contents[0]?.value)).toContain('**Extension method** `toDate`');

    // Extension-chain hover wins over unrelated global attributes, and an
    // unknown expression base is not resolved against all schema attributes.
    const unknownChainPolicy = 'permit(principal, action, resource) when { foo.srcIp == "x" };';
    const unknownChainLine = ') when { foo.srcIp == "x" };';
    expect(
      buildPolicyHover(
        extensionModel,
        unknownChainPolicy,
        unknownChainPolicy.indexOf('srcIp') + 2,
        unknownChainLine,
        1,
        unknownChainLine.indexOf('srcIp') + 2,
      ),
    ).toBeNull();
    expect(labels('permit(principal, action, resource) when { foo().‸')).toEqual([]);

    const methodLine = ') when { principal.srcIp.isIpv4() };';
    const methodPolicy = 'permit(principal, action, resource) when { principal.srcIp.isIpv4() };';
    const methodHover = buildPolicyHover(
      extensionModel,
      methodPolicy,
      methodPolicy.indexOf('isIpv4') + 2,
      methodLine,
      1,
      methodLine.indexOf('isIpv4') + 2,
    );
    expect(String(methodHover?.contents[0]?.value)).toContain('**Extension method** `isIpv4`');
    expect(String(methodHover?.contents[0]?.value)).toContain('isIpv4()');
  });

  it('suggests and documents hasTag/getTag on tagged entities', () => {
    const tagModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: { type: 'Record', attributes: { department: { type: 'String' } } },
            tags: { type: 'String' },
          },
          Photo: {
            shape: { type: 'Record', attributes: {} },
            tags: { type: 'Long' },
          },
        },
        actions: {
          read: {
            appliesTo: {
              principalTypes: ['User'],
              resourceTypes: ['Photo'],
            },
          },
        },
      },
    });
    const labelsForTags = (textWithCursor: string) => {
      const { text, offset } = at(textWithCursor);
      return buildPolicyCompletions(tagModel, text, offset, range, kinds).map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
    };
    expect(
      labelsForTags(
        'permit(principal, action == App::Action::"read", resource) when { principal.‸',
      ),
    ).toEqual(expect.arrayContaining(['department', 'hasTag', 'getTag']));
    expect(
      labelsForTags('permit(principal, action == App::Action::"read", resource) when { resource.‸'),
    ).toEqual(expect.arrayContaining(['hasTag', 'getTag']));
    expect(
      labelsForTags('permit(principal, action == App::Action::"read", resource) when { context.‸'),
    ).not.toContain('hasTag');

    const policy =
      'permit(principal, action == App::Action::"read", resource) when { principal.hasTag("foo") };';
    const hover = buildPolicyHover(
      tagModel,
      policy,
      policy.indexOf('hasTag') + 1,
      policy,
      1,
      policy.indexOf('hasTag') + 1,
    );
    expect(String(hover?.contents[0]?.value)).toContain('Tag function');
    expect(String(hover?.contents[0]?.value)).toContain('hasTag');
    expect(String(hover?.contents[0]?.value)).toContain('String');

    const resourcePolicy =
      'permit(principal, action == App::Action::"read", resource) when { resource.getTag("foo") };';
    const resourceHover = buildPolicyHover(
      tagModel,
      resourcePolicy,
      resourcePolicy.indexOf('getTag') + 1,
      resourcePolicy,
      1,
      resourcePolicy.indexOf('getTag') + 1,
    );
    expect(String(resourceHover?.contents[0]?.value)).toContain('getTag');
    expect(String(resourceHover?.contents[0]?.value)).toContain('Long');

    const untaggedHover = buildPolicyHover(
      model,
      policy,
      policy.indexOf('hasTag') + 1,
      policy,
      1,
      policy.indexOf('hasTag') + 1,
    );
    expect(untaggedHover).toBeNull();
  });

  it('returns null outside schema symbols', () => {
    expect(
      buildPolicyHover(model, 'permit(principal, action, resource);', 0, '  permit(', 1, 3),
    ).toBeNull();
  });

  it('infers broader receivers for attribute and method completion and hover', () => {
    const labels = (textWithCursor: string) => {
      const { text, offset } = at(textWithCursor);
      return buildPolicyCompletions(inferenceModel, text, offset, range, kinds).map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
    };

    expect(labels('permit(principal, action, resource) when { [principal.age].‸')).toEqual(
      expect.arrayContaining(['contains', 'containsAll', 'containsAny', 'isEmpty']),
    );
    expect(
      labels('permit(principal, action, resource) when { { at: principal.createdAt }.at.‸'),
    ).toEqual(expect.arrayContaining(['offset', 'toDate', 'toTime']));
    expect(
      labels(
        'permit(principal, action, resource) when { (if principal.age >= 18 then principal.srcIp else principal.srcIp).‸',
      ),
    ).toEqual(expect.arrayContaining(['isIpv4', 'isIpv6']));
    expect(
      labels('permit(principal, action, resource) when { (if true then context else context).‸'),
    ).toEqual(expect.arrayContaining(['auth']));
    expect(labels('permit(principal, action, resource) when { principal.manager.‸')).toEqual(
      expect.arrayContaining(['age', 'srcIp', 'hasTag', 'getTag']),
    );
    expect(labels('permit(principal, action, resource) when { principal.manager.age.‸')).toEqual(
      [],
    );
    expect(labels('permit(principal, action, resource) when { (principal has age).‸')).toEqual([]);
    expect(labels('permit(principal, action, resource) when { "x".‸')).toEqual([]);
    expect(labels('permit(principal, action, resource) when { principal.manager.has‸')).toEqual(
      expect.arrayContaining(['hasTag']),
    );

    const setPolicy = 'permit(principal, action, resource) when { [1, 2].contains(1) };';
    const setHover = buildPolicyHover(
      inferenceModel,
      setPolicy,
      setPolicy.indexOf('contains') + 2,
      setPolicy,
      1,
      setPolicy.indexOf('contains') + 2,
    );
    expect(String(setHover?.contents[0]?.value)).toContain('**Set method** `contains`');

    const entityTagPolicy =
      'permit(principal, action, resource) when { principal.manager.hasTag("x") };';
    const entityTagHover = buildPolicyHover(
      inferenceModel,
      entityTagPolicy,
      entityTagPolicy.indexOf('hasTag') + 2,
      entityTagPolicy,
      1,
      entityTagPolicy.indexOf('hasTag') + 2,
    );
    expect(String(entityTagHover?.contents[0]?.value)).toContain('Tag function');
    expect(String(entityTagHover?.contents[0]?.value)).toContain('String');

    const ifPolicy =
      'permit(principal, action, resource) when { (if true then principal.createdAt else principal.createdAt).toDate() };';
    const ifHover = buildPolicyHover(
      inferenceModel,
      ifPolicy,
      ifPolicy.indexOf('toDate') + 2,
      ifPolicy,
      1,
      ifPolicy.indexOf('toDate') + 2,
    );
    expect(String(ifHover?.contents[0]?.value)).toContain('**Extension method** `toDate`');
  });

  it('infers expression result types for operators, has, if, sets, records, and context', () => {
    const expressionType = (expression: string) => {
      const text = `permit(principal, action, resource) when { ${expression} };`;
      const document = parsePolicySet(text);
      const policy = document.root.children.find((child) => child.kind === 'policy');
      const condition = policy?.children.find((child) => child.kind === 'condition');
      const expressionNode = condition?.children[0]?.children[0];
      return inferPolicyExpressionType(expressionNode, {
        model: inferenceModel,
        actions: [],
      }).typeInfo;
    };

    expect(expressionType('1 + 2')).toEqual({ kind: 'primitive', name: 'Long' });
    expect(expressionType('-1')).toEqual({ kind: 'primitive', name: 'Long' });
    expect(expressionType('principal.age > 18 && true')).toEqual({
      kind: 'primitive',
      name: 'Boolean',
    });
    expect(expressionType('context has auth')).toEqual({
      kind: 'primitive',
      name: 'Boolean',
    });
    expect(expressionType('principal is App::User')).toEqual({
      kind: 'primitive',
      name: 'Boolean',
    });
    expect(expressionType('if true then principal.srcIp else principal.srcIp')).toEqual({
      kind: 'extension',
      name: 'ipaddr',
    });
    expect(expressionType('[1, 2]')).toEqual({
      kind: 'set',
      element: { kind: 'primitive', name: 'Long' },
    });
    const recordType = expressionType('{ a: principal.createdAt }');
    expect(recordType).toMatchObject({ kind: 'record' });
    if (recordType.kind === 'record') {
      expect(recordType.attributes.map((attribute) => attribute.name)).toEqual(['a']);
      expect(recordType.attributes[0].typeInfo).toEqual({ kind: 'extension', name: 'datetime' });
    }
    expect(expressionType('context')).toMatchObject({ kind: 'record' });
    expect(expressionType('principal.manager.createdAt')).toEqual({
      kind: 'extension',
      name: 'datetime',
    });
    expect(expressionType('[1, 2].contains(1)')).toEqual({
      kind: 'primitive',
      name: 'Boolean',
    });
    expect(expressionType('principal.getTag("x")')).toEqual({
      kind: 'primitive',
      name: 'String',
    });
  });
});
