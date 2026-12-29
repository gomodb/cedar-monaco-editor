import { describe, expect, it } from 'vitest';

import { nodePathAtOffset, parsePolicySet } from '../core/cedar/index.js';
import {
  getCedarActionScope,
  getCedarActionScopeDetails,
  getCedarCompletionContext,
  getCedarEntityTypeNarrowing,
  getCedarHoverTarget,
  getCedarTagGuards,
} from '../languages/cedar-context.js';
import {
  getTagCallKeyAtOffset,
  getTagCallKeyFromNode,
  scopeClauseAt,
  scopeClauseIndex,
  scopeClauseTokens,
  tagGuardAllows,
} from '../languages/policy-scope-context.js';

const MARKER = '‸';

function at(textWithCursor: string): { text: string; offset: number } {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return { text: textWithCursor.replace(MARKER, ''), offset };
}

describe('Cedar completion context', () => {
  it('detects scope variables and entity/action positions', () => {
    const cases: Array<[string, unknown]> = [
      ['permit(‸', { kind: 'scope-variable' }],
      ['permit(pri‸', { kind: 'scope-variable' }],
      [
        'permit(principal ‸',
        { kind: 'scope-operator', variable: 'principal', operators: ['is', 'in', '==', ','] },
      ],
      ['permit(principal is ‸', { kind: 'entity-type' }],
      ['permit(principal is App::‸', { kind: 'entity-type' }],
      ['permit(principal is App::Us‸', { kind: 'entity-type' }],
      // Cursor inside a token or after `::` whitespace still types the target.
      ['permit(principal is App::Us‸er', { kind: 'entity-type' }],
      ['permit(principal is App:: ‸', { kind: 'entity-type' }],
      // A trailing single `:` (completion trigger) is still a namespace prefix,
      // not a completed target that should offer `in`/`,`.
      ['permit(principal is App:‸', { kind: 'entity-type' }],
      ['permit(principal is App:‸)', { kind: 'entity-type' }],
      ['permit(principal in App:‸', { kind: 'entity-uid' }],
      ['permit(principal, action == App:‸', { kind: 'action', inString: false }],
      ['permit(principal, action in App:‸', { kind: 'action', inString: false }],
      ['permit(principal in App:: ‸', { kind: 'entity-uid' }],
      ['permit(principal, action == App:: ‸', { kind: 'action', inString: false }],
      ['permit(pri‸ncipal', { kind: 'scope-variable' }],
      [
        'permit(principal is App::User ‸',
        { kind: 'scope-operator', variable: 'principal', operators: ['in', ','] },
      ],
      ['permit(principal in ‸', { kind: 'entity-uid' }],
      ['permit(principal == ‸', { kind: 'entity-uid' }],
      ['permit(principal is App::User in ‸', { kind: 'entity-uid' }],
      // Cedar only allows scope lists for `action in [ ... ]`; a principal or
      // resource list is a parse error, so no UID completion is offered.
      ['permit(principal in [‸', { kind: 'none' }],
      ['permit(principal in [App::Group::"G1", ‸', { kind: 'none' }],
      ['permit(principal in [App::Group::"‸', { kind: 'none' }],
      ['permit(principal == App::Group::"‸', { kind: 'entity-eid', entityType: 'App::Group' }],
      ['permit(principal in App::Color::"‸', { kind: 'entity-eid', entityType: 'App::Color' }],
      [
        'permit(principal == App::Color::"G1"‸',
        { kind: 'scope-operator', variable: 'principal', operators: [','] },
      ],
      // `is` takes an entity type, never an enum EID.
      ['permit(principal is App::Group::"‸', { kind: 'none' }],
      // Template slots complete the slot allowed for the current clause
      // instead of inserting a UID after `?`.
      ['permit(principal == ?‸', { kind: 'template-slot', variable: 'principal' }],
      ['permit(principal == ?pri‸', { kind: 'template-slot', variable: 'principal' }],
      ['permit(principal, action, resource == ?‸', { kind: 'template-slot', variable: 'resource' }],
      [
        'permit(principal, action, resource == ?res‸',
        { kind: 'template-slot', variable: 'resource' },
      ],
      ['permit(principal, action == ?‸', { kind: 'template-slot', variable: 'action' }],
      ['permit(principal, action == ?a‸', { kind: 'template-slot', variable: 'action' }],
      // A template slot is a scope target, never a list element: `?` inside a
      // principal, resource, or action scope list is not a slot position.
      ['permit(principal in [?‸', { kind: 'none' }],
      ['permit(principal in [?pri‸', { kind: 'none' }],
      ['permit(resource in [?‸', { kind: 'none' }],
      ['permit(resource in [?res‸', { kind: 'none' }],
      ['permit(principal, action in [?‸', { kind: 'none' }],
      ['permit(principal, action in [?a‸', { kind: 'none' }],
      // Outside lists, slots remain valid targets for their own clause.
      ['permit(principal in ?‸', { kind: 'template-slot', variable: 'principal' }],
      ['permit(principal in ?pri‸', { kind: 'template-slot', variable: 'principal' }],
      [
        'permit(principal, action, resource in ?res‸',
        { kind: 'template-slot', variable: 'resource' },
      ],
      // A slot is only legal after `==`/`in`: after `is` the operand is an
      // entity type, and a `?` with no operator is not a slot position.
      ['permit(principal is ?‸', { kind: 'entity-type' }],
      ['permit(resource is ?‸', { kind: 'entity-type' }],
      ['permit(principal is User in ?‸', { kind: 'template-slot', variable: 'principal' }],
      ['permit(principal ?‸', { kind: 'none' }],
      // Cedar forbids `is` in the action clause, so never offer entity types
      // (or a template slot) for its operand.
      ['permit(principal, action is ‸', { kind: 'none' }],
      ['permit(principal, action is App::‸', { kind: 'none' }],
      ['permit(principal, action is ?‸', { kind: 'none' }],
      [
        'permit(principal == ?principal ‸',
        { kind: 'scope-operator', variable: 'principal', operators: [','] },
      ],
      [
        'permit(principal, action ‸',
        { kind: 'scope-operator', variable: 'action', operators: ['in', '==', ','] },
      ],
      ['permit(principal, action in ‸', { kind: 'action', inString: false }],
      ['permit(principal, action in [‸', { kind: 'action', inString: false }],
      ['permit(principal, action == App::‸', { kind: 'action', inString: false }],
      [
        'permit(principal, action == Action::"‸',
        {
          kind: 'action',
          inString: true,
          actionType: 'Action',
        },
      ],
      [
        'permit(principal, action == App::Action::"re‸',
        {
          kind: 'action',
          inString: true,
          actionType: 'App::Action',
        },
      ],
      // `resource` is the last clause: no `,` may follow it, and a cursor at or
      // after the closing `)` is outside the scope.
      [
        'permit(principal, action, resource ‸',
        { kind: 'scope-operator', variable: 'resource', operators: ['is', 'in', '=='] },
      ],
      [
        'permit(principal, action, resource is App::Photo ‸',
        { kind: 'scope-operator', variable: 'resource', operators: ['in'] },
      ],
      [
        'permit(principal, action, resource == App::Photo::"p" ‸',
        { kind: 'scope-operator', variable: 'resource', operators: [] },
      ],
      // A fourth clause is never valid.
      ['permit(principal, action, resource, ‸', { kind: 'none' }],
      ['permit(principal, action, resource)‸', { kind: 'expression' }],
      ['permit(principal, action, resource)‸ when { true }', { kind: 'expression' }],
      ['permit(principal, action, resource) when { ‸', { kind: 'expression' }],
    ];
    for (const [textWithCursor, expected] of cases) {
      const { text, offset } = at(textWithCursor);
      expect(getCedarCompletionContext(text, offset)).toEqual(expected);
    }
  });

  it('detects expression operand positions in when/unless guards', () => {
    const cases: Array<[string, unknown]> = [
      ['permit(principal, action, resource) when { principal is ‸', { kind: 'entity-type' }],
      ['permit(principal, action, resource) when { principal is App::‸', { kind: 'entity-type' }],
      ['permit(principal, action, resource) when { principal is App::Us‸', { kind: 'entity-type' }],
      [
        'permit(principal, action, resource) when { action == ‸',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { action == App::‸',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { action in ‸',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { action in [‸',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { action in [App::Action::"read", ‸',
        { kind: 'action', inString: false },
      ],
      // An auto-inserted closing `]` after the cursor must not hide the list.
      [
        'permit(principal, action, resource) when { action in [‸] }',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { action in [App::Action::"read", ‸] }',
        { kind: 'action', inString: false },
      ],
      ['permit(principal, action, resource) when { principal in [‸] }', { kind: 'entity-uid' }],
      [
        'permit(principal, action, resource) when { principal in [App::Group::"G1", ‸] }',
        { kind: 'entity-uid' },
      ],
      [
        'permit(principal, action, resource) when { action == App::Action::"‸',
        { kind: 'action', inString: true, actionType: 'App::Action' },
      ],
      ['permit(principal, action, resource) when { principal == ‸', { kind: 'entity-uid' }],
      ['permit(principal, action, resource) when { principal in ‸', { kind: 'entity-uid' }],
      ['permit(principal, action, resource) when { principal in [‸', { kind: 'entity-uid' }],
      // Trailing text (e.g. an auto-inserted closing `}`) must not hide a
      // missing operand behind the parser's zero-width error node.
      ['permit(principal, action, resource) when { principal == ‸ }', { kind: 'entity-uid' }],
      ['permit(principal, action, resource) when { principal in ‸ }', { kind: 'entity-uid' }],
      [
        'permit(principal, action, resource) when { action == ‸ }',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { action in ‸ }',
        { kind: 'action', inString: false },
      ],
      [
        'permit(principal, action, resource) when { principal is App:: ‸ }',
        { kind: 'entity-type' },
      ],
      // Reserved scope variables are complete operands: `principal == resource`
      // needs an operator, not another UID. Bare type/UID prefixes (including
      // qualified ones) are still incomplete.
      ['permit(principal, action, resource) when { principal == resource‸', { kind: 'expression' }],
      [
        'permit(principal, action, resource) when { principal == resource‸ }',
        { kind: 'expression' },
      ],
      ['permit(principal, action, resource) when { resource == principal‸', { kind: 'expression' }],
      [
        'permit(principal, action, resource) when { principal == principal‸',
        { kind: 'expression' },
      ],
      ['permit(principal, action, resource) when { action == resource‸', { kind: 'expression' }],
      ['permit(principal, action, resource) when { principal in resource‸', { kind: 'expression' }],
      ['permit(principal, action, resource) when { principal == App::Us‸', { kind: 'entity-uid' }],
      ['permit(principal, action, resource) when { resource == App::Us‸', { kind: 'entity-uid' }],
      ['permit(principal, action, resource) when { principal == App‸', { kind: 'entity-uid' }],
      ['permit(principal, action, resource) when { principal == App::‸', { kind: 'entity-uid' }],
      // Attribute/method/binary/paren left-hand sides are not scope variables:
      // the RHS compares a value, not an entity UID.
      ['permit(principal, action, resource) when { principal.age == ‸', { kind: 'expression' }],
      [
        'permit(principal, action, resource) when { principal.hasTag("x") == ‸',
        { kind: 'expression' },
      ],
      [
        'permit(principal, action, resource) when { principal.shared + 1 == ‸',
        { kind: 'expression' },
      ],
      ['permit(principal, action, resource) when { principal.shared != ‸', { kind: 'expression' }],
      ['permit(principal, action, resource) when { (principal) == ‸', { kind: 'expression' }],
      ['permit(principal, action, resource) when { principal.age in ‸', { kind: 'expression' }],
      [
        'permit(principal, action, resource) when { principal is App::User in ‸',
        { kind: 'entity-uid' },
      ],
      [
        'permit(principal, action, resource) when { principal == App::Group::"‸',
        { kind: 'entity-eid', entityType: 'App::Group' },
      ],
      ['permit(principal, action, resource) when { principal is App::Group::"‸', { kind: 'none' }],
      [
        'permit(principal, action, resource) when { principal is App::User && principal is ‸',
        { kind: 'entity-type' },
      ],
      [
        'permit(principal, action, resource) when { principal in [App::Group::"G1", ‸',
        { kind: 'entity-uid' },
      ],
      [
        'permit(principal, action, resource) when { action == App::Action::"read" && ‸',
        { kind: 'expression' },
      ],
      // A complete operand followed by the cursor needs an operator, not
      // another operand.
      [
        'permit(principal, action, resource) when { action == App::Action::"read"‸',
        { kind: 'expression' },
      ],
      [
        'permit(principal, action, resource) when { action == App::Action::"read"‸ }',
        { kind: 'expression' },
      ],
      [
        'permit(principal, action, resource) when { action in [App::Action::"read"]‸',
        { kind: 'expression' },
      ],
      [
        'permit(principal, action, resource) when { principal == App::Group::"G1"‸',
        { kind: 'expression' },
      ],
      [
        'permit(principal, action, resource) when { principal is App::User in App::Group::"G1"‸',
        { kind: 'expression' },
      ],
    ];
    for (const [textWithCursor, expected] of cases) {
      const { text, offset } = at(textWithCursor);
      expect(getCedarCompletionContext(text, offset)).toEqual(expected);
    }
  });

  it('detects attribute positions after dot and has', () => {
    const cases: Array<[string, unknown]> = [
      [
        'permit(principal, action, resource) when { principal.‸',
        {
          kind: 'attribute',
          base: 'principal',
          path: [],
        },
      ],
      [
        'permit(principal, action, resource) when { context.‸',
        {
          kind: 'attribute',
          base: 'context',
          path: [],
        },
      ],
      [
        'permit(principal, action, resource) when { principal has ‸',
        {
          kind: 'attribute',
          base: 'principal',
          path: [],
        },
      ],
      [
        'permit(principal, action, resource) when { resource.caption.‸',
        {
          kind: 'attribute',
          base: 'resource',
          path: ['caption'],
        },
      ],
      [
        'permit(principal, action, resource) when { context.photo.‸',
        {
          kind: 'attribute',
          base: 'context',
          path: ['photo'],
        },
      ],
      [
        'permit(principal, action, resource) when { principal.flags.‸',
        {
          kind: 'attribute',
          base: 'principal',
          path: ['flags'],
        },
      ],
      [
        'permit(principal, action, resource) when { principal.flags has ‸',
        {
          kind: 'attribute',
          base: 'principal',
          path: ['flags'],
        },
      ],
    ];
    for (const [textWithCursor, expected] of cases) {
      const { text, offset } = at(textWithCursor);
      expect(getCedarCompletionContext(text, offset)).toEqual(expected);
    }
  });

  it('requires a completed operator before treating an RHS as a UID position', () => {
    const prefix = 'permit(principal, action, resource) when { ';
    const cases: Array<[string, unknown]> = [
      // Cursor before or on the operator: still operator position, not RHS.
      [`${prefix}principal‸ == }`, { kind: 'expression' }],
      [`${prefix}principal ==‸ }`, { kind: 'expression' }],
      [`${prefix}principal ‸== }`, { kind: 'expression' }],
      [`${prefix}principal in‸ }`, { kind: 'expression' }],
      [`${prefix}action ==‸ }`, { kind: 'expression' }],
      [`${prefix}action in‸ }`, { kind: 'expression' }],
      // `is ... in` on the `in` token is also still operator position.
      [`${prefix}principal is App::User ‸in }`, { kind: 'expression' }],
      [`${prefix}principal is App::User i‸n }`, { kind: 'expression' }],
      [`${prefix}principal is App::User in‸ }`, { kind: 'expression' }],
      [`${prefix}action is App::Action ‸in }`, { kind: 'expression' }],
      // A completed operator before the cursor still opens the RHS.
      [`${prefix}principal == ‸ }`, { kind: 'entity-uid' }],
      [`${prefix}action == ‸ }`, { kind: 'action', inString: false }],
      [`${prefix}principal is App::User in ‸ }`, { kind: 'entity-uid' }],
      // End-of-text edits keep the RHS even when the cursor is at the operator
      // end and no trailing text (other than whitespace) follows.
      [`${prefix}principal ==‸`, { kind: 'entity-uid' }],
      [`${prefix}principal ==‸ `, { kind: 'entity-uid' }],
      [`${prefix}principal is App::User in‸`, { kind: 'entity-uid' }],
    ];
    for (const [textWithCursor, expected] of cases) {
      const { text, offset } = at(textWithCursor);
      expect(getCedarCompletionContext(text, offset), text).toEqual(expected);
    }
  });

  it('unwraps parenthesized RHS operands before deciding completeness', () => {
    const prefix = 'permit(principal, action, resource) when { ';
    const cases: Array<[string, unknown]> = [
      // Missing or still-open inner operand: entity/action UID position.
      [`${prefix}principal == (‸`, { kind: 'entity-uid' }],
      [`${prefix}principal == (‸ }`, { kind: 'entity-uid' }],
      [`${prefix}principal == (‸)`, { kind: 'entity-uid' }],
      [`${prefix}principal == (App::User::"a"‸)`, { kind: 'entity-uid' }],
      [`${prefix}principal == ((‸))`, { kind: 'entity-uid' }],
      [`${prefix}action == (‸`, { kind: 'action', inString: false }],
      [`${prefix}action == (App::Action::"read"‸)`, { kind: 'action', inString: false }],
      // A wrapper closed before the cursor is a completed operand.
      [`${prefix}principal == (App::User::"a")‸`, { kind: 'expression' }],
      [`${prefix}principal == ()‸`, { kind: 'expression' }],
      [`${prefix}action == (App::Action::"read")‸`, { kind: 'expression' }],
    ];
    for (const [textWithCursor, expected] of cases) {
      const { text, offset } = at(textWithCursor);
      expect(getCedarCompletionContext(text, offset), text).toEqual(expected);
    }
  });

  it('suppresses completions inside comments and non-action strings', () => {
    const comment = at('// principal.‸');
    expect(getCedarCompletionContext(comment.text, comment.offset)).toEqual({ kind: 'none' });

    const blockComment = at('/* permit( ‸ */');
    expect(getCedarCompletionContext(blockComment.text, blockComment.offset)).toEqual({
      kind: 'none',
    });

    const string = at('permit(principal, action, resource) when { "principal.‸" == "x" }');
    expect(getCedarCompletionContext(string.text, string.offset)).toEqual({ kind: 'none' });
  });

  it('extracts action references from equality, group, and array constraints', () => {
    const single = 'permit(principal, action == App::Action::"read", resource);';
    expect(getCedarActionScope(single, single.length)).toEqual([
      { actionType: 'App::Action', id: 'read', operator: 'eq' },
    ]);

    const group = 'permit(principal, action in App::Action::"admin", resource);';
    expect(getCedarActionScope(group, group.length)).toEqual([
      { actionType: 'App::Action', id: 'admin', operator: 'in' },
    ]);

    const array = 'permit(principal, action in [Action::"read", Action::"write"], resource);';
    expect(getCedarActionScope(array, array.length)).toEqual([
      { actionType: 'Action', id: 'read', operator: 'in' },
      { actionType: 'Action', id: 'write', operator: 'in' },
    ]);

    const commentOnly = '// action == Action::"read"\n';
    expect(getCedarActionScope(commentOnly, commentOnly.length)).toEqual([]);

    const multiPolicy =
      'permit(principal, action == Action::"read", resource);\n' +
      'permit(principal, action, resource) when { principal.';
    expect(getCedarActionScope(multiPolicy, multiPolicy.length)).toEqual([]);

    // A bare `action` clause constrains nothing.
    const bare = 'permit(principal, action, resource) when { context.;';
    expect(getCedarActionScopeDetails(bare, bare.indexOf('context.') + 8)).toEqual({
      hasConstraint: false,
      clauses: [],
      references: [],
    });

    // `==` and `in` clauses are preserved separately so callers can intersect.
    const mixed =
      'permit(principal, action == App::Action::"read", action in App::Action::"read", resource);';
    const details = getCedarActionScopeDetails(mixed, mixed.length);
    expect(details.hasConstraint).toBe(true);
    expect(details.clauses).toEqual([
      {
        operator: 'eq',
        references: [{ actionType: 'App::Action', id: 'read', operator: 'eq' }],
      },
      {
        operator: 'in',
        references: [{ actionType: 'App::Action', id: 'read', operator: 'in' }],
      },
    ]);
  });

  it('limits action constraints and narrowing to the policy containing the cursor', () => {
    const first =
      'permit(principal is App::User, action == App::Action::"read", resource) when { true };';
    const second = 'permit(principal, action, resource) when { true };';
    const text = `${first}\n\n${second}`;
    const firstEnd = first.length;
    const emptyDetails = { hasConstraint: false, clauses: [], references: [] };
    const emptyNarrowing = { principal: [], resource: [] };

    // `offset === span.end` is inclusive: the cursor at the closing `;` still
    // belongs to the first policy.
    expect(getCedarActionScopeDetails(text, firstEnd)).toEqual({
      hasConstraint: true,
      clauses: [
        {
          operator: 'eq',
          references: [{ actionType: 'App::Action', id: 'read', operator: 'eq' }],
        },
      ],
      references: [{ actionType: 'App::Action', id: 'read', operator: 'eq' }],
    });
    expect(getCedarEntityTypeNarrowing(text, firstEnd)).toEqual({
      principal: ['App::User'],
      resource: [],
    });

    // Blank line between policies: no policy contains the cursor, so the
    // first policy's constraint/narrowing must not leak.
    const gap = firstEnd + 1;
    expect(getCedarActionScopeDetails(text, gap)).toEqual(emptyDetails);
    expect(getCedarActionScope(text, gap)).toEqual([]);
    expect(getCedarEntityTypeNarrowing(text, gap)).toEqual(emptyNarrowing);

    // Cursor inside the second (unconstrained) policy sees only its own scope.
    expect(getCedarActionScopeDetails(text, text.length)).toEqual(emptyDetails);
    expect(getCedarEntityTypeNarrowing(text, text.length)).toEqual(emptyNarrowing);

    // Trailing whitespace, comments, and top-level errors after a policy are
    // not part of it either.
    for (const suffix of ['\n  ', '\n// note', '\nbogus']) {
      const trailing = `${first}${suffix}`;
      expect(getCedarActionScopeDetails(trailing, trailing.length), suffix).toEqual(emptyDetails);
      expect(getCedarActionScope(trailing, trailing.length), suffix).toEqual([]);
      expect(getCedarEntityTypeNarrowing(trailing, trailing.length), suffix).toEqual(
        emptyNarrowing,
      );
    }
  });

  it('keeps clause tokens and index aligned on stray closing delimiters', () => {
    const cases = [
      'permit(principal, action in [App::Action::"read"]], resource ‸)',
      'permit(principal, action == App::Action::"read"}, resource ‸)',
    ];
    for (const textWithCursor of cases) {
      const { text, offset } = at(textWithCursor);
      const document = parsePolicySet(text);
      const policy = document.root.children.find((child) => child.kind === 'policy');
      const scope = policy?.children.find((child) => child.kind === 'scope');
      expect(scope).toBeDefined();
      if (!scope) continue;
      // A stray `]`/`}` must not drive the token scan to negative depth and
      // carry the previous clause into the resource clause.
      expect(scopeClauseIndex(document, scope, offset)).toBe(2);
      expect(
        scopeClauseTokens(document, scope, offset)
          .filter((token) => token.kind === 'word')
          .map((token) => token.text),
      ).toEqual(['resource']);
    }
    // Completion follows the same clause classification when the scope still
    // parses past the stray delimiter (`}` is a scope boundary in the CST).
    const strayList = at('permit(principal, action in [App::Action::"read"]], resource ‸)');
    expect(getCedarCompletionContext(strayList.text, strayList.offset)).toEqual({
      kind: 'scope-operator',
      variable: 'resource',
      operators: ['is', 'in', '=='],
    });
  });

  it('derives scope clause index and tokens from one token scan', () => {
    const cases = [
      'permit(principal, action in [App::Action::"read"]], resource ‸)',
      'permit(principal, action == App::Action::"read"}, resource ‸)',
      'permit(principal ‸, action, resource)',
    ];
    for (const textWithCursor of cases) {
      const { text, offset } = at(textWithCursor);
      const document = parsePolicySet(text);
      const policy = document.root.children.find((child) => child.kind === 'policy');
      const scope = policy?.children.find((child) => child.kind === 'scope');
      expect(scope).toBeDefined();
      if (!scope) continue;

      // The combined helper must read the token list once. Reading it twice
      // would mean the index and tokens came from separate scans that could
      // disagree for the same cursor.
      const tokens = document.tokens;
      let tokenReads = 0;
      const countingDocument: typeof document = {
        ...document,
        get tokens() {
          tokenReads += 1;
          return tokens;
        },
      };
      const clause = scopeClauseAt(countingDocument, scope, offset);
      expect(tokenReads).toBe(1);
      // The legacy accessors still agree with the single-scan result.
      expect(clause.clauseIndex).toBe(scopeClauseIndex(document, scope, offset));
      expect(clause.clauseTokens).toEqual(scopeClauseTokens(document, scope, offset));
    }
  });

  it('extracts is-narrowing from scope clauses and enclosing && guards', () => {
    const scopePolicy =
      'permit(principal is App::Admin, action == App::Action::"read", resource is App::Photo) when { true };';
    expect(getCedarEntityTypeNarrowing(scopePolicy, scopePolicy.length)).toEqual({
      principal: ['App::Admin'],
      resource: ['App::Photo'],
    });

    // `==` entity UIDs do not narrow like `is` type tests.
    const uidPolicy = 'permit(principal == App::Admin::"a", action, resource) when { true };';
    expect(getCedarEntityTypeNarrowing(uidPolicy, uidPolicy.length)).toEqual({
      principal: [],
      resource: [],
    });

    const principalGuard = at(
      'permit(principal, action, resource) when { principal is App::User && principal.‸',
    );
    expect(getCedarEntityTypeNarrowing(principalGuard.text, principalGuard.offset)).toEqual({
      principal: ['App::User'],
      resource: [],
    });

    const resourceGuard = at(
      'permit(principal, action, resource) when { resource is App::Photo && resource.‸',
    );
    expect(getCedarEntityTypeNarrowing(resourceGuard.text, resourceGuard.offset)).toEqual({
      principal: [],
      resource: ['App::Photo'],
    });

    // Guards inside `||` do not hold for the other operand.
    const disjunction = at(
      'permit(principal, action, resource) when { principal is App::User || principal.‸',
    );
    expect(getCedarEntityTypeNarrowing(disjunction.text, disjunction.offset)).toEqual({
      principal: [],
      resource: [],
    });

    // A guard may be separated from the cursor by other conjuncts.
    const chained = at(
      'permit(principal, action, resource) when { principal is App::User && context.ok == true && principal.‸',
    );
    expect(getCedarEntityTypeNarrowing(chained.text, chained.offset)).toEqual({
      principal: ['App::User'],
      resource: [],
    });

    // Scope narrowing and a guard both apply.
    const combined = at(
      'permit(principal is App::User, action, resource) when { principal is App::Admin && principal.‸',
    );
    expect(getCedarEntityTypeNarrowing(combined.text, combined.offset)).toEqual({
      principal: ['App::User', 'App::Admin'],
      resource: [],
    });

    // `if` conditions guard only their `then` branch.
    const ifThen = at(
      'permit(principal, action, resource) when { if principal is App::User then principal.‸ == 1 else false };',
    );
    expect(getCedarEntityTypeNarrowing(ifThen.text, ifThen.offset)).toEqual({
      principal: ['App::User'],
      resource: [],
    });
    const ifElse = at(
      'permit(principal, action, resource) when { if principal is App::User then false else principal.‸ == 1 };',
    );
    expect(getCedarEntityTypeNarrowing(ifElse.text, ifElse.offset)).toEqual({
      principal: [],
      resource: [],
    });

    // Multiple `when` clauses are conjunctive; earlier clauses narrow later ones.
    const secondWhen = at(
      'permit(principal, action, resource) when { principal is App::User } when { principal.‸',
    );
    expect(getCedarEntityTypeNarrowing(secondWhen.text, secondWhen.offset)).toEqual({
      principal: ['App::User'],
      resource: [],
    });
    // A prior `when` still holds inside a following `unless` condition, while
    // an `is` inside the `unless` itself does not narrow.
    const unlessAfterWhen = at(
      'permit(principal, action, resource) when { principal is App::User } unless { principal.‸',
    );
    expect(getCedarEntityTypeNarrowing(unlessAfterWhen.text, unlessAfterWhen.offset)).toEqual({
      principal: ['App::User'],
      resource: [],
    });
    // Prior `when`, an `if` condition, and nested `&&` conjuncts compose.
    const nestedIf = at(
      'permit(principal, action, resource) when { principal is App::User } when { if principal is App::Admin && context.ok then principal.‸ else false }',
    );
    expect(getCedarEntityTypeNarrowing(nestedIf.text, nestedIf.offset)).toEqual({
      principal: ['App::User', 'App::Admin'],
      resource: [],
    });
  });

  it('extracts positive hasTag guards at the cursor', () => {
    const guard = at(
      'permit(principal, action, resource) when { principal.hasTag("x") && principal.‸',
    );
    expect(getCedarTagGuards(guard.text, guard.offset)).toEqual([
      { receiver: 'principal', key: 'x' },
    ]);

    const multi = at(
      'permit(principal, action, resource) when { principal.hasTag("x") && resource.hasTag("y") && principal.‸',
    );
    expect(getCedarTagGuards(multi.text, multi.offset)).toEqual([
      { receiver: 'principal', key: 'x' },
      { receiver: 'resource', key: 'y' },
    ]);

    const nested = at(
      'permit(principal, action, resource) when { principal.manager.hasTag("x") && principal.manager.‸',
    );
    expect(getCedarTagGuards(nested.text, nested.offset)).toEqual([
      { receiver: 'principal.manager', key: 'x' },
    ]);

    // Negated and disjunctive hasTag calls are not guards.
    const negated = at(
      'permit(principal, action, resource) when { !(principal.hasTag("x")) && principal.‸',
    );
    expect(getCedarTagGuards(negated.text, negated.offset)).toEqual([]);
    const disjunction = at(
      'permit(principal, action, resource) when { principal.hasTag("x") || true && principal.‸',
    );
    expect(getCedarTagGuards(disjunction.text, disjunction.offset)).toEqual([]);

    // `if` conditions guard their `then` branch; earlier `when` clauses hold.
    const ifGuard = at(
      'permit(principal, action, resource) when { if principal.hasTag("x") then principal.‸ else false }',
    );
    expect(getCedarTagGuards(ifGuard.text, ifGuard.offset)).toEqual([
      { receiver: 'principal', key: 'x' },
    ]);
    const priorWhen = at(
      'permit(principal, action, resource) when { principal.hasTag("x") } when { principal.‸',
    );
    expect(getCedarTagGuards(priorWhen.text, priorWhen.offset)).toEqual([
      { receiver: 'principal', key: 'x' },
    ]);

    // Prior `when`, `if` condition, and enclosing `&&` conjuncts compose in
    // source order; non-guard conjuncts contribute nothing.
    const combined = at(
      'permit(principal, action, resource) when { principal.hasTag("a") } when { if resource.hasTag("b") && context.ok then principal.‸ else false }',
    );
    expect(getCedarTagGuards(combined.text, combined.offset)).toEqual([
      { receiver: 'principal', key: 'a' },
      { receiver: 'resource', key: 'b' },
    ]);
  });

  it('distinguishes keyless verification from unknown getTag keys', () => {
    const literalPolicy =
      'permit(principal, action, resource) when { principal.getTag("a") == "x" };';
    const literalCall = literalPolicy.indexOf('getTag');
    expect(getTagCallKeyAtOffset(literalPolicy, literalCall + 2)).toBe('a');
    expect(getTagCallKeyAtOffset(literalPolicy, literalPolicy.indexOf('"a"') + 1)).toBe('a');
    expect(
      getTagCallKeyFromNode(
        nodePathAtOffset(parsePolicySet(literalPolicy).root, literalCall + 2).find(
          (node) => node.kind === 'methodCall' && node.attrs?.name === 'getTag',
        ),
      ),
    ).toBe('a');

    // A non-literal key is unknown/unverifiable (`null`), not "no key check".
    const dynamicPolicy =
      'permit(principal, action, resource) when { principal.getTag(k) == "x" };';
    const dynamicCall = dynamicPolicy.indexOf('getTag');
    expect(getTagCallKeyAtOffset(dynamicPolicy, dynamicCall + 2)).toBeNull();
    expect(getTagCallKeyAtOffset(dynamicPolicy, dynamicPolicy.indexOf('k') + 1)).toBeNull();
    expect(
      getTagCallKeyFromNode(
        nodePathAtOffset(parsePolicySet(dynamicPolicy).root, dynamicCall + 2).find(
          (node) => node.kind === 'methodCall' && node.attrs?.name === 'getTag',
        ),
      ),
    ).toBeNull();

    // Outside a getTag call there is no key verification request (`undefined`).
    const guardAt = at(
      'permit(principal, action, resource) when { principal.hasTag("a") && principal.‸ };',
    );
    expect(getTagCallKeyAtOffset(guardAt.text, guardAt.offset)).toBeUndefined();
    expect(getTagCallKeyFromNode(undefined)).toBeUndefined();
    expect(
      getTagCallKeyFromNode(
        nodePathAtOffset(
          parsePolicySet(guardAt.text).root,
          guardAt.text.indexOf('hasTag') + 2,
        ).find((node) => node.kind === 'methodCall' && node.attrs?.name === 'hasTag'),
      ),
    ).toBeUndefined();

    // Non-literal hasTag keys are recorded without a key; they cannot prove a
    // literal getTag key.
    const dynamicGuard = at(
      'permit(principal, action, resource) when { principal.hasTag(k) && principal.‸',
    );
    expect(getCedarTagGuards(dynamicGuard.text, dynamicGuard.offset)).toEqual([
      { receiver: 'principal' },
    ]);

    // `undefined` = do not verify the key (completion); `null` = unverifiable.
    const literalGuards = [{ receiver: 'principal', key: 'a' }];
    expect(tagGuardAllows(literalGuards, 'principal')).toBe(true);
    expect(tagGuardAllows(literalGuards, 'principal', 'a')).toBe(true);
    expect(tagGuardAllows(literalGuards, 'principal', 'b')).toBe(false);
    expect(tagGuardAllows(literalGuards, 'principal', null)).toBe(false);
    expect(tagGuardAllows([{ receiver: 'principal' }], 'principal', 'a')).toBe(false);
    expect(tagGuardAllows([{ receiver: 'principal' }], 'principal', null)).toBe(false);
    expect(tagGuardAllows([{ receiver: 'principal' }], 'principal')).toBe(true);
  });

  it('reuses a pre-parsed document across scope, narrowing, and tag extraction', () => {
    const withCursor = at(
      'permit(principal is App::User, action == App::Action::"read", resource) when { principal.hasTag("x") && principal.‸ };',
    );
    const document = parsePolicySet(withCursor.text);
    expect(getCedarActionScopeDetails(withCursor.text, withCursor.offset, document)).toEqual(
      getCedarActionScopeDetails(withCursor.text, withCursor.offset),
    );
    expect(getCedarEntityTypeNarrowing(withCursor.text, withCursor.offset, document)).toEqual(
      getCedarEntityTypeNarrowing(withCursor.text, withCursor.offset),
    );
    expect(getCedarTagGuards(withCursor.text, withCursor.offset, document)).toEqual(
      getCedarTagGuards(withCursor.text, withCursor.offset),
    );
    expect(
      getCedarTagGuards(
        withCursor.text,
        withCursor.offset,
        document,
        nodePathAtOffset(document.root, withCursor.offset),
      ),
    ).toEqual(getCedarTagGuards(withCursor.text, withCursor.offset));
  });
});

describe('Cedar hover targets', () => {
  it('finds action UIDs, attribute chains, and identifiers', () => {
    const actionLine = '  action == App::Action::"read",';
    expect(getCedarHoverTarget(actionLine, actionLine.indexOf('read') + 1)).toMatchObject({
      kind: 'action',
      actionType: 'App::Action',
      id: 'read',
    });

    const attrLine = '  principal.department == "x",';
    const attr = getCedarHoverTarget(attrLine, attrLine.indexOf('department') + 1);
    expect(attr).toMatchObject({
      kind: 'attribute',
      base: 'principal',
      path: ['department'],
      name: 'department',
    });
    expect(attrLine.slice(attr!.start, attr!.end)).toBe('department');

    const identLine = '  principal is App::User';
    const ident = getCedarHoverTarget(identLine, identLine.indexOf('User') + 1);
    expect(ident).toMatchObject({ kind: 'identifier', name: 'App::User' });

    const enumLine = '  principal == App::Group::"G1",';
    const enumTarget = getCedarHoverTarget(enumLine, enumLine.indexOf('G1') + 1);
    expect(enumTarget).toMatchObject({
      kind: 'entity-eid',
      entityType: 'App::Group',
      id: 'G1',
    });
    expect(enumLine.slice(enumTarget!.start, enumTarget!.end)).toBe('App::Group::"G1"');

    // `is` expects an entity type, not a UID literal.
    const isUidLine = '  principal is App::Group::"G1",';
    expect(getCedarHoverTarget(isUidLine, isUidLine.indexOf('G1') + 1)).toBeNull();

    const nestedLine = '  context.photo.file_size > 0,';
    const nested = getCedarHoverTarget(nestedLine, nestedLine.indexOf('file_size') + 1);
    expect(nested).toMatchObject({
      kind: 'attribute',
      base: 'context',
      path: ['photo', 'file_size'],
      name: 'file_size',
    });
    expect(nestedLine.slice(nested!.start, nested!.end)).toBe('file_size');
  });

  it('ignores hover targets in comments and non-action strings', () => {
    const comment = '// principal.department';
    expect(getCedarHoverTarget(comment, comment.indexOf('department') + 1)).toBeNull();
    const string = 'when { "principal.department" == "x" }';
    expect(getCedarHoverTarget(string, string.indexOf('department') + 1)).toBeNull();
  });
});
