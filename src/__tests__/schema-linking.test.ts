import cedarWasmNode from '@cedar-policy/cedar-wasm/nodejs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { lexCedar } from '../core/cedar/index.js';
import { lexCedarWithIssues } from '../core/cedar/lexer.js';
import { mapIncompleteExternalWarnings } from '../core/incomplete-external-warnings';
import {
  byteOffsetToUtf16,
  byteRangeFits,
  locateJsonReference,
  mapLinkDiagnostics,
  mapLinkIssues,
  mapSchemaLinkDiagnostics,
  positionAt,
  positionAtByteOffset,
  schemaSourceFormat,
  utf8ByteLength,
} from '../core/link-issues';
import {
  actionTypeForNamespace,
  encodeActionUid,
  findJsonSemanticReferenceSpan,
  findJsonStringSpan,
  parseActionUid,
  referencedJsonNames,
  unescapeCedarString,
} from '../core/schema-diagnostics';
import { DUPLICATE_JSON_KEY_MESSAGE } from '../core/schema-json-diagnostics';
import { cedarTargetMatch, issueTarget } from '../core/schema-targets';
import { mapJsonSchemaIncompleteExternalWarnings } from '../languages/json-schema-external-warnings';
import {
  bindWorkerMessageHandler,
  handleDescribeSchema,
  handleJsonValidate,
  handlePolicyFormat,
  handlePolicyValidate,
  handleSchemaValidate,
  type WorkerContext,
} from '../workers/cedar.worker';
import {
  handleLinkSchemas,
  handleSchemaCompleteness,
  resolveJsonSchema,
  resolveJsonSchemas,
  resolvePolicySchema,
  resolvePolicySchemas,
  setSchemaLinkingWasm,
} from '../workers/schema-linking';

// Count lexer work in target mapping while still delegating to the real lexer.
// `token-cache` imports the lexer leaf directly (not the CST/parser barrel), so
// the spy targets that leaf module.
vi.mock('../core/cedar/lexer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core/cedar/lexer.js')>();
  return { ...actual, lexCedarWithIssues: vi.fn(actual.lexCedarWithIssues) };
});

type LinkingWasm = NonNullable<Parameters<typeof setSchemaLinkingWasm>[0]>;
type WorkerWasm = NonNullable<Parameters<typeof handlePolicyValidate>[1]>;

const wasm = cedarWasmNode as unknown as LinkingWasm;
const workerWasm = cedarWasmNode as unknown as WorkerWasm;

beforeAll(() => {
  setSchemaLinkingWasm(wasm);
});

afterAll(() => {
  setSchemaLinkingWasm(null);
});

const JSON_SCHEMA = { '': { entityTypes: { User: {} }, actions: {} } };
const JSON_SCHEMA_TEXT = JSON.stringify(JSON_SCHEMA);

function lineColumnOf(content: string, needle: string): { line: number; column: number } {
  const index = content.indexOf(needle);
  expect(index).toBeGreaterThanOrEqual(0);
  const before = content.slice(0, index);
  const lines = before.split('\n');
  return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
}

function lineColumnAt(content: string, offset: number): { line: number; column: number } {
  const before = content.slice(0, offset);
  const lines = before.split('\n');
  return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
}

/**
 * Lexer-backed oracle for Cedar target references (comments skipped, action ids
 * decoded, qualified entity UID chains). Used for parity checks against target
 * mapping in `link-diagnostics`.
 */
function lexerTargetSpan(content: string, target: string): { start: number; end: number } | null {
  const tokens = lexCedar(content).filter((token) => token.kind !== 'comment');
  const action = parseActionUid(target);
  if (action) {
    const chain = action.namespace ? [...action.namespace.split('::'), 'Action'] : ['Action'];
    for (let index = 0; index < tokens.length; index += 1) {
      const first = tokens[index];
      if (first?.kind !== 'word' || first.text !== chain[0]) continue;
      const previous = tokens[index - 1];
      if (previous?.kind === 'punct' && previous.text === '::') continue;
      let cursor = index;
      let matched = true;
      for (const part of chain) {
        const token = tokens[cursor];
        if (token?.kind !== 'word' || token.text !== part) {
          matched = false;
          break;
        }
        const separator = tokens[cursor + 1];
        if (separator?.kind !== 'punct' || separator.text !== '::') {
          matched = false;
          break;
        }
        cursor += 2;
      }
      if (!matched) continue;
      const idToken = tokens[cursor];
      if (idToken?.kind !== 'string') continue;
      const raw = idToken.text.slice(1, idToken.text.endsWith('"') ? -1 : undefined);
      if ((idToken.value ?? unescapeCedarString(raw)) !== action.id) continue;
      return { start: first.span.start, end: idToken.span.end };
    }
    return null;
  }
  const parts = target.split('::');
  for (let index = 0; index < tokens.length; index += 1) {
    const first = tokens[index];
    if (first?.kind !== 'word' || first.text !== parts[0]) continue;
    const previous = tokens[index - 1];
    if (previous?.kind === 'punct' && previous.text === '::') continue;
    let cursor = index;
    let matched = true;
    for (let part = 0; part < parts.length; part += 1) {
      const token = tokens[cursor];
      if (token?.kind !== 'word' || token.text !== parts[part]) {
        matched = false;
        break;
      }
      if (part === parts.length - 1) {
        cursor += 1;
        break;
      }
      const separator = tokens[cursor + 1];
      if (separator?.kind !== 'punct' || separator.text !== '::') {
        matched = false;
        break;
      }
      cursor += 2;
    }
    if (!matched) continue;
    const next = tokens[cursor];
    if (next?.kind === 'punct' && next.text === '::' && tokens[cursor + 1]?.kind !== 'string') {
      continue;
    }
    return { start: first.span.start, end: tokens[cursor - 1]!.span.end };
  }
  return null;
}

describe('schema input resolution (raw Cedar vs JSON, typed wrappers)', () => {
  it('treats raw strings starting with { or [ as JSON and everything else as Cedar text', () => {
    expect(resolvePolicySchema('entity User;')).toBe('entity User;');
    expect(resolveJsonSchema('entity User;')).toBe('entity User;');
    expect(resolveJsonSchema('  // comment\nentity User;')).toBe('  // comment\nentity User;');
    expect(resolvePolicySchema(JSON_SCHEMA_TEXT)).toEqual(JSON_SCHEMA);
    expect(resolveJsonSchema(`  \n${JSON_SCHEMA_TEXT}`)).toEqual(JSON_SCHEMA);
    expect(() => resolvePolicySchema('[]')).toThrow(
      'failed to parse schema from JSON: invalid type: sequence, expected a map',
    );
    expect(resolveJsonSchema('')).toBe('');
    expect(resolvePolicySchema('')).toBe('');
    expect(resolvePolicySchema(undefined)).toBeUndefined();
    expect(resolveJsonSchema(undefined)).toBeUndefined();
    expect(schemaSourceFormat('entity User;')).toBe('cedar');
    expect(schemaSourceFormat('  {"": {}}')).toBe('json');
    expect(schemaSourceFormat({ type: 'cedarFormat', value: '{}' })).toBe('cedar');
    expect(schemaSourceFormat({ type: 'cedarJson', value: 'entity User;' })).toBe('json');
  });

  it('requires valid JSON for raw strings starting with { or [', () => {
    expect(() => resolvePolicySchema('{not json')).toThrow();
    expect(() => resolveJsonSchema('[not json')).toThrow();
    expect(() => resolvePolicySchema('  {"": }')).toThrow();
  });

  it('honors typed wrappers strictly (cedarFormat is Cedar text even when it starts with {; cedarJson never falls back)', () => {
    expect(resolveJsonSchema({ type: 'cedarFormat', value: JSON_SCHEMA_TEXT })).toBe(
      JSON_SCHEMA_TEXT,
    );
    expect(resolvePolicySchema({ type: 'cedarFormat', value: 'entity User;' })).toBe(
      'entity User;',
    );
    expect(resolvePolicySchema({ type: 'cedarFormat', value: '' })).toBe('');
    expect(resolvePolicySchema({ type: 'cedarJson', value: JSON_SCHEMA_TEXT })).toEqual(
      JSON_SCHEMA,
    );
    expect(() => resolveJsonSchema({ type: 'cedarJson', value: 'entity User;' })).toThrow();
    expect(() => resolvePolicySchema({ type: 'cedarJson', value: '{bad' })).toThrow();
  });

  it('requires cedarJson values to decode to a non-null JSON object', () => {
    const cases: Array<[string, string]> = [
      ['""', 'failed to parse schema from JSON: invalid type: string "", expected a map'],
      [
        '"entity User;"',
        'failed to parse schema from JSON: invalid type: string "entity User;", expected a map',
      ],
      ['null', 'failed to parse schema from JSON: invalid type: null, expected a map'],
      ['123', 'failed to parse schema from JSON: invalid type: integer `123`, expected a map'],
      ['[]', 'failed to parse schema from JSON: invalid type: sequence, expected a map'],
      ['true', 'failed to parse schema from JSON: invalid type: boolean `true`, expected a map'],
    ];
    for (const [value, message] of cases) {
      expect(() => resolvePolicySchema({ type: 'cedarJson', value })).toThrow(message);
      expect(() => resolveJsonSchema({ type: 'cedarJson', value })).toThrow(message);
    }

    // Raw empty text is still an empty Cedar-format schema; raw JSON arrays now
    // go through the same object guard as cedarJson and are rejected identically.
    expect(resolvePolicySchema('')).toBe('');
    expect(() => resolvePolicySchema('[]')).toThrow(
      'failed to parse schema from JSON: invalid type: sequence, expected a map',
    );
    expect(() => resolveJsonSchema('[]')).toThrow(
      'failed to parse schema from JSON: invalid type: sequence, expected a map',
    );
    expect(resolvePolicySchema({ type: 'cedarJson', value: '{}' })).toEqual({});
  });

  it('rejects raw JSON array schema strings with the same guard and message as cedarJson', () => {
    const message = 'failed to parse schema from JSON: invalid type: sequence, expected a map';
    expect(() => resolvePolicySchema('[]')).toThrow(message);
    expect(() => resolveJsonSchema('[]')).toThrow(message);
    expect(() => resolvePolicySchema('  \n[]')).toThrow(message);
    expect(() => resolvePolicySchemas('[]', undefined, wasm)).toThrow(message);
    expect(() => resolvePolicySchemas('[]', ['entity User;'], wasm)).toThrow(message);

    // The worker surfaces the same Schema:-prefixed 1:1 diagnostic either way.
    const raw = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 160,
        content: 'permit(principal, action, resource);',
        schema: '[]',
      },
      workerWasm,
    );
    const typed = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 161,
        content: 'permit(principal, action, resource);',
        schema: { type: 'cedarJson', value: '[]' },
      },
      workerWasm,
    );
    expect(raw.diagnostics).toHaveLength(1);
    expect(raw.diagnostics[0]).toMatchObject({
      message: `Schema: ${message}`,
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
    expect(typed.diagnostics).toEqual(raw.diagnostics);

    // Raw empty text remains an empty Cedar-format schema; `{}` is a JSON object.
    expect(resolvePolicySchema('')).toBe('');
    expect(resolvePolicySchema('{}')).toEqual({});
  });

  it('resolves single inputs with their detected format and links multiple inputs', () => {
    expect(resolvePolicySchemas('entity User;')).toEqual({ schema: 'entity User;' });
    expect(resolveJsonSchemas('entity User;')).toEqual({ schema: 'entity User;' });
    expect(resolvePolicySchemas(JSON_SCHEMA_TEXT)).toEqual({ schema: JSON_SCHEMA });
    expect(resolvePolicySchemas(undefined)).toEqual({});

    const linked = resolvePolicySchemas('entity User { ip: ipaddr };', ['entity Team;'], wasm);
    expect(linked.schema).toMatchObject({
      '': {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { ip: { type: 'Extension', name: 'ipaddr' } },
            },
          },
          Team: {},
        },
      },
    });

    // Raw JSON schema text is parsed before linking too.
    const linkedJson = resolvePolicySchemas(
      JSON_SCHEMA_TEXT,
      ['namespace App { entity Team; }'],
      wasm,
    );
    expect(linkedJson.schema).toMatchObject({
      '': { entityTypes: { User: {} } },
      App: { entityTypes: { Team: {} } },
    });

    // An empty-string linked schema is a real (empty) Cedar schema, not "absent".
    const withEmpty = resolvePolicySchemas('entity User;', [''], wasm);
    expect(withEmpty.schema).toMatchObject({ '': { entityTypes: { User: {} } } });
  });
});

describe('UTF-8 byte offset helpers', () => {
  it('maps byte offsets into UTF-16 code units for ASCII, CJK, and emoji', () => {
    const text = '// 中文😀\nentity Foo;';
    const cjkBytes = utf8ByteLength('// 中文');
    expect(cjkBytes).toBe(3 + 6);
    expect(byteOffsetToUtf16(text, cjkBytes)).toBe(5);
    const emojiStart = utf8ByteLength('// 中文');
    expect(byteOffsetToUtf16(text, emojiStart)).toBe(5);
    expect(byteOffsetToUtf16(text, emojiStart + 4)).toBe(7);
    expect(byteOffsetToUtf16(text, utf8ByteLength(text) + 10)).toBe(text.length);
    expect(byteOffsetToUtf16(text, 0)).toBe(0);
    expect(byteOffsetToUtf16(text, -1)).toBe(0);

    expect(positionAt(text, text.indexOf('entity'))).toEqual({ lineNumber: 2, column: 1 });
    expect(positionAtByteOffset(text, utf8ByteLength('// 中文😀\n'))).toEqual({
      lineNumber: 2,
      column: 1,
    });
    expect(text.indexOf('entity') + 1).toBe(9);
  });

  it('counts unpaired surrogates as one U+FFFD (3 bytes) and keeps byte helpers in sync', () => {
    // A lone high surrogate must not consume the following code unit: the old
    // logic counted 4 bytes and skipped 中, reporting 5 instead of 7.
    const text = 'a\uD800中';
    expect(text.length).toBe(3);
    expect(utf8ByteLength(text)).toBe(7);
    expect(utf8ByteLength('a\uD800\uDC00中')).toBe(1 + 4 + 3);
    expect(utf8ByteLength('\uDC00')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);

    // byteRangeFits and byteOffsetToUtf16 agree on the same byte counts.
    expect(byteRangeFits(text, 0, 7)).toBe(true);
    expect(byteRangeFits(text, 0, 8)).toBe(false);
    expect(byteOffsetToUtf16(text, 1)).toBe(1);
    expect(byteOffsetToUtf16(text, 4)).toBe(2);
    expect(byteOffsetToUtf16(text, 7)).toBe(3);
    expect(byteOffsetToUtf16(text, 8)).toBe(3);
  });

  it('accepts ranges within the UTF-16 text length without counting bytes', () => {
    // UTF-8 bytes >= UTF-16 code units, so `end <= text.length` always fits;
    // only ranges extending past the string's code units need the byte count.
    const text = '中文😀';
    expect(text.length).toBe(4);
    expect(utf8ByteLength(text)).toBe(10);
    expect(byteRangeFits(text, 0, 4)).toBe(true);
    expect(byteRangeFits(text, 1, 4)).toBe(true);
    // Ranges beyond `text.length` are checked against the real UTF-8 length.
    expect(byteRangeFits(text, 0, 10)).toBe(true);
    expect(byteRangeFits(text, 4, 10)).toBe(true);
    expect(byteRangeFits(text, 0, 11)).toBe(false);
    expect(byteRangeFits(text, 10, 11)).toBe(false);
    // Invalid bounds are rejected before the byte-count shortcut.
    expect(byteRangeFits(text, -1, 2)).toBe(false);
    expect(byteRangeFits(text, 3, 2)).toBe(false);
    expect(byteRangeFits(text, Number.NaN, 2)).toBe(false);
    expect(byteRangeFits(text, 0, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('link error source mapping', () => {
  it('maps duplicate declarations to their declarations (qualified names only)', () => {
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

    const duplicateRoot = mapLinkIssues(
      [{ message: 'entity type `X` is defined twice', help: null }],
      [
        { type: 'cedarFormat' as const, value: 'entity X;' },
        { type: 'cedarFormat' as const, value: 'entity X;' },
      ],
    );
    expect(duplicateRoot[0]).toMatchObject({
      target: 'X',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 8,
      endColumn: 9,
    });

    const shadow = mapLinkIssues(
      [
        {
          message: 'definition of `App::X` illegally shadows the existing definition of `X`',
          help: 'try renaming one of the definitions, or moving `X` to a different namespace',
          sourceLocations: [{ start: 16, end: 25 }],
        },
      ],
      [
        { type: 'cedarFormat' as const, value: 'entity X;' },
        { type: 'cedarFormat' as const, value: 'namespace App { entity X; }' },
      ],
    );
    expect(shadow[0]).toMatchObject({
      target: 'App::X',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 17,
      endColumn: 26,
    });
  });

  it('maps enum value mismatches, ancestor changes, and action parent mismatches to targets', () => {
    const enumMismatch = mapLinkIssues(
      [
        {
          message:
            'enumerated entity type `DocumentType` has different values in different schemas',
          help: null,
        },
      ],
      [
        { type: 'cedarFormat' as const, value: 'entity DocumentType enum ["contract"];' },
        { type: 'cedarFormat' as const, value: 'entity DocumentType enum ["invoice"];' },
      ],
    );
    expect(enumMismatch[0]).toMatchObject({
      target: 'DocumentType',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 8,
      endColumn: 20,
    });

    const ancestor = mapLinkIssues(
      [
        {
          message: 'linking would add ancestors to defined entity type `Document`',
          help: null,
        },
      ],
      [
        {
          type: 'cedarFormat' as const,
          value: 'external entity Folder;\nentity Document in Folder;',
        },
        {
          type: 'cedarFormat' as const,
          value: 'external entity Account;\nexternal entity Folder in Account;',
        },
      ],
    );
    expect(ancestor[0]).toMatchObject({
      target: 'Document',
      schemaIndex: 0,
      startLineNumber: 2,
      startColumn: 8,
      endColumn: 16,
    });

    const actionParents = mapLinkIssues(
      [
        {
          message: 'declarations of action `Action::"viewDocument"` have different parents',
          help: null,
        },
      ],
      [
        { type: 'cedarFormat' as const, value: 'external action viewDocument;' },
        {
          type: 'cedarFormat' as const,
          value: 'external action readActions;\nexternal action viewDocument in readActions;',
        },
      ],
    );
    expect(actionParents[0]).toMatchObject({
      target: 'Action::"viewDocument"',
      schemaIndex: 1,
      startLineNumber: 2,
      startColumn: 17,
      endColumn: 29,
    });
  });

  it('handles escaped action ids when locating targets', () => {
    const escapedSource = 'namespace App { action "a\\"b"; }';
    const issues = mapLinkIssues(
      [{ message: 'action `App::Action::"a\\"b"` is defined twice', help: null }],
      [
        { type: 'cedarFormat' as const, value: 'action "a\\"b";' },
        { type: 'cedarFormat' as const, value: escapedSource },
      ],
    );
    expect(issues[0]).toMatchObject({
      target: 'App::Action::"a\\"b"',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: escapedSource.indexOf('a\\"b') + 1,
      endColumn: escapedSource.indexOf('a\\"b') + 5,
    });
  });

  it('decodes unterminated escaped-quote action ids without dropping the raw span', () => {
    // Every raw id is `a\"` (3 source characters) and decodes to `a"`: a closed
    // id whose content ends in an escaped quote, an unterminated id at EOF, and
    // an unterminated id ended by a newline. Only the lexer's `unterminated`
    // flag distinguishes the latter two from the closed literal.
    const rawId = 'a\\"';
    const expectation = { offset: 8, length: rawId.length };
    const sources = ['action "a\\"";', 'action "a\\"', 'action "a\\"\nentity User;'];
    for (const source of sources) {
      expect(cedarTargetMatch(source, 'Action::"a\\""'), source).toEqual(expectation);
    }
    // Declarations after the newline-terminated string are still walked, and a
    // plain closed id keeps its normal span.
    const mixed = 'action "a\\"\nentity User;';
    expect(cedarTargetMatch(mixed, 'User')).toEqual({
      offset: mixed.indexOf('User'),
      length: 'User'.length,
    });
    expect(cedarTargetMatch('action "read";', 'Action::"read"')).toEqual({
      offset: 'action "'.length,
      length: 'read'.length,
    });
  });

  it('never attributes from input length alone and honors precomputed schema indices', () => {
    const inputs = [
      { type: 'cedarFormat' as const, value: 'entity Foo {' },
      { type: 'cedarFormat' as const, value: 'entity User; entity Another; entity Third;' },
    ];
    const error = {
      message: 'failed to parse schema from string: error parsing schema: unexpected end of input',
      help: null,
      sourceLocations: [{ start: 12, end: 12 }],
    };
    // Without attribution, a location-only error is not guessed onto a longer linked input.
    const unattributed = mapLinkIssues([error], inputs);
    expect(unattributed[0].schemaIndex).toBeUndefined();

    const attributed = mapLinkIssues([error], inputs, { schemaIndices: [0] });
    expect(attributed[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: 13,
      endLineNumber: 1,
      endColumn: 13,
    });

    const resolvedByOption = mapLinkIssues([error], inputs, {
      resolveSchemaIndex: (_error, errorIndex) => (errorIndex === 0 ? 1 : undefined),
    });
    expect(resolvedByOption[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 13,
      endLineNumber: 1,
      endColumn: 13,
    });
  });

  it('attributes an exact referenced token across non-ASCII byte offsets without wasm hints', () => {
    const current = '// 中文注释\nentity Foo { x: Nope };';
    const linked = 'entity User; entity Another; entity Third;';
    const error = {
      message: 'failed to resolve type: Nope',
      help: '`Nope` has not been declared as a common or entity type',
      sourceLocations: [{ start: utf8ByteLength('// 中文注释\nentity Foo { x: '), end: 36 }],
    };
    const issues = mapLinkIssues(
      [error],
      [
        { type: 'cedarFormat' as const, value: current },
        { type: 'cedarFormat' as const, value: linked },
      ],
    );
    const expected = lineColumnOf(current, 'Nope');
    expect(issues[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + 4,
    });
  });

  it('attributes plural unresolved-type lists by their first name using the shared parser', () => {
    const prefix = '// 中文注释\nentity Foo { x: ';
    const current = `${prefix}Nope };`;
    const linked = 'entity User; entity Another; entity Third;';
    const error = {
      message: 'failed to resolve types:   Nope , Other ',
      help: '`Nope` has not been declared as a common or entity type',
      sourceLocations: [{ start: utf8ByteLength(prefix), end: utf8ByteLength(`${prefix}Nope`) }],
    };
    const issues = mapLinkIssues(
      [error],
      [
        { type: 'cedarFormat' as const, value: current },
        { type: 'cedarFormat' as const, value: linked },
      ],
    );
    const expected = lineColumnOf(current, 'Nope');
    expect(issues[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + 'Nope'.length,
    });
  });

  it('attributes unexpected-token errors by the reported byte offset without wasm hints', () => {
    const current = 'entity User;';
    const prefix = '// 中文\nentity Bad { bad ';
    const linked = `${prefix}}`;
    const error = {
      message: 'failed to parse schema from string: error parsing schema: unexpected token `}`',
      help: null,
      sourceLocations: [{ start: utf8ByteLength(prefix), end: utf8ByteLength(prefix) + 1 }],
    };
    const issues = mapLinkIssues([error], [current, linked]);
    const expected = lineColumnOf(linked, '}');
    expect(issues[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + 1,
    });
  });

  it('validates schemaIndex hints before inference (NaN, fractional, out of range)', () => {
    const current = 'entity User;';
    const linked = 'entity Bar { y: Nope };';
    const prefix = 'entity Bar { y: ';
    const error = {
      message: 'failed to resolve type: Nope',
      help: '`Nope` has not been declared as a common or entity type',
      sourceLocations: [{ start: utf8ByteLength(prefix), end: utf8ByteLength(`${prefix}Nope`) }],
    };
    const expected = lineColumnOf(linked, 'Nope');
    for (const hint of [Number.NaN, 0.5, -1, 2, Number.POSITIVE_INFINITY]) {
      const issues = mapLinkIssues([error], [current, linked], { schemaIndices: [hint] });
      expect(issues[0], String(hint)).toMatchObject({
        schemaIndex: 1,
        startLineNumber: expected.line,
        startColumn: expected.column,
        endColumn: expected.column + 'Nope'.length,
      });
    }
    const viaResolver = mapLinkIssues([error], [current, linked], {
      resolveSchemaIndex: () => 0.5,
    });
    expect(viaResolver[0]).toMatchObject({ schemaIndex: 1, startColumn: expected.column });

    // Valid hints are still honored even when token inference would disagree.
    const hinted = mapLinkIssues([error], [current, linked], { schemaIndices: [0] });
    expect(hinted[0].schemaIndex).toBe(0);
  });

  it('does not prefer the current JSON schema for name-relative token attribution', () => {
    const current = JSON.stringify(
      {
        '': {
          entityTypes: { User: { annotations: { doc: 'Nope' } } },
          actions: {},
        },
      },
      null,
      2,
    );
    const linked = JSON.stringify(
      {
        '': {
          entityTypes: {
            Bar: {
              shape: { type: 'Record', attributes: { y: { type: 'Nope' } } },
            },
          },
          actions: {},
        },
      },
      null,
      2,
    );
    const error = {
      message: 'failed to resolve type: Nope',
      help: '`Nope` has not been declared as a common type',
      sourceLocations: [{ start: 0, end: 4 }],
    };
    const expected = lineColumnOf(linked, '"Nope"');
    const issues = mapLinkIssues([error], [current, linked]);
    expect(issues[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + '"Nope"'.length,
    });

    // Ambiguous JSON candidates (both have semantic references) must not fall
    // back to the current schema index 0.
    const invalidCurrent = JSON.stringify(
      {
        '': {
          entityTypes: {
            Bar: { shape: { type: 'Record', attributes: { y: { type: 'Nope' } } } },
          },
          actions: {},
        },
      },
      null,
      2,
    );
    const ambiguous = mapLinkIssues([error], [invalidCurrent, linked]);
    expect(ambiguous[0].schemaIndex).toBeUndefined();

    // The wasm-backed resolution path attributes the same scenario to linked.
    const resolved = resolvePolicySchemas(current, [linked], wasm);
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + '"Nope"'.length,
    });
  });

  it('does not apply JSON name heuristics to structural errors even with same-named values', () => {
    const content = JSON.stringify(
      {
        '': {
          entityTypes: {
            User: {
              shape: {
                type: 'Record',
                attributes: {
                  element: { type: 'String' },
                  x: { type: 'Set' },
                },
              },
            },
          },
          actions: {},
        },
      },
      null,
      2,
    );
    const missing = 'failed to parse schema from JSON: missing field `element`';
    // Non-empty (name-relative) locations must not admit structural families.
    expect(locateJsonReference(content, missing, null, [{ start: 0, end: 7 }])).toBeNull();
    expect(
      locateJsonReference(
        content,
        'failed to parse schema from JSON: invalid type: string "oops", expected a sequence',
        null,
        [{ start: 0, end: 4 }],
      ),
    ).toBeNull();
    // Reference-style errors still locate a same-named value or key.
    expect(
      locateJsonReference(content, 'failed to resolve type: element', null, []),
    ).not.toBeNull();

    const response = handleJsonValidate(
      { type: 'validate-json', id: 162, mode: { type: 'schema' }, content },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message: `Schema: ${missing}`,
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('extracts targets for ancestor changes and generic defined entity type messages', () => {
    expect(issueTarget('linking would add ancestors to defined entity type `Document`')).toBe(
      'Document',
    );
    expect(issueTarget('defined entity type `Document`')).toBe('Document');
    expect(issueTarget('entity type `Document` is defined twice')).toBe('Document');
    expect(
      issueTarget('enumerated entity type `E` has different values in different schemas'),
    ).toBe('E');
  });

  it('shares link-error message grammars between target and JSON name extraction', () => {
    // Shadow pair: targets can contain backticks inside the action id; JSON
    // name extraction keeps only the shadowing declaration.
    const shadow =
      'definition of `App::Action::"a`b"` illegally shadows the existing definition of `Action::"a`b"`';
    expect(issueTarget(shadow)).toBe('App::Action::"a`b"');
    expect(referencedJsonNames(shadow)).toEqual(['App::Action::"a`b"']);

    // Undeclared action lists: target takes the first raw UID, JSON name
    // extraction decodes every listed UID id.
    const undeclared = 'undeclared actions: Action::"a\\"b" and App::Action::"c"';
    expect(issueTarget(undeclared)).toBe('Action::"a\\"b"');
    expect(referencedJsonNames(undeclared)).toEqual(['a"b', 'c']);

    expect(referencedJsonNames('failed to resolve types: Foo, Bar')).toEqual(['Foo', 'Bar']);
    expect(
      referencedJsonNames(
        'failed to parse schema from JSON: unknown field `bogusField`, expected one of `memberOfTypes`, `shape`',
      ),
    ).toEqual(['bogusField']);
    expect(
      referencedJsonNames('unexpected reference `Some::Thing`', '`HelpName` is mentioned'),
    ).toEqual(['Some::Thing', 'HelpName']);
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

  it('skips comments, strings, and longer names when mapping policy targets', () => {
    const base = [
      {
        message: 'entity type `App::User` is defined twice',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    const map = (content: string, target: string) =>
      mapLinkDiagnostics(base, [{ message: 'link', target }], content)[0]!;
    const expectMapped = (
      diagnostic: ReturnType<typeof map>,
      content: string,
      offset: number,
      length: number,
    ) => {
      const start = lineColumnAt(content, offset);
      const end = lineColumnAt(content, offset + length);
      expect(diagnostic).toMatchObject({
        startLineNumber: start.line,
        startColumn: start.column,
        endLineNumber: end.line,
        endColumn: end.column,
      });
    };
    const untouched = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };

    // A comment occurrence before the real reference is skipped.
    const commented =
      '// App::User appears here\npermit(principal is App::User, action, resource);';
    expectMapped(
      map(commented, 'App::User'),
      commented,
      commented.lastIndexOf('App::User'),
      'App::User'.length,
    );
    // Target text in a comment or a string literal is not a policy reference.
    expect(map('// App::User\npermit(principal, action, resource);', 'App::User')).toMatchObject(
      untouched,
    );
    expect(
      map('permit(principal, action, resource) when { "App::User" == "x" };', 'App::User'),
    ).toMatchObject(untouched);
    // Prefixes of longer identifiers or qualified names do not match.
    expect(
      map('permit(principal is App::UserGroup, action, resource);', 'App::User'),
    ).toMatchObject(untouched);
    expect(
      map('permit(principal is Other::App::User, action, resource);', 'App::User'),
    ).toMatchObject(untouched);

    // Entity UIDs continue the chain with a quoted id; the type reference before
    // it still maps, while a longer qualified name or chain does not.
    const appUid = 'permit(principal == App::User::"alice", action, resource);';
    expectMapped(map(appUid, 'App::User'), appUid, appUid.indexOf('App::User'), 'App::User'.length);
    const rootUid = 'permit(principal == User::"alice", action, resource);';
    expectMapped(map(rootUid, 'User'), rootUid, rootUid.indexOf('User'), 'User'.length);
    expect(
      map('permit(principal == App::User::Other, action, resource);', 'App::User'),
    ).toMatchObject(untouched);

    // Action UID targets match token-by-token, including escaped ids and
    // comment occurrences before the real reference.
    const actionPolicy =
      '// App::Action::"read"\npermit(principal, action == App::Action::"read", resource);';
    expectMapped(
      map(actionPolicy, 'App::Action::"read"'),
      actionPolicy,
      actionPolicy.lastIndexOf('App::Action::"read"'),
      'App::Action::"read"'.length,
    );
    const escapedPolicy = 'permit(principal, action == Action::"don\'t", resource);';
    expectMapped(
      map(escapedPolicy, 'Action::"don\\\'t"'),
      escapedPolicy,
      escapedPolicy.indexOf('Action::"don\'t"'),
      'Action::"don\'t"'.length,
    );
  });

  it('matches the Cedar lexer on escapes, comments, and UID chains when mapping references', () => {
    const cases: Array<[content: string, target: string]> = [
      [
        '// Action::"read"\npermit(principal, action == Action::"read", resource);',
        'Action::"read"',
      ],
      ['/* App::User */ permit(principal is App::User, action, resource);', 'App::User'],
      ['permit(principal, action == Action::"a\\x62c", resource);', 'Action::"abc"'],
      ['permit(principal, action == Action::"a\\u{62}c", resource);', 'Action::"abc"'],
      ['permit(principal, action == Action::"a\\u0062c", resource);', 'Action::"abc"'],
      ['permit(principal, action == Action::"don\'t", resource);', 'Action::"don\\\'t"'],
      ['permit(principal, action == App::Action::"read", resource);', 'App::Action::"read"'],
      ['permit(principal == App::User::"alice", action, resource);', 'App::User'],
      ['permit(principal is App::UserGroup, action, resource);', 'App::User'],
      ['permit(principal is Other::App::User, action, resource);', 'App::User'],
      ['permit(principal, action, resource) when { "App::User" == "x" };', 'App::User'],
      [
        'permit(principal, action, resource) when { "Action::\\"read\\"" == "x" };',
        'Action::"read"',
      ],
      [
        '// "unterminated quote in comment\npermit(principal is App::User, action, resource);',
        'App::User',
      ],
    ];
    const base = [
      {
        message: 'link',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    for (const [content, target] of cases) {
      const oracle = lexerTargetSpan(content, target);
      const mapped = mapLinkDiagnostics(base, [{ message: 'link', target }], content)[0]!;
      if (!oracle) {
        expect(mapped, `${target} in ${content}`).toMatchObject({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        });
        continue;
      }
      const start = positionAt(content, oracle.start);
      const end = positionAt(content, oracle.end);
      expect(mapped, `${target} in ${content}`).toMatchObject({
        startLineNumber: start.lineNumber,
        startColumn: start.column,
        endLineNumber: end.lineNumber,
        endColumn: end.column,
      });
    }
    // Escaped action ids decode through the same shared decoder as the lexer.
    const token = lexCedar('action "a\\x62c";').find((candidate) => candidate.kind === 'string');
    expect(token?.value).toBe('abc');
    expect(unescapeCedarString('a\\x62c')).toBe(token?.value);
  });

  it('locates decoded JSON string values when mapping onto JSON content', () => {
    const content = '{"uid": {"type": "\\u004eope", "id": "u1"}, "attrs": {}}';
    const base = [
      {
        message: 'entity type `Nope` is defined twice',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    const mapped = mapLinkDiagnostics(base, [{ message: 'link', target: 'Nope' }], content);
    const token = '"\\u004eope"';
    const expected = lineColumnAt(content, content.indexOf(token));
    expect(mapped[0]).toMatchObject({
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + token.length,
    });

    // A target that only exists as an annotation value is not a semantic
    // reference and is not preferred over a real type reference.
    const schemaContent =
      '{"": {"entityTypes": {"User": {"annotations": {"doc": "Nope"}, "shape": {"type": "Record", "attributes": {"x": {"type": "Nope"}}}}}, "actions": {}}}';
    const schemaBase = [
      {
        message: 'failed to resolve type: Nope',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    const schemaMapped = mapLinkDiagnostics(
      schemaBase,
      [{ message: 'failed to resolve type: Nope', target: 'Nope' }],
      schemaContent,
    );
    const schemaExpected = lineColumnAt(schemaContent, schemaContent.lastIndexOf('"Nope"'));
    expect(schemaMapped[0]).toMatchObject({
      startLineNumber: schemaExpected.line,
      startColumn: schemaExpected.column,
      endColumn: schemaExpected.column + '"Nope"'.length,
    });
  });

  it('uses token-aware target fallbacks for schema link diagnostics', () => {
    const schemaText = '// X\nentity XLong;\nentity X;\nentity X;';
    const mapped = mapSchemaLinkDiagnostics(
      [{ message: 'entity type `X` is defined twice', schemaIndex: 0, target: 'X' }],
      [],
      schemaText,
    );
    const expected = lineColumnAt(schemaText, schemaText.indexOf('entity X;') + 'entity '.length);
    expect(mapped[0]).toMatchObject({
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + 1,
    });

    const jsonSchemaText =
      '{"": {"annotations": {"doc": "Nope"}, "entityTypes": {"User": {"shape": {"type": "Record", "attributes": {"x": {"type": "\\u004eope"}}}}}, "actions": {}}}';
    const jsonMapped = mapSchemaLinkDiagnostics(
      [{ message: 'failed to resolve type: Nope', schemaIndex: 0, target: 'Nope' }],
      [],
      jsonSchemaText,
    );
    const token = '"\\u004eope"';
    const jsonExpected = lineColumnAt(jsonSchemaText, jsonSchemaText.indexOf(token));
    expect(jsonMapped[0]).toMatchObject({
      startLineNumber: jsonExpected.line,
      startColumn: jsonExpected.column,
      endLineNumber: jsonExpected.line,
      endColumn: jsonExpected.column + token.length,
    });
  });

  it('skips JSON comments when looking ahead for key colons', () => {
    // A comment between a semantic key (`type`, `memberOfTypes`, ...) and its
    // colon must not turn the key into a value: the following value/array keeps
    // its `key`/`arrayKey` context and semantic rank 0.
    const blockContent =
      '{"": {"entityTypes": {"Missing": {"shape": {"type": "Record", "attributes": {"x": {"type" /* doc */: "Missing"}}}}}, "actions": {}}}';
    const blockValue = blockContent.lastIndexOf('"Missing"');
    expect(findJsonSemanticReferenceSpan(blockContent, 'Missing')).toEqual({
      offset: blockValue,
      length: '"Missing"'.length,
    });
    // Semantic rank beats the earlier declaration key `"Missing"`.
    expect(findJsonStringSpan(blockContent, 'Missing')).toEqual({
      offset: blockValue,
      length: '"Missing"'.length,
    });

    const lineContent =
      '{"": {"entityTypes": {"Missing": {"shape": {"type": "Record", "attributes": {"x": {"type" // doc\n: "Missing"}}}}}, "actions": {}}}';
    const lineValue = lineContent.lastIndexOf('"Missing"');
    expect(findJsonSemanticReferenceSpan(lineContent, 'Missing')).toEqual({
      offset: lineValue,
      length: '"Missing"'.length,
    });
    expect(findJsonStringSpan(lineContent, 'Missing')).toEqual({
      offset: lineValue,
      length: '"Missing"'.length,
    });

    // The same trivia rule preserves an array's owning semantic key.
    const memberOf =
      '{"": {"entityTypes": {"User": {"memberOfTypes" /* doc */: ["Missing"]}}, "actions": {}}}';
    const memberOfValue = memberOf.indexOf('"Missing"');
    expect(findJsonSemanticReferenceSpan(memberOf, 'Missing')).toEqual({
      offset: memberOfValue,
      length: '"Missing"'.length,
    });
    expect(findJsonStringSpan(memberOf, 'Missing')).toEqual({
      offset: memberOfValue,
      length: '"Missing"'.length,
    });

    // Link diagnostics anchor on the commented semantic value rather than the
    // unrelated declaration key that shares its name.
    const error = {
      message: 'failed to resolve type: Missing',
      help: '`Missing` has not been declared as a common type',
      sourceLocations: [{ start: 0, end: 7 }],
    };
    expect(
      locateJsonReference(blockContent, error.message, error.help, error.sourceLocations),
    ).toEqual({ offset: blockValue, length: '"Missing"'.length });
    const mapped = mapSchemaLinkDiagnostics(
      [{ message: error.message, schemaIndex: 0, target: 'Missing' }],
      [],
      blockContent,
    );
    const expectedValue = lineColumnAt(blockContent, blockValue);
    expect(mapped[0]).toMatchObject({
      startLineNumber: expectedValue.line,
      startColumn: expectedValue.column,
      endLineNumber: expectedValue.line,
      endColumn: expectedValue.column + '"Missing"'.length,
    });

    // The commented semantic reference is visible to schema attribution, so
    // two JSON schemas that both reference `Missing` stay ambiguous instead of
    // wrongly attributing the error to the linked schema.
    const plain =
      '{"": {"entityTypes": {"User": {"shape": {"type": "Record", "attributes": {"x": {"type": "Missing"}}}}}, "actions": {}}}';
    const ambiguous = mapLinkIssues([error], [blockContent, plain]);
    expect(ambiguous[0].schemaIndex).toBeUndefined();
  });

  it('shares tolerant JSONC trivia and string scans across diagnostics and target mapping', () => {
    const missing = '"Missing"';
    const spanOfMissing = (text: string) => ({
      offset: text.indexOf(missing),
      length: missing.length,
    });
    // Form feed and Unicode whitespace are tolerated before a semantic key's
    // colon (the same `\s` rule as `schemaSourceFormat` and the shared scanner).
    const formFeed = '{"type"\f: "Missing"}';
    expect(findJsonSemanticReferenceSpan(formFeed, 'Missing')).toEqual(spanOfMissing(formFeed));
    const unicodeSpace = '{"type"\u00a0: "Missing"}';
    expect(findJsonSemanticReferenceSpan(unicodeSpace, 'Missing')).toEqual(
      spanOfMissing(unicodeSpace),
    );
    // A CRLF-terminated line comment before the colon still leaves the key
    // semantic, and a shared string scanner keeps escaped quotes inside the
    // token instead of splitting the value.
    const crlfComment = '{"type" // doc\r\n: "Missing"}';
    expect(findJsonSemanticReferenceSpan(crlfComment, 'Missing')).toEqual(
      spanOfMissing(crlfComment),
    );
    const escaped = '{"type": "Missing\\"x"}';
    expect(findJsonStringSpan(escaped, 'Missing"x')).toEqual({
      offset: escaped.indexOf('"Missing'),
      length: '"Missing\\"x"'.length,
    });

    // JSON-vs-Cedar detection uses the same trivia skip, so leading comments
    // and Unicode whitespace still route target mapping to JSON strings.
    const content = '\u00a0// schema\r\n{"Missing": "value"}';
    const mapped = mapLinkDiagnostics(
      [
        {
          message: 'link',
          severity: 'error',
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        },
      ],
      [{ message: 'link', target: 'Missing' }],
      content,
    );
    const keyPosition = lineColumnAt(content, content.indexOf('"Missing"'));
    expect(mapped[0]).toMatchObject({
      startLineNumber: keyPosition.line,
      startColumn: keyPosition.column,
      endColumn: keyPosition.column + '"Missing"'.length,
    });
  });

  it('keeps ranked JSON string lookup correct across the bounded scan cache', () => {
    // More distinct documents than the cache holds force LRU eviction; results
    // must stay identical when a previously scanned document is queried again.
    const documents = Array.from({ length: 10 }, (_, index) => {
      const value = `v${index}`;
      return {
        text: `{"k${index}": "${value}", "type": "${value}"}`,
        value,
        token: `"${value}"`,
      };
    });
    for (const { text, value, token } of documents) {
      const expected = { offset: text.lastIndexOf(token), length: token.length };
      expect(findJsonStringSpan(text, value)).toEqual(expected);
      expect(findJsonSemanticReferenceSpan(text, value)).toEqual(expected);
    }
    const first = documents[0]!;
    expect(findJsonStringSpan(first.text, first.value)).toEqual({
      offset: first.text.lastIndexOf(first.token),
      length: first.token.length,
    });
    // A declaration key alone stays rank 1 (best span) but is not semantic.
    expect(findJsonStringSpan('{"Name": "other"}', 'Name')).toEqual({ offset: 1, length: 6 });
    expect(findJsonSemanticReferenceSpan('{"Name": "other"}', 'Name')).toBeNull();
  });

  it('memoizes Cedar target tokenization per document across a diagnostic batch (bounded LRU)', () => {
    const base = [
      {
        message: 'link',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    const lexSpy = vi.mocked(lexCedarWithIssues);

    // Several diagnostics over the same document share one tokenization.
    const batchContent =
      '// cedar token cache batch\npermit(principal is App::User, action == Action::"read", resource);';
    lexSpy.mockClear();
    const batch = mapLinkDiagnostics(
      [...base, ...base],
      [
        { message: 'link', target: 'App::User' },
        { message: 'link', target: 'Action::"read"' },
      ],
      batchContent,
    );
    expect(lexSpy).toHaveBeenCalledTimes(1);
    expect(batch[0]).toMatchObject({
      startColumn: lineColumnAt(batchContent, batchContent.indexOf('App::User')).column,
    });
    expect(batch[1]).toMatchObject({
      startColumn: lineColumnAt(batchContent, batchContent.indexOf('Action::"read"')).column,
    });

    // Like the JSON scan cache, the token cache holds 8 documents: a hit
    // refreshes recency, and inserting a 9th document evicts the least
    // recently used one.
    const documents = Array.from({ length: 9 }, (_, index) => {
      const content = `// cedar token cache eviction ${index}\npermit(principal is App::User, action, resource);`;
      return {
        content,
        startColumn: lineColumnAt(content, content.indexOf('App::User')).column,
      };
    });
    const mapTarget = (content: string) =>
      mapLinkDiagnostics(base, [{ message: 'link', target: 'App::User' }], content)[0]!;

    lexSpy.mockClear();
    for (const document of documents.slice(0, 8)) {
      expect(mapTarget(document.content)).toMatchObject({ startColumn: document.startColumn });
    }
    expect(lexSpy).toHaveBeenCalledTimes(8);

    // Refresh documents[0] so documents[1] becomes the oldest entry.
    expect(mapTarget(documents[0]!.content)).toMatchObject({
      startColumn: documents[0]!.startColumn,
    });
    expect(lexSpy).toHaveBeenCalledTimes(8);

    // Inserting the 9th document evicts documents[1], not the refreshed [0].
    expect(mapTarget(documents[8]!.content)).toMatchObject({
      startColumn: documents[8]!.startColumn,
    });
    expect(lexSpy).toHaveBeenCalledTimes(9);
    expect(mapTarget(documents[0]!.content)).toMatchObject({
      startColumn: documents[0]!.startColumn,
    });
    expect(lexSpy).toHaveBeenCalledTimes(9);
    // The evicted document re-lexes and still maps to the same reference.
    expect(mapTarget(documents[1]!.content)).toMatchObject({
      startColumn: documents[1]!.startColumn,
    });
    expect(lexSpy).toHaveBeenCalledTimes(10);
  });

  it('shares the Cedar token cache between target matching and link issue mapping', () => {
    const lexSpy = vi.mocked(lexCedarWithIssues);
    const base = [
      {
        message: 'link',
        severity: 'error' as const,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      },
    ];
    const source =
      '// shared cedar token cache\n' +
      'namespace App { entity User; action "read"; }\n' +
      'permit(principal is App::User, action == App::Action::"read", resource);';

    // link-diagnostics populates the cache for the document...
    lexSpy.mockClear();
    const mapped = mapLinkDiagnostics(base, [{ message: 'link', target: 'App::User' }], source);
    expect(lexSpy).toHaveBeenCalledTimes(1);
    expect(mapped[0]).toMatchObject({
      startColumn: lineColumnAt(source, source.indexOf('App::User')).column,
    });

    // ...and schema-targets reuses the same tokens instead of re-lexing, matching
    // declarations by decoded action id and namespace-qualified entity name.
    expect(cedarTargetMatch(source, 'App::Action::"read"')).toEqual({
      offset: source.indexOf('read'),
      length: 'read'.length,
    });
    expect(cedarTargetMatch(source, 'App::User')).toEqual({
      offset: source.indexOf('User'),
      length: 'User'.length,
    });
    expect(lexSpy).toHaveBeenCalledTimes(1);

    // A batch of link errors over the same document still lexes once, even
    // though each error locates a target declaration.
    const errors = [
      { message: 'entity type `App::User` is defined twice', help: null },
      { message: 'action `App::Action::"read"` is defined twice', help: null },
      { message: 'linking would add ancestors to defined entity type `App::User`', help: null },
    ];
    const issues = mapLinkIssues(errors, [{ type: 'cedarFormat' as const, value: source }]);
    expect(lexSpy).toHaveBeenCalledTimes(1);
    expect(issues).toHaveLength(3);
    expect(issues[0]).toMatchObject({
      target: 'App::User',
      schemaIndex: 0,
      startColumn: lineColumnAt(source, source.indexOf('User')).column,
    });
    expect(issues[1]).toMatchObject({
      target: 'App::Action::"read"',
      schemaIndex: 0,
      startColumn: lineColumnAt(source, source.indexOf('read')).column,
    });
    expect(issues[2]).toMatchObject({
      target: 'App::User',
      schemaIndex: 0,
      startColumn: lineColumnAt(source, source.indexOf('User')).column,
    });
  });
});

describe('canonical action UID encoding', () => {
  it('spells root and namespaced action UIDs with Cedar braced unicode escapes', () => {
    expect(actionTypeForNamespace('')).toBe('Action');
    expect(actionTypeForNamespace('App::Sub')).toBe('App::Sub::Action');
    expect(encodeActionUid('', 'read')).toBe('Action::"read"');
    expect(encodeActionUid('App', 'read')).toBe('App::Action::"read"');
    expect(encodeActionUid('App::Sub', 'read')).toBe('App::Sub::Action::"read"');
    // Braced unicode escapes are Cedar's spelling, not JSON's `\uXXXX`.
    expect(encodeActionUid('', 'a\u0000b')).toBe('Action::"a\\u{0}b"');
    expect(encodeActionUid('', 'a\u0001b')).toBe('Action::"a\\u{1}b"');
    expect(encodeActionUid('', '\ud800')).toBe('Action::"\\u{d800}"');
    // Shared JSON short escapes, literal single quotes, and raw non-ASCII.
    expect(encodeActionUid('', "don't")).toBe('Action::"don\'t"');
    expect(encodeActionUid('', 'a"b\\c\n\t')).toBe('Action::"a\\"b\\\\c\\n\\t"');
    expect(encodeActionUid('App', 'café')).toBe('App::Action::"café"');
  });

  it('round-trips special action ids through parseActionUid and target matching', () => {
    const cases = [
      ['', 'read'],
      ['App::Sub', 'a"b\\c\n\t'],
      ['', 'a\u0000b\u001f'],
      ['App', "don't"],
      ['Root', 'a\u0000b'],
    ] as const;
    for (const [namespace, id] of cases) {
      const uid = encodeActionUid(namespace, id);
      expect(parseActionUid(uid)).toEqual({ namespace, id });

      // The canonical spelling is valid Cedar inside a declaration too, so
      // target matching locates the raw id span (escapes included).
      const quoted = uid.slice(uid.lastIndexOf('::') + 2);
      const rawId = quoted.slice(1, -1);
      const schemaText = namespace
        ? `namespace ${namespace} { action ${quoted}; }`
        : `action ${quoted};`;
      expect(cedarTargetMatch(schemaText, uid)).toEqual({
        offset: schemaText.indexOf(rawId),
        length: rawId.length,
      });
    }
  });
});

describe('incomplete-external warnings', () => {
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
      message:
        'Schema is incomplete: external entity type `App::Nope` (no matching declaration found in this schema) is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('anchors duplicate short names and nested namespaces by qualified name', () => {
    const schemaText = `namespace Alpha {
  external entity Missing;
  external action "read";
}
namespace Beta {
  external entity Missing;
  external action "read";
}
namespace App {
  namespace Nested {
    external entity Missing;
  }
}`;
    const warnings = mapIncompleteExternalWarnings(
      schemaText,
      ['Alpha::Missing', 'Beta::Missing', 'App::Nested::Missing'],
      ['Alpha::Action::"read"', 'Beta::Action::"read"'],
    );
    expect(
      warnings.map((warning) => [warning.startLineNumber, warning.startColumn, warning.endColumn]),
    ).toEqual([
      [2, 19, 26],
      [6, 19, 26],
      [11, 21, 28],
      [3, 20, 24],
      [7, 20, 24],
    ]);
  });

  it('handles root declarations, multi-name lists, comments, and annotation strings', () => {
    const schemaText = `external entity Root;
external action "root";
namespace App {
  // namespace Fake { external entity Missing; }
  external entity First, Second;
  external action "read", "write";
  @doc("external entity Fake; namespace Fake { }")
  external entity Documented;
}`;
    const warnings = mapIncompleteExternalWarnings(
      schemaText,
      ['Root', 'App::First', 'App::Second', 'App::Documented'],
      ['Action::"root"', 'App::Action::"read"', 'App::Action::"write"'],
    );
    expect(
      warnings.map((warning) => [warning.startLineNumber, warning.startColumn, warning.endColumn]),
    ).toEqual([
      [1, 17, 21],
      [5, 19, 24],
      [5, 26, 32],
      [8, 19, 29],
      [2, 18, 22],
      [6, 20, 24],
      [6, 28, 33],
    ]);
  });

  it('does not highlight a different current declaration for an external with no matching declaration', () => {
    const schemaText = `namespace Beta {
  external entity Missing;
  external action "read";
}`;
    const warnings = mapIncompleteExternalWarnings(
      schemaText,
      ['Alpha::Missing'],
      ['Alpha::Action::"read"'],
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `Alpha::Missing` (no matching declaration found in this schema) is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
    expect(warnings[1]).toMatchObject({
      message:
        'Schema is incomplete: external action `Alpha::Action::"read"` (no matching declaration found in this schema) is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('does not fall back to short names for root externals either', () => {
    const schemaText = 'namespace Beta {\n  external entity Missing;\n}';
    const warnings = mapIncompleteExternalWarnings(schemaText, ['Missing'], []);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `Missing` (no matching declaration found in this schema) is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('anchors escaped action ids in external declarations', () => {
    const schemaText = 'external action "a\\"b";';
    const warnings = mapIncompleteExternalWarnings(schemaText, [], ['Action::"a\\"b"']);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external action `Action::"a\\"b"` is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: schemaText.indexOf('a\\"b') + 1,
      endColumn: schemaText.indexOf('a\\"b') + 5,
    });

    // `\xHH` and `\u{...}` decode through the lexer to the same id that
    // cedar-wasm reports as unresolved, so the declaration is anchored rather
    // than reported as linked-only at 1:1.
    const hexSchema = 'external action "a\\x62c";';
    const hexWarnings = mapIncompleteExternalWarnings(hexSchema, [], ['Action::"abc"']);
    expect(hexWarnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external action `Action::"abc"` is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: hexSchema.indexOf('a\\x62c') + 1,
      endLineNumber: 1,
      endColumn: hexSchema.indexOf('a\\x62c') + 'a\\x62c'.length + 1,
    });

    const unicodeSchema = 'external action "a\\u{62}c";';
    const unicodeWarnings = mapIncompleteExternalWarnings(unicodeSchema, [], ['Action::"abc"']);
    expect(unicodeWarnings[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: unicodeSchema.indexOf('a\\u{62}c') + 1,
      endLineNumber: 1,
      endColumn: unicodeSchema.indexOf('a\\u{62}c') + 'a\\u{62}c'.length + 1,
    });
  });

  it('matches external action ids by decoded value across Cedar and JSON escaping', () => {
    const declared = [
      {
        declaration: `external action "don't";`,
        rawId: "don't",
        wasm: `Action::"don\\'t"`,
        json: 'Action::"don\'t"',
      },
      {
        declaration: 'external action "a\\0b";',
        rawId: 'a\\0b',
        wasm: `Action::"a\\0b"`,
        json: 'Action::"a\\u0000b"',
      },
      {
        declaration: 'external action "read";',
        rawId: 'read',
        wasm: 'Action::"read"',
        json: 'Action::"read"',
      },
      {
        declaration: 'external action "a\\u{1}b";',
        rawId: 'a\\u{1}b',
        wasm: `Action::"a\\u{1}b"`,
        json: 'Action::"a\\u0001b"',
      },
      {
        declaration: 'namespace Hex { external action "a\\x27b"; }',
        rawId: 'a\\x27b',
        wasm: `Hex::Action::"a\\'b"`,
        json: 'Hex::Action::"a\'b"',
      },
      {
        declaration: 'namespace Unicode { external action "a\\u{27}b"; }',
        rawId: 'a\\u{27}b',
        wasm: `Unicode::Action::"a\\'b"`,
        json: 'Unicode::Action::"a\'b"',
      },
    ];
    const schemaText = declared.map((entry) => entry.declaration).join('\n');
    for (const format of ['wasm', 'json'] as const) {
      const missing = format === 'wasm' ? `Action::"missing\\'id"` : 'Action::"missing\'id"';
      const warnings = mapIncompleteExternalWarnings(
        schemaText,
        [],
        [...declared.map((entry) => entry[format]), missing],
      );
      expect(warnings).toHaveLength(declared.length + 1);
      declared.forEach((entry, index) => {
        const location = lineColumnOf(schemaText, entry.rawId);
        expect(warnings[index]).toMatchObject({
          message: `Schema is incomplete: external action \`${entry[format]}\` is not defined by a linked schema.`,
          severity: 'warning',
          startLineNumber: location.line,
          startColumn: location.column,
          endLineNumber: location.line,
          endColumn: location.column + entry.rawId.length,
        });
      });
      expect(warnings[declared.length]).toMatchObject({
        message: `Schema is incomplete: external action \`${missing}\` (no matching declaration found in this schema) is not defined by a linked schema.`,
        severity: 'warning',
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      });
    }
  });

  it('anchors cedar-wasm external actions with special ids and warns for linked-only ones', () => {
    const current = [
      `external action "don't";`,
      'external action "a\\0b";',
      'external action "read";',
      'namespace Hex { external action "a\\x27b"; }',
      'namespace Unicode { external action "a\\u{27}b"; }',
    ].join('\n');
    const linked = 'external action "ghost";\nexternal action "won\'t";\nentity User;';
    const response = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 1,
      schemas: [current, linked],
    });
    expect(response.error).toBeUndefined();
    const externalActions = response.externalActions ?? [];
    const warnings = mapIncompleteExternalWarnings(
      current,
      response.externalEntityTypes ?? [],
      externalActions,
    );
    expect(warnings).toHaveLength(7);
    const warningFor = (action: string) =>
      warnings.find((warning) =>
        warning.message.startsWith(`Schema is incomplete: external action \`${action}\``),
      );
    const declared = [
      { rawId: "don't", action: `Action::"don\\'t"` },
      { rawId: 'a\\0b', action: `Action::"a\\0b"` },
      { rawId: 'read', action: 'Action::"read"' },
      { rawId: 'a\\x27b', action: `Hex::Action::"a\\'b"` },
      { rawId: 'a\\u{27}b', action: `Unicode::Action::"a\\'b"` },
    ];
    for (const { rawId, action } of declared) {
      expect(externalActions).toContain(action);
      const warning = warningFor(action);
      expect(warning).toBeDefined();
      expect(warning?.message).not.toContain('(no matching declaration found in this schema)');
      const location = lineColumnOf(current, rawId);
      expect(warning).toMatchObject({
        startLineNumber: location.line,
        startColumn: location.column,
        endLineNumber: location.line,
        endColumn: location.column + rawId.length,
      });
    }
    for (const action of [`Action::"ghost"`, `Action::"won\\'t"`]) {
      expect(externalActions).toContain(action);
      expect(warningFor(action)).toMatchObject({
        message: `Schema is incomplete: external action \`${action}\` (no matching declaration found in this schema) is not defined by a linked schema.`,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      });
    }
  });

  it('anchors JSON schema incomplete-external warnings at declaration keys and warns for linked-only ones', () => {
    const content = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "RootMissing": { "external": true },',
      '      "Root": { "external": true }',
      '    },',
      '    "actions": {',
      '      "rootAct": { "external": true }',
      '    }',
      '  },',
      '  "App": {',
      '    "entityTypes": {',
      '      "Missing": { "external": true },',
      '      "Folder": { "external": true }',
      '    },',
      '    "actions": {',
      '      "do": { "external": true },',
      `      "don't": { "external": true }`,
      '    }',
      '  }',
      '}',
    ].join('\n');
    const escapedAction = String.raw`App::Action::"don\'t"`;
    const warnings = mapJsonSchemaIncompleteExternalWarnings(
      content,
      ['RootMissing', 'App::Missing', 'App::Folder', 'LinkedOnly'],
      ['Action::"rootAct"', 'App::Action::"do"', escapedAction, 'Action::"ghost"'],
    );
    const anchor = (needle: string) => {
      const location = lineColumnOf(content, needle);
      return {
        startLineNumber: location.line,
        startColumn: location.column,
        endLineNumber: location.line,
        endColumn: location.column + needle.length,
      };
    };
    expect(warnings).toHaveLength(8);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `RootMissing` is not defined by a linked schema.',
      severity: 'warning',
      ...anchor('"RootMissing"'),
    });
    expect(warnings[1]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `App::Missing` is not defined by a linked schema.',
      ...anchor('"Missing"'),
    });
    expect(warnings[2]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `App::Folder` is not defined by a linked schema.',
      ...anchor('"Folder"'),
    });
    expect(warnings[3]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `LinkedOnly` (no matching declaration found in this schema) is not defined by a linked schema.',
      severity: 'warning',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
    expect(warnings[4]).toMatchObject({
      message:
        'Schema is incomplete: external action `Action::"rootAct"` is not defined by a linked schema.',
      ...anchor('"rootAct"'),
    });
    expect(warnings[5]).toMatchObject({
      message:
        'Schema is incomplete: external action `App::Action::"do"` is not defined by a linked schema.',
      ...anchor('"do"'),
    });
    expect(warnings[6]).toMatchObject({
      message: `Schema is incomplete: external action \`${escapedAction}\` is not defined by a linked schema.`,
      ...anchor('"don\'t"'),
    });
    expect(warnings[7]).toMatchObject({
      message:
        'Schema is incomplete: external action `Action::"ghost"` (no matching declaration found in this schema) is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('anchors JSON schema external actions with cedar-wasm wire escaping including NUL ids', () => {
    const content = JSON.stringify(
      {
        '': {
          entityTypes: { Missing: { external: true } },
          actions: {
            "don't": { external: true },
            'a\u0000b': { external: true },
            read: { external: true },
          },
        },
        App: {
          entityTypes: { Folder: { external: true } },
          actions: { do: { external: true } },
        },
      },
      null,
      2,
    );
    const linked = JSON.stringify({ Other: { entityTypes: { Thing: {} }, actions: {} } });
    const response = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 1,
      schemas: [content, linked],
    });
    expect(response.error).toBeUndefined();
    const warnings = mapJsonSchemaIncompleteExternalWarnings(
      content,
      response.externalEntityTypes ?? [],
      response.externalActions ?? [],
    );
    const wireNul = String.raw`Action::"a\0b"`;
    const wireApostrophe = String.raw`Action::"don\'t"`;
    expect(response.externalActions).toEqual([
      wireNul,
      wireApostrophe,
      'Action::"read"',
      'App::Action::"do"',
    ]);
    const anchor = (needle: string) => {
      const location = lineColumnOf(content, needle);
      return {
        startLineNumber: location.line,
        startColumn: location.column,
        endLineNumber: location.line,
        endColumn: location.column + needle.length,
      };
    };
    expect(warnings).toHaveLength(6);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `App::Folder` is not defined by a linked schema.',
      ...anchor('"Folder"'),
    });
    expect(warnings[1]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `Missing` is not defined by a linked schema.',
      ...anchor('"Missing"'),
    });
    expect(warnings[2]).toMatchObject({
      message: `Schema is incomplete: external action \`${wireNul}\` is not defined by a linked schema.`,
      ...anchor(JSON.stringify('a\u0000b')),
    });
    expect(warnings[3]).toMatchObject({
      message: `Schema is incomplete: external action \`${wireApostrophe}\` is not defined by a linked schema.`,
      ...anchor('"don\'t"'),
    });
    expect(warnings[4]).toMatchObject({
      message:
        'Schema is incomplete: external action `Action::"read"` is not defined by a linked schema.',
      ...anchor('"read"'),
    });
    expect(warnings[5]).toMatchObject({
      message:
        'Schema is incomplete: external action `App::Action::"do"` is not defined by a linked schema.',
      ...anchor('"do"'),
    });
  });

  it('matches nested namespace keys in JSON schema declarations', () => {
    const content = JSON.stringify(
      {
        'App::Nested': {
          entityTypes: { Missing: { external: true } },
          actions: { do: { external: true } },
        },
      },
      null,
      2,
    );
    const warnings = mapJsonSchemaIncompleteExternalWarnings(
      content,
      ['App::Nested::Missing'],
      ['App::Nested::Action::"do"'],
    );
    const anchor = (needle: string) => {
      const location = lineColumnOf(content, needle);
      return {
        startLineNumber: location.line,
        startColumn: location.column,
        endLineNumber: location.line,
        endColumn: location.column + needle.length,
      };
    };
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `App::Nested::Missing` is not defined by a linked schema.',
      ...anchor('"Missing"'),
    });
    expect(warnings[1]).toMatchObject({
      message:
        'Schema is incomplete: external action `App::Nested::Action::"do"` is not defined by a linked schema.',
      ...anchor('"do"'),
    });
  });

  it('keeps JSON schema external warnings crash-free on comments and incomplete syntax', () => {
    const content = [
      '// external entity Ghost { }',
      '{"": {"entityTypes": {"Missing": {"external": true,',
      '  "shape": {"type": "Record"',
    ].join('\n');
    const warnings = mapJsonSchemaIncompleteExternalWarnings(content, ['Missing', 'Ghost'], []);
    const missing = lineColumnOf(content, '"Missing"');
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `Missing` is not defined by a linked schema.',
      startLineNumber: missing.line,
      startColumn: missing.column,
      endLineNumber: missing.line,
      endColumn: missing.column + '"Missing"'.length,
    });
    expect(warnings[1]).toMatchObject({
      message:
        'Schema is incomplete: external entity type `Ghost` (no matching declaration found in this schema) is not defined by a linked schema.',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });
});

describe('link attribution with cedar-wasm (worker handlers and resolution)', () => {
  it('attributes current-schema parse errors (EOF, truncation) to the current schema', () => {
    const current = 'entity Foo {';
    const linked = 'entity User; entity Another; entity Third;';
    const resolved = resolvePolicySchemas(current, [linked], wasm);
    expect(resolved.issues).toHaveLength(1);
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: 13,
      endLineNumber: 1,
      endColumn: 13,
    });
  });

  it('attributes each error when the current schema is truncated and the linked schema has a same-offset token', () => {
    const withBrace = resolvePolicySchemas('entity Foo {', ['entity User; }'], wasm);
    expect(withBrace.issues?.map((issue) => issue.schemaIndex)).toEqual([0, 1]);
    expect(withBrace.issues?.[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 13,
      endColumn: 13,
    });
    expect(withBrace.issues?.[1]).toMatchObject({
      startLineNumber: 1,
      startColumn: 14,
      endColumn: 15,
    });

    const atTwelve = resolvePolicySchemas('entity Foo {', ['entity User }'], wasm);
    expect(atTwelve.issues?.map((issue) => issue.schemaIndex)).toEqual([0, 1]);
    expect(atTwelve.issues?.[1]).toMatchObject({
      startLineNumber: 1,
      startColumn: 13,
      endColumn: 14,
    });
  });

  it('maps CJK and emoji byte offsets to UTF-16 columns in the current schema', () => {
    const cjk = '// 中文注释\nentity Foo { x: Nope };';
    const linked = 'entity User; entity Another; entity Third;';
    const cjkResolved = resolvePolicySchemas(cjk, [linked], wasm);
    const expectedCjk = lineColumnOf(cjk, 'Nope');
    expect(cjkResolved.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: expectedCjk.line,
      startColumn: expectedCjk.column,
      endColumn: expectedCjk.column + 4,
    });

    const emoji = '// 😀😀\nentity Foo { x: Nope };';
    const emojiResolved = resolvePolicySchemas(emoji, [linked], wasm);
    const expectedEmoji = lineColumnOf(emoji, 'Nope');
    expect(emojiResolved.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: expectedEmoji.line,
      startColumn: expectedEmoji.column,
      endColumn: expectedEmoji.column + 4,
    });
  });

  it('maps inner-semicolon token errors after a CJK comment to the right line/column', () => {
    const current = '// 中文注释\nentity U\nentity V;';
    const resolved = resolvePolicySchemas(current, ['entity User; entity Another;'], wasm);
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: 3,
      startColumn: 1,
      endLineNumber: 3,
      endColumn: 7,
    });
  });

  it('keeps a current-schema error attributed to the current schema even when its byte offset exceeds the linked length', () => {
    const current = '// 中文中文中文中文中文\nentity Doc { owner: Missing };';
    const resolved = resolvePolicySchemas(current, ['entity User; entity Another;'], wasm);
    const expected = lineColumnOf(current, 'Missing');
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + 7,
    });
  });

  it('attributes linked-only errors to the linked index', () => {
    const resolved = resolvePolicySchemas('entity User;', ['entity Bad { bad }'], wasm);
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 18,
      endColumn: 19,
    });

    const longerCurrent = resolvePolicySchemas(
      'entity User; entity Another; entity Third;',
      ['entity Bad { bad }'],
      wasm,
    );
    expect(longerCurrent.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 18,
      endColumn: 19,
    });
  });

  it('keeps current-schema semantic and duplicate errors on schemaIndex 0 and lists identical errors in input order', () => {
    const duplicateCurrent = resolvePolicySchemas(
      'entity X; entity X;',
      ['entity User; entity Another;'],
      wasm,
    );
    expect(duplicateCurrent.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: 8,
    });

    const missingCurrent = resolvePolicySchemas(
      'entity Document { owner: Missing };',
      ['entity User; entity Another; entity Third;'],
      wasm,
    );
    const expected = lineColumnOf('entity Document { owner: Missing };', 'Missing');
    expect(missingCurrent.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + 7,
    });

    // Both schemas fail with identical errors: link errors are emitted in input
    // order, so they are attributed to schema 0 then schema 1.
    const bothMissing = resolvePolicySchemas(
      'entity Foo { x: Nope };',
      ['entity Bar { y: Nope };'],
      wasm,
    );
    expect(bothMissing.issues?.map((issue) => issue.schemaIndex)).toEqual([0, 1]);

    // Current namespaced declaration shadows the linked root declaration.
    const shadowCurrent = resolvePolicySchemas(
      'namespace App { entity X; }',
      ['entity X; entity User;'],
      wasm,
    );
    expect(shadowCurrent.issues?.[0]).toMatchObject({
      target: 'App::X',
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: 17,
      endColumn: 26,
    });

    // Linked namespaced declaration shadows the current root declaration.
    const shadowLinked = resolvePolicySchemas(
      'entity X;',
      ['namespace App { entity X; entity Longer; }'],
      wasm,
    );
    expect(shadowLinked.issues?.[0]).toMatchObject({
      target: 'App::X',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 17,
      endColumn: 26,
    });
  });

  it('fingerprints identical errors to the earliest matching input', () => {
    // The current schema has no error; the first matching linked input (index 1)
    // wins, and the next identical error is consumed by index 2.
    const resolved = resolvePolicySchemas(
      'entity User;',
      ['entity A { x: Missing };', 'entity B { y: Missing };'],
      wasm,
    );
    expect(resolved.issues?.map((issue) => issue.schemaIndex)).toEqual([1, 2]);
    expect(resolved.issues?.[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 15,
      endColumn: 22,
    });
    expect(resolved.issues?.[1]).toMatchObject({
      startLineNumber: 1,
      startColumn: 15,
      endColumn: 22,
    });
  });

  it('maps action shadow errors without source locations via qualified action targets', () => {
    const currentSource = 'namespace App { action "read"; }';
    const linkedSource = 'action "read"; action "other";';
    const currentShadows = resolvePolicySchemas(currentSource, [linkedSource], wasm);
    expect(currentShadows.issues?.[0]).toMatchObject({
      target: 'App::Action::"read"',
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: currentSource.indexOf('read') + 1,
      endColumn: currentSource.indexOf('read') + 5,
    });

    const linkedShadows = resolvePolicySchemas(linkedSource, [currentSource], wasm);
    expect(linkedShadows.issues?.[0]).toMatchObject({
      target: 'App::Action::"read"',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: currentSource.indexOf('read') + 1,
      endColumn: currentSource.indexOf('read') + 5,
    });
  });

  it('maps special action ids (quotes, escapes, NUL, unicode, backticks) to their declarations', () => {
    const cases: Array<{ current: string; linked: string; target: string; rawId: string }> = [
      {
        current: 'action "don\'t";',
        linked: 'action "don\'t";',
        target: 'Action::"don\\\'t"',
        rawId: "don't",
      },
      {
        current: 'action "a`b";',
        linked: 'action "a`b";',
        target: 'Action::"a`b"',
        rawId: 'a`b',
      },
      {
        current: 'action "a\\0b";',
        linked: 'action "a\\0b";',
        target: 'Action::"a\\0b"',
        rawId: 'a\\0b',
      },
      {
        current: 'action "a\\u{1}b";',
        linked: 'action "a\\u{1}b";',
        target: 'Action::"a\\u{1}b"',
        rawId: 'a\\u{1}b',
      },
    ];
    for (const { current, linked, target, rawId } of cases) {
      const resolved = resolvePolicySchemas(current, [linked], wasm);
      expect(resolved.issues?.[0]).toMatchObject({
        target,
        schemaIndex: 1,
        startLineNumber: 1,
        startColumn: linked.indexOf(rawId) + 1,
        endLineNumber: 1,
        endColumn: linked.indexOf(rawId) + rawId.length + 1,
      });
    }

    // Cedar \xHH escapes decode to the same action id as the literal character.
    const escapedHex = 'action "a\\x41b";';
    const hex = resolvePolicySchemas('action "aAb";', [escapedHex], wasm);
    expect(hex.issues?.[0]).toMatchObject({
      target: 'Action::"aAb"',
      schemaIndex: 1,
      startColumn: escapedHex.indexOf('a\\x41b') + 1,
      endColumn: escapedHex.indexOf('a\\x41b') + 'a\\x41b'.length + 1,
    });

    // Lower-case hex and \u{...} forms follow the same decoded-id path.
    const escapedLowerHex = 'action "a\\x62c";';
    const lowerHex = resolvePolicySchemas('action "abc";', [escapedLowerHex], wasm);
    expect(lowerHex.issues?.[0]).toMatchObject({
      target: 'Action::"abc"',
      schemaIndex: 1,
      startColumn: escapedLowerHex.indexOf('a\\x62c') + 1,
      endColumn: escapedLowerHex.indexOf('a\\x62c') + 'a\\x62c'.length + 1,
    });

    // Shadow targets containing backticks must not be truncated at the id's
    // inner backtick.
    const shadowLinked = 'namespace App { action "a`b"; }';
    const shadow = resolvePolicySchemas('action "a`b";', [shadowLinked], wasm);
    expect(shadow.issues?.[0]).toMatchObject({
      target: 'App::Action::"a`b"',
      schemaIndex: 1,
      startColumn: shadowLinked.indexOf('a`b') + 1,
      endColumn: shadowLinked.indexOf('a`b') + 'a`b'.length + 1,
    });
  });

  it('does not treat a bare appliesTo action id as the appliesTo keyword', () => {
    const linked = 'action appliesTo, read;';
    const resolved = resolvePolicySchemas('action appliesTo;', [linked], wasm);
    expect(resolved.issues?.[0]).toMatchObject({
      message: 'action `Action::"appliesTo"` is defined twice',
      target: 'Action::"appliesTo"',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: linked.indexOf('appliesTo') + 1,
      endColumn: linked.indexOf('appliesTo') + 'appliesTo'.length + 1,
    });

    const dual = 'entity User; action appliesTo appliesTo { principal: User, resource: User };';
    const dualIssues = mapLinkIssues(
      [{ message: 'action `Action::"appliesTo"` is defined twice', help: null }],
      [{ type: 'cedarFormat' as const, value: dual }],
    );
    expect(dualIssues[0]).toMatchObject({
      target: 'Action::"appliesTo"',
      startLineNumber: 1,
      startColumn: dual.indexOf('appliesTo') + 1,
      endColumn: dual.indexOf('appliesTo') + 'appliesTo'.length + 1,
    });

    // A real appliesTo block is not an action declaration.
    const withBlock = 'entity User; action "read" appliesTo { principal: User, resource: User };';
    const keywordIssues = mapLinkIssues(
      [{ message: 'action `Action::"appliesTo"` is defined twice', help: null }],
      [{ type: 'cedarFormat' as const, value: withBlock }],
    );
    expect(keywordIssues[0]?.target).toBe('Action::"appliesTo"');
    expect(keywordIssues[0]?.startLineNumber).toBeUndefined();
  });

  it('maps linked semantic errors (enum mismatch, ancestor change, action parents) with targets', () => {
    const enumMismatch = resolvePolicySchemas(
      'entity E enum ["a"];',
      ['entity E enum ["b"]; entity Longer;'],
      wasm,
    );
    expect(enumMismatch.issues?.[0]).toMatchObject({
      target: 'E',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 8,
      endColumn: 9,
    });

    const ancestor = resolvePolicySchemas(
      'external entity Folder;\nentity Document in Folder;',
      ['external entity Account;\nexternal entity Folder in Account;\nentity User;'],
      wasm,
    );
    const expectedDocument = lineColumnOf(
      'external entity Folder;\nentity Document in Folder;',
      'Document',
    );
    expect(ancestor.issues?.[0]).toMatchObject({
      target: 'Document',
      schemaIndex: 0,
      startLineNumber: expectedDocument.line,
      startColumn: expectedDocument.column,
      endColumn: expectedDocument.column + 8,
    });

    const actionParents = resolvePolicySchemas(
      'external action viewDocument;',
      ['external action readActions;\nexternal action viewDocument in readActions;'],
      wasm,
    );
    const linked = 'external action readActions;\nexternal action viewDocument in readActions;';
    const expectedAction = lineColumnOf(linked, 'viewDocument');
    expect(actionParents.issues?.[0]).toMatchObject({
      target: 'Action::"viewDocument"',
      schemaIndex: 1,
      startLineNumber: expectedAction.line,
      startColumn: expectedAction.column,
      endColumn: expectedAction.column + 'viewDocument'.length,
    });
  });

  it('maps link errors on JSON-object inputs by locating name-relative spans in raw JSON text', () => {
    const current = {
      '': {
        entityTypes: { User: {} },
        actions: {},
      },
    };
    const linkedText = JSON.stringify(
      {
        '': {
          entityTypes: {
            Bar: {
              shape: {
                type: 'Record',
                attributes: { y: { type: 'Nope' } },
              },
            },
          },
          actions: {},
        },
      },
      null,
      2,
    );
    const resolved = resolvePolicySchemas(JSON.stringify(current), [linkedText], wasm);
    const expected = lineColumnOf(linkedText, '"Nope"');
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + '"Nope"'.length,
    });
  });

  it('maps enum mismatches across JSON-object inputs to the linked declaration key', () => {
    const current = JSON.stringify(
      {
        '': {
          entityTypes: { DocumentType: { enum: ['contract'] } },
          actions: {},
        },
      },
      null,
      2,
    );
    const linked = JSON.stringify(
      {
        '': {
          entityTypes: { DocumentType: { enum: ['invoice'] } },
          actions: {},
        },
      },
      null,
      2,
    );
    const resolved = resolvePolicySchemas(current, [linked], wasm);
    const expected = lineColumnOf(linked, 'DocumentType');
    expect(resolved.issues?.[0]).toMatchObject({
      target: 'DocumentType',
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + 'DocumentType'.length,
    });
  });

  it('maps JSON schema shadow errors to the shadowing declaration and unknown fields to their key', () => {
    const shadowText = JSON.stringify({
      '': { entityTypes: { X: {} }, actions: {} },
      App: { entityTypes: { X: {} }, actions: {} },
    });
    const shadow = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 31,
      schemas: [{ type: 'cedarJson', value: shadowText }],
    });
    expect(shadow.error).toContain('illegally shadows');
    expect(shadow.issues?.[0]).toMatchObject({
      target: 'App::X',
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: shadowText.lastIndexOf('"X"') + 2,
      endLineNumber: 1,
      endColumn: shadowText.lastIndexOf('"X"') + 3,
    });

    const unknownText = JSON.stringify({
      '': { entityTypes: { User: { bogusField: 1 } }, actions: {} },
    });
    const unknown = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 32,
      schemas: [{ type: 'cedarJson', value: unknownText }],
    });
    expect(unknown.error).toContain('unknown field `bogusField`');
    expect(unknown.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: unknownText.indexOf('"bogusField"') + 1,
      endLineNumber: 1,
      endColumn: unknownText.indexOf('"bogusField"') + '"bogusField"'.length + 1,
    });
  });

  it('attributes an error in the linked schema when the current schema is empty', () => {
    const resolved = resolvePolicySchemas('', ['entity Bar {'], wasm);
    expect(resolved.issues).toHaveLength(1);
    expect(resolved.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 13,
      endColumn: 13,
    });
  });

  it('maps schema-completeness errors on single inputs and keeps help', () => {
    const response = handleSchemaCompleteness(wasm, {
      type: 'schema-completeness',
      id: 1,
      schema: 'entity User { x: Nope };',
    });
    expect(response.error).toBe(
      'failed to resolve type: Nope, `Nope` has not been declared as a common or entity type',
    );
    expect(response.issues?.[0]).toMatchObject({
      schemaIndex: 0,
      startLineNumber: 1,
      startColumn: 18,
      endLineNumber: 1,
      endColumn: 22,
    });
  });

  it('accepts an empty-string schema in linkSchemas and schemaCompleteness', () => {
    const linked = handleLinkSchemas(wasm, { type: 'link-schemas', id: 1, schemas: [''] });
    expect(linked).toMatchObject({
      type: 'link-schemas-response',
      id: 1,
      schema: {},
      complete: true,
      externalEntityTypes: [],
      externalActions: [],
    });
    expect(linked.error).toBeUndefined();

    const completeness = handleSchemaCompleteness(wasm, {
      type: 'schema-completeness',
      id: 2,
      schema: '',
    });
    expect(completeness).toMatchObject({
      type: 'schema-completeness-response',
      id: 2,
      complete: true,
      externalEntityTypes: [],
      externalActions: [],
    });
    expect(completeness.error).toBeUndefined();
  });

  it('returns real Cedar link errors with issues for linkSchemas and JSON parse errors for strict typed schemas', () => {
    const duplicate = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 3,
      schemas: ['entity User;', 'entity User;'],
    });
    expect(duplicate.error).toBe('entity type `User` is defined twice');
    expect(duplicate.issues?.[0]).toMatchObject({
      target: 'User',
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 8,
      endLineNumber: 1,
      endColumn: 12,
    });

    const badJson = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 4,
      schemas: [{ type: 'cedarJson', value: '{bad' }],
    });
    expect(badJson.error).toMatch(/^Schema: /);
    expect(badJson.error).not.toMatch(/^Schema: Schema: /);
    expect(badJson.issues).toBeUndefined();

    const completenessNull = handleSchemaCompleteness(wasm, {
      type: 'schema-completeness',
      id: 30,
      schema: { type: 'cedarJson', value: 'null' },
    });
    expect(completenessNull.error).toBe(
      'failed to parse schema from JSON: invalid type: null, expected a map',
    );

    const completenessBadJson = handleSchemaCompleteness(wasm, {
      type: 'schema-completeness',
      id: 5,
      schema: { type: 'cedarJson', value: 'entity User;' },
    });
    expect(completenessBadJson.error).toMatch(/^Schema: /);
  });

  it('reuses cached per-schema parse checks when attributing link failures', () => {
    const parsed: string[] = [];
    const error = {
      message: 'failed to resolve type: Missing',
      help: '`Missing` has not been declared as a common or entity type',
      sourceLocations: [{ start: 17, end: 24 }],
    };
    const stub = {
      checkParseSchema: (schema: unknown) => {
        parsed.push(typeof schema === 'string' ? schema : JSON.stringify(schema));
        return schema === 'entity User { x: Missing };'
          ? { type: 'failure', errors: [error] }
          : { type: 'success' };
      },
      linkSchemas: () => ({ type: 'failure', errors: [error] }),
    } as unknown as WorkerWasm;
    const request = {
      type: 'link-schemas' as const,
      id: 34,
      schemas: ['entity User;', 'entity User { x: Missing };'],
    };

    const first = handleLinkSchemas(stub, request);
    expect(first.error).toContain('failed to resolve type: Missing');
    expect(first.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: 1,
      startColumn: 18,
      endColumn: 25,
    });
    expect(parsed).toEqual(['entity User;', 'entity User { x: Missing };']);

    // A second failure over the same inputs reuses both cached failure answers.
    const second = handleLinkSchemas(stub, request);
    expect(second.issues?.[0]).toMatchObject({ schemaIndex: 1 });
    expect(parsed).toEqual(['entity User;', 'entity User { x: Missing };']);
  });

  it('does not pin an ambiguous unfingerprinted link error to the current schema', () => {
    const current = 'entity Foo { x: Missing };';
    const linked = 'entity Bar { y: Other };';
    const missing = {
      message: 'failed to resolve type: Missing',
      help: '`Missing` has not been declared as a common or entity type',
      sourceLocations: [{ start: 17, end: 24 }],
    };
    const other = {
      message: 'failed to resolve type: Other',
      help: '`Other` has not been declared as a common or entity type',
      sourceLocations: [{ start: 17, end: 22 }],
    };
    // The shadow error is not present in either individual parse check, while
    // both inputs still have unconsumed individual errors when it is processed.
    const shadow = {
      message: 'definition of `Bar` illegally shadows the existing definition of `Foo`',
      help: null,
      sourceLocations: [],
    };
    const stub = {
      checkParseSchema: (schema: unknown) =>
        schema === current
          ? { type: 'failure', errors: [missing] }
          : { type: 'failure', errors: [other] },
      linkSchemas: () => ({ type: 'failure', errors: [shadow, missing, other] }),
    } as unknown as WorkerWasm;
    const response = handleLinkSchemas(stub, {
      type: 'link-schemas',
      id: 35,
      schemas: [current, linked],
    });
    expect(response.issues?.map((issue) => issue.schemaIndex)).toEqual([1, 0, 1]);
    const expected = lineColumnOf(linked, 'Bar');
    expect(response.issues?.[0]).toMatchObject({
      target: 'Bar',
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + 'Bar'.length,
    });
  });

  it('prefixes Schema: messages idempotently when a thrown message is already prefixed', () => {
    const throwingWasm = {
      linkSchemas: () => {
        throw new Error('Schema: already prefixed');
      },
    } as unknown as WorkerWasm;
    const response = handleLinkSchemas(throwingWasm, {
      type: 'link-schemas',
      id: 33,
      schemas: ['entity User;', 'entity Team;'],
    });
    expect(response.error).toBe('Schema: already prefixed');
    expect(response.error).not.toMatch(/^Schema: Schema: /);
  });

  it('links raw JSON schema strings and reports issues with raw text positions', () => {
    const linkedText = JSON.stringify(
      {
        '': {
          entityTypes: {
            Foo: {
              shape: {
                type: 'Record',
                attributes: { x: { type: 'Nope' } },
              },
            },
          },
          actions: {},
        },
      },
      null,
      2,
    );
    const response = handleLinkSchemas(wasm, {
      type: 'link-schemas',
      id: 6,
      schemas: [JSON.stringify(JSON_SCHEMA), linkedText],
    });
    const expected = lineColumnOf(linkedText, '"Nope"');
    expect(response.error).toContain('failed to resolve type: Nope');
    expect(response.issues?.[0]).toMatchObject({
      schemaIndex: 1,
      startLineNumber: expected.line,
      startColumn: expected.column,
      endColumn: expected.column + '"Nope"'.length,
    });
  });
});

describe('worker validation handlers', () => {
  it('reports an invalid single schema at 1:1 with a Schema: prefix and help, never policy coordinates', () => {
    const response = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 1,
        content: 'permit(principal, action, resource);',
        schema: 'entity User { x: Strin };',
      },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message:
        'Schema: failed to resolve type: Strin, `Strin` has not been declared as a common or entity type',
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('reports a strict cedarJson null schema as an invalid schema instead of dropping it', () => {
    const response = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 29,
        content: 'permit(principal, action, resource);',
        schema: { type: 'cedarJson', value: 'null' },
      },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message: 'Schema: failed to parse schema from JSON: invalid type: null, expected a map',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('rejects non-object cedarJson schemas (strings, numbers, arrays) before treating them as Cedar text', () => {
    const expected: Array<[string, string]> = [
      ['""', 'Schema: failed to parse schema from JSON: invalid type: string "", expected a map'],
      [
        '"entity User;"',
        'Schema: failed to parse schema from JSON: invalid type: string "entity User;", expected a map',
      ],
      [
        '123',
        'Schema: failed to parse schema from JSON: invalid type: integer `123`, expected a map',
      ],
      ['[]', 'Schema: failed to parse schema from JSON: invalid type: sequence, expected a map'],
    ];
    for (const [value, message] of expected) {
      const policy = handlePolicyValidate(
        {
          type: 'validate-policy',
          id: 30,
          content: 'permit(principal, action, resource);',
          schema: { type: 'cedarJson', value },
        },
        workerWasm,
      );
      expect(policy.diagnostics).toHaveLength(1);
      expect(policy.diagnostics[0]).toMatchObject({
        message,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      });

      const entities = handleJsonValidate(
        {
          type: 'validate-json',
          id: 31,
          mode: { type: 'entities' },
          content: '[]',
          schema: { type: 'cedarJson', value },
        },
        workerWasm,
      );
      expect(entities.diagnostics[0]).toMatchObject({ message });

      const completeness = handleSchemaCompleteness(wasm, {
        type: 'schema-completeness',
        id: 32,
        schema: { type: 'cedarJson', value },
      });
      expect(completeness.error).toBe(message.replace('Schema: ', ''));
    }
  });

  it('reports schema JSON resolution errors at 1:1 without parsing the policy content', () => {
    const invalidJson = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 2,
        content: 'permit(principal, action, resource',
        schema: { type: 'cedarJson', value: '{bad' },
      },
      workerWasm,
    );
    expect(invalidJson.diagnostics).toHaveLength(1);
    expect(invalidJson.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
    expect(invalidJson.diagnostics[0]?.message).toMatch(/^Schema: /);

    // cedarFormat is Cedar text even when it starts with '{', so it fails as Cedar.
    const cedarFormatJson = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 3,
        content: 'permit(principal, action, resource);',
        schema: { type: 'cedarFormat', value: JSON_SCHEMA_TEXT },
      },
      workerWasm,
    );
    expect(cedarFormatJson.diagnostics[0]?.message).toMatch(/^Schema: .*unexpected token `\{`/);
    expect(cedarFormatJson.diagnostics[0]?.startLineNumber).toBe(1);
  });

  it('maps policy validation errors with help and UTF-8 -> UTF-16 positions', () => {
    const policy =
      '// 中文注释\npermit(principal, action == Action::"a", resource) when { principal.nope == "x" };';
    const response = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 4,
        content: policy,
        schema:
          'entity User { bad: String }; action "a" appliesTo { principal: User, resource: User };',
      },
      workerWasm,
    );
    const expected = lineColumnOf(policy, 'principal.nope');
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message:
        'for policy `policy0`, attribute `nope` on entity type `User` not found, did you mean `bad`?',
      severity: 'error',
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + 'principal.nope'.length,
    });
  });

  it('does not skip schema validation when the schema is the empty string', () => {
    const policy = 'permit(principal, action == Action::"a", resource);';
    const response = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 5,
        content: policy,
        schema: '',
      },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]?.message).toContain('unrecognized action `Action::"a"`');
    expect(response.diagnostics[0]?.startLineNumber).toBe(1);
    expect(response.diagnostics[0]?.startColumn).toBe(policy.indexOf('Action::"a"') + 1);
  });

  it('memoizes schema parse checks per wasm instance and schema source (bounded LRU)', () => {
    const parsed: string[] = [];
    const stub = {
      checkParseSchema: (schema: unknown) => {
        parsed.push(typeof schema === 'string' ? schema : JSON.stringify(schema));
        return { type: 'success' };
      },
      checkParsePolicySet: () => ({ type: 'success' }),
      validate: () => ({
        type: 'success',
        validationErrors: [],
        validationWarnings: [],
        otherWarnings: [],
      }),
    } as unknown as WorkerWasm;
    const validate = (
      id: number,
      schema: string,
      content = 'permit(principal, action, resource);',
    ) => handlePolicyValidate({ type: 'validate-policy', id, content, schema }, stub);

    expect(validate(1, 'entity User;').diagnostics).toEqual([]);
    expect(
      validate(2, 'entity User;', 'permit(principal is User, action, resource);').diagnostics,
    ).toEqual([]);
    expect(parsed).toEqual(['entity User;']);

    // A different schema source is a separate entry.
    expect(validate(3, 'entity Team;').diagnostics).toEqual([]);
    expect(parsed).toEqual(['entity User;', 'entity Team;']);

    // LRU bound is 8 entries: after 9 distinct schemas the oldest (User) is evicted.
    for (let index = 0; index < 7; index += 1) {
      expect(validate(10 + index, `entity T${index};`).diagnostics).toEqual([]);
    }
    expect(parsed).toHaveLength(9);
    expect(validate(20, 'entity User;').diagnostics).toEqual([]);
    expect(parsed).toHaveLength(10);
    expect(parsed[parsed.length - 1]).toBe('entity User;');
    // Team was the next-oldest and is now evicted as well.
    expect(validate(21, 'entity Team;').diagnostics).toEqual([]);
    expect(parsed).toHaveLength(11);
  });

  it('keys JSON schema parse checks by the original JSON source text', () => {
    const parsed: string[] = [];
    const stub = {
      checkParseSchema: (schema: unknown) => {
        parsed.push(JSON.stringify(schema));
        return { type: 'success' };
      },
      checkParsePolicySet: () => ({ type: 'success' }),
      validate: () => ({
        type: 'success',
        validationErrors: [],
        validationWarnings: [],
        otherWarnings: [],
      }),
    } as unknown as WorkerWasm;
    const validate = (id: number, schema: string) =>
      handlePolicyValidate(
        {
          type: 'validate-policy',
          id,
          content: 'permit(principal, action, resource);',
          schema,
        },
        stub,
      );
    const validateCedarJson = (id: number, value: string) =>
      handlePolicyValidate(
        {
          type: 'validate-policy',
          id,
          content: 'permit(principal, action, resource);',
          schema: { type: 'cedarJson', value },
        },
        stub,
      );

    const compact = '{"": {"entityTypes": {}, "actions": {}}}';
    const spaced = '{ "": { "entityTypes": {}, "actions": {} } }';
    expect(validate(1, compact).diagnostics).toEqual([]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toBe('{"":{"entityTypes":{},"actions":{}}}');

    // A different source text is a separate entry even when it parses to the
    // same schema: entries are keyed by original JSON source text, not by a
    // re-serialization of the resolved object.
    expect(validate(2, spaced).diagnostics).toEqual([]);
    expect(parsed).toHaveLength(2);
    expect(parsed[1]).toBe('{"":{"entityTypes":{},"actions":{}}}');

    // Repeating either source text hits its own entry.
    expect(validate(3, compact).diagnostics).toEqual([]);
    expect(validate(4, spaced).diagnostics).toEqual([]);
    expect(parsed).toHaveLength(2);

    // cedarJson wrappers with the same text share the raw JSON source keys.
    expect(validateCedarJson(5, compact).diagnostics).toEqual([]);
    expect(validateCedarJson(6, spaced).diagnostics).toEqual([]);
    expect(parsed).toHaveLength(2);
  });

  it('falls back to serialized linked output for multi-source check keys', () => {
    const parsed: string[] = [];
    let linked: Record<string, unknown> = { '': { entityTypes: {}, actions: {} } };
    const stub = {
      checkParseSchema: (schema: unknown) => {
        parsed.push(JSON.stringify(schema));
        return { type: 'success' };
      },
      linkSchemas: () => ({
        type: 'success',
        json: linked,
        complete: true,
        externalEntityTypes: [],
        externalActions: [],
      }),
      checkParsePolicySet: () => ({ type: 'success' }),
      validate: () => ({
        type: 'success',
        validationErrors: [],
        validationWarnings: [],
        otherWarnings: [],
      }),
    } as unknown as WorkerWasm;
    const validate = (id: number, linkedSchemas: string[]) =>
      handlePolicyValidate(
        {
          type: 'validate-policy',
          id,
          content: 'permit(principal, action, resource);',
          schema: 'entity User;',
          linkedSchemas,
        },
        stub,
      );

    expect(validate(1, ['entity Team;']).diagnostics).toEqual([]);
    expect(parsed).toEqual(['{"":{"entityTypes":{},"actions":{}}}']);
    // The same linked output reuses the serialized fallback key.
    expect(validate(2, ['entity Team;']).diagnostics).toEqual([]);
    expect(parsed).toHaveLength(1);
    // A different linked output is a separate entry.
    linked = { '': { entityTypes: { Extra: {} }, actions: {} } };
    expect(validate(3, ['entity Team;']).diagnostics).toEqual([]);
    expect(parsed).toHaveLength(2);
  });

  it('still reports an incomplete schema validation error at policy coordinates', () => {
    const policy = 'permit(principal, action == Action::"a", resource);';
    const response = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 6,
        content: policy,
        schema: 'external entity User; action "a" appliesTo { principal: User, resource: User };',
      },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]?.message).toContain('schema is incomplete');
    expect(response.diagnostics[0]?.message).toContain(
      'policy validation needs a definition for every name',
    );
    expect(response.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: policy.length + 1,
    });
  });

  it('accepts a raw Cedar schema in the policy editor and reports policy parse errors', () => {
    const valid = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 7,
        content: 'permit(principal is User, action == Action::"a", resource is User);',
        schema: 'entity User; action "a" appliesTo { principal: User, resource: User };',
      },
      workerWasm,
    );
    expect(valid.diagnostics).toEqual([]);

    const parseError = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 8,
        content: 'permit(principal, action, resource) when { principal.x == };',
        schema: 'entity User;',
      },
      workerWasm,
    );
    expect(parseError.diagnostics[0]?.message).toContain('unexpected token `}`');
    expect(parseError.diagnostics[0]?.startLineNumber).toBe(1);
    expect(parseError.diagnostics[0]?.startColumn).toBeGreaterThan(1);
  });

  it('maps linked-schema failures onto matching policy references', () => {
    const policy = 'permit(principal is X, action, resource);';
    const response = handlePolicyValidate(
      {
        type: 'validate-policy',
        id: 9,
        content: policy,
        schema: 'entity X;',
        linkedSchemas: ['entity X;'],
      },
      workerWasm,
    );
    expect(response.diagnostics[0]?.message).toContain('entity type `X` is defined twice');
    expect(response.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: policy.indexOf('X') + 1,
      endColumn: policy.indexOf('X') + 2,
    });
  });

  it('preserves help and UTF-16 positions for schema-editor diagnostics', () => {
    const schema = '// 中文注释\nentity User { x: Strin };';
    const response = handleSchemaValidate(
      { type: 'validate-schema', id: 10, content: schema },
      workerWasm,
    );
    const expected = lineColumnOf(schema, 'Strin');
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message:
        'failed to resolve type: Strin, `Strin` has not been declared as a common or entity type',
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + 5,
    });
  });

  it('validates JSON entities and context against raw Cedar schema strings', () => {
    const entities = JSON.stringify([
      { uid: { type: 'User', id: 'u1' }, attrs: { name: 'a' }, parents: [] },
    ]);
    const entitiesResponse = handleJsonValidate(
      {
        type: 'validate-json',
        id: 11,
        mode: { type: 'entities' },
        content: entities,
        schema: 'entity User { name: String };',
      },
      workerWasm,
    );
    expect(entitiesResponse.diagnostics).toEqual([]);

    const context = JSON.stringify({ name: 'x' });
    const contextResponse = handleJsonValidate(
      {
        type: 'validate-json',
        id: 12,
        mode: { type: 'context', action: { actionType: 'Action', id: 'a' } },
        content: context,
        schema:
          'entity User; action "a" appliesTo { principal: User, resource: User, context: { name: String } };',
      },
      workerWasm,
    );
    expect(contextResponse.diagnostics).toEqual([]);
  });

  it('gates JSON content validation on schema errors (1:1 Schema: diagnostics, no content parse)', () => {
    const invalidContent = handleJsonValidate(
      {
        type: 'validate-json',
        id: 13,
        mode: { type: 'entities' },
        content: '{not json',
        schema: 'entity User { x: Strin };',
      },
      workerWasm,
    );
    expect(invalidContent.diagnostics).toHaveLength(1);
    expect(invalidContent.diagnostics[0]).toMatchObject({
      message:
        'Schema: failed to resolve type: Strin, `Strin` has not been declared as a common or entity type',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });

    const badJsonSchema = handleJsonValidate(
      {
        type: 'validate-json',
        id: 14,
        mode: { type: 'context', action: { actionType: 'Action', id: 'a' } },
        content: '{}',
        schema: { type: 'cedarJson', value: '{bad' },
      },
      workerWasm,
    );
    expect(badJsonSchema.diagnostics).toHaveLength(1);
    expect(badJsonSchema.diagnostics[0]?.message).toMatch(/^Schema: /);
    expect(badJsonSchema.diagnostics[0]?.startLineNumber).toBe(1);
  });

  it('positions JSON entity/context syntax errors from the tolerant JSON AST', () => {
    const content = [
      '[',
      '  {"uid": {"type": "User", "id": "u1"}, "attrs": {}},',
      '  {"uid": {"type": "User", "id": "u2"}, "attrs": }',
      ']',
    ].join('\n');
    const response = handleJsonValidate(
      {
        type: 'validate-json',
        id: 15,
        mode: { type: 'entities' },
        content,
        schema: 'entity User;',
      },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]?.message).toMatch(/Unexpected token|is not valid JSON|Expected/);
    expect(response.diagnostics[0]?.startLineNumber).toBe(3);
    const line3 = content.split('\n')[2]!;
    expect(response.diagnostics[0]?.startColumn).toBe(line3.lastIndexOf('}') + 1);
  });

  it('positions JSON content syntax errors at the most specific tolerant-AST issue', () => {
    const validate = (content: string) =>
      handleJsonValidate(
        {
          type: 'validate-json',
          id: 150,
          mode: { type: 'entities' },
          content,
          schema: 'entity User;',
        },
        workerWasm,
      );

    const truncatedObject = validate('{"a": 1');
    expect(truncatedObject.diagnostics).toHaveLength(1);
    expect(truncatedObject.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 8,
      endLineNumber: 1,
      endColumn: 8,
    });
    expect(truncatedObject.diagnostics[0]?.message).toMatch(/Expected ',' or '}'/);

    const truncatedArray = validate('[1, 2');
    expect(truncatedArray.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 6,
      endLineNumber: 1,
      endColumn: 6,
    });

    // Prefer the unterminated string over the outer unclosed object.
    const unterminatedString = validate('{"a": "unterminated }');
    expect(unterminatedString.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 7,
      endLineNumber: 1,
      endColumn: 22,
    });
    expect(unterminatedString.diagnostics[0]?.message).toContain('Unterminated string');

    // A missing closing quote cascades into many recovery errors; anchor at the
    // first real error instead of marking the whole array.
    const missingQuote =
      '[{"uid": {"type": "User", "id": "u1}, "attrs": {}}, {"uid": {"type": "User", "id": "u2"}, "attrs": {}}]';
    const missingQuoteResponse = validate(missingQuote);
    expect(missingQuoteResponse.diagnostics).toHaveLength(1);
    expect(missingQuoteResponse.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: missingQuote.indexOf('attrs') + 1,
      endLineNumber: 1,
      endColumn: missingQuote.indexOf('attrs') + 'attrs'.length + 1,
    });
    expect(missingQuoteResponse.diagnostics[0]?.endColumn).toBeLessThan(missingQuote.length);
  });

  it('uses the JSON engine position for comments/JSONC and comment-skewed AST errors', () => {
    const validate = (content: string) =>
      handleJsonValidate(
        {
          type: 'validate-json',
          id: 151,
          mode: { type: 'entities' },
          content,
          schema: 'entity User;',
        },
        workerWasm,
      );

    // JSONC that the tolerant AST accepts has no AST errors; use V8's position.
    const commentFirst = validate('{\n  // comment\n  "a": 1\n}');
    expect(commentFirst.diagnostics[0]).toMatchObject({
      startLineNumber: 2,
      startColumn: 3,
      endLineNumber: 2,
      endColumn: 4,
    });

    // The tolerant parser ignores the comment and sees a complete object, so
    // only the engine position can flag the actual error on line 1.
    const commentBeforeCloser = validate('{"a": 1 // c\n}');
    expect(commentBeforeCloser.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 9,
      endLineNumber: 1,
      endColumn: 10,
    });

    const trailingComment = validate('{} // trailing comment');
    expect(trailingComment.diagnostics[0]).toMatchObject({
      startLineNumber: 1,
      startColumn: 4,
      endLineNumber: 1,
      endColumn: 5,
    });

    // The AST error for the missing comma lies after a comment; the engine
    // position points at the comment that actually broke JSON parsing.
    const commentSkew = validate('{"a": 1\n// c\n"b": 2}');
    expect(commentSkew.diagnostics[0]).toMatchObject({
      startLineNumber: 2,
      startColumn: 1,
      endLineNumber: 2,
      endColumn: 2,
    });

    // Comment-only input has neither an engine position nor an AST issue.
    const commentOnly = validate('// only comment\n{}');
    expect(commentOnly.diagnostics[0]).toMatchObject({
      message: expect.stringContaining('Unexpected token'),
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('reports JSON schema mode syntax errors with cedar-wasm wording and line/column', () => {
    const trailingComma = [
      '{',
      '  "": {',
      '    "entityTypes": {},',
      '    "actions": {},',
      '  }',
      '}',
    ].join('\n');
    const commaResponse = handleJsonValidate(
      { type: 'validate-json', id: 16, mode: { type: 'schema' }, content: trailingComma },
      workerWasm,
    );
    expect(commaResponse.diagnostics).toHaveLength(1);
    expect(commaResponse.diagnostics[0]).toMatchObject({
      message: 'Schema: trailing comma at line 5 column 3',
      startLineNumber: 5,
      startColumn: 3,
      endLineNumber: 5,
      endColumn: 4,
    });

    const trailingGarbage = [
      '{',
      '  "": {',
      '    "entityTypes": {},',
      '    "actions": {}',
      '  }',
      '} extra',
    ].join('\n');
    const garbageResponse = handleJsonValidate(
      { type: 'validate-json', id: 17, mode: { type: 'schema' }, content: trailingGarbage },
      workerWasm,
    );
    expect(garbageResponse.diagnostics[0]).toMatchObject({
      message: 'Schema: trailing characters at line 6 column 3',
      startLineNumber: 6,
      startColumn: 3,
      endLineNumber: 6,
      endColumn: 4,
    });
  });

  it('converts JSON schema syntax byte columns to UTF-16 on lines containing emoji and CJK', () => {
    const validate = (content: string) =>
      handleJsonValidate(
        { type: 'validate-json', id: 152, mode: { type: 'schema' }, content },
        workerWasm,
      );

    // cedar-wasm reports column 51 (UTF-8 bytes); the offending `}` is at
    // UTF-16 column 49.
    const emojiSingleLine = '{"": {"entityTypes": {"😀": {}}, "actions": {}},}';
    expect(validate(emojiSingleLine).diagnostics[0]).toMatchObject({
      message: 'Schema: trailing comma at line 1 column 51',
      startLineNumber: 1,
      startColumn: 49,
      endLineNumber: 1,
      endColumn: 50,
    });

    const emojiMultiline = [
      '{',
      '  "": {',
      '    "entityTypes": {"😀": {}} "actions": {}',
      '  }',
      '}',
    ].join('\n');
    expect(validate(emojiMultiline).diagnostics[0]).toMatchObject({
      message: 'Schema: expected `,` or `}` at line 3 column 33',
      startLineNumber: 3,
      startColumn: 31,
      endLineNumber: 3,
      endColumn: 32,
    });

    const cjkMultiline = [
      '{',
      '  "": {',
      '    "entityTypes": {"中文": {}} "actions": {}',
      '  }',
      '}',
    ].join('\n');
    expect(validate(cjkMultiline).diagnostics[0]).toMatchObject({
      message: 'Schema: expected `,` or `}` at line 3 column 35',
      startLineNumber: 3,
      startColumn: 31,
      endLineNumber: 3,
      endColumn: 32,
    });

    // A trailing CR on the line must not extend the clamped column range.
    expect(validate('{\r\n  "": {}\r').diagnostics[0]).toMatchObject({
      message: 'Schema: EOF while parsing an object at line 2 column 9',
      startLineNumber: 2,
      startColumn: 9,
      endLineNumber: 2,
      endColumn: 9,
    });
  });

  it('locates JSON schema references by semantic position and decoded escape value', () => {
    const annotations = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": {',
      '        "annotations": { "doc": "Missing" },',
      '        "shape": {',
      '          "type": "Record",',
      '          "attributes": {',
      '            "x": { "type": "Missing" }',
      '          }',
      '        }',
      '      }',
      '    },',
      '    "actions": {}',
      '  }',
      '}',
    ].join('\n');
    const annotationResponse = handleJsonValidate(
      { type: 'validate-json', id: 153, mode: { type: 'schema' }, content: annotations },
      workerWasm,
    );
    const typeOffset = annotations.lastIndexOf('"Missing"');
    const expectedType = lineColumnAt(annotations, typeOffset);
    expect(annotationResponse.diagnostics).toHaveLength(1);
    expect(annotationResponse.diagnostics[0]).toMatchObject({
      message:
        'Schema: failed to resolve type: Missing, `Missing` has not been declared as a common type',
      startLineNumber: expectedType.line,
      startColumn: expectedType.column,
      endLineNumber: expectedType.line,
      endColumn: expectedType.column + '"Missing"'.length,
    });
    expect(expectedType.line).toBeGreaterThan(
      lineColumnAt(annotations, annotations.indexOf('"Missing"')).line,
    );

    const escaped = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": {',
      '        "shape": {',
      '          "type": "Record",',
      '          "attributes": {',
      '            "x": { "type": "\\u004dissing" }',
      '          }',
      '        }',
      '      }',
      '    },',
      '    "actions": {}',
      '  }',
      '}',
    ].join('\n');
    const escapedResponse = handleJsonValidate(
      { type: 'validate-json', id: 154, mode: { type: 'schema' }, content: escaped },
      workerWasm,
    );
    const escapedToken = '"\\u004dissing"';
    const expectedEscaped = lineColumnAt(escaped, escaped.indexOf(escapedToken));
    expect(escapedResponse.diagnostics).toHaveLength(1);
    expect(escapedResponse.diagnostics[0]).toMatchObject({
      message:
        'Schema: failed to resolve type: Missing, `Missing` has not been declared as a common type',
      startLineNumber: expectedEscaped.line,
      startColumn: expectedEscaped.column,
      endLineNumber: expectedEscaped.line,
      endColumn: expectedEscaped.column + escapedToken.length,
    });
  });

  it('locates JSON schema shadowing definitions and unknown fields', () => {
    const shadow = [
      '{',
      '  "": { "entityTypes": { "X": {} }, "actions": {} },',
      '  "App": { "entityTypes": { "X": {} }, "actions": {} }',
      '}',
    ].join('\n');
    const shadowResponse = handleJsonValidate(
      { type: 'validate-json', id: 155, mode: { type: 'schema' }, content: shadow },
      workerWasm,
    );
    // The shadowing definition `App::X` is the `X` key inside the App namespace
    // (the earlier root `X` would be the shadowed definition).
    const shadowTarget = lineColumnAt(shadow, shadow.lastIndexOf('"X"') + 1);
    expect(shadowResponse.diagnostics).toHaveLength(1);
    expect(shadowResponse.diagnostics[0]).toMatchObject({
      message:
        'Schema: definition of `App::X` illegally shadows the existing definition of `X`, try renaming one of the definitions, or moving `X` to a different namespace',
      startLineNumber: shadowTarget.line,
      startColumn: shadowTarget.column,
      endLineNumber: shadowTarget.line,
      endColumn: shadowTarget.column + 1,
    });

    const unknown = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": {',
      '        "bogusField": 1',
      '      }',
      '    },',
      '    "actions": {}',
      '  }',
      '}',
    ].join('\n');
    const unknownResponse = handleJsonValidate(
      { type: 'validate-json', id: 156, mode: { type: 'schema' }, content: unknown },
      workerWasm,
    );
    const unknownToken = '"bogusField"';
    const unknownStart = lineColumnAt(unknown, unknown.indexOf(unknownToken));
    expect(unknownResponse.diagnostics).toHaveLength(1);
    expect(unknownResponse.diagnostics[0]).toMatchObject({
      message:
        'Schema: failed to parse schema from JSON: unknown field `bogusField`, expected one of `memberOfTypes`, `shape`, `tags`, `enum`, `external`, `annotations`',
      startLineNumber: unknownStart.line,
      startColumn: unknownStart.column,
      endLineNumber: unknownStart.line,
      endColumn: unknownStart.column + unknownToken.length,
    });
  });

  it('locates a shadowing common-type declaration in a JSON namespace', () => {
    const content = JSON.stringify(
      {
        '': { commonTypes: { C: { type: 'String' } }, entityTypes: {}, actions: {} },
        App: { commonTypes: { C: { type: 'String' } }, entityTypes: {}, actions: {} },
      },
      null,
      2,
    );
    const shadowWasm = {
      checkParseSchemaJsonStr: () =>
        JSON.stringify({
          type: 'failure',
          errors: [
            {
              message: 'definition of `App::C` illegally shadows the existing definition of `C`',
              help: 'try renaming one of the definitions, or moving `C` to a different namespace',
              sourceLocations: [],
            },
          ],
        }),
    } as unknown as WorkerWasm;
    const response = handleJsonValidate(
      { type: 'validate-json', id: 163, mode: { type: 'schema' }, content },
      shadowWasm,
    );
    const expected = lineColumnAt(content, content.lastIndexOf('"C"') + 1);
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message:
        'Schema: definition of `App::C` illegally shadows the existing definition of `C`, try renaming one of the definitions, or moving `C` to a different namespace',
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + 1,
    });
  });

  it('rejects non-object JSON schema documents, including JSON strings that wasm accepts as Cedar text', () => {
    const cases: Array<[string, string]> = [
      ['""', 'Schema: failed to parse schema from JSON: invalid type: string "", expected a map'],
      [
        '"entity User;"',
        'Schema: failed to parse schema from JSON: invalid type: string "entity User;", expected a map',
      ],
      ['null', 'Schema: failed to parse schema from JSON: invalid type: null, expected a map'],
      [
        '123',
        'Schema: failed to parse schema from JSON: invalid type: integer `123`, expected a map',
      ],
      ['[]', 'Schema: failed to parse schema from JSON: invalid type: sequence, expected a map'],
      [
        'true',
        'Schema: failed to parse schema from JSON: invalid type: boolean `true`, expected a map',
      ],
    ];
    for (const [content, message] of cases) {
      const response = handleJsonValidate(
        { type: 'validate-json', id: 157, mode: { type: 'schema' }, content },
        workerWasm,
      );
      expect(response.diagnostics).toHaveLength(1);
      expect(response.diagnostics[0]).toMatchObject({
        message,
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      });
    }
  });

  it('locates duplicate JSON schema keys with the tolerant AST', () => {
    const content = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": {}',
      '    },',
      '    "entityTypes": {',
      '      "Team": {}',
      '    },',
      '    "actions": {}',
      '  }',
      '}',
    ].join('\n');
    const response = handleJsonValidate(
      { type: 'validate-json', id: 18, mode: { type: 'schema' }, content },
      workerWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message: `Schema: ${DUPLICATE_JSON_KEY_MESSAGE}`,
      startLineNumber: 6,
      startColumn: 5,
      endLineNumber: 6,
      endColumn: 18,
    });
  });

  it('locates semantic JSON schema errors at the referenced value name, not line 1', () => {
    const content = [
      '{',
      '  "": {',
      '    "entityTypes": {',
      '      "User": {',
      '        "shape": {',
      '          "type": "Record",',
      '          "attributes": {',
      '            "owner": {',
      '              "type": "Missing"',
      '            }',
      '          }',
      '        }',
      '      }',
      '    },',
      '    "actions": {}',
      '  }',
      '}',
    ].join('\n');
    const response = handleJsonValidate(
      { type: 'validate-json', id: 19, mode: { type: 'schema' }, content },
      workerWasm,
    );
    const expected = lineColumnOf(content, '"Missing"');
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]).toMatchObject({
      message:
        'Schema: failed to resolve type: Missing, `Missing` has not been declared as a common type',
      startLineNumber: expected.line,
      startColumn: expected.column,
      endLineNumber: expected.line,
      endColumn: expected.column + '"Missing"'.length,
    });
    expect(expected.line).toBeGreaterThan(1);
  });

  it('falls back to 1:1 with a Schema: prefix when a semantic error names nothing locatable', () => {
    const content =
      '{"": {"entityTypes": {"User": {"shape": {"type": "Record", "attributes": {"x": {"type": "Set"}}}}}, "actions": {}}}';
    const response = handleJsonValidate(
      { type: 'validate-json', id: 20, mode: { type: 'schema' }, content },
      workerWasm,
    );
    expect(response.diagnostics[0]).toMatchObject({
      message: 'Schema: failed to parse schema from JSON: missing field `element`',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('accepts a valid JSON schema document', () => {
    const content = JSON.stringify(
      {
        '': {
          entityTypes: {
            User: { shape: { type: 'Record', attributes: { name: { type: 'String' } } } },
          },
          actions: {
            read: {
              appliesTo: {
                principalTypes: ['User'],
                resourceTypes: ['User'],
                context: { type: 'Record', attributes: {} },
              },
            },
          },
        },
      },
      null,
      2,
    );
    const response = handleJsonValidate(
      { type: 'validate-json', id: 21, mode: { type: 'schema' }, content },
      workerWasm,
    );
    expect(response.diagnostics).toEqual([]);
  });

  it('never reports JSON schema content as valid when wasm accepts text JSON.parse rejects', () => {
    // Real cedar-wasm parses with serde_json and rejects the same syntax as
    // JSON.parse (comments, trailing commas, duplicate keys); this stub locks in
    // the defensive fallback so a future wasm leniency can never yield silent
    // success for a document we cannot verify as a JSON object.
    const acceptingWasm = {
      checkParseSchemaJsonStr: () => JSON.stringify({ type: 'success' }),
    } as unknown as WorkerWasm;
    const content = '{"": {"entityTypes": {}, "actions": {}},}';
    const response = handleJsonValidate(
      { type: 'validate-json', id: 158, mode: { type: 'schema' }, content },
      acceptingWasm,
    );
    expect(response.diagnostics).toHaveLength(1);
    expect(response.diagnostics[0]?.message).toMatch(/^Schema: /);
    expect(response.diagnostics[0]).toMatchObject({
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    });
  });

  it('returns an empty diagnostics array for an unexpected validate-json mode', () => {
    const response = handleJsonValidate(
      {
        type: 'validate-json',
        id: 159,
        mode: { type: 'legacy' } as never,
        content: '{}',
      },
      workerWasm,
    );
    expect(response.diagnostics).toEqual([]);
  });

  it('describes Cedar-format schemas with resolved primitive/extension types and preserves annotations', () => {
    const cedarText = 'entity User { ip: ipaddr, createdAt: datetime, name: String };';
    const resolved = handleDescribeSchema(
      { type: 'describe-schema', id: 22, schema: cedarText },
      workerWasm,
    );
    expect(resolved.error).toBeUndefined();
    expect(resolved.schema).toMatchObject({
      '': {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                ip: { type: 'ipaddr' },
                createdAt: { type: 'datetime' },
                name: { type: 'String' },
              },
            },
          },
        },
      },
    });

    const annotated = `@doc("ns")
namespace App {
  @doc("common")
  type C = String;
  @doc("entity")
  entity User { @doc("attr") name: String, owner: C };
}`;
    const annotatedResult = handleDescribeSchema(
      { type: 'describe-schema', id: 23, schema: annotated },
      workerWasm,
    );
    expect(annotatedResult.schema).toMatchObject({
      App: {
        annotations: { doc: 'ns' },
        commonTypes: {
          C: { type: 'String', annotations: { doc: 'common' } },
        },
        entityTypes: {
          User: {
            annotations: { doc: 'entity' },
            shape: {
              attributes: {
                name: { type: 'String', annotations: { doc: 'attr' } },
                owner: { type: 'App::C' },
              },
            },
          },
        },
      },
    });
  });

  it('describes JSON schema objects with schemaToJson (preserving EntityOrCommon)', () => {
    const jsonSchema = {
      '': {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: { owner: { type: 'EntityOrCommon', name: 'User' } },
            },
          },
        },
        actions: {},
      },
    };
    const response = handleDescribeSchema(
      { type: 'describe-schema', id: 24, schema: JSON.stringify(jsonSchema) },
      workerWasm,
    );
    expect(response.error).toBeUndefined();
    expect(response.schema).toMatchObject({
      '': {
        entityTypes: {
          User: {
            shape: {
              attributes: { owner: { type: 'EntityOrCommon', name: 'User' } },
            },
          },
        },
      },
    });
  });

  it('describes empty, cedarFormat-JSON, and invalid cedarJson schemas', () => {
    const empty = handleDescribeSchema({ type: 'describe-schema', id: 25, schema: '' }, workerWasm);
    expect(empty).toMatchObject({ schema: {} });
    expect(empty.error).toBeUndefined();

    const cedarFormatJson = handleDescribeSchema(
      { type: 'describe-schema', id: 26, schema: { type: 'cedarFormat', value: JSON_SCHEMA_TEXT } },
      workerWasm,
    );
    expect(cedarFormatJson.schema).toBeUndefined();
    expect(cedarFormatJson.error).toContain('unexpected token `{`');

    const badJson = handleDescribeSchema(
      { type: 'describe-schema', id: 27, schema: { type: 'cedarJson', value: '{bad' } },
      workerWasm,
    );
    expect(badJson.schema).toBeUndefined();
    expect(badJson.error).toMatch(/^Schema: /);
  });

  it('describes linked schemas from the raw link result', () => {
    const response = handleDescribeSchema(
      {
        type: 'describe-schema',
        id: 28,
        schema: 'external entity User;\nentity Doc { owner: User };',
        linkedSchemas: ['entity User;'],
      },
      workerWasm,
    );
    expect(response.error).toBeUndefined();
    expect(response.schema).toMatchObject({
      '': {
        entityTypes: {
          Doc: {
            shape: {
              attributes: { owner: { type: 'EntityOrCommon', name: 'User' } },
            },
          },
          User: {},
        },
      },
    });
  });

  it('reports linked-schema resolution throws from describe with one Schema: prefix', () => {
    const throwingWasm = {
      linkSchemas: () => {
        throw new Error('resolution failed');
      },
    } as unknown as WorkerWasm;
    const response = handleDescribeSchema(
      {
        type: 'describe-schema',
        id: 29,
        schema: 'entity A;',
        linkedSchemas: ['entity B;'],
      },
      throwingWasm,
    );
    expect(response.schema).toBeUndefined();
    expect(response.error).toBe('Schema: resolution failed');
  });

  it('formats policies with an injected wasm instance and fails open', () => {
    const formatPolicies = vi.fn(
      (request: { policyText: string; lineWidth: number; indentWidth: number }) =>
        request.policyText === 'invalid'
          ? { type: 'failure' as const }
          : { type: 'success' as const, formatted_policy: 'permit(principal, action, resource);' },
    );
    const stub = { formatPolicies } as unknown as WorkerWasm;
    expect(
      handlePolicyFormat(
        { type: 'format-policy', id: 1, content: 'permit(principal,action,resource);' },
        stub,
      ),
    ).toEqual({
      type: 'format-policy-response',
      id: 1,
      formatted: 'permit(principal, action, resource);',
    });
    expect(formatPolicies).toHaveBeenCalledWith({
      policyText: 'permit(principal,action,resource);',
      lineWidth: 80,
      indentWidth: 2,
    });
    expect(handlePolicyFormat({ type: 'format-policy', id: 2, content: 'invalid' }, stub)).toEqual({
      type: 'format-policy-response',
      id: 2,
      formatted: null,
    });

    const throwing = {
      formatPolicies: () => {
        throw new Error('format failed');
      },
    } as unknown as WorkerWasm;
    expect(handlePolicyFormat({ type: 'format-policy', id: 3, content: 'x' }, throwing)).toEqual({
      type: 'format-policy-response',
      id: 3,
      formatted: null,
    });
    expect(handlePolicyFormat({ type: 'format-policy', id: 4, content: 'x' }, null)).toEqual({
      type: 'format-policy-response',
      id: 4,
      formatted: null,
    });
  });

  it('logs worker message handler failures instead of leaking unhandled rejections', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const context: WorkerContext = {
        onmessage: null,
        postMessage: () => {
          throw new Error('DataCloneError: could not clone response');
        },
      };
      bindWorkerMessageHandler(context);
      expect(context.onmessage).not.toBeNull();

      // A response that cannot be posted rejects outside the per-type branch.
      context.onmessage?.({
        data: {
          type: 'format-policy',
          id: 41,
          content: 'permit(principal, action, resource);',
        },
      } as MessageEvent);
      await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
      expect(errors.mock.calls[0]?.[0]).toBe('Cedar worker message handling failed:');
      expect(errors.mock.calls[0]?.[1]).toContain('DataCloneError');

      // Malformed message data rejects before any branch guard and is logged.
      context.postMessage = vi.fn();
      context.onmessage?.({ data: null } as unknown as MessageEvent);
      await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(2));
      expect(errors.mock.calls[1]?.[0]).toBe('Cedar worker message handling failed:');
      expect(errors.mock.calls[1]?.[1]).toEqual(expect.any(String));
    } finally {
      errors.mockRestore();
    }
  });
});

describe('worker global binding', () => {
  it('does not clobber an existing window self.onmessage when imported outside a worker', async () => {
    const existing = vi.fn();
    const windowLike = { onmessage: existing, postMessage: vi.fn() };
    vi.resetModules();
    vi.stubGlobal('self', windowLike);
    try {
      await import('../workers/cedar.worker');
      expect(windowLike.onmessage).toBe(existing);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('binds self.onmessage when imported in a real worker scope', async () => {
    class FakeWorkerGlobalScope {
      onmessage: ((event: MessageEvent) => void) | null = null;
      readonly postMessage = vi.fn();
    }
    const scope = new FakeWorkerGlobalScope();
    vi.resetModules();
    vi.stubGlobal('WorkerGlobalScope', FakeWorkerGlobalScope);
    vi.stubGlobal('self', scope);
    try {
      await import('../workers/cedar.worker');
      expect(scope.onmessage).not.toBeNull();
      scope.onmessage?.({
        data: { type: 'format-policy', id: 7, content: 'permit(principal, action, resource);' },
      } as MessageEvent);
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith({
          type: 'format-policy-response',
          id: 7,
          formatted: null,
        }),
      );
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
