import { describe, expect, it } from 'vitest';

import {
  getCedarActionScope,
  getCedarCompletionContext,
  getCedarHoverTarget,
} from '../languages/cedar-context.js';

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
      ['permit(principal ‸', { kind: 'entity-type' }],
      ['permit(principal is ‸', { kind: 'entity-type' }],
      ['permit(principal, action ‸', { kind: 'action', inString: false }],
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
      ['permit(principal, action, resource) when { ‸', { kind: 'expression' }],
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
      { actionType: 'App::Action', id: 'read' },
    ]);

    const group = 'permit(principal, action in App::Action::"admin", resource);';
    expect(getCedarActionScope(group, group.length)).toEqual([
      { actionType: 'App::Action', id: 'admin' },
    ]);

    const array = 'permit(principal, action in [Action::"read", Action::"write"], resource);';
    expect(getCedarActionScope(array, array.length)).toEqual([
      { actionType: 'Action', id: 'read' },
      { actionType: 'Action', id: 'write' },
    ]);

    const commentOnly = '// action == Action::"read"\n';
    expect(getCedarActionScope(commentOnly, commentOnly.length)).toEqual([]);

    const multiPolicy =
      'permit(principal, action == Action::"read", resource);\n' +
      'permit(principal, action, resource) when { principal.';
    expect(getCedarActionScope(multiPolicy, multiPolicy.length)).toEqual([]);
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

    const enumLine = '  principal is App::Group::"G1",';
    const enumTarget = getCedarHoverTarget(enumLine, enumLine.indexOf('G1') + 1);
    expect(enumTarget).toMatchObject({
      kind: 'entity-eid',
      entityType: 'App::Group',
      id: 'G1',
    });
    expect(enumLine.slice(enumTarget!.start, enumTarget!.end)).toBe('App::Group::"G1"');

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
