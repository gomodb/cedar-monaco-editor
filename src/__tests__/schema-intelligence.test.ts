import cedarWasmNode from '@cedar-policy/cedar-wasm/nodejs';
import { describe, expect, it } from 'vitest';

import { nodePathAtOffset, parsePolicySet } from '../core/cedar/index.js';
import { getCedarCompletionContext, getCedarTagGuards } from '../languages/cedar-context.js';
import {
  intersectPolicyAttributes,
  policyScopeForActions,
  resolvePolicyScope,
  tagScopeInfo,
} from '../languages/policy-attribute-intelligence.js';
import { keywordItems, POLICY_OPERATOR_KEYWORDS } from '../languages/policy-completion-items.js';
import {
  inferPolicyExpressionType,
  inferPolicyHoverAtOffset,
  inferPolicyReceiverAtOffset,
  policyReceiverMethods,
} from '../languages/policy-type-inference.js';
import {
  type InferredPolicyType,
  joinPolicyTypes,
  knownTagTypesForType,
  tagTypeNames,
  tagTypesForType,
} from '../languages/policy-type-info.js';
import {
  buildPolicyCompletions,
  buildPolicyHover,
  completionRange,
} from '../languages/schema-intelligence.js';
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
} as never;

const cedar = cedarWasmNode as unknown as {
  validate(call: { schema: unknown; policies: { staticPolicies: string } }): {
    type: string;
    validationErrors?: Array<{ error?: { message?: string } }>;
  };
};

/** Validation errors cedar-wasm reports for a policy/schema pair. */
function policyValidationErrors(schema: unknown, policy: string): string[] {
  const result = cedar.validate({ schema, policies: { staticPolicies: policy } });
  if (result.type !== 'success') return [`validate failed: ${JSON.stringify(result)}`];
  return (result.validationErrors ?? []).map((issue) => issue.error?.message ?? 'validation error');
}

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

// Scope/narrowing fixture: `read` is a group with a child action, `admin`
// applies to two principal types (one untagged), and each action contributes
// distinct context/attribute shape.
const scopeModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      User: {
        shape: {
          type: 'Record',
          attributes: {
            shared: { type: 'String' },
            userOnly: { type: 'String' },
            opt: { type: 'Long', required: false },
          },
        },
        tags: { type: 'String' },
      },
      Admin: {
        shape: {
          type: 'Record',
          attributes: {
            shared: { type: 'String' },
            adminOnly: { type: 'String' },
          },
        },
        tags: { type: 'Long' },
      },
      NoTag: {
        shape: { type: 'Record', attributes: { shared: { type: 'String' } } },
      },
      Photo: {
        shape: {
          type: 'Record',
          attributes: {
            shared: { type: 'String' },
            photoOnly: { type: 'String' },
          },
        },
      },
      Doc: {
        shape: {
          type: 'Record',
          attributes: {
            shared: { type: 'String' },
            docOnly: { type: 'String' },
          },
        },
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
            attributes: {
              sharedCtx: { type: 'Long' },
              readCtx: { type: 'Long' },
            },
          },
        },
      },
      readChild: {
        memberOf: [{ id: 'read' }],
        appliesTo: {
          principalTypes: ['Admin'],
          resourceTypes: ['Doc'],
          context: {
            type: 'Record',
            attributes: {
              sharedCtx: { type: 'Long' },
              childCtx: { type: 'Long' },
            },
          },
        },
      },
      admin: {
        appliesTo: {
          principalTypes: ['Admin', 'NoTag'],
          resourceTypes: ['Photo'],
          context: {
            type: 'Record',
            attributes: {
              sharedCtx: { type: 'Long' },
              adminCtx: { type: 'Long' },
            },
          },
        },
      },
    },
  },
});

// Two entity types an action applies to: attributes must exist on both with
// the same type; `required` holds only when required on every type.
const intersectionModel = normalizeCedarSchema({
  App: {
    entityTypes: {
      A: {
        shape: {
          type: 'Record',
          attributes: {
            same: { type: 'String' },
            optional: { type: 'String', required: false },
            typed: { type: 'String' },
          },
        },
      },
      B: {
        shape: {
          type: 'Record',
          attributes: {
            same: { type: 'String' },
            optional: { type: 'String' },
            typed: { type: 'Long' },
          },
        },
      },
    },
    actions: {
      both: {
        appliesTo: {
          principalTypes: ['A', 'B'],
          resourceTypes: ['A', 'B'],
        },
      },
    },
  },
});

// Action groups: `emptyGroup` has no appliesTo and `halfGroup` has a half-empty
// appliesTo, so neither is request-applicable; only their descendants
// (`child`, `halfChild`) contribute attributes, context, and tag types.
const groupSchema = {
  App: {
    entityTypes: {
      User: {
        shape: {
          type: 'Record',
          attributes: { shared: { type: 'String' }, userOnly: { type: 'String' } },
        },
        tags: { type: 'String' },
      },
      Admin: {
        shape: {
          type: 'Record',
          attributes: { shared: { type: 'String' }, adminOnly: { type: 'String' } },
        },
        tags: { type: 'Long' },
      },
      Photo: {
        shape: {
          type: 'Record',
          attributes: { shared: { type: 'String' }, photoOnly: { type: 'String' } },
        },
      },
      Doc: {
        shape: {
          type: 'Record',
          attributes: { shared: { type: 'String' }, docOnly: { type: 'String' } },
        },
      },
    },
    actions: {
      emptyGroup: {},
      child: {
        memberOf: [{ id: 'emptyGroup' }],
        appliesTo: {
          principalTypes: ['Admin'],
          resourceTypes: ['Doc'],
          context: {
            type: 'Record',
            attributes: { childCtx: { type: 'Long' }, sharedCtx: { type: 'Long' } },
          },
        },
      },
      sibling: {
        appliesTo: {
          principalTypes: ['Admin'],
          resourceTypes: ['Photo'],
          context: {
            type: 'Record',
            attributes: { siblingCtx: { type: 'Long' }, sharedCtx: { type: 'Long' } },
          },
        },
      },
      halfGroup: { appliesTo: { principalTypes: ['User'], resourceTypes: [] } },
      halfChild: {
        memberOf: [{ id: 'halfGroup' }],
        appliesTo: {
          principalTypes: ['Admin'],
          resourceTypes: ['Doc'],
          context: {
            type: 'Record',
            attributes: { childCtx: { type: 'Long' }, sharedCtx: { type: 'Long' } },
          },
        },
      },
    },
  },
};
const groupModel = normalizeCedarSchema(groupSchema);

// Escaped ids and enum values exercise policy string-content escaping.
const escapedSchema = {
  App: {
    entityTypes: {
      Group: { enum: ['a"b', 'x\\y'] },
      User: { shape: { type: 'Record', attributes: {} } },
      Photo: { shape: { type: 'Record', attributes: {} } },
    },
    actions: {
      'a"b': { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } },
      'c\\d': { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } },
    },
  },
};
const escapedModel = normalizeCedarSchema(escapedSchema);

// Root-namespace schema: `read` is a root action (`Action::"read"`).
const rootActionModel = normalizeCedarSchema({
  '': {
    entityTypes: {
      User: { shape: { type: 'Record', attributes: {} } },
      Photo: { shape: { type: 'Record', attributes: {} } },
    },
    actions: { read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } } },
  },
});

function completionLabels(textWithCursor: string): string[] {
  const { text, offset } = at(textWithCursor);
  return buildPolicyCompletions(model, text, offset, range, kinds).map((item) =>
    typeof item.label === 'string' ? item.label : item.label.label,
  );
}

function labelsFor(schemaModel: typeof model, textWithCursor: string): string[] {
  const { text, offset } = at(textWithCursor);
  return buildPolicyCompletions(schemaModel, text, offset, range, kinds).map((item) =>
    typeof item.label === 'string' ? item.label : item.label.label,
  );
}

function itemsFor(schemaModel: typeof model, textWithCursor: string) {
  const { text, offset } = at(textWithCursor);
  return buildPolicyCompletions(schemaModel, text, offset, range, kinds);
}

/** Minimal subsequence simulation of Monaco's completion filterText matching. */
function filterMatches(
  item: ReturnType<typeof buildPolicyCompletions>[number],
  typedWord: string,
): boolean {
  const label = typeof item.label === 'string' ? item.label : item.label.label;
  const filter = String(item.filterText ?? label).toLowerCase();
  let index = 0;
  for (const char of typedWord.toLowerCase()) {
    index = filter.indexOf(char, index);
    if (index === -1) return false;
    index += 1;
  }
  return true;
}

function hoverAt(schemaModel: typeof model, textWithCursor: string) {
  const { text, offset } = at(textWithCursor);
  return buildPolicyHover(schemaModel, text, offset, text, 1, offset + 1);
}

function hoverValue(hover: ReturnType<typeof hoverAt>): string {
  return String(hover?.contents[0]?.value ?? '');
}

function rangeAt(textWithCursor: string) {
  const { text, offset } = at(textWithCursor);
  const before = text.slice(0, offset);
  const word = /[A-Za-z0-9_$]*$/.exec(before)?.[0] ?? '';
  const position = { lineNumber: 1, column: offset + 1 };
  const model = {
    getWordUntilPosition: () => ({
      word,
      startColumn: offset - word.length + 1,
      endColumn: offset + 1,
    }),
  };
  return {
    text,
    offset,
    range: completionRange(
      model as never,
      position,
      text,
      offset,
      getCedarCompletionContext(text, offset),
    ),
  };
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
    ).toEqual(['age', 'department', 'hasTag']);
    expect(
      completionLabels(
        'permit(principal, action == App::Action::"read", resource) when { resource.‸',
      ),
    ).toEqual(['caption', 'hasTag']);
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

  it('uses validator-safe action scope semantics (== exact, in/unconstrained intersection)', () => {
    const read = 'permit(principal, action == App::Action::"read", resource) when { ';
    expect(labelsFor(scopeModel, `${read}principal.‸`)).toEqual([
      'opt',
      'shared',
      'userOnly',
      'hasTag',
    ]);
    expect(labelsFor(scopeModel, `${read}context.‸`)).toEqual(['readCtx', 'sharedCtx']);
    expect(labelsFor(scopeModel, `${read}resource.‸`)).toEqual(['photoOnly', 'shared', 'hasTag']);

    // `in read` expands to read + readChild: only attributes common to User
    // and Admin (and to Photo and Doc) are valid for every possible request.
    const inRead = 'permit(principal, action in App::Action::"read", resource) when { ';
    expect(labelsFor(scopeModel, `${inRead}principal.‸`)).toEqual(['shared', 'hasTag']);
    expect(labelsFor(scopeModel, `${inRead}context.‸`)).toEqual(['sharedCtx']);
    expect(labelsFor(scopeModel, `${inRead}resource.‸`)).toEqual(['shared', 'hasTag']);

    const inMixed =
      'permit(principal, action in [App::Action::"read", App::Action::"admin"], resource) when { ';
    expect(labelsFor(scopeModel, `${inMixed}principal.‸`)).toEqual(['shared', 'hasTag']);
    expect(labelsFor(scopeModel, `${inMixed}context.‸`)).toEqual(['sharedCtx']);
    expect(labelsFor(scopeModel, `${inMixed}resource.‸`)).toEqual(['shared', 'hasTag']);

    const readChild = 'permit(principal, action == App::Action::"readChild", resource) when { ';
    expect(labelsFor(scopeModel, `${readChild}principal.‸`)).toEqual([
      'adminOnly',
      'shared',
      'hasTag',
    ]);
    expect(labelsFor(scopeModel, `${readChild}context.‸`)).toEqual(['childCtx', 'sharedCtx']);
    expect(labelsFor(scopeModel, `${readChild}resource.‸`)).toEqual([
      'docOnly',
      'shared',
      'hasTag',
    ]);

    const admin = 'permit(principal, action == App::Action::"admin", resource) when { ';
    // Admin and NoTag only share `shared`; NoTag has no tags but `hasTag` is
    // valid on any entity, while `getTag` needs a single common tag type.
    expect(labelsFor(scopeModel, `${admin}principal.‸`)).toEqual(['shared', 'hasTag']);
    expect(labelsFor(scopeModel, `${admin}context.‸`)).toEqual(['adminCtx', 'sharedCtx']);

    // No action clause: intersection across every request-applicable action.
    const unconstrained = 'permit(principal, action, resource) when { ';
    expect(labelsFor(scopeModel, `${unconstrained}principal.‸`)).toEqual(['shared', 'hasTag']);
    expect(labelsFor(scopeModel, `${unconstrained}context.‸`)).toEqual(['sharedCtx']);
    expect(labelsFor(scopeModel, `${unconstrained}resource.‸`)).toEqual(['shared', 'hasTag']);

    // Unresolvable action clauses must not fall back to all actions.
    for (const actionClause of [
      'action == Action::"read"',
      'action == App::Action::"missing"',
      'action in App::Action::"missing"',
      'action in []',
      'action in [App::Action::"read", App::Action::"missing"]',
    ]) {
      const policy = `permit(principal, ${actionClause}, resource) when { `;
      expect(labelsFor(scopeModel, `${policy}principal.‸`)).toEqual([]);
      expect(labelsFor(scopeModel, `${policy}context.‸`)).toEqual([]);
      expect(labelsFor(scopeModel, `${policy}resource.‸`)).toEqual([]);
      // Unresolvable action constraints always yield an empty action list, so
      // the attribute/context consumers can gate on `actions.length` alone.
      const scopeText = `permit(principal, ${actionClause}, resource) when { true };`;
      const scope = resolvePolicyScope(scopeModel, scopeText, scopeText.length);
      expect(scope.actions).toEqual([]);
    }

    // Both `==` and `in` constraints intersect their clause sets.
    const both =
      'permit(principal, action == App::Action::"read", action in App::Action::"read", resource) when { ';
    expect(labelsFor(scopeModel, `${both}context.‸`)).toEqual(['readCtx', 'sharedCtx']);
    const conflicting =
      'permit(principal, action == App::Action::"readChild", action in App::Action::"admin", resource) when { ';
    expect(labelsFor(scopeModel, `${conflicting}context.‸`)).toEqual([]);
  });

  it('narrows principal/resource types for scope is clauses and when guards', () => {
    // Scope `is` narrows beyond the action's appliesTo types: `read` applies to
    // User, but `principal is App::Admin` makes Admin attributes validator-safe.
    const scopeIs =
      'permit(principal is App::Admin, action == App::Action::"read", resource) when { ';
    expect(labelsFor(scopeModel, `${scopeIs}principal.‸`)).toEqual([
      'adminOnly',
      'shared',
      'hasTag',
    ]);
    // Context narrowing still follows the action scope.
    expect(labelsFor(scopeModel, `${scopeIs}context.‸`)).toEqual(['readCtx', 'sharedCtx']);

    const resourceIs =
      'permit(principal, action == App::Action::"read", resource is App::Doc) when { ';
    expect(labelsFor(scopeModel, `${resourceIs}resource.‸`)).toEqual([
      'docOnly',
      'shared',
      'hasTag',
    ]);

    // Without an action clause, `is` still narrows to the named type.
    expect(
      labelsFor(scopeModel, 'permit(principal is App::Admin, action, resource) when { principal.‸'),
    ).toEqual(['adminOnly', 'shared', 'hasTag']);

    // Unknown / conflicting `is` types leave no safe attributes.
    expect(
      labelsFor(
        scopeModel,
        'permit(principal is App::Nope, action == App::Action::"read", resource) when { principal.‸',
      ),
    ).toEqual([]);
    expect(
      labelsFor(
        scopeModel,
        'permit(principal is App::Admin, action == App::Action::"read", resource) when { principal is App::User && principal.‸',
      ),
    ).toEqual([]);

    // `principal is X && principal.` narrows within the same condition.
    const guard =
      'permit(principal, action == App::Action::"read", resource) when { principal is App::Admin && principal.‸';
    expect(labelsFor(scopeModel, guard)).toEqual(['adminOnly', 'shared', 'hasTag']);

    // A guard also narrows against a different action appliesTo set.
    const guardAdminAction =
      'permit(principal, action == App::Action::"admin", resource) when { principal is App::User && principal.‸';
    expect(labelsFor(scopeModel, guardAdminAction)).toEqual([
      'opt',
      'shared',
      'userOnly',
      'hasTag',
    ]);

    // A guard in an `||` operand does not narrow.
    const orGuard =
      'permit(principal, action == App::Action::"read", resource) when { principal is App::Admin || principal.‸';
    expect(labelsFor(scopeModel, orGuard)).toEqual(['opt', 'shared', 'userOnly', 'hasTag']);

    const resourceGuard =
      'permit(principal, action == App::Action::"read", resource) when { resource is App::Doc && resource.‸';
    expect(labelsFor(scopeModel, resourceGuard)).toEqual(['docOnly', 'shared', 'hasTag']);

    // `if` conditions and earlier `when` clauses narrow too. `hasTag` is valid
    // on any entity; `getTag` needs a guard plus a single common tag type.
    expect(
      labelsFor(scopeModel, 'permit(principal is App::NoTag, action, resource) when { principal.‸'),
    ).toEqual(['shared', 'hasTag']);
    expect(
      labelsFor(
        scopeModel,
        'permit(principal, action == App::Action::"admin", resource) when { principal is App::Admin && principal.‸',
      ),
    ).toEqual(['adminOnly', 'shared', 'hasTag']);
    expect(
      labelsFor(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { if principal is App::Admin then principal.‸ == 1 else false }',
      ),
    ).toEqual(['adminOnly', 'shared', 'hasTag']);
    expect(
      labelsFor(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { if principal is App::Admin then false else principal.‸ == 1 }',
      ),
    ).toEqual(['opt', 'shared', 'userOnly', 'hasTag']);
    expect(
      labelsFor(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { principal is App::Admin } when { principal.‸',
      ),
    ).toEqual(['adminOnly', 'shared', 'hasTag']);
    expect(
      labelsFor(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { principal is App::Admin } unless { principal.‸',
      ),
    ).toEqual(['adminOnly', 'shared', 'hasTag']);
  });

  it('ignores non-request-applicable action groups in intersections', () => {
    // `emptyGroup` has no appliesTo: `action in emptyGroup` applies only to
    // its request-applicable descendant `child` (Admin/Doc, childCtx/sharedCtx).
    const inEmpty = 'permit(principal, action in App::Action::"emptyGroup", resource) when { ';
    expect(labelsFor(groupModel, `${inEmpty}principal.‸`)).toEqual([
      'adminOnly',
      'shared',
      'hasTag',
    ]);
    expect(labelsFor(groupModel, `${inEmpty}context.‸`)).toEqual(['childCtx', 'sharedCtx']);
    expect(labelsFor(groupModel, `${inEmpty}resource.‸`)).toEqual(['docOnly', 'shared', 'hasTag']);
    expect(labelsFor(groupModel, `${inEmpty}principal.hasTag("x") && principal.‸`)).toEqual([
      'adminOnly',
      'shared',
      'hasTag',
      'getTag',
    ]);

    // `action == emptyGroup` has no request-applicable target: no suggestions.
    const emptyEq = 'permit(principal, action == App::Action::"emptyGroup", resource) when { ';
    for (const variable of ['principal', 'context', 'resource']) {
      expect(labelsFor(groupModel, `${emptyEq}${variable}.‸`)).toEqual([]);
    }

    // Half-empty appliesTo is not request-applicable either: only `halfChild`
    // (Admin/Doc) applies, and halfGroup's User type does not pollute the
    // principal intersection.
    const inHalf = 'permit(principal, action in App::Action::"halfGroup", resource) when { ';
    expect(labelsFor(groupModel, `${inHalf}principal.‸`)).toEqual([
      'adminOnly',
      'shared',
      'hasTag',
    ]);
    expect(labelsFor(groupModel, `${inHalf}context.‸`)).toEqual(['childCtx', 'sharedCtx']);
    expect(labelsFor(groupModel, `${inHalf}resource.‸`)).toEqual(['docOnly', 'shared', 'hasTag']);
    expect(
      labelsFor(
        groupModel,
        'permit(principal, action == App::Action::"halfGroup", resource) when { principal.‸',
      ),
    ).toEqual([]);

    // Unconstrained policies intersect only request-applicable actions:
    // child (Admin/Doc), sibling (Admin/Photo), halfChild (Admin/Doc).
    const unconstrained = 'permit(principal, action, resource) when { ';
    expect(labelsFor(groupModel, `${unconstrained}principal.‸`)).toEqual([
      'adminOnly',
      'shared',
      'hasTag',
    ]);
    expect(labelsFor(groupModel, `${unconstrained}context.‸`)).toEqual(['sharedCtx']);
    expect(labelsFor(groupModel, `${unconstrained}resource.‸`)).toEqual(['shared', 'hasTag']);

    // Oracle: every suggested shape validates; an attribute from the excluded
    // group shape does not.
    const validPolicies = [
      'permit(principal, action in App::Action::"emptyGroup", resource) when { principal.adminOnly == principal.adminOnly };',
      'permit(principal, action in App::Action::"emptyGroup", resource) when { context.childCtx == context.childCtx };',
      'permit(principal, action in App::Action::"emptyGroup", resource) when { resource.docOnly == resource.docOnly };',
      'permit(principal, action in App::Action::"emptyGroup", resource) when { principal.hasTag("x") };',
      'permit(principal, action in App::Action::"emptyGroup", resource) when { principal.hasTag("x") && principal.getTag("x") == principal.getTag("x") };',
      'permit(principal, action in App::Action::"halfGroup", resource) when { context.childCtx == context.childCtx };',
      'permit(principal, action, resource) when { context.sharedCtx == context.sharedCtx };',
      'permit(principal, action, resource) when { principal.adminOnly == principal.adminOnly };',
    ];
    for (const policy of validPolicies) {
      expect(policyValidationErrors(groupSchema, policy), policy).toEqual([]);
    }
    expect(
      policyValidationErrors(
        groupSchema,
        'permit(principal, action in App::Action::"emptyGroup", resource) when { resource.photoOnly == resource.photoOnly };',
      ),
    ).not.toEqual([]);
  });

  it('filters legacy scope action lists to request-applicable actions', () => {
    const actionById = (id: string) => {
      const action = groupModel.actions.find((candidate) => candidate.id === id);
      expect(action, id).toBeDefined();
      return action!;
    };
    // A group-only list has no request-applicable target: consumers gate on
    // `actions.length === 0`, so no actions are reported.
    expect(policyScopeForActions(groupModel, [actionById('emptyGroup')])).toEqual({
      actions: [],
      principalTypes: [],
      resourceTypes: [],
    });
    expect(policyScopeForActions(groupModel, [actionById('halfGroup')]).actions).toEqual([]);
    // Mixed lists keep only request-applicable actions.
    expect(
      policyScopeForActions(groupModel, [
        actionById('emptyGroup'),
        actionById('halfGroup'),
        actionById('child'),
      ]).actions.map((action) => action.id),
    ).toEqual(['child']);
    // An empty list remains unconstrained and matches resolvePolicyScope's
    // unconstrained action set.
    const unconstrained = 'permit(principal, action, resource) when { true };';
    expect(policyScopeForActions(groupModel, []).actions).toEqual(
      resolvePolicyScope(groupModel, unconstrained, unconstrained.length).actions,
    );
    expect(policyScopeForActions(groupModel, []).actions.map((action) => action.id)).toEqual([
      'child',
      'halfChild',
      'sibling',
    ]);
  });

  it('escapes action ids and enum EIDs in completion insertions', () => {
    // In-string action completion keeps raw schema ids as visible labels and
    // filterText (matching the schema editor), while insertText carries the
    // escaped string content so accepting an item still produces a valid policy.
    const inStringActions = itemsFor(escapedModel, 'permit(principal, action == App::Action::"‸');
    expect(inStringActions.map((item) => item.label)).toEqual(['a"b', 'c\\d']);
    expect(inStringActions.map((item) => item.filterText)).toEqual(['a"b', 'c\\d']);
    expect(inStringActions.map((item) => item.insertText)).toEqual(['a\\"b', 'c\\\\d']);
    for (const item of inStringActions) {
      // The raw id remains filterable when typed as it appears in the schema.
      expect(filterMatches(item, String(item.label))).toBe(true);
      const policy = `permit(principal, action == App::Action::"${String(item.insertText)}", resource);`;
      expect(policyValidationErrors(escapedSchema, policy), policy).toEqual([]);
    }
    const backslashAction = inStringActions.find((item) => item.label === 'c\\d');
    expect(backslashAction).toBeDefined();
    expect(backslashAction?.filterText).toBe('c\\d');
    expect(backslashAction?.insertText).toBe('c\\\\d');
    expect(filterMatches(backslashAction!, 'c\\d')).toBe(true);

    // Outside strings the whole UID is constructed with an escaped quoted id;
    // the full escaped UID stays the label and filterText.
    const outsideActions = itemsFor(escapedModel, 'permit(principal, action == App::‸');
    expect(outsideActions.map((item) => item.label)).toEqual([
      'App::Action::"a\\"b"',
      'App::Action::"c\\\\d"',
    ]);
    expect(outsideActions.map((item) => item.filterText)).toEqual([
      'App::Action::"a\\"b"',
      'App::Action::"c\\\\d"',
    ]);
    expect(outsideActions.map((item) => item.insertText)).toEqual([
      'App::Action::"a\\"b"',
      'App::Action::"c\\\\d"',
    ]);
    for (const item of outsideActions) {
      const policy = `permit(principal, action == ${String(item.insertText)}, resource);`;
      expect(policyValidationErrors(escapedSchema, policy), policy).toEqual([]);
    }

    // In-string enum EIDs keep the readable label but insert escaped content.
    const inStringEnums = itemsFor(escapedModel, 'permit(principal == App::Group::"‸');
    expect(inStringEnums.map((item) => item.label)).toEqual(['a"b', 'x\\y']);
    expect(inStringEnums.map((item) => item.insertText)).toEqual(['a\\"b', 'x\\\\y']);
    // In-string enum items share the enum docs and detail wording used by
    // full enum UID items (via `enumValueMarkdown`).
    expect(inStringEnums.map((item) => item.detail)).toEqual([
      'enum value for App::Group',
      'enum value for App::Group',
    ]);
    for (const item of inStringEnums) {
      const docs =
        typeof item.documentation === 'string'
          ? item.documentation
          : (item.documentation?.value ?? '');
      expect(docs).toContain('**Enum value**');
      expect(docs).toContain('Entity type: `App::Group`');
      expect(docs).toContain('Values:');
    }
    for (const item of inStringEnums) {
      const policy = `permit(principal == App::Group::"${String(item.insertText)}", action, resource);`;
      expect(policyValidationErrors(escapedSchema, policy), policy).toEqual([]);
    }

    // Full enum UID items are escaped as well.
    const enumUids = itemsFor(escapedModel, 'permit(principal == ‸').filter((item) =>
      String(item.label).startsWith('App::Group::'),
    );
    expect(enumUids.map((item) => item.insertText)).toEqual([
      'App::Group::"a\\"b"',
      'App::Group::"x\\\\y"',
    ]);
    for (const item of enumUids) {
      const policy = `permit(principal == ${String(item.insertText)}, action, resource);`;
      expect(policyValidationErrors(escapedSchema, policy), policy).toEqual([]);
    }

    // Non-enum entity UIDs insert a balanced empty UID, so accepting the item
    // is valid Cedar immediately (no closing quote needs to be typed).
    const userUid = itemsFor(escapedModel, 'permit(principal in ‸').find(
      (item) => item.label === 'App::User',
    );
    expect(userUid?.insertText).toBe('App::User::""');
    const userUidPolicy = `permit(principal in ${String(userUid?.insertText)}, action, resource);`;
    expect(policyValidationErrors(escapedSchema, userUidPolicy), userUidPolicy).toEqual([]);
  });

  it('computes namespace-prefix completion ranges without crossing lines', () => {
    const single = 'permit(principal, action, resource) when { principal is App:: ';
    const singleContext = getCedarCompletionContext(single, single.length);
    expect(singleContext).toEqual({ kind: 'entity-type' });
    expect(
      completionRange(
        { getWordUntilPosition: () => ({ word: '', startColumn: 63, endColumn: 63 }) } as never,
        { lineNumber: 1, column: 63 },
        single,
        single.length,
        singleContext,
      ),
    ).toEqual({ startLineNumber: 1, startColumn: 57, endLineNumber: 1, endColumn: 63 });

    // Trailing spaces after `::` are included in the replaced prefix.
    const spaces = 'permit(principal is App::   ';
    expect(
      completionRange(
        { getWordUntilPosition: () => ({ word: '', startColumn: 29, endColumn: 29 }) } as never,
        { lineNumber: 1, column: 29 },
        spaces,
        spaces.length,
        getCedarCompletionContext(spaces, spaces.length),
      ),
    ).toEqual({ startLineNumber: 1, startColumn: 21, endLineNumber: 1, endColumn: 29 });

    // A newline ends the prefix: the range stays on the current line.
    const multiline = 'permit(principal is App::\n  ';
    const multilineContext = getCedarCompletionContext(multiline, multiline.length);
    expect(multilineContext).toEqual({ kind: 'entity-type' });
    expect(
      completionRange(
        { getWordUntilPosition: () => ({ word: '', startColumn: 3, endColumn: 3 }) } as never,
        { lineNumber: 2, column: 3 },
        multiline,
        multiline.length,
        multilineContext,
      ),
    ).toEqual({ startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 3 });

    const multilineWord = 'permit(principal is App::\n  Us';
    expect(
      completionRange(
        { getWordUntilPosition: () => ({ word: 'Us', startColumn: 3, endColumn: 5 }) } as never,
        { lineNumber: 2, column: 5 },
        multilineWord,
        multilineWord.length,
        getCedarCompletionContext(multilineWord, multilineWord.length),
      ),
    ).toEqual({ startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 5 });
  });

  it('distinguishes scope operators, entity UIDs, and typed expression positions', () => {
    expect(labelsFor(scopeModel, 'permit(principal ‸')).toEqual(['is', 'in', '==', ',']);
    expect(labelsFor(scopeModel, 'permit(principal, action ‸')).toEqual(['in', '==', ',']);
    expect(labelsFor(scopeModel, 'permit(principal is App::User ‸')).toEqual(['in', ',']);
    expect(labelsFor(scopeModel, 'permit(principal in App::Color::"G1" ‸')).toEqual([',']);

    // The resource clause is last: `,` would add an invalid fourth clause.
    expect(labelsFor(scopeModel, 'permit(principal, action, resource ‸')).toEqual([
      'is',
      'in',
      '==',
    ]);
    expect(labelsFor(scopeModel, 'permit(principal is App::User, action, resource ‸')).toEqual([
      'is',
      'in',
      '==',
    ]);
    expect(labelsFor(scopeModel, 'permit(principal, action, resource is App::Photo ‸')).toEqual([
      'in',
    ]);
    expect(
      labelsFor(scopeModel, 'permit(principal, action, resource == App::Photo::"p" ‸'),
    ).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(principal, action, resource, ‸')).toEqual([]);
    // At/after the closing `)` the cursor is outside the scope, so no scope
    // operators (including `,`) are offered.
    const closedScope = at('permit(principal, action, resource)‸');
    expect(getCedarCompletionContext(closedScope.text, closedScope.offset)).toEqual({
      kind: 'expression',
    });
    expect(labelsFor(scopeModel, 'permit(principal, action, resource)‸')).not.toContain(',');

    // `is` positions take entity types; `in` / `==` take entity UIDs.
    const entityTypes = [
      'App::Admin',
      'App::Color',
      'App::Doc',
      'App::NoTag',
      'App::Photo',
      'App::User',
    ];
    expect(labelsFor(scopeModel, 'permit(principal is ‸')).toEqual(entityTypes);
    expect(labelsFor(scopeModel, 'permit(principal is App::‸')).toEqual(entityTypes);
    // The cursor may be inside the token or after `::` whitespace.
    expect(labelsFor(scopeModel, 'permit(principal is App::Us‸er')).toEqual(entityTypes);
    expect(labelsFor(scopeModel, 'permit(principal is App:: ‸')).toEqual(entityTypes);
    const entityUids = [
      'App::Admin',
      'App::Color::"red"',
      'App::Color::"blue"',
      'App::Doc',
      'App::NoTag',
      'App::Photo',
      'App::User',
    ];
    expect(labelsFor(scopeModel, 'permit(principal in ‸')).toEqual(entityUids);
    expect(labelsFor(scopeModel, 'permit(principal == ‸')).toEqual(entityUids);
    // Non-enum UID items are labeled by type name but still insert the open
    // qualified UID as a balanced empty UID.
    const userUid = itemsFor(scopeModel, 'permit(principal in ‸').find(
      (item) => item.label === 'App::User',
    );
    expect(userUid?.insertText).toBe('App::User::""');
    expect(userUid?.filterText).toBe('App::User');
    expect(
      parsePolicySet(`permit(principal in ${String(userUid?.insertText)}, action, resource);`)
        .errors,
    ).toEqual([]);
    // Scope lists are only legal for `action in [ ... ]`.
    expect(labelsFor(scopeModel, 'permit(principal in [‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(principal in [App::Group::"‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(principal is App::User in ‸')).toEqual(entityUids);
    expect(labelsFor(scopeModel, 'permit(principal in App::Color::"‸')).toEqual(['red', 'blue']);
    expect(labelsFor(scopeModel, 'permit(principal in App:: ‸')).toEqual(entityUids);

    // `is` never offers enum EIDs.
    expect(labelsFor(scopeModel, 'permit(principal is App::Color::"‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(principal is App::Color::"r‸')).toEqual([]);

    const actionItems = ['App::Action::"admin"', 'App::Action::"read"', 'App::Action::"readChild"'];
    expect(labelsFor(scopeModel, 'permit(principal, action == ‸')).toEqual(actionItems);
    expect(labelsFor(scopeModel, 'permit(principal, action in [‸')).toEqual(actionItems);
    expect(labelsFor(scopeModel, 'permit(principal, action == App::‸')).toEqual(actionItems);
    expect(labelsFor(scopeModel, 'permit(principal, action == App:: ‸')).toEqual(actionItems);
    // A trailing single `:` is mid-namespace (completion trigger), so names are
    // still offered instead of scope operators.
    expect(labelsFor(scopeModel, 'permit(principal is App:‸')).toEqual(entityTypes);
    expect(labelsFor(scopeModel, 'permit(principal in App:‸')).toEqual(entityUids);
    expect(labelsFor(scopeModel, 'permit(principal, action == App:‸')).toEqual(actionItems);
    expect(labelsFor(scopeModel, 'permit(principal, action in App:‸')).toEqual(actionItems);
    expect(labelsFor(scopeModel, 'permit(principal, action in [App:‸])')).toEqual(actionItems);
    // Cursor inside the variable completes names. A template slot completes
    // only the slot allowed for the current clause.
    expect(labelsFor(scopeModel, 'permit(pri‸ncipal')).toEqual(['principal', 'resource', 'action']);
    expect(labelsFor(scopeModel, 'permit(principal == ?‸')).toEqual(['principal']);
    expect(labelsFor(scopeModel, 'permit(principal == ?pri‸')).toEqual(['principal']);
    // The clause decides the allowed slot even when another name is typed.
    expect(labelsFor(scopeModel, 'permit(principal == ?resource‸')).toEqual(['principal']);
    expect(labelsFor(scopeModel, 'permit(principal, action, resource == ?‸')).toEqual(['resource']);
    expect(labelsFor(scopeModel, 'permit(principal, action, resource == ?res‸')).toEqual([
      'resource',
    ]);
    expect(labelsFor(scopeModel, 'permit(principal, action, resource == ?principal‸')).toEqual([
      'resource',
    ]);
    // Action clauses cannot contain a template slot.
    expect(labelsFor(scopeModel, 'permit(principal, action == ?‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(principal, action == ?a‸')).toEqual([]);
    // A template slot is never a list element: a `?` inside a principal,
    // resource, or action scope list must not insert `?principal`/`?resource`.
    expect(labelsFor(scopeModel, 'permit(principal in [?‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(principal in [?pri‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(resource in [?‸')).toEqual([]);
    expect(labelsFor(scopeModel, 'permit(action in [?‸')).toEqual([]);

    // Expression positions mirror the scope positions.
    const whenPrefix = 'permit(principal, action, resource) when { ';
    expect(labelsFor(scopeModel, `${whenPrefix}principal is ‸`)).toEqual([
      'App::Admin',
      'App::Color',
      'App::Doc',
      'App::NoTag',
      'App::Photo',
      'App::User',
    ]);
    expect(labelsFor(scopeModel, `${whenPrefix}principal is App::‸`)).toEqual([
      'App::Admin',
      'App::Color',
      'App::Doc',
      'App::NoTag',
      'App::Photo',
      'App::User',
    ]);
    expect(labelsFor(scopeModel, `${whenPrefix}action == ‸`)).toEqual(actionItems);
    expect(labelsFor(scopeModel, `${whenPrefix}action in [‸`)).toEqual(actionItems);
    expect(labelsFor(scopeModel, `${whenPrefix}action == App::‸`)).toEqual(actionItems);
    expect(labelsFor(scopeModel, `${whenPrefix}principal == ‸`)).toEqual(entityUids);
    expect(labelsFor(scopeModel, `${whenPrefix}principal in [‸`)).toEqual(entityUids);
    expect(labelsFor(scopeModel, `${whenPrefix}principal is App::User in ‸`)).toEqual(entityUids);
    expect(labelsFor(scopeModel, `${whenPrefix}principal == App::Color::"‸`)).toEqual([
      'red',
      'blue',
    ]);
    expect(labelsFor(scopeModel, `${whenPrefix}principal is App::Color::"‸`)).toEqual([]);
    // Trailing text after the cursor (an auto-inserted `}`) must not hide the
    // operand position; missing operands are error nodes and still complete
    // as UIDs/entity types rather than expression operators.
    expect(labelsFor(scopeModel, `${whenPrefix}principal == ‸ }`)).toEqual(entityUids);
    expect(labelsFor(scopeModel, `${whenPrefix}action == ‸ }`)).toEqual(actionItems);
    expect(labelsFor(scopeModel, `${whenPrefix}principal in ‸ }`)).toEqual(entityUids);
    expect(labelsFor(scopeModel, `${whenPrefix}action in ‸ }`)).toEqual(actionItems);
    expect(labelsFor(scopeModel, `${whenPrefix}principal is App:: ‸ }`)).toEqual(entityTypes);

    // Cursor before/on the operator is still operator position: expression
    // operators are offered instead of entity UID completions. Parenthesized
    // RHS operands are unwrapped, and a wrapper closed before the cursor is a
    // completed operand.
    for (const incomplete of [
      `${whenPrefix}principal‸ == }`,
      `${whenPrefix}principal ==‸ }`,
      `${whenPrefix}principal ‸== }`,
      `${whenPrefix}action ==‸ }`,
    ]) {
      expect(labelsFor(scopeModel, incomplete)).toContain('==');
      expect(labelsFor(scopeModel, incomplete)).not.toContain('App::Color::"red"');
    }
    expect(labelsFor(scopeModel, `${whenPrefix}principal == (‸`)).toEqual(entityUids);
    expect(labelsFor(scopeModel, `${whenPrefix}principal == (App::User::"a"‸)`)).toEqual(
      entityUids,
    );
    expect(labelsFor(scopeModel, `${whenPrefix}action == (App::Action::"read"‸)`)).toEqual(
      actionItems,
    );
    expect(labelsFor(scopeModel, `${whenPrefix}principal == (App::User::"a")‸`)).not.toContain(
      'App::Color::"red"',
    );

    // A guard does not turn `when { principal is ...` into expression soup.
    expect(labelsFor(scopeModel, `${whenPrefix}principal is App::User && principal is ‸`)).toEqual([
      'App::Admin',
      'App::Color',
      'App::Doc',
      'App::NoTag',
      'App::Photo',
      'App::User',
    ]);
    expect(labelsFor(scopeModel, `${whenPrefix}principal is App::User && principal.‸`)).toEqual([
      'opt',
      'shared',
      'userOnly',
      'hasTag',
    ]);

    // An auto-inserted closing `]` after the cursor must not hide the list.
    expect(labelsFor(scopeModel, 'permit(principal, action in [‸])')).toEqual(actionItems);
    expect(labelsFor(scopeModel, 'permit(principal, action in [App::Action::"read", ‸])')).toEqual(
      actionItems,
    );
    expect(labelsFor(scopeModel, `${whenPrefix}action in [‸]`)).toEqual(actionItems);
    expect(labelsFor(scopeModel, `${whenPrefix}action in [App::Action::"read", ‸]`)).toEqual(
      actionItems,
    );
    expect(labelsFor(scopeModel, `${whenPrefix}principal in [‸]`)).toEqual(entityUids);
  });

  it('replaces a partial operator fragment instead of appending to it', () => {
    const applyCompletion = (textWithCursor: string, label: string): string => {
      const { text, offset, range: itemRange } = rangeAt(textWithCursor);
      const item = buildPolicyCompletions(scopeModel, text, offset, itemRange, kinds).find(
        (candidate) => candidate.label === label,
      );
      expect(item, `${label} at ${textWithCursor}`).toBeDefined();
      const target = item!.range as typeof itemRange;
      expect(target.startLineNumber).toBe(target.endLineNumber);
      return (
        text.slice(0, target.startColumn - 1) +
        String(item!.insertText) +
        text.slice(target.endColumn - 1)
      );
    };

    // A single `=` is a partial `==`, not a completed operator: accepting `==`
    // must replace it, and two-character fragments (`!=`, `<=`, `>=`) replace
    // as a whole rather than leaving the leading character behind.
    expect(applyCompletion('permit(principal =‸', '==')).toBe('permit(principal ==');
    expect(applyCompletion('permit(principal = ‸', '==')).toBe('permit(principal ==');
    expect(applyCompletion('permit(principal, action =‸', '==')).toBe(
      'permit(principal, action ==',
    );
    expect(applyCompletion('permit(principal, action, resource) when { principal =‸', '==')).toBe(
      'permit(principal, action, resource) when { principal ==',
    );
    expect(applyCompletion('permit(principal !=‸', '==')).toBe('permit(principal ==');
    expect(applyCompletion('permit(principal <=‸', '==')).toBe('permit(principal ==');
    expect(applyCompletion('permit(principal >=‸', 'is')).toBe('permit(principal is');
    expect(applyCompletion('permit(principal, action, resource) when { principal <=‸', '==')).toBe(
      'permit(principal, action, resource) when { principal ==',
    );
    // A lone trailing `&` or `|` is a partial `&&`/`||` and is replaced as a
    // whole, so accepting `||` at `... &‸` yields `||` instead of `&||`.
    expect(
      applyCompletion('permit(principal, action, resource) when { context.a == 1 &‸', '||'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 ||');
    expect(
      applyCompletion('permit(principal, action, resource) when { context.a == 1 |‸', '&&'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 &&');
    expect(
      applyCompletion('permit(principal, action, resource) when { context.a == 1 & ‸', '||'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 ||');
    // A lone `&`/`|` after a non-operator character (not just a space) is still
    // a partial logical operator and is replaced.
    expect(
      applyCompletion('permit(principal, action, resource) when { (context.a == 1) &‸', '||'),
    ).toBe('permit(principal, action, resource) when { (context.a == 1) ||');
    // A lone `&`/`|` after a completed operator is still replaced, while the
    // completed operator before it is kept.
    expect(
      applyCompletion('permit(principal, action, resource) when { context.a == 1 && &‸', '||'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 && ||');
    expect(
      applyCompletion('permit(principal, action, resource) when { context.a == 1 || |‸', '&&'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 || &&');
    // Scope operator completions use the same fragment replacement.
    expect(applyCompletion('permit(principal |‸', 'in')).toBe('permit(principal in');
    expect(applyCompletion('permit(principal &‸', 'is')).toBe('permit(principal is');
    // Operator keywords (`in`, `is`, `has`, `like`) replace the same fragment.
    expect(applyCompletion('permit(principal, action, resource) when { principal =‸', 'in')).toBe(
      'permit(principal, action, resource) when { principal in',
    );
    // The shared operator keyword set drives operator completions: every
    // member is a keyword item and replaces the partial fragment, while a
    // non-operator keyword inserts at the cursor without eating the fragment.
    expect([...POLICY_OPERATOR_KEYWORDS]).toEqual(['is', 'in', 'has', 'like']);
    const keywordLabels = keywordItems(range, kinds).map((item) => item.label);
    expect(keywordLabels).toEqual(expect.arrayContaining([...POLICY_OPERATOR_KEYWORDS]));
    for (const keyword of POLICY_OPERATOR_KEYWORDS) {
      expect(
        applyCompletion('permit(principal, action, resource) when { principal =‸', keyword),
      ).toBe(`permit(principal, action, resource) when { principal ${keyword}`);
    }
    expect(applyCompletion('permit(principal, action, resource) when { principal =‸', 'true')).toBe(
      'permit(principal, action, resource) when { principal =true',
    );
    // Normal positions still offer `==` and insert it without replacing text.
    expect(labelsFor(scopeModel, 'permit(principal ‸')).toContain('==');
    expect(applyCompletion('permit(principal ‸', '==')).toBe('permit(principal ==');

    // Complete `&&`, `||`, and a lone `!` are not partial operator fragments:
    // accepting an operator inserts at the cursor instead of replacing them.
    const insertOnly = (textWithCursor: string, label: string): string => {
      const { text, offset, range: itemRange } = rangeAt(textWithCursor);
      const item = buildPolicyCompletions(scopeModel, text, offset, itemRange, kinds).find(
        (candidate) => candidate.label === label,
      );
      expect(item, `${label} at ${textWithCursor}`).toBeDefined();
      const target = item!.range as typeof itemRange;
      expect(target).toEqual({
        startLineNumber: 1,
        startColumn: offset + 1,
        endLineNumber: 1,
        endColumn: offset + 1,
      });
      return text.slice(0, offset) + String(item!.insertText) + text.slice(offset);
    };
    expect(
      insertOnly('permit(principal, action, resource) when { context.a == 1 && ‸ }', 'in'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 && in }');
    expect(
      insertOnly('permit(principal, action, resource) when { context.a == 1 &&‸ }', 'in'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 &&in }');
    expect(
      insertOnly('permit(principal, action, resource) when { context.a == 1 || ‸ }', 'in'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 || in }');
    expect(
      insertOnly('permit(principal, action, resource) when { context.a == 1 ||‸ }', 'in'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 ||in }');
    expect(
      insertOnly('permit(principal, action, resource) when { context.a == 1 &&‸ }', '=='),
    ).toBe('permit(principal, action, resource) when { context.a == 1 &&== }');
    expect(
      insertOnly('permit(principal, action, resource) when { context.a == 1 || ‸ }', '&&'),
    ).toBe('permit(principal, action, resource) when { context.a == 1 || && }');
    expect(insertOnly('permit(principal, action, resource) when { !‸ }', 'in')).toBe(
      'permit(principal, action, resource) when { !in }',
    );

    // CR-only documents resolve the fragment range against the last CR, not
    // across the whole file.
    const crText = 'permit(principal, action, resource) when { true };\rpermit(principal =';
    const crOffset = crText.length;
    const crItems = buildPolicyCompletions(
      scopeModel,
      crText,
      crOffset,
      { startLineNumber: 2, startColumn: 19, endLineNumber: 2, endColumn: 19 },
      kinds,
    );
    const crEqual = crItems.find((candidate) => candidate.label === '==');
    expect(crEqual).toBeDefined();
    expect(crEqual!.range).toEqual({
      startLineNumber: 2,
      startColumn: 18,
      endLineNumber: 2,
      endColumn: 19,
    });
    const crLineStart = crText.lastIndexOf('\r') + 1;
    const crApplied =
      crText.slice(0, crLineStart + 17) +
      String(crEqual!.insertText) +
      crText.slice(crLineStart + 18);
    expect(crApplied).toBe(
      'permit(principal, action, resource) when { true };\rpermit(principal ==',
    );
  });

  it('replaces the typed template slot name after ?', () => {
    const applyCompletion = (textWithCursor: string, label: string): string => {
      const { text, offset, range: itemRange } = rangeAt(textWithCursor);
      const item = buildPolicyCompletions(scopeModel, text, offset, itemRange, kinds).find(
        (candidate) => candidate.label === label,
      );
      expect(item, `${label} at ${textWithCursor}`).toBeDefined();
      const target = item!.range as typeof itemRange;
      return (
        text.slice(0, target.startColumn - 1) +
        String(item!.insertText) +
        text.slice(target.endColumn - 1)
      );
    };

    // The leading `?` stays and only the typed slot name is replaced.
    expect(applyCompletion('permit(principal == ?‸', 'principal')).toBe(
      'permit(principal == ?principal',
    );
    expect(applyCompletion('permit(principal == ?pri‸', 'principal')).toBe(
      'permit(principal == ?principal',
    );
    expect(applyCompletion('permit(principal, action, resource == ?res‸', 'resource')).toBe(
      'permit(principal, action, resource == ?resource',
    );
    // No slot item exists for an action clause.
    expect(itemsFor(scopeModel, 'permit(principal, action == ?‸')).toEqual([]);
  });

  it('memoizes scope resolution by model, text, and offset', () => {
    const text =
      'permit(principal, action == App::Action::"read", resource) when { principal.age == 1 };';
    const offset = text.indexOf('principal.age') + 8;
    const document = parsePolicySet(text);
    const first = resolvePolicyScope(scopeModel, text, offset, document);
    expect(first.actions.map((action) => action.id)).toEqual(['read']);
    expect(resolvePolicyScope(scopeModel, text, offset)).toBe(first);
    // A different offset or model at the same text must not reuse the entry.
    expect(resolvePolicyScope(scopeModel, text, offset + 1)).not.toBe(first);
    const rootScope = resolvePolicyScope(rootActionModel, text, offset);
    expect(rootScope.actions).toEqual([]);
  });

  it('falls back to scope variables/keywords without a schema and stays quiet elsewhere', () => {
    const scope = at('permit(‸');
    expect(
      buildPolicyCompletions(null, scope.text, scope.offset, range, kinds).map(
        (item) => item.label,
      ),
    ).toEqual(['principal', 'resource', 'action']);
    // Template slots are syntax-only and still work without a schema.
    const slot = at('permit(principal == ?‸');
    expect(
      buildPolicyCompletions(null, slot.text, slot.offset, range, kinds).map((item) => item.label),
    ).toEqual(['principal']);
    const actionSlot = at('permit(principal, action, resource == ?‸');
    expect(
      buildPolicyCompletions(null, actionSlot.text, actionSlot.offset, range, kinds).map(
        (item) => item.label,
      ),
    ).toEqual(['resource']);
    const noActionSlot = at('permit(principal, action == ?‸');
    expect(
      buildPolicyCompletions(null, noActionSlot.text, noActionSlot.offset, range, kinds),
    ).toEqual([]);
    const attr = at('permit(principal, action, resource) when { principal.‸');
    expect(buildPolicyCompletions(null, attr.text, attr.offset, range, kinds)).toEqual([]);
  });

  it('trims a typed namespace prefix in scope and expression name positions', () => {
    const expectTrimmed = (
      textWithCursor: string,
      prefix: string,
      expectedContext: ReturnType<typeof getCedarCompletionContext>['kind'],
    ) => {
      const { text, offset, range: result } = rangeAt(textWithCursor);
      expect(getCedarCompletionContext(text, offset).kind).toBe(expectedContext);
      expect(result).toEqual({
        startLineNumber: 1,
        startColumn: text.indexOf(prefix) + 1,
        endLineNumber: 1,
        endColumn: offset + 1,
      });
    };
    const expectUntrimmed = (textWithCursor: string) => {
      const { offset, range: result } = rangeAt(textWithCursor);
      expect(result.startColumn).toBe(offset + 1);
      expect(result.endColumn).toBe(offset + 1);
    };

    // Scope positions.
    expectTrimmed('permit(principal is App::‸', 'App::', 'entity-type');
    expectTrimmed('permit(principal is App::Us‸', 'App::', 'entity-type');
    expectTrimmed('permit(principal is App:‸', 'App:', 'entity-type');
    expectTrimmed('permit(principal is App:Us‸', 'App:', 'entity-type');
    expectTrimmed('permit(principal in App::‸', 'App::', 'entity-uid');
    expectTrimmed('permit(principal in App::User::‸', 'App::User::', 'entity-uid');
    expectTrimmed('permit(principal in App:‸', 'App:', 'entity-uid');
    expectTrimmed('permit(principal, action == App::‸', 'App::', 'action');
    expectTrimmed('permit(principal, action == App::Action‸', 'App::', 'action');
    expectTrimmed('permit(principal, action == App::Action::‸', 'App::Action::', 'action');
    expectTrimmed('permit(principal, action == App:‸', 'App:', 'action');

    // Expression positions (`when` condition).
    expectTrimmed(
      'permit(principal, action, resource) when { principal is App::‸',
      'App::',
      'entity-type',
    );
    expectTrimmed(
      'permit(principal, action, resource) when { principal is App::Us‸',
      'App::',
      'entity-type',
    );
    expectTrimmed('permit(principal, action, resource) when { action == App::‸', 'App::', 'action');
    expectTrimmed(
      'permit(principal, action, resource) when { action == App::Action‸',
      'App::',
      'action',
    );
    expectTrimmed(
      'permit(principal, action, resource) when { action == App::Action::‸',
      'App::Action::',
      'action',
    );
    expectTrimmed(
      'permit(principal, action, resource) when { principal in App::‸',
      'App::',
      'entity-uid',
    );
    expectTrimmed(
      'permit(principal, action, resource) when { principal in App::User::‸',
      'App::User::',
      'entity-uid',
    );
    expectTrimmed(
      'permit(principal, action, resource) when { principal == App::‸',
      'App::',
      'entity-uid',
    );

    // In-string action IDs and enum EIDs insert only the bare id, so the
    // string contents must not be treated as a namespace prefix.
    const inString = 'permit(principal, action == App::Action::"re‸';
    const stringRange = rangeAt(inString).range;
    expect(stringRange.startColumn).toBe(inString.replace('‸', '').lastIndexOf('re') + 1);
    expect(stringRange.endColumn).toBe(inString.indexOf('‸') + 1);
    expectUntrimmed('permit(principal == App::Color::"‸');

    // Template slot names replace only the typed word after `?`, keeping the
    // leading `?` in place.
    const slotText = 'permit(principal == ?pri';
    expect(rangeAt(`${slotText}‸`).range).toEqual({
      startLineNumber: 1,
      startColumn: slotText.lastIndexOf('pri') + 1,
      endLineNumber: 1,
      endColumn: slotText.length + 1,
    });
    expectUntrimmed('permit(principal == ?‸');

    // Non-qualified contexts are unaffected.
    expectUntrimmed('permit(principal ‸');
    expectUntrimmed('permit(principal is App::User ‸');
    expectUntrimmed(
      'permit(principal, action == App::Action::"read", resource) when { principal.‸',
    );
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
    // Entity type references in policies are absolute: `App::ip` resolves,
    // while the unqualified `ip` does not name a declared root entity type.
    const ipEntityLine = '  principal is App::ip,';
    const ipEntityPolicy = 'permit(principal is App::ip, action, resource);';
    const ipEntityHover = buildPolicyHover(
      ipEntityModel,
      ipEntityPolicy,
      ipEntityPolicy.indexOf('App::ip') + 4,
      ipEntityLine,
      1,
      ipEntityLine.indexOf('App::ip') + 4,
    );
    expect(String(ipEntityHover?.contents[0]?.value)).toContain('**Entity type**');
    expect(String(ipEntityHover?.contents[0]?.value)).not.toContain('Extension function');

    const bareIpLine = '  principal is ip,';
    const bareIpPolicy = 'permit(principal is ip, action, resource);';
    expect(
      buildPolicyHover(
        ipEntityModel,
        bareIpPolicy,
        bareIpPolicy.indexOf('is ip') + 4,
        bareIpLine,
        1,
        bareIpLine.indexOf('is ip') + 4,
      ),
    ).toBeNull();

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
    expect(atPolicy(`${prefix}principal.‸`)).toEqual(['profile', 'hasTag']);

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
    // Enum EID completion applies to UID positions (`==` / `in`).
    expect(atPolicy('permit(principal == App::Group::"‸')).toEqual(['G1', 'G2']);
    expect(atPolicy('permit(principal == App::Group::"G‸')).toEqual(['G1', 'G2']);
    expect(atPolicy('permit(principal in App::Group::"‸')).toEqual(['G1', 'G2']);
    // Principal/resource scope lists are invalid syntax; no EID items there.
    expect(atPolicy('permit(principal in [App::Group::"‸')).toEqual([]);
    expect(atPolicy('permit(principal == Group::"‸')).toEqual([]);

    // `principal is App::Group::"` is both a parse error (only an entity type
    // is valid after `is`) and must not offer enum EIDs.
    expect(atPolicy('permit(principal is App::Group::"‸')).toEqual([]);
    expect(atPolicy('permit(principal is App::Group::"G‸')).toEqual([]);

    const eidLine = '  principal == App::Group::"G1",';
    const eidPolicy = 'permit(principal == App::Group::"G1", action, resource);';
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

    // An EID outside the enum is not a declared enum value.
    const invalidEidLine = '  principal == App::Group::"G9",';
    const invalidEidPolicy = 'permit(principal == App::Group::"G9", action, resource);';
    expect(
      buildPolicyHover(
        enumModel,
        invalidEidPolicy,
        invalidEidPolicy.indexOf('G9') + 1,
        invalidEidLine,
        1,
        invalidEidLine.indexOf('G9') + 1,
      ),
    ).toBeNull();

    // `is` takes an entity type, not an entity UID; no enum docs are shown.
    const isEidLine = '  principal is App::Group::"G1",';
    const isEidPolicy = 'permit(principal is App::Group::"G1", action, resource);';
    expect(
      buildPolicyHover(
        enumModel,
        isEidPolicy,
        isEidPolicy.indexOf('G1') + 1,
        isEidLine,
        1,
        isEidLine.indexOf('G1') + 1,
      ),
    ).toBeNull();

    const bareEidLine = '  principal == Group::"G1",';
    const bareEidPolicy = 'permit(principal == Group::"G1", action, resource);';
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

    // Action UIDs are absolute as well: a root `Action::"Read"` does not match
    // the namespaced `App::Action::"Read"`.
    const rootActionLine = '  action == Action::"Read",';
    const rootActionPolicy = 'permit(principal, action == Action::"Read", resource);';
    expect(
      buildPolicyHover(
        enumModel,
        rootActionPolicy,
        rootActionPolicy.indexOf('Read') + 1,
        rootActionLine,
        1,
        rootActionLine.indexOf('Read') + 1,
      ),
    ).toBeNull();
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

  it('suggests hasTag on any entity and gates getTag on guards and tag types', () => {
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
    const prefix = 'permit(principal, action == App::Action::"read", resource) when { ';
    const labelsForTags = (textWithCursor: string) => {
      const { text, offset } = at(textWithCursor);
      return buildPolicyCompletions(tagModel, text, offset, range, kinds).map((item) =>
        typeof item.label === 'string' ? item.label : item.label.label,
      );
    };
    // `getTag` is not safe without a matching hasTag guard.
    expect(labelsForTags(`${prefix}principal.‸`)).toEqual(['department', 'hasTag']);
    expect(labelsForTags(`${prefix}resource.‸`)).toEqual(['hasTag']);
    // A guard for the same receiver enables `getTag`.
    expect(labelsForTags(`${prefix}principal.hasTag("x") && principal.‸`)).toEqual([
      'department',
      'hasTag',
      'getTag',
    ]);
    expect(labelsForTags(`${prefix}resource.hasTag("x") && resource.‸`)).toEqual([
      'hasTag',
      'getTag',
    ]);
    // A guard for a different receiver does not.
    expect(labelsForTags(`${prefix}principal.hasTag("x") && resource.‸`)).toEqual(['hasTag']);
    expect(labelsForTags(`${prefix}context.‸`)).not.toContain('hasTag');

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

    const bareGetTagPolicy =
      'permit(principal, action == App::Action::"read", resource) when { resource.getTag("foo") == 1 };';
    expect(
      buildPolicyHover(
        tagModel,
        bareGetTagPolicy,
        bareGetTagPolicy.indexOf('getTag') + 1,
        bareGetTagPolicy,
        1,
        bareGetTagPolicy.indexOf('getTag') + 1,
      ),
    ).toBeNull();

    const guardedGetTagPolicy =
      'permit(principal, action == App::Action::"read", resource) when { resource.hasTag("foo") && resource.getTag("foo") == 1 };';
    const resourceHover = buildPolicyHover(
      tagModel,
      guardedGetTagPolicy,
      guardedGetTagPolicy.indexOf('getTag') + 1,
      guardedGetTagPolicy,
      1,
      guardedGetTagPolicy.indexOf('getTag') + 1,
    );
    expect(String(resourceHover?.contents[0]?.value)).toContain('getTag');
    expect(String(resourceHover?.contents[0]?.value)).toContain('Long');

    // The guard key must match the `getTag` key.
    const mismatchedKeyPolicy =
      'permit(principal, action == App::Action::"read", resource) when { resource.hasTag("foo") && resource.getTag("bar") == 1 };';
    expect(
      buildPolicyHover(
        tagModel,
        mismatchedKeyPolicy,
        mismatchedKeyPolicy.indexOf('getTag') + 1,
        mismatchedKeyPolicy,
        1,
        mismatchedKeyPolicy.indexOf('getTag') + 1,
      ),
    ).toBeNull();

    // A literal matching key remains safe for the principal receiver.
    const matchedPrincipalPolicy =
      'permit(principal, action == App::Action::"read", resource) when { principal.hasTag("foo") && principal.getTag("foo") == "x" };';
    const matchedPrincipalHover = buildPolicyHover(
      tagModel,
      matchedPrincipalPolicy,
      matchedPrincipalPolicy.indexOf('getTag') + 1,
      matchedPrincipalPolicy,
      1,
      matchedPrincipalPolicy.indexOf('getTag') + 1,
    );
    expect(String(matchedPrincipalHover?.contents[0]?.value)).toContain('getTag');
    expect(String(matchedPrincipalHover?.contents[0]?.value)).toContain('String');

    // A non-literal key is unknown/unverifiable: a literal hasTag guard cannot
    // prove it, so `getTag` must not be reported as safe.
    for (const getTagCall of ['principal.getTag(k)', 'principal.getTag(principal.department)']) {
      const dynamicKeyPolicy = `permit(principal, action == App::Action::"read", resource) when { principal.hasTag("a") && ${getTagCall} == "x" };`;
      expect(
        buildPolicyHover(
          tagModel,
          dynamicKeyPolicy,
          dynamicKeyPolicy.indexOf('getTag') + 1,
          dynamicKeyPolicy,
          1,
          dynamicKeyPolicy.indexOf('getTag') + 1,
        ),
        getTagCall,
      ).toBeNull();
    }

    // A non-literal hasTag guard key cannot prove a literal getTag key either.
    const dynamicGuardPolicy =
      'permit(principal, action == App::Action::"read", resource) when { principal.hasTag(k) && principal.getTag("a") == "x" };';
    expect(
      buildPolicyHover(
        tagModel,
        dynamicGuardPolicy,
        dynamicGuardPolicy.indexOf('getTag') + 1,
        dynamicGuardPolicy,
        1,
        dynamicGuardPolicy.indexOf('getTag') + 1,
      ),
    ).toBeNull();

    // Untagged entities: `hasTag` is valid and documented without a tag list;
    // `getTag` is never offered because there is no tag type.
    const untaggedHover = buildPolicyHover(
      model,
      policy,
      policy.indexOf('hasTag') + 1,
      policy,
      1,
      policy.indexOf('hasTag') + 1,
    );
    expect(String(untaggedHover?.contents[0]?.value)).toContain('Tag function');
    expect(String(untaggedHover?.contents[0]?.value)).toContain('hasTag');
    expect(String(untaggedHover?.contents[0]?.value)).not.toContain('Entity tags');
    const untaggedGuardedGetTag =
      'permit(principal, action == App::Action::"read", resource) when { principal.hasTag("foo") && principal.getTag("foo") == "x" };';
    expect(
      buildPolicyHover(
        model,
        untaggedGuardedGetTag,
        untaggedGuardedGetTag.indexOf('getTag') + 1,
        untaggedGuardedGetTag,
        1,
        untaggedGuardedGetTag.indexOf('getTag') + 1,
      ),
    ).toBeNull();
  });

  it('checks a getTag guard key when getTag is not the last chain segment', () => {
    const prefix = 'permit(principal, action == App::Action::"read", resource) when { ';
    const hoverGetTag = (condition: string) => {
      const text = `${prefix}${condition} };`;
      return inferPolicyHoverAtOffset(inferenceModel, text, text.indexOf('getTag') + 2);
    };
    const hoverDocumentation = (condition: string) => {
      const hover = hoverGetTag(condition);
      return hover?.kind === 'method' ? hover.documentation : undefined;
    };

    // The hovered `getTag` is followed by `.foo`, so the guard-key check must
    // not be skipped just because it is not the outermost chain segment.
    expect(hoverGetTag('principal.hasTag("foo") && principal.getTag("bar").foo')).toBeNull();
    expect(hoverDocumentation('principal.hasTag("bar") && principal.getTag("bar").foo')).toContain(
      'getTag',
    );
    expect(
      hoverDocumentation(
        'principal.hasTag("foo") && principal.hasTag("bar") && principal.getTag("bar").foo',
      ),
    ).toContain('getTag');

    // A non-literal getTag key is unverifiable, so the inferred hover must not
    // claim the guarded method.
    expect(hoverGetTag('principal.hasTag("bar") && principal.getTag(k).foo')).toBeNull();
    expect(
      hoverGetTag('principal.hasTag("bar") && principal.getTag(principal.age).foo'),
    ).toBeNull();

    // A receiver chain (`principal.manager`) is checked the same way, including
    // through the end-to-end hover fallback for non-variable bases.
    expect(
      hoverGetTag('principal.manager.hasTag("foo") && principal.manager.getTag("bar").foo'),
    ).toBeNull();
    expect(
      hoverDocumentation('principal.manager.hasTag("bar") && principal.manager.getTag("bar").foo'),
    ).toContain('getTag');

    const mismatched = `${prefix}principal.manager.hasTag("foo") && principal.manager.getTag("bar").foo };`;
    const mismatchOffset = mismatched.indexOf('getTag') + 2;
    expect(
      buildPolicyHover(
        inferenceModel,
        mismatched,
        mismatchOffset,
        mismatched,
        1,
        mismatchOffset + 1,
      ),
    ).toBeNull();
    const matched = `${prefix}principal.manager.hasTag("bar") && principal.manager.getTag("bar").foo };`;
    const matchOffset = matched.indexOf('getTag') + 2;
    expect(
      String(
        buildPolicyHover(inferenceModel, matched, matchOffset, matched, 1, matchOffset + 1)
          ?.contents[0]?.value,
      ),
    ).toContain('getTag');
  });

  it('distinguishes tag receiver signatures from tag-capable inferred types', () => {
    const principalAt = at('permit(principal, action, resource) when { principal.‸ }');
    const principalReceiver = inferPolicyReceiverAtOffset(
      inferenceModel,
      principalAt.text,
      principalAt.offset,
    );
    expect(principalReceiver?.tagReceiverSignature).toBe('principal');
    expect(principalReceiver?.type.canReceiveTags).toBe(true);
    // Receiver inference returns the parsed document and CST path so callers
    // can reuse them for tag-guard extraction instead of parsing/walking again.
    expect(principalReceiver?.cst.document).toBe(parsePolicySet(principalAt.text));
    expect(principalReceiver?.cst.path).toEqual(
      nodePathAtOffset(principalReceiver!.cst.document.root, principalAt.offset),
    );
    expect(
      getCedarTagGuards(
        principalAt.text,
        principalAt.offset,
        principalReceiver!.cst.document,
        principalReceiver!.cst.path,
      ),
    ).toEqual([]);

    const managerAt = at('permit(principal, action, resource) when { principal.manager.‸ }');
    expect(
      inferPolicyReceiverAtOffset(inferenceModel, managerAt.text, managerAt.offset)
        ?.tagReceiverSignature,
    ).toBe('principal.manager');

    const contextAt = at('permit(principal, action, resource) when { context.‸ }');
    const contextReceiver = inferPolicyReceiverAtOffset(
      inferenceModel,
      contextAt.text,
      contextAt.offset,
    );
    expect(contextReceiver?.tagReceiverSignature).toBe('context');
    expect(contextReceiver?.type.canReceiveTags).toBeUndefined();
  });

  it('does not fabricate a safe tag type from a display string without tagsType', () => {
    // Normalized models always pair `tags` with `tagsType`; a stale/hand-built
    // model that only carries the display string must not make `getTag` look
    // safe with an unknown value type.
    const staleModel: CedarSchemaModel = {
      entityTypes: [{ name: 'User', attributes: [], memberOfTypes: [], tags: 'String' }],
      actions: [
        {
          id: 'read',
          actionType: 'Action',
          fullName: 'Action::"read"',
          principalTypes: ['User'],
          resourceTypes: ['User'],
          contextAttributes: [],
          memberOf: [],
        },
      ],
      commonTypes: [],
      namespaces: [''],
    };
    const prefix = 'permit(principal, action == Action::"read", resource) when { ';
    const { text, offset } = at(`${prefix}principal.hasTag("x") && principal.‸ }`);
    const labels = buildPolicyCompletions(staleModel, text, offset, range, kinds).map((item) =>
      typeof item.label === 'string' ? item.label : item.label.label,
    );
    expect(labels).toEqual(['hasTag']);
    const scope = resolvePolicyScope(staleModel, text, offset);
    expect(tagScopeInfo(staleModel, scope, 'principal')).toEqual({
      hasReceiver: true,
      tagTypes: [],
      knownTagTypes: [],
      tagNames: [],
    });
  });

  it('joins alias-equivalent tag types across if/else entity members', () => {
    const aliasTagModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: { type: 'Record', attributes: { name: { type: 'String' } } },
            tags: { type: 'String' },
          },
          Photo: {
            shape: { type: 'Record', attributes: { caption: { type: 'String' } } },
            tags: { type: '__cedar::String' },
          },
        },
        actions: {
          read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } },
        },
      },
    });
    const infer = (expression: string) => {
      const text = `permit(principal, action, resource) when { ${expression} };`;
      const document = parsePolicySet(text);
      const condition = document.root.children
        .find((child) => child.kind === 'policy')
        ?.children.find((child) => child.kind === 'condition');
      return inferPolicyExpressionType(condition?.children[0]?.children[0], {
        model: aliasTagModel,
        actions: [],
      });
    };
    const joined = infer('if true then principal else resource');
    expect(joined.canReceiveTags).toBe(true);
    // `String` on User and `__cedar::String` on Photo name the same tag type:
    // one common type unlocks `getTag` and one name is documented.
    expect(tagTypesForType(joined, aliasTagModel)).toEqual([{ kind: 'primitive', name: 'String' }]);
    expect(tagTypeNames(joined, aliasTagModel)).toEqual(['String']);
    const methods = policyReceiverMethods(joined, aliasTagModel, { tagGuarded: true });
    expect(methods.map((method) => method.name)).toEqual(['hasTag', 'getTag']);
    const getTag = methods.find((method) => method.name === 'getTag');
    expect(getTag?.documentation).toContain('Entity tags: `String`');
    expect(getTag?.documentation).not.toContain('__cedar::String');
    // The `getTag` result type uses the same alias-normalized join.
    expect(infer('(if true then principal else resource).getTag("x")').typeInfo).toEqual({
      kind: 'primitive',
      name: 'String',
    });
    // Direct joins normalize builtin aliases for primitives and extensions.
    expect(
      joinPolicyTypes(
        { typeInfo: { kind: 'primitive', name: 'Bool' } },
        { typeInfo: { kind: 'primitive', name: '__cedar::Boolean' } },
        aliasTagModel,
      ),
    ).toEqual({ typeInfo: { kind: 'primitive', name: 'Bool' } });
    expect(
      joinPolicyTypes(
        { typeInfo: { kind: 'extension', name: 'ipaddr' } },
        { typeInfo: { kind: 'extension', name: '__cedar::ipaddr' } },
        aliasTagModel,
      ),
    ).toEqual({ typeInfo: { kind: 'extension', name: 'ipaddr' } });
  });

  it('derives known tag types from the safe tag-type sources', () => {
    const tagModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: { shape: { type: 'Record', attributes: {} }, tags: { type: 'String' } },
          Photo: { shape: { type: 'Record', attributes: {} } },
        },
        actions: {
          read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } },
        },
      },
    });
    const entity: InferredPolicyType = { typeInfo: { kind: 'entity', name: 'App::User' } };
    expect(knownTagTypesForType(entity, tagModel)).toEqual(tagTypesForType(entity, tagModel));
    expect(knownTagTypesForType(entity, tagModel)).toEqual([{ kind: 'primitive', name: 'String' }]);
    const documented: InferredPolicyType = {
      typeInfo: { kind: 'record', attributes: [] },
      tagTypes: [{ kind: 'primitive', name: 'String' }],
      knownTagTypes: [{ kind: 'primitive', name: 'Long' }],
    };
    // An explicit documentation list wins over the safe `getTag` types.
    expect(knownTagTypesForType(documented, tagModel)).toEqual([
      { kind: 'primitive', name: 'Long' },
    ]);
    expect(tagTypesForType(documented, tagModel)).toEqual([{ kind: 'primitive', name: 'String' }]);
    const safeOnly: InferredPolicyType = {
      typeInfo: { kind: 'record', attributes: [] },
      tagTypes: [{ kind: 'primitive', name: 'String' }],
      knownTagTypes: [],
    };
    expect(knownTagTypesForType(safeOnly, tagModel)).toEqual(tagTypesForType(safeOnly, tagModel));
    expect(knownTagTypesForType({ typeInfo: { kind: 'unknown' } }, tagModel)).toEqual([]);
    expect(
      knownTagTypesForType({ typeInfo: { kind: 'entity', name: 'App::Photo' } }, tagModel),
    ).toEqual([]);
  });

  it('matches cedar-wasm tag guard semantics', () => {
    const schema = {
      App: {
        entityTypes: {
          User: { shape: { type: 'Record', attributes: {} }, tags: { type: 'String' } },
          Admin: { shape: { type: 'Record', attributes: {} }, tags: { type: 'Long' } },
          NoTag: { shape: { type: 'Record', attributes: {} } },
          Photo: { shape: { type: 'Record', attributes: {} } },
        },
        actions: {
          read: { appliesTo: { principalTypes: ['User'], resourceTypes: ['Photo'] } },
          mixedUntagged: {
            appliesTo: { principalTypes: ['User', 'NoTag'], resourceTypes: ['Photo'] },
          },
          mixedTags: {
            appliesTo: { principalTypes: ['User', 'Admin'], resourceTypes: ['Photo'] },
          },
        },
      },
    };
    const read = 'permit(principal, action == App::Action::"read", resource) when { ';
    const untagged = 'permit(principal, action == App::Action::"mixedUntagged", resource) when { ';
    const mixedTags = 'permit(principal, action == App::Action::"mixedTags", resource) when { ';

    // `hasTag` is valid on any entity, tagged or not.
    expect(policyValidationErrors(schema, `${read}principal.hasTag("x") };`)).toEqual([]);
    expect(policyValidationErrors(schema, `${untagged}principal.hasTag("x") };`)).toEqual([]);
    // `getTag` is rejected without a guard, tagged or not.
    expect(policyValidationErrors(schema, `${read}principal.getTag("x") == "a" };`)).not.toEqual(
      [],
    );
    expect(
      policyValidationErrors(schema, `${untagged}principal.getTag("x") == "a" };`),
    ).not.toEqual([]);
    // A same-key hasTag guard makes getTag safe.
    expect(
      policyValidationErrors(
        schema,
        `${read}principal.hasTag("x") && principal.getTag("x") == "a" };`,
      ),
    ).toEqual([]);
    expect(
      policyValidationErrors(
        schema,
        `${untagged}principal.hasTag("x") && principal.getTag("x") == "a" };`,
      ),
    ).toEqual([]);
    // Mixed tag value types: the guard is safe, but a concrete comparison is
    // ill-typed (String | Long), so completion conservatively omits getTag.
    expect(
      policyValidationErrors(
        schema,
        `${mixedTags}principal.hasTag("x") && principal.getTag("x") == "a" };`,
      ),
    ).not.toEqual([]);
    expect(
      policyValidationErrors(
        schema,
        `${mixedTags}principal.hasTag("x") && principal.getTag("x") == principal.getTag("x") };`,
      ),
    ).toEqual([]);
  });

  it('narrows hover attributes and tag docs with action scope and is guards', () => {
    // `action == read` shows read's context, not attributes of its child.
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"read", resource) when { context.read‸Ctx == 1 };',
        ),
      ),
    ).toContain('readCtx');
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { context.child‸Ctx == 1 };',
      ),
    ).toBeNull();
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"readChild", resource) when { context.child‸Ctx == 1 };',
        ),
      ),
    ).toContain('childCtx');

    // `action in read` intersects read and readChild context attributes.
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action in App::Action::"read", resource) when { context.shared‸Ctx == 1 };',
        ),
      ),
    ).toContain('sharedCtx');

    // Entity attributes follow the same intersection.
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action in App::Action::"read", resource) when { principal.admin‸Only == "x" };',
      ),
    ).toBeNull();
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action in App::Action::"read", resource) when { principal.sha‸red == "x" };',
        ),
      ),
    ).toContain('shared');
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"readChild", resource) when { principal.admin‸Only == "x" };',
        ),
      ),
    ).toContain('adminOnly');

    // Scope `is` narrowing and `&&` guards narrow hover too.
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal is App::Admin, action == App::Action::"read", resource) when { principal.admin‸Only == "x" };',
        ),
      ),
    ).toContain('adminOnly');
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"read", resource) when { principal is App::Admin && principal.admin‸Only == "x" };',
        ),
      ),
    ).toContain('adminOnly');
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"read", resource) when { resource is App::Doc && resource.doc‸Only == "x" };',
        ),
      ),
    ).toContain('docOnly');
    // Without narrowing, `adminOnly` is not valid on the read action's User.
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { principal is App::Admin || principal.admin‸Only == "x" };',
      ),
    ).toBeNull();

    // Tag docs follow narrowed types; mixed tag types allow `hasTag` only.
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"read", resource) when { principal.has‸Tag("x") };',
        ),
      ),
    ).toContain('String');
    const mixedTagHover = hoverValue(
      hoverAt(
        scopeModel,
        'permit(principal, action in App::Action::"read", resource) when { principal.has‸Tag("x") };',
      ),
    );
    expect(mixedTagHover).toContain('Tag function');
    expect(mixedTagHover).toContain('String');
    expect(mixedTagHover).toContain('Long');
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action in App::Action::"read", resource) when { principal.get‸Tag("x") };',
      ),
    ).toBeNull();
    // Mixed tag types stay conservative even when guarded.
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action in App::Action::"read", resource) when { principal.hasTag("x") && principal.get‸Tag("x") };',
      ),
    ).toBeNull();
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal, action == App::Action::"read", resource) when { principal.hasTag("x") && principal.get‸Tag("x") };',
        ),
      ),
    ).toContain('getTag');
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action == App::Action::"read", resource) when { principal.get‸Tag("x") };',
      ),
    ).toBeNull();
    // Admin (tagged Long) and NoTag (untagged): hasTag is documented for any
    // entity, while getTag stays unavailable because no common tag type exists.
    const adminHasTag = hoverValue(
      hoverAt(
        scopeModel,
        'permit(principal, action == App::Action::"admin", resource) when { principal.has‸Tag("x") };',
      ),
    );
    expect(adminHasTag).toContain('Tag function');
    expect(adminHasTag).toContain('Long');
    expect(adminHasTag).not.toContain('NoTag');
    expect(
      hoverAt(
        scopeModel,
        'permit(principal, action == App::Action::"admin", resource) when { principal.hasTag("x") && principal.get‸Tag("x") };',
      ),
    ).toBeNull();
    expect(
      hoverValue(
        hoverAt(
          scopeModel,
          'permit(principal is App::Admin, action == App::Action::"read", resource) when { principal.has‸Tag("x") };',
        ),
      ),
    ).toContain('Long');
    const noTagHover = hoverValue(
      hoverAt(
        scopeModel,
        'permit(principal is App::NoTag, action, resource) when { principal.has‸Tag("x") };',
      ),
    );
    expect(noTagHover).toContain('Tag function');
    expect(noTagHover).not.toContain('Entity tags');
    expect(
      hoverAt(
        scopeModel,
        'permit(principal is App::NoTag, action, resource) when { principal.hasTag("x") && principal.get‸Tag("x") };',
      ),
    ).toBeNull();
  });

  it('rejects unqualified foreign entity and action references on hover', () => {
    // `model` declares App::User / App::Photo / App::Action only.
    expect(hoverAt(model, 'permit(principal is U‸ser, action, resource);')).toBeNull();
    expect(
      hoverValue(hoverAt(model, 'permit(principal is App::U‸ser, action, resource);')),
    ).toContain('Entity type');
    expect(hoverAt(model, 'permit(principal, action == Action::"re‸ad", resource);')).toBeNull();
    expect(
      hoverValue(hoverAt(model, 'permit(principal, action == App::Action::"re‸ad", resource);')),
    ).toContain('App::Action::"read"');
    // Action UIDs inside conditions resolve strictly too.
    expect(
      hoverValue(
        hoverAt(
          model,
          'permit(principal, action, resource) when { action == App::Action::"re‸ad" };',
        ),
      ),
    ).toContain('App::Action::"read"');
  });

  it('does not resolve bare identifiers to root actions on hover', () => {
    // `read` is a declared root action, but bare identifiers never name action
    // UIDs; legitimate action references use `Action::"read"`.
    expect(hoverAt(rootActionModel, 'permit(principal is re‸ad, action, resource);')).toBeNull();
    expect(
      hoverAt(rootActionModel, 'permit(principal, action, resource) when { re‸ad };'),
    ).toBeNull();
    expect(hoverAt(rootActionModel, 'permit(principal, action == re‸ad, resource);')).toBeNull();
    expect(
      hoverValue(
        hoverAt(rootActionModel, 'permit(principal, action == Action::"re‸ad", resource);'),
      ),
    ).toContain('**Action** `Action::"read"`');
  });

  it('intersects attribute types and required flags across applicable entity types', () => {
    const policy = 'permit(principal, action == App::Action::"both", resource) when { ';
    // `typed` is String on A and Long on B -> excluded; `optional` is optional
    // on A -> not required (but still present everywhere).
    expect(labelsFor(intersectionModel, `${policy}principal.‸`)).toEqual([
      'optional',
      'same',
      'hasTag',
    ]);
    expect(labelsFor(intersectionModel, `${policy}resource.‸`)).toEqual([
      'optional',
      'same',
      'hasTag',
    ]);

    const optionalHover = hoverAt(
      intersectionModel,
      'permit(principal, action == App::Action::"both", resource) when { principal.opt‸ional == "x" };',
    );
    expect(hoverValue(optionalHover)).toContain('Optional attribute');
    const sameHover = hoverAt(
      intersectionModel,
      'permit(principal, action == App::Action::"both", resource) when { principal.sa‸me == "x" };',
    );
    expect(hoverValue(sameHover)).toContain('same');
    expect(hoverValue(sameHover)).not.toContain('Optional attribute');
    expect(
      hoverAt(
        intersectionModel,
        'permit(principal, action == App::Action::"both", resource) when { principal.ty‸ped == "x" };',
      ),
    ).toBeNull();
  });

  it('treats equivalent builtin type spellings as the same attribute and tag type', () => {
    const builtinModel = normalizeCedarSchema({
      App: {
        entityTypes: {
          A: {
            shape: {
              type: 'Record',
              attributes: {
                text: { type: 'String' },
                flag: { type: 'Bool' },
                address: { type: 'ipaddr' },
              },
            },
            tags: { type: 'String' },
          },
          B: {
            shape: {
              type: 'Record',
              attributes: {
                text: { type: 'EntityOrCommon', name: '__cedar::String' },
                flag: { type: 'EntityOrCommon', name: 'Boolean' },
                address: { type: 'EntityOrCommon', name: '__cedar::ipaddr' },
              },
            },
            tags: { type: 'EntityOrCommon', name: '__cedar::String' },
          },
        },
        actions: {
          both: { appliesTo: { principalTypes: ['A', 'B'], resourceTypes: ['A', 'B'] } },
        },
      },
    });
    const prefix = 'permit(principal, action == App::Action::"both", resource) when { ';
    // `Bool`/`Boolean`, `String`/`__cedar::String`, and `ipaddr`/`__cedar::ipaddr`
    // name the same Cedar types, so attributes stay in the intersection.
    expect(labelsFor(builtinModel, `${prefix}principal.‸`)).toEqual([
      'address',
      'flag',
      'text',
      'hasTag',
    ]);
    // A single common tag type across `String` and `__cedar::String` allows
    // `getTag` once a matching hasTag guard exists.
    expect(labelsFor(builtinModel, `${prefix}principal.hasTag("x") && principal.‸`)).toEqual([
      'address',
      'flag',
      'text',
      'hasTag',
      'getTag',
    ]);
  });

  it('intersects alias-equivalent attributes when hand-built declarations lack typeInfo', () => {
    // Stale, merged, or hand-built models may omit `typeInfo`; comparison must
    // still normalize builtin aliases instead of comparing raw type strings.
    const intersected = intersectPolicyAttributes([
      [
        { name: 'flag', type: 'Bool', required: true },
        { name: 'text', type: 'String', required: true },
        { name: 'address', type: 'ipaddr', required: true },
        {
          name: 'mixed',
          type: 'Bool',
          required: true,
          typeInfo: { kind: 'primitive', name: 'Bool' },
        },
        { name: 'onlyLeft', type: 'Long', required: true },
      ],
      [
        { name: 'flag', type: 'Boolean', required: true },
        { name: 'text', type: '__cedar::String', required: true },
        { name: 'address', type: '__cedar::ipaddr', required: true },
        { name: 'mixed', type: 'Boolean', required: true },
        { name: 'onlyRight', type: 'Long', required: true },
      ],
    ]);
    expect(intersected.map((attribute) => attribute.name)).toEqual([
      'address',
      'flag',
      'mixed',
      'text',
    ]);
  });

  it('completes and hovers attributes from stale models with alias spellings and no typeInfo', () => {
    const staleAliasModel: CedarSchemaModel = {
      entityTypes: [
        {
          name: 'App::A',
          attributes: [
            { name: 'flag', type: 'Bool', required: true },
            { name: 'text', type: 'String', required: true },
            { name: 'address', type: 'ipaddr', required: true },
            { name: 'onlyA', type: 'Long', required: true },
          ],
          memberOfTypes: [],
        },
        {
          name: 'App::B',
          attributes: [
            { name: 'flag', type: 'Boolean', required: true },
            { name: 'text', type: '__cedar::String', required: true },
            { name: 'address', type: '__cedar::ipaddr', required: true },
            { name: 'onlyB', type: 'Long', required: true },
          ],
          memberOfTypes: [],
        },
      ],
      actions: [
        {
          id: 'both',
          actionType: 'App::Action',
          fullName: 'App::Action::"both"',
          principalTypes: ['App::A', 'App::B'],
          resourceTypes: ['App::A', 'App::B'],
          contextAttributes: [],
          memberOf: [],
        },
      ],
      commonTypes: [],
      namespaces: ['App'],
    };
    const prefix = 'permit(principal, action == App::Action::"both", resource) when { ';
    expect(labelsFor(staleAliasModel, `${prefix}principal.‸`)).toEqual([
      'address',
      'flag',
      'text',
      'hasTag',
    ]);
    const hover = hoverAt(staleAliasModel, `${prefix}principal.fla‸g == true }`);
    expect(hoverValue(hover)).toContain('**Attribute** `flag`');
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
      expect.arrayContaining(['age', 'srcIp', 'hasTag']),
    );
    expect(labels('permit(principal, action, resource) when { principal.manager.‸')).not.toContain(
      'getTag',
    );
    expect(
      labels(
        'permit(principal, action, resource) when { principal.manager.hasTag("x") && principal.manager.‸',
      ),
    ).toEqual(expect.arrayContaining(['age', 'srcIp', 'hasTag', 'getTag']));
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
