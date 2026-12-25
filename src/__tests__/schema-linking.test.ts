import { describe, expect, it } from 'vitest';

import {
  mapIncompleteExternalWarnings,
  mapLinkDiagnostics,
  mapLinkIssues,
  mapSchemaLinkDiagnostics,
} from '../core/link-issues';

describe('link error source mapping', () => {
  it('maps duplicate declarations and parse errors to schema positions', () => {
    const inputs = [
      { type: 'cedarFormat' as const, value: 'entity X;' },
      {
        type: 'cedarFormat' as const,
        value: 'namespace App {\n  entity X;\n  action "read";\n}',
      },
    ];
    const duplicate = mapLinkIssues(
      [{ message: 'entity type `X` is defined twice', help: null }],
      inputs,
    );
    expect(duplicate[0]).toMatchObject({
      target: 'X',
      schemaIndex: 1,
      startLineNumber: 2,
      startColumn: 10,
      endLineNumber: 2,
      endColumn: 11,
    });

    const repeatedText = 'action "read";\naction "read";';
    const repeated = mapLinkIssues(
      [{ message: 'action `Action::"read"` is defined twice', help: null }],
      [{ type: 'cedarFormat' as const, value: repeatedText }],
    );
    expect(repeated[0]).toMatchObject({
      target: 'Action::"read"',
      schemaIndex: 0,
      startLineNumber: 2,
      startColumn: 9,
    });

    const brokenText = 'namespace App { entity Bad { bad } }';
    const brokenOffset = brokenText.indexOf(' bad }') + ' bad '.length;
    const parseIssues = mapLinkIssues(
      [
        {
          message: 'failed to parse schema from string: error parsing schema: unexpected token `}`',
          help: null,
          sourceLocations: [{ start: brokenOffset, end: brokenOffset + 1 }],
        },
      ],
      [
        { type: 'cedarFormat' as const, value: 'entity User;' },
        { type: 'cedarFormat' as const, value: brokenText },
      ],
    );
    expect(parseIssues[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: brokenOffset + 1,
      endColumn: brokenOffset + 2,
    });
  });

  it('maps schema-editor link issues to current-schema coordinates or linked labels', () => {
    const diagnostics = mapSchemaLinkDiagnostics(
      [
        {
          message: 'entity type `X` is defined twice',
          schemaIndex: 0,
          startLineNumber: 2,
          startColumn: 3,
          endLineNumber: 2,
          endColumn: 4,
          target: 'X',
        },
        {
          message: 'failed to parse schema',
          schemaIndex: 1,
          target: 'Bad',
        },
      ],
      ['fallback'],
      'entity X;\n  entity X;',
    );
    expect(diagnostics[0]).toMatchObject({
      startLineNumber: 2,
      startColumn: 3,
      endColumn: 4,
    });
    expect(diagnostics[1]?.message).toContain('Linked schema #1 (linkedSchemas[0])');
    expect(diagnostics[1]?.startLineNumber).toBe(1);
  });

  it('moves editor link diagnostics onto matching policy references', () => {
    const diagnostics = [
      {
        message: 'entity type `X` is defined twice',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    const content = 'permit(principal is X, action == App::Action::"read", resource);';
    const mapped = mapLinkDiagnostics(
      diagnostics,
      [{ message: 'entity type `X` is defined twice', target: 'X' }],
      content,
    );
    expect(mapped[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: content.indexOf('X') + 1,
      endColumn: content.indexOf('X') + 2,
    });
    expect(mapLinkDiagnostics(diagnostics, undefined, content)).toEqual(diagnostics);
  });

  it('anchors incomplete-external warnings to declarations and falls back to line 1', () => {
    const schemaText = `namespace App {
  external entity Missing;
  external action "read";
}`;
    const warnings = mapIncompleteExternalWarnings(
      schemaText,
      ['App::Missing'],
      ['App::Action::"read"'],
    );
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `App::Missing` is not defined by a linked schema.',
      severity: 'warning',
      startLineNumber: 2,
      startColumn: 19,
      endLineNumber: 2,
      endColumn: 26,
    });
    expect(warnings[1]).toMatchObject({
      message:
        'Schema is incomplete: external action `App::Action::"read"` is not defined by a linked schema.',
      severity: 'warning',
      startLineNumber: 3,
      startColumn: 20,
      endLineNumber: 3,
      endColumn: 24,
    });

    const fallback = mapIncompleteExternalWarnings('entity User;', ['App::Nope'], []);
    expect(fallback[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });
});
