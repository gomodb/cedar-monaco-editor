import { describe, expect, it } from 'vitest';

import {
  applyQuickFixEdits,
  buildCedarQuickFixes,
  type QuickFixTextEdit,
} from '../languages/cedar-quick-fixes.js';
import { buildJsonQuickFixes } from '../languages/json-quick-fixes.js';
import type { CedarEditorDiagnostic } from '../types.js';

function diagnostic(
  text: string,
  symbol: string,
  message: string,
  extra: Partial<CedarEditorDiagnostic> = {},
): CedarEditorDiagnostic {
  const start = text.indexOf(symbol);
  expect(start).toBeGreaterThanOrEqual(0);
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: start + 1,
    endLineNumber: 1,
    endColumn: start + symbol.length + 1,
    ...extra,
  };
}

function endDiagnostic(text: string, message: string): CedarEditorDiagnostic {
  const end = text.trimEnd().length;
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: end + 1,
    endLineNumber: 1,
    endColumn: end + 1,
  };
}

function offsetDiagnostic(text: string, offset: number, message: string): CedarEditorDiagnostic {
  return {
    message,
    severity: 'error',
    startLineNumber: 1,
    startColumn: offset + 1,
    endLineNumber: 1,
    endColumn: offset + 1,
  };
}

function applyFix(text: string, edits: QuickFixTextEdit[]): string {
  return applyQuickFixEdits(text, edits);
}

describe('Cedar quick fix candidates', () => {
  it('replaces schema-suggested entity and action typos', () => {
    const entityText = 'permit(principal is App::Usr, action, resource);';
    const entityFixes = buildCedarQuickFixes(entityText, [
      diagnostic(
        entityText,
        'App::Usr',
        'for policy `policy0`, unrecognized entity type `App::Usr`, did you mean `App::User`?',
      ),
    ]);
    expect(entityFixes).toHaveLength(1);
    expect(entityFixes[0].title).toBe('Replace `App::Usr` with `App::User`');
    expect(applyFix(entityText, entityFixes[0].edits)).toBe(
      'permit(principal is App::User, action, resource);',
    );

    const actionText = 'permit(principal, action == App::Action::"raed", resource);';
    const actionFixes = buildCedarQuickFixes(actionText, [
      diagnostic(
        actionText,
        'App::Action::"raed"',
        'for policy `policy0`, unrecognized action `App::Action::"raed"`, did you mean `App::Action::"read"`?',
      ),
    ]);
    expect(actionFixes).toHaveLength(1);
    expect(applyFix(actionText, actionFixes[0].edits)).toBe(
      'permit(principal, action == App::Action::"read", resource);',
    );
  });

  it('replaces only the attribute segment of a principal/context access', () => {
    const text = 'permit(principal, action, resource) when { principal.departmnt == "x" };';
    const fixes = buildCedarQuickFixes(text, [
      diagnostic(
        text,
        'principal.departmnt',
        'for policy `policy0`, attribute `departmnt` on entity type `App::User` not found, did you mean `department`?',
      ),
    ]);
    expect(fixes).toHaveLength(1);
    expect(fixes[0].title).toBe('Replace `departmnt` with `department`');
    expect(fixes[0].edits[0]).toEqual({
      start: text.indexOf('departmnt'),
      end: text.indexOf('departmnt') + 'departmnt'.length,
      text: 'department',
    });
    expect(applyFix(text, fixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.department == "x" };',
    );

    const contextText = 'permit(principal, action, resource) when { context.foo == "x" };';
    const contextFixes = buildCedarQuickFixes(contextText, [
      diagnostic(
        contextText,
        'context.foo',
        'for policy `policy0`, attribute `foo` in context for App::Action::"read" not found, did you mean `attrLong`?',
      ),
    ]);
    expect(applyFix(contextText, contextFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { context.attrLong == "x" };',
    );
  });

  it('adds a missing final semicolon and closes unfinished delimiters', () => {
    const semicolonText = 'permit(principal, action, resource)';
    const semicolonFixes = buildCedarQuickFixes(semicolonText, [
      endDiagnostic(semicolonText, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(semicolonFixes).toHaveLength(1);
    expect(semicolonFixes[0].title).toBe('Add missing semicolon');
    expect(applyFix(semicolonText, semicolonFixes[0].edits)).toBe(
      'permit(principal, action, resource);',
    );

    const parenText = 'permit(principal, action, resource';
    const parenFixes = buildCedarQuickFixes(parenText, [
      endDiagnostic(parenText, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(parenFixes).toHaveLength(1);
    expect(parenFixes[0].title).toBe('Insert missing closing characters (`);`)');
    expect(applyFix(parenText, parenFixes[0].edits)).toBe('permit(principal, action, resource);');

    const braceText = 'permit(principal, action, resource) when { true';
    const braceFixes = buildCedarQuickFixes(braceText, [
      endDiagnostic(braceText, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(applyFix(braceText, braceFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { true};',
    );

    const quotedText = 'permit(principal, action, resource) when { principal.name == "foo';
    const quotedFixes = buildCedarQuickFixes(quotedText, [
      offsetDiagnostic(
        quotedText,
        quotedText.lastIndexOf('"'),
        'failed to parse policies from string: invalid token',
      ),
    ]);
    expect(applyFix(quotedText, quotedFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.name == "foo"};',
    );

    const quotedNewline = 'permit(principal, action, resource) when { principal.name == "foo\n';
    const quotedNewlineFixes = buildCedarQuickFixes(quotedNewline, [
      offsetDiagnostic(
        quotedNewline,
        quotedNewline.lastIndexOf('"'),
        'failed to parse policies from string: invalid token',
      ),
    ]);
    expect(applyFix(quotedNewline, quotedNewlineFixes[0].edits)).toBe(
      'permit(principal, action, resource) when { principal.name == "foo"};\n',
    );
  });

  it('inserts before trailing whitespace/comments using the parser EOF offset', () => {
    const text = 'permit(principal, action, resource)\n';
    const fixes = buildCedarQuickFixes(text, [
      endDiagnostic(text, 'failed to parse policies from string: unexpected end of input'),
    ]);
    expect(applyFix(text, fixes[0].edits)).toBe('permit(principal, action, resource);\n');

    const withComment = 'permit(principal, action, resource) // trailing\n';
    const commentFixes = buildCedarQuickFixes(withComment, [
      offsetDiagnostic(
        withComment,
        withComment.indexOf(')') + 1,
        'failed to parse policies from string: unexpected end of input',
      ),
    ]);
    expect(applyFix(withComment, commentFixes[0].edits)).toBe(
      'permit(principal, action, resource); // trailing\n',
    );
  });

  it('fixes Cedar schema missing semicolons and unclosed braces', () => {
    const semicolonText = 'entity User { department: String }';
    const semicolonFixes = buildCedarQuickFixes(semicolonText, [
      endDiagnostic(
        semicolonText,
        'failed to parse schema from string: error parsing schema: unexpected end of input',
      ),
    ]);
    expect(semicolonFixes).toHaveLength(1);
    expect(semicolonFixes[0].title).toBe('Add missing semicolon');
    expect(applyFix(semicolonText, semicolonFixes[0].edits)).toBe(`${semicolonText};`);

    const braceText = 'entity User { department: String';
    const braceFixes = buildCedarQuickFixes(braceText, [
      endDiagnostic(
        braceText,
        'failed to parse schema from string: error parsing schema: unexpected end of input',
      ),
    ]);
    expect(braceFixes).toHaveLength(1);
    expect(braceFixes[0].title).toContain('Insert missing closing characters');
    expect(applyFix(braceText, braceFixes[0].edits)).toBe('entity User { department: String};');
  });

  it('adds a missing semicolon before a following token or closing brace', () => {
    const schemaText = 'namespace App { entity User { name: String } }';
    const innerFixes = buildCedarQuickFixes(schemaText, [
      diagnostic(
        schemaText,
        '}',
        'failed to parse schema from string: error parsing schema: unexpected token `}`',
      ),
    ]);
    expect(innerFixes).toHaveLength(1);
    expect(innerFixes[0].title).toBe('Add missing semicolon');
    expect(applyFix(schemaText, innerFixes[0].edits)).toBe(
      'namespace App { entity User { name: String ;} }',
    );

    const externalText = 'entity User { name: String } external entity Team;';
    const externalFixes = buildCedarQuickFixes(externalText, [
      diagnostic(
        externalText,
        'external',
        'failed to parse schema from string: error parsing schema: unexpected token `external`',
      ),
    ]);
    expect(externalFixes).toHaveLength(1);
    expect(applyFix(externalText, externalFixes[0].edits)).toBe(
      'entity User { name: String } ;external entity Team;',
    );

    const annotationText = 'entity User { name: String } @doc("x") entity Photo;';
    const annotationFixes = buildCedarQuickFixes(annotationText, [
      diagnostic(
        annotationText,
        '@doc',
        'failed to parse schema from string: error parsing schema: unexpected token `@`',
      ),
    ]);
    expect(annotationFixes).toHaveLength(1);
    expect(applyFix(annotationText, annotationFixes[0].edits)).toBe(
      'entity User { name: String } ;@doc("x") entity Photo;',
    );

    const policyText = 'permit(principal, action, resource) permit(principal, action, resource);';
    const policyFixes = buildCedarQuickFixes(policyText, [
      diagnostic(
        policyText,
        'permit(principal, action, resource);',
        'failed to parse policies from string: unexpected token `permit`',
      ),
    ]);
    expect(policyFixes.some((fix) => fix.title === 'Add missing semicolon')).toBe(true);
  });

  it('builds JSON closing-delimiter and string fixes', () => {
    const entitiesText = '[{"uid":{"type":"App::User"},"attrs":{"department":"x"}';
    const entitiesDiagnostics = endDiagnostic(
      entitiesText,
      "Expected ',' or '}' after property value in JSON",
    );
    const entitiesFixes = buildJsonQuickFixes(entitiesText, [entitiesDiagnostics]);
    expect(entitiesFixes).toHaveLength(1);
    expect(entitiesFixes[0].title).toContain('Insert missing closing characters');
    expect(entitiesFixes[0].title).toContain('}]');
    expect(applyFix(entitiesText, entitiesFixes[0].edits)).toBe(`${entitiesText}}]`);

    const stringText = '{"note":"unterminated';
    const stringFixes = buildJsonQuickFixes(stringText, [
      endDiagnostic(stringText, 'Unterminated string in JSON'),
    ]);
    expect(stringFixes).toHaveLength(1);
    expect(applyFix(stringText, stringFixes[0].edits)).toBe('{"note":"unterminated"}');

    const backslashText = '{"note":"trailing\\';
    const backslashFixes = buildJsonQuickFixes(backslashText, [
      endDiagnostic(backslashText, 'Unterminated string in JSON'),
    ]);
    expect(applyFix(backslashText, backslashFixes[0].edits)).toBe('{"note":"trailing\\\\"}');

    expect(buildJsonQuickFixes('{"a":1}', [])).toEqual([]);
  });

  it('derives truncated JSON closers from AST unclosed containers', () => {
    const arrayText = '[{"a":1';
    const arrayFixes = buildJsonQuickFixes(arrayText, [
      endDiagnostic(arrayText, 'Unexpected end of JSON input'),
    ]);
    expect(applyFix(arrayText, arrayFixes[0].edits)).toBe('[{"a":1}]');

    const objectText = '{"a":[1';
    const objectFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(objectText, 'Unexpected end of JSON input'),
    ]);
    expect(applyFix(objectText, objectFixes[0].edits)).toBe('{"a":[1]}');

    // A mismatched closer implicitly closed the array; insert the missing
    // closer before the enclosing object's closer.
    const mismatchText = '{"a":[1}';
    const mismatchFixes = buildJsonQuickFixes(mismatchText, [
      endDiagnostic(mismatchText, 'Unexpected token }'),
    ]);
    expect(mismatchFixes).toHaveLength(1);
    expect(mismatchFixes[0].title).toContain(']');
    expect(applyFix(mismatchText, mismatchFixes[0].edits)).toBe('{"a":[1]}');

    const reverseMismatchText = '[{"a":1]';
    const reverseMismatchFixes = buildJsonQuickFixes(reverseMismatchText, [
      endDiagnostic(reverseMismatchText, 'Unexpected token ]'),
    ]);
    expect(reverseMismatchFixes).toHaveLength(1);
    expect(applyFix(reverseMismatchText, reverseMismatchFixes[0].edits)).toBe('[{"a":1}]');

    // Root-level stray closers are replaced/removed instead of being left
    // after the inserted closers.
    const rootStrayText = '[[1}';
    const rootStrayFixes = buildJsonQuickFixes(rootStrayText, [
      endDiagnostic(rootStrayText, "Unexpected token '}'"),
    ]);
    expect(rootStrayFixes).toHaveLength(1);
    expect(rootStrayFixes[0].title).toContain('Repair mismatched closing characters');
    expect(applyFix(rootStrayText, rootStrayFixes[0].edits)).toBe('[[1]]');
    expect(() => JSON.parse(applyFix(rootStrayText, rootStrayFixes[0].edits))).not.toThrow();

    const rootStraySimpleText = '[1}';
    const rootStraySimpleFixes = buildJsonQuickFixes(rootStraySimpleText, [
      endDiagnostic(rootStraySimpleText, "Unexpected token '}'"),
    ]);
    expect(applyFix(rootStraySimpleText, rootStraySimpleFixes[0].edits)).toBe('[1]');

    const rootObjectStrayText = '{"a":1]';
    const rootObjectStrayFixes = buildJsonQuickFixes(rootObjectStrayText, [
      endDiagnostic(rootObjectStrayText, "Unexpected token ']'"),
    ]);
    expect(applyFix(rootObjectStrayText, rootObjectStrayFixes[0].edits)).toBe('{"a":1}');

    const extraStrayText = '[1]]';
    const extraStrayFixes = buildJsonQuickFixes(extraStrayText, [
      endDiagnostic(extraStrayText, "Unexpected token ']'"),
    ]);
    expect(extraStrayFixes).toHaveLength(1);
    expect(extraStrayFixes[0].title).toContain('Remove stray closing character');
    expect(applyFix(extraStrayText, extraStrayFixes[0].edits)).toBe('[1]');

    // Brackets inside a line comment are not container structure (the old
    // delimiter scanner would pop the array on `]` inside the comment).
    const commentText = '["x" // ]\n';
    const commentFixes = buildJsonQuickFixes(commentText, [
      endDiagnostic(commentText, 'Unexpected end of JSON input'),
    ]);
    expect(applyFix(commentText, commentFixes[0].edits)).toBe('["x" // ]\n]');

    // EOF closers must not land inside a trailing line/block comment.
    const lineCommentText = '["x" // comment';
    const lineCommentFixes = buildJsonQuickFixes(lineCommentText, [
      endDiagnostic(lineCommentText, 'Unexpected end of JSON input'),
    ]);
    expect(lineCommentFixes).toHaveLength(2);
    expect(lineCommentFixes[0].title).toContain('Insert missing closing characters');
    expect(applyFix(lineCommentText, lineCommentFixes[0].edits)).toBe('["x" // comment\n]');
    expect(lineCommentFixes[1].title).toContain('Remove trailing comment');
    expect(applyFix(lineCommentText, lineCommentFixes[1].edits)).toBe('["x" ]');
    expect(() => JSON.parse(applyFix(lineCommentText, lineCommentFixes[1].edits))).not.toThrow();

    const blockCommentText = '{"a":1 /* comment';
    const blockCommentFixes = buildJsonQuickFixes(blockCommentText, [
      endDiagnostic(blockCommentText, 'Unexpected end of JSON input'),
    ]);
    expect(blockCommentFixes).toHaveLength(2);
    expect(applyFix(blockCommentText, blockCommentFixes[0].edits)).toBe('{"a":1 /* comment*/}');
    expect(applyFix(blockCommentText, blockCommentFixes[1].edits)).toBe('{"a":1 }');
    expect(() => JSON.parse(applyFix(blockCommentText, blockCommentFixes[1].edits))).not.toThrow();

    const rootStrayCommentText = '[[1} // comment';
    const rootStrayCommentFixes = buildJsonQuickFixes(rootStrayCommentText, [
      endDiagnostic(rootStrayCommentText, "Unexpected token '}'"),
    ]);
    expect(rootStrayCommentFixes).toHaveLength(2);
    expect(applyFix(rootStrayCommentText, rootStrayCommentFixes[0].edits)).toBe('[[1]] // comment');
    expect(applyFix(rootStrayCommentText, rootStrayCommentFixes[1].edits)).toBe('[[1]] ');

    const trailingLineText = '{"a":1} // comment';
    const trailingLineFixes = buildJsonQuickFixes(trailingLineText, [
      endDiagnostic(trailingLineText, "Unexpected token '/'"),
    ]);
    expect(trailingLineFixes).toHaveLength(1);
    expect(trailingLineFixes[0].title).toBe('Remove trailing comment');
    expect(applyFix(trailingLineText, trailingLineFixes[0].edits)).toBe('{"a":1} ');
    expect(() => JSON.parse(applyFix(trailingLineText, trailingLineFixes[0].edits))).not.toThrow();
  });

  it('builds JSON missing-comma fixes from parser positions', () => {
    const objectText = '{"a":1 "b":2}';
    const objectFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(
        objectText,
        "Expected ',' or '}' after property value in JSON at position 7 (line 1 column 8)",
      ),
    ]);
    expect(objectFixes).toHaveLength(1);
    expect(objectFixes[0].title).toBe('Insert missing comma');
    expect(applyFix(objectText, objectFixes[0].edits)).toBe('{"a":1 ,"b":2}');

    const arrayText = '[1 2]';
    const arrayFixes = buildJsonQuickFixes(arrayText, [
      endDiagnostic(
        arrayText,
        "Expected ',' or ']' after array element in JSON at position 3 (line 1 column 4)",
      ),
    ]);
    expect(arrayFixes).toHaveLength(1);
    expect(applyFix(arrayText, arrayFixes[0].edits)).toBe('[1 ,2]');

    const firefoxFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(
        objectText,
        "JSON.parse: expected ',' or '}' after property value in object at line 1 column 8 of the JSON data",
      ),
    ]);
    expect(firefoxFixes).toHaveLength(1);
    expect(firefoxFixes[0].title).toBe('Insert missing comma');
    expect(applyFix(objectText, firefoxFixes[0].edits)).toBe('{"a":1 ,"b":2}');

    // Missing-comma positions come from the JSON AST, so engine-specific
    // `JSON.parse` message formats are irrelevant (including Safari-style text).
    const safariFixes = buildJsonQuickFixes(objectText, [
      endDiagnostic(objectText, "JSON Parse error: Expected '}'"),
    ]);
    expect(safariFixes).toHaveLength(1);
    expect(applyFix(objectText, safariFixes[0].edits)).toBe('{"a":1 ,"b":2}');
  });

  it('does not offer unverified/unclear fixes', () => {
    const text = 'permit(principal, action, resource);\nwhen { true }';
    expect(
      buildCedarQuickFixes(text, [
        diagnostic(text, '{', 'failed to parse policies from string: unexpected token `{`'),
      ]),
    ).toEqual([]);

    const typoText = 'permit(principal is App::User, action, resource);';
    expect(
      buildCedarQuickFixes(typoText, [
        diagnostic(
          typoText,
          'App::User',
          'for policy `policy0`, unrecognized entity type `App::Usr`, did you mean `App::User`?',
        ),
      ]),
    ).toEqual([]);

    const noHelpText = 'permit(principal is App::Usr, action, resource);';
    expect(
      buildCedarQuickFixes(noHelpText, [
        diagnostic(
          noHelpText,
          'App::Usr',
          'for policy `policy0`, unrecognized entity type `App::Usr`',
        ),
      ]),
    ).toEqual([]);
  });
});
