import { describe, expect, it } from 'vitest';

import {
  contextAtOffset,
  type JsonArrayNode,
  type JsonNode,
  type JsonNumberNode,
  type JsonObjectNode,
  type JsonPropertyNode,
  type JsonStringNode,
  parseJsonDocument,
  pathAtOffset,
} from '../core/json/index.js';
import {
  isJsonCommentOffset,
  scanJsonComment,
  scanJsonString,
  skipJsonTrivia,
} from '../core/json/trivia.js';
import { findJsonSemanticReferenceSpan, findJsonStringSpan } from '../core/schema-diagnostics.js';

const MARKER = '‸';

function withCursor(source: string): { text: string; offset: number } {
  const offset = source.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return { text: source.replace(MARKER, ''), offset };
}

function contextAt(source: string) {
  const { text, offset } = withCursor(source);
  const doc = parseJsonDocument(text);
  return { text, offset, doc, context: contextAtOffset(doc, offset) };
}

function pathAt(source: string) {
  const { text, offset } = withCursor(source);
  const doc = parseJsonDocument(text);
  return { text, offset, doc, entries: pathAtOffset(doc, offset) };
}

function objectNode(node: JsonNode | null | undefined): JsonObjectNode {
  expect(node?.kind).toBe('object');
  return node as JsonObjectNode;
}

function arrayNode(node: JsonNode | null | undefined): JsonArrayNode {
  expect(node?.kind).toBe('array');
  return node as JsonArrayNode;
}

function stringNode(node: JsonNode | null | undefined): JsonStringNode {
  expect(node?.kind).toBe('string');
  return node as JsonStringNode;
}

function numberNode(node: JsonNode | null | undefined): JsonNumberNode {
  expect(node?.kind).toBe('number');
  return node as JsonNumberNode;
}

function propertyOf(object: JsonObjectNode, key: string): JsonPropertyNode {
  const found = object.properties.find((property) => property.key.value === key);
  if (!found) throw new Error(`Missing property ${key}`);
  return found;
}

function errorSummary(
  text: string,
): Array<{ message: string; span: { start: number; end: number } }> {
  return parseJsonDocument(text).errors;
}

describe('parseJsonDocument: valid JSON', () => {
  it('builds a positioned, decoded AST with object, array, and primitive nodes', () => {
    const text =
      '{"name": "Cedar", "count": 3, "active": true, "nothing": null, "items": [1, 2.5, -3e2], "empty": {}}';
    const doc = parseJsonDocument(text);
    expect(doc.text).toBe(text);
    expect(doc.errors).toEqual([]);

    const root = objectNode(doc.root);
    expect(root.span).toEqual({ start: 0, end: text.length });
    expect(root.properties.map((property) => property.key.value)).toEqual([
      'name',
      'count',
      'active',
      'nothing',
      'items',
      'empty',
    ]);

    const nameKeyStart = text.indexOf('"name"');
    const nameValueStart = text.indexOf('"Cedar"');
    const name = propertyOf(root, 'name');
    expect(name.keySpan).toEqual({ start: nameKeyStart, end: nameKeyStart + 6 });
    expect(name.key.span).toEqual(name.keySpan);
    expect(name.key.raw).toBe('"name"');
    expect(name.key.terminated).toBe(true);
    expect(name.colon).toEqual({ start: nameKeyStart + 6, end: nameKeyStart + 7 });
    expect(stringNode(name.value)).toEqual({
      kind: 'string',
      span: { start: nameValueStart, end: nameValueStart + 7 },
      raw: '"Cedar"',
      value: 'Cedar',
      terminated: true,
    });
    expect(name.span).toEqual({ start: nameKeyStart, end: nameValueStart + 7 });

    const countStart = text.indexOf('3,');
    expect(numberNode(propertyOf(root, 'count').value)).toEqual({
      kind: 'number',
      span: { start: countStart, end: countStart + 1 },
      raw: '3',
      value: 3,
    });
    expect(propertyOf(root, 'active').value).toEqual({
      kind: 'boolean',
      span: { start: text.indexOf('true'), end: text.indexOf('true') + 4 },
      value: true,
    });
    expect(propertyOf(root, 'nothing').value).toEqual({
      kind: 'null',
      span: { start: text.indexOf('null'), end: text.indexOf('null') + 4 },
    });

    const items = arrayNode(propertyOf(root, 'items').value);
    expect(items.span).toEqual({
      start: text.indexOf('['),
      end: text.indexOf(']') + 1,
    });
    expect(items.items.map((item) => numberNode(item).value)).toEqual([1, 2.5, -300]);
    expect(numberNode(items.items[0]).raw).toBe('1');
    expect(numberNode(items.items[1]).raw).toBe('2.5');
    expect(numberNode(items.items[2]).raw).toBe('-3e2');

    const empty = objectNode(propertyOf(root, 'empty').value);
    const emptyStart = text.indexOf('{}');
    expect(empty).toEqual({
      kind: 'object',
      span: { start: emptyStart, end: emptyStart + 2 },
      properties: [],
    });
    expect(propertyOf(root, 'empty').span).toEqual({
      start: text.indexOf('"empty"'),
      end: emptyStart + 2,
    });
  });

  it('decodes JSON escapes and special number forms', () => {
    const text = String.raw`{"escaped": "a\"b\\c\/d\n\t\u0041\uD83D\uDE00", "negative": -0, "exp": 1.5e2}`;
    const doc = parseJsonDocument(text);
    expect(doc.errors).toEqual([]);
    const root = objectNode(doc.root);

    const escaped = stringNode(propertyOf(root, 'escaped').value);
    expect(escaped.value).toBe('a"b\\c/d\n\tA😀');
    expect(escaped.terminated).toBe(true);
    expect(escaped.raw).toBe(text.slice(escaped.span.start, escaped.span.end));
    expect(escaped.raw).toContain('\\uD83D\\uDE00');

    const negative = numberNode(propertyOf(root, 'negative').value);
    expect(Object.is(negative.value, -0)).toBe(true);
    expect(numberNode(propertyOf(root, 'exp').value).value).toBe(150);
  });

  it('accepts empty containers, root primitives, comments, and whitespace', () => {
    expect(parseJsonDocument('')).toEqual({ text: '', root: null, errors: [] });
    expect(parseJsonDocument(' \n\t ')).toMatchObject({ root: null, errors: [] });
    expect(parseJsonDocument('// only a comment\n')).toMatchObject({ root: null, errors: [] });
    expect(parseJsonDocument('/* only a comment */')).toMatchObject({ root: null, errors: [] });
    expect(parseJsonDocument('   /* c */  ')).toMatchObject({ root: null, errors: [] });

    expect(parseJsonDocument('{}')).toMatchObject({
      root: { kind: 'object', span: { start: 0, end: 2 }, properties: [] },
      errors: [],
    });
    expect(parseJsonDocument('[]')).toMatchObject({
      root: { kind: 'array', span: { start: 0, end: 2 }, items: [] },
      errors: [],
    });
    expect(parseJsonDocument('"root"')).toEqual({
      text: '"root"',
      root: {
        kind: 'string',
        span: { start: 0, end: 6 },
        raw: '"root"',
        value: 'root',
        terminated: true,
      },
      errors: [],
    });
    expect(parseJsonDocument('42').root).toEqual({
      kind: 'number',
      span: { start: 0, end: 2 },
      raw: '42',
      value: 42,
    });
    expect(parseJsonDocument('true').root).toEqual({
      kind: 'boolean',
      span: { start: 0, end: 4 },
      value: true,
    });
    expect(parseJsonDocument('false').root).toEqual({
      kind: 'boolean',
      span: { start: 0, end: 5 },
      value: false,
    });
    expect(parseJsonDocument('null').root).toEqual({
      kind: 'null',
      span: { start: 0, end: 4 },
    });

    const text = ' /* lead */ {"a": /* mid */ 1, // line\n "b": 2} // tail\n';
    const doc = parseJsonDocument(text);
    expect(doc.errors).toEqual([]);
    const root = objectNode(doc.root);
    expect(root.span).toEqual({ start: text.indexOf('{'), end: text.indexOf('}') + 1 });
    expect(root.properties.map((property) => property.key.value)).toEqual(['a', 'b']);
    expect(numberNode(propertyOf(root, 'a').value).value).toBe(1);
    expect(numberNode(propertyOf(root, 'b').value).value).toBe(2);
  });
});

describe('parseJsonDocument: tolerant recovery', () => {
  it('reports unclosed strings while keeping decoded partial values', () => {
    const text = '{"key": "par';
    const doc = parseJsonDocument(text);
    const root = objectNode(doc.root);
    const value = stringNode(propertyOf(root, 'key').value);
    expect(root.span).toEqual({ start: 0, end: text.length });
    expect(value).toEqual({
      kind: 'string',
      span: { start: text.indexOf('"par'), end: text.length },
      raw: '"par',
      value: 'par',
      terminated: false,
    });
    expect(doc.errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: text.length } },
      { message: 'Unclosed string', span: value.span },
    ]);

    const rootString = parseJsonDocument('"abc');
    expect(rootString.errors).toEqual([{ message: 'Unclosed string', span: { start: 0, end: 4 } }]);
    expect(rootString.root).toEqual({
      kind: 'string',
      span: { start: 0, end: 4 },
      raw: '"abc',
      value: 'abc',
      terminated: false,
    });

    const danglingEscape = parseJsonDocument('"abc\\');
    expect(danglingEscape.errors).toEqual([
      { message: 'Unclosed string', span: { start: 0, end: 5 } },
    ]);
    expect(danglingEscape.root).toEqual({
      kind: 'string',
      span: { start: 0, end: 5 },
      raw: '"abc\\',
      value: 'abc\\',
      terminated: false,
    });

    const rawControl = parseJsonDocument('{"a": "x\ny"}');
    expect(errorSummary('{"a": "x\ny"}')).toEqual([
      { message: 'Unescaped control character in string', span: { start: 8, end: 9 } },
    ]);
    expect(stringNode(propertyOf(objectNode(rawControl.root), 'a').value).value).toBe('x\ny');

    // Trailing container closers are part of an unterminated string's content,
    // so its span still reaches end of input rather than stopping at a brace.
    const withClosersText = '{"a": "par}}}';
    const withClosers = parseJsonDocument(withClosersText);
    expect(stringNode(propertyOf(objectNode(withClosers.root), 'a').value)).toMatchObject({
      span: { start: withClosersText.indexOf('"par'), end: withClosersText.length },
      raw: '"par}}}',
      terminated: false,
    });
  });

  it('reports unclosed keys and keeps partial key context usable', () => {
    const doc = parseJsonDocument('{"ke');
    const root = objectNode(doc.root);
    const key = stringNode(propertyOf(root, 'ke').key);
    expect(key).toMatchObject({
      span: { start: 1, end: 4 },
      raw: '"ke',
      value: 'ke',
      terminated: false,
    });
    expect(doc.errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: 4 } },
      { message: 'Unclosed string', span: { start: 1, end: 4 } },
    ]);

    const { context } = contextAt('{"ke‸');
    expect(context).toMatchObject({
      inKey: true,
      inString: true,
      key: 'ke',
      stringValue: 'ke',
      keyPosition: true,
      path: [],
      existingKeys: ['ke'],
      container: { kind: 'object' },
    });
    expect(context.node).toEqual(key);
    expect(context.property).not.toBeNull();
    expect(context.parent).toBe(context.container);
    expect(context.ancestors.map((node) => node.kind)).toEqual(['object', 'string']);

    const emptyKey = contextAt('{"‸');
    expect(emptyKey.context).toMatchObject({
      inKey: true,
      inString: true,
      key: '',
      stringValue: '',
      keyPosition: true,
      existingKeys: [],
    });
    expect(emptyKey.context.property?.key.value).toBe('');
    expect(emptyKey.context.node?.kind).toBe('string');
    expect(emptyKey.doc.errors.map((issue) => issue.message)).toEqual([
      'Unclosed object',
      'Unclosed string',
    ]);
  });

  it('reports unclosed objects and arrays, including nested ones', () => {
    expect(parseJsonDocument('{').root).toEqual({
      kind: 'object',
      span: { start: 0, end: 1 },
      properties: [],
    });
    expect(parseJsonDocument('{').errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: 1 } },
    ]);
    expect(parseJsonDocument('[').root).toEqual({
      kind: 'array',
      span: { start: 0, end: 1 },
      items: [],
    });
    expect(parseJsonDocument('[').errors).toEqual([
      { message: 'Unclosed array', span: { start: 0, end: 1 } },
    ]);

    const objectText = '{"a": 1';
    const objectDoc = parseJsonDocument(objectText);
    expect(objectNode(objectDoc.root).span).toEqual({ start: 0, end: objectText.length });
    expect(propertyOf(objectNode(objectDoc.root), 'a').value).toMatchObject({ value: 1 });
    expect(objectDoc.errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: objectText.length } },
    ]);

    const arrayText = '[1, 2';
    const arrayDoc = parseJsonDocument(arrayText);
    const array = arrayNode(arrayDoc.root);
    expect(array.span).toEqual({ start: 0, end: arrayText.length });
    expect(array.items.map((item) => numberNode(item).value)).toEqual([1, 2]);
    expect(arrayDoc.errors).toEqual([
      { message: 'Unclosed array', span: { start: 0, end: arrayText.length } },
    ]);

    const nestedText = '{"a": [1, {"b": 2';
    const nestedDoc = parseJsonDocument(nestedText);
    const nestedRoot = objectNode(nestedDoc.root);
    const nestedArray = arrayNode(propertyOf(nestedRoot, 'a').value);
    const innermost = objectNode(nestedArray.items[1]);
    expect(nestedRoot.span).toEqual({ start: 0, end: nestedText.length });
    expect(nestedArray.span).toEqual({
      start: nestedText.indexOf('['),
      end: nestedText.length,
    });
    expect(innermost.span).toEqual({
      start: nestedText.lastIndexOf('{'),
      end: nestedText.length,
    });
    expect(nestedDoc.errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: nestedText.length } },
      {
        message: 'Unclosed array',
        span: { start: nestedText.indexOf('['), end: nestedText.length },
      },
      {
        message: 'Unclosed object',
        span: { start: nestedText.lastIndexOf('{'), end: nestedText.length },
      },
    ]);
  });

  it('tolerates trailing commas in objects and arrays and reports them', () => {
    const objectText = '{"a": 1,}';
    const objectDoc = parseJsonDocument(objectText);
    const root = objectNode(objectDoc.root);
    expect(root.span).toEqual({ start: 0, end: objectText.length });
    expect(root.properties.map((property) => property.key.value)).toEqual(['a']);
    expect(objectDoc.errors).toEqual([
      { message: 'Trailing comma is not allowed', span: { start: 7, end: 8 } },
    ]);

    const arrayText = '[1, 2,]';
    const arrayDoc = parseJsonDocument(arrayText);
    const array = arrayNode(arrayDoc.root);
    expect(array.span).toEqual({ start: 0, end: arrayText.length });
    expect(array.items.map((item) => numberNode(item).value)).toEqual([1, 2]);
    expect(arrayDoc.errors).toEqual([
      { message: 'Trailing comma is not allowed', span: { start: 5, end: 6 } },
    ]);

    // A comma at end of input is incomplete, not a trailing comma yet.
    const openText = '{"a": 1,';
    const openDoc = parseJsonDocument(openText);
    expect(openDoc.errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: openText.length } },
    ]);
    expect(contextAt('{"a": 1,‸').context.keyPosition).toBe(true);

    const inObject = contextAt('{"a": 1,‸}').context;
    expect(inObject.keyPosition).toBe(true);
    expect(inObject.property).toBeNull();
    expect(inObject.key).toBeNull();
    expect(inObject.container?.kind).toBe('object');
    expect(inObject.existingKeys).toEqual(['a']);
    expect(inObject.path).toEqual([]);

    const inArray = contextAt('[1, 2,‸]').context;
    expect(inArray.keyPosition).toBe(false);
    expect(inArray.property).toBeNull();
    expect(inArray.key).toBeNull();
    expect(inArray.container?.kind).toBe('array');
    expect(inArray.existingKeys).toEqual([]);
  });

  it('recovers from missing commas, colons, and values', () => {
    const missingCommaArray = parseJsonDocument('[1 2]');
    expect(arrayNode(missingCommaArray.root).items.map((item) => numberNode(item).value)).toEqual([
      1, 2,
    ]);
    expect(missingCommaArray.errors).toEqual([
      { message: 'Expected comma or closing bracket', span: { start: 3, end: 4 } },
    ]);

    const missingCommaObjectText = '{"a": 1 "b": 2}';
    const missingCommaObject = parseJsonDocument(missingCommaObjectText);
    const objectRoot = objectNode(missingCommaObject.root);
    expect(objectRoot.properties.map((property) => property.key.value)).toEqual(['a', 'b']);
    expect(numberNode(propertyOf(objectRoot, 'b').value).value).toBe(2);
    const secondKeyStart = missingCommaObjectText.indexOf('"b"');
    expect(missingCommaObject.errors).toEqual([
      {
        message: 'Expected comma or closing brace',
        span: { start: secondKeyStart, end: secondKeyStart + 3 },
      },
    ]);

    const missingColonText = '{"a" 1}';
    const missingColon = parseJsonDocument(missingColonText);
    const property = propertyOf(objectNode(missingColon.root), 'a');
    expect(property.colon).toBeUndefined();
    expect(numberNode(property.value).value).toBe(1);
    expect(property.span).toEqual({ start: 1, end: missingColonText.indexOf('}') });
    expect(missingColon.errors).toEqual([
      { message: 'Expected colon', span: { start: 5, end: 6 } },
    ]);

    const noValueAfterKey = parseJsonDocument('{"a"}');
    expect(propertyOf(objectNode(noValueAfterKey.root), 'a')).toMatchObject({
      value: null,
      span: { start: 1, end: 4 },
    });
    expect(propertyOf(objectNode(noValueAfterKey.root), 'a').colon).toBeUndefined();
    expect(noValueAfterKey.errors).toEqual([
      { message: 'Expected colon', span: { start: 4, end: 5 } },
    ]);

    const noValue = parseJsonDocument('{"a":}');
    const noValueProperty = propertyOf(objectNode(noValue.root), 'a');
    expect(noValueProperty.value).toBeNull();
    expect(noValueProperty.colon).toEqual({ start: 4, end: 5 });
    expect(noValueProperty.span).toEqual({ start: 1, end: 5 });
    expect(noValue.errors).toEqual([{ message: 'Expected value', span: { start: 5, end: 6 } }]);

    const commaAfterMissingValue = parseJsonDocument('{"a":, "b": 2}');
    const commaRoot = objectNode(commaAfterMissingValue.root);
    expect(commaRoot.properties.map((property) => property.key.value)).toEqual(['a', 'b']);
    expect(propertyOf(commaRoot, 'a').value).toBeNull();
    expect(numberNode(propertyOf(commaRoot, 'b').value).value).toBe(2);
    expect(commaAfterMissingValue.errors).toEqual([
      { message: 'Expected value', span: { start: 5, end: 6 } },
    ]);

    const strayValue = parseJsonDocument('{"a": 1 2}');
    expect(objectNode(strayValue.root).properties.map((property) => property.key.value)).toEqual([
      'a',
    ]);
    expect(strayValue.errors).toEqual([
      { message: 'Expected comma or closing brace', span: { start: 8, end: 9 } },
    ]);
  });

  it('turns stray tokens in value positions into error nodes', () => {
    const rootJunk = parseJsonDocument('@');
    expect(rootJunk.root).toEqual({
      kind: 'error',
      span: { start: 0, end: 1 },
      message: 'Unexpected token',
    });
    expect(rootJunk.errors).toEqual([
      { message: 'Unexpected token "@"', span: { start: 0, end: 1 } },
    ]);

    const leadingJunkText = '@ {"a": 1}';
    const leadingJunk = parseJsonDocument(leadingJunkText);
    expect(objectNode(leadingJunk.root).span).toEqual({
      start: leadingJunkText.indexOf('{'),
      end: leadingJunkText.length,
    });
    expect(leadingJunk.errors).toEqual([
      { message: 'Unexpected token "@"', span: { start: 0, end: 1 } },
    ]);

    const valueJunkText = '{"a": @}';
    const valueJunk = parseJsonDocument(valueJunkText);
    const value = propertyOf(objectNode(valueJunk.root), 'a').value;
    expect(value).toEqual({
      kind: 'error',
      span: { start: 6, end: 7 },
      message: 'Unexpected token "@"',
    });
    expect(valueJunk.errors).toEqual([
      { message: 'Unexpected token "@"', span: { start: 6, end: 7 } },
    ]);

    const arrayJunkText = '[1, @, 2]';
    const arrayJunk = parseJsonDocument(arrayJunkText);
    const items = arrayNode(arrayJunk.root).items;
    expect(items.map((item) => item.kind)).toEqual(['number', 'error', 'number']);
    expect(items[1]).toMatchObject({
      span: { start: arrayJunkText.indexOf('@'), end: arrayJunkText.indexOf('@') + 1 },
      message: 'Unexpected token "@"',
    });
    expect(arrayJunk.errors).toEqual([
      {
        message: 'Unexpected token "@"',
        span: { start: arrayJunkText.indexOf('@'), end: arrayJunkText.indexOf('@') + 1 },
      },
    ]);

    const keyJunkText = '{"a": 1, @ "b": 2}';
    const keyJunk = parseJsonDocument(keyJunkText);
    expect(objectNode(keyJunk.root).properties.map((property) => property.key.value)).toEqual([
      'a',
      'b',
    ]);
    expect(keyJunk.errors).toEqual([
      {
        message: 'Expected property name',
        span: { start: keyJunkText.indexOf('@'), end: keyJunkText.indexOf('@') + 1 },
      },
    ]);

    const trailingText = '{"a": 1} garbage';
    const trailing = parseJsonDocument(trailingText);
    expect(objectNode(trailing.root).span).toEqual({
      start: 0,
      end: trailingText.indexOf('}') + 1,
    });
    expect(trailing.errors).toEqual([
      {
        message: 'Unexpected token "garbage"',
        span: {
          start: trailingText.indexOf('garbage'),
          end: trailingText.indexOf('garbage') + 'garbage'.length,
        },
      },
    ]);

    const extraRootText = '{} {}';
    const extraRoot = parseJsonDocument(extraRootText);
    expect(objectNode(extraRoot.root).span).toEqual({ start: 0, end: 2 });
    expect(extraRoot.errors).toEqual([
      { message: 'Unexpected token after root value', span: { start: 3, end: 5 } },
    ]);
  });

  it('recovers from mismatched closers without losing the outer structure', () => {
    const missingBracketText = '{"a": [1}';
    const missingBracket = parseJsonDocument(missingBracketText);
    const root = objectNode(missingBracket.root);
    expect(root.span).toEqual({ start: 0, end: missingBracketText.length });
    const array = arrayNode(propertyOf(root, 'a').value);
    expect(array.span).toEqual({
      start: missingBracketText.indexOf('['),
      end: missingBracketText.indexOf('}'),
    });
    expect(array.items.map((item) => numberNode(item).value)).toEqual([1]);
    expect(missingBracket.errors).toEqual([
      {
        message: 'Unclosed array',
        span: { start: missingBracketText.indexOf('['), end: missingBracketText.indexOf('}') },
      },
    ]);

    const missingBraceText = '[{"a": 1]';
    const missingBrace = parseJsonDocument(missingBraceText);
    const outer = arrayNode(missingBrace.root);
    expect(outer.span).toEqual({ start: 0, end: missingBraceText.length });
    const entity = objectNode(outer.items[0]);
    expect(entity.span).toEqual({
      start: 1,
      end: missingBraceText.indexOf(']'),
    });
    expect(entity.properties.map((property) => property.key.value)).toEqual(['a']);
    expect(missingBrace.errors).toEqual([
      {
        message: 'Unclosed object',
        span: { start: 1, end: missingBraceText.indexOf(']') },
      },
    ]);
  });

  it('reports invalid numbers, escapes, and unclosed comments', () => {
    const numberText = '{"bad": 01, "exp": 1e, "big": 1e9999}';
    const numberDoc = parseJsonDocument(numberText);
    const numberRoot = objectNode(numberDoc.root);
    expect(numberNode(propertyOf(numberRoot, 'bad').value)).toMatchObject({
      raw: '01',
      value: null,
    });
    expect(numberNode(propertyOf(numberRoot, 'exp').value)).toMatchObject({
      raw: '1e',
      value: null,
    });
    expect(numberNode(propertyOf(numberRoot, 'big').value)).toMatchObject({
      raw: '1e9999',
      value: null,
    });
    const badStart = numberText.indexOf('01');
    const expStart = numberText.indexOf('1e,');
    const bigStart = numberText.indexOf('1e9999');
    expect(numberDoc.errors).toEqual([
      { message: 'Invalid number', span: { start: badStart, end: badStart + 2 } },
      { message: 'Invalid number', span: { start: expStart, end: expStart + 2 } },
      { message: 'Number out of range', span: { start: bigStart, end: bigStart + 6 } },
    ]);

    const escapeText = String.raw`{"a": "x\qy"}`;
    const escapeDoc = parseJsonDocument(escapeText);
    const escapeValue = stringNode(propertyOf(objectNode(escapeDoc.root), 'a').value);
    expect(escapeValue.value).toBe('xqy');
    expect(escapeDoc.errors).toEqual([
      {
        message: 'Invalid escape sequence',
        span: { start: escapeText.indexOf('\\q'), end: escapeText.indexOf('\\q') + 2 },
      },
    ]);

    const unicodeText = String.raw`{"a": "\uZZZZ"}`;
    const unicodeDoc = parseJsonDocument(unicodeText);
    const unicodeValue = stringNode(propertyOf(objectNode(unicodeDoc.root), 'a').value);
    expect(unicodeValue.value).toBe('uZZZZ');
    expect(unicodeValue.terminated).toBe(true);
    expect(unicodeDoc.errors).toEqual([
      {
        message: 'Invalid unicode escape sequence',
        span: {
          start: unicodeText.indexOf('\\uZZZZ'),
          end: unicodeText.indexOf('\\uZZZZ') + 6,
        },
      },
    ]);

    const commentText = '{"a": 1 /* comment';
    const commentDoc = parseJsonDocument(commentText);
    expect(commentDoc.errors).toEqual([
      { message: 'Unclosed object', span: { start: 0, end: commentText.length } },
      {
        message: 'Unclosed comment',
        span: { start: commentText.indexOf('/*'), end: commentText.length },
      },
    ]);
    expect(commentDoc.trailingComment).toEqual({
      kind: 'block',
      start: commentText.indexOf('/*'),
    });

    const lineCommentText = '["x" // comment';
    expect(parseJsonDocument(lineCommentText).trailingComment).toEqual({
      kind: 'line',
      start: lineCommentText.indexOf('//'),
    });
    expect(parseJsonDocument('["x" // comment\n').trailingComment).toBeUndefined();
    expect(parseJsonDocument('["x" /* comment */').trailingComment).toBeUndefined();
  });

  it('never throws and clamps offsets for malformed input', () => {
    const inputs = [
      '',
      '{',
      '[',
      '"',
      '"\\',
      '}',
      ']',
      ':',
      ',',
      '###',
      '{"a":',
      '{"a": [1,',
      '/*',
      'tru',
      '{,,,}',
      '[,,,]',
      '{"a": "b',
      '[1 2}',
      'null null',
      '@ {} @',
      '{"a": "x\\q", "b": 1e9999}',
    ];
    for (const input of inputs) {
      const doc = parseJsonDocument(input);
      expect(doc.text).toBe(input);
      expect(Array.isArray(doc.errors)).toBe(true);
      for (let offset = 0; offset <= input.length + 1; offset += 1) {
        expect(() => pathAtOffset(doc, offset)).not.toThrow();
        expect(() => contextAtOffset(doc, offset)).not.toThrow();
      }
      expect(() => contextAtOffset(doc, -10)).not.toThrow();
      expect(() => contextAtOffset(doc, Number.NaN)).not.toThrow();
      expect(() => pathAtOffset(doc, input.length + 100)).not.toThrow();
    }

    const closed = parseJsonDocument('{"a": 1}');
    expect(contextAtOffset(closed, 999)).toMatchObject({
      node: null,
      container: null,
      parent: null,
      path: [],
      property: null,
      key: null,
      inKey: false,
      inString: false,
      existingKeys: [],
      enclosingObjects: [],
      ancestors: [],
      keyPosition: false,
    });
    expect(contextAtOffset(closed, -5)).toMatchObject({ node: null, container: null, path: [] });

    const open = parseJsonDocument('{"a": 1');
    const clamped = contextAtOffset(open, 999);
    expect(clamped.container).toBe(open.root);
    expect(clamped.existingKeys).toEqual(['a']);
  });

  it('guards excessive nesting depth without throwing', () => {
    const text = `${'['.repeat(600)}${']'.repeat(600)}`;
    expect(() => parseJsonDocument(text)).not.toThrow();
    const doc = parseJsonDocument(text);
    expect(doc.root?.kind).toBe('array');
    expect(doc.errors.some((issue) => issue.message === 'Maximum nesting depth exceeded')).toBe(
      true,
    );
    expect(() => contextAtOffset(doc, text.length)).not.toThrow();
  });
});

describe('deterministic malformed-input fuzz', () => {
  it('keeps spans, containment, and cursor invariants for random malformed text', () => {
    const alphabet = '{}[]:,"\\/@#$abc123truefnl \n\t';
    let state = 0xc0ffee;
    const next = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
    const checkNode = (
      node: JsonNode | null,
      text: string,
      parentSpan?: { start: number; end: number },
    ): void => {
      if (!node) return;
      expect(node.span.start).toBeGreaterThanOrEqual(0);
      expect(node.span.end).toBeLessThanOrEqual(text.length);
      expect(node.span.start).toBeLessThanOrEqual(node.span.end);
      if (parentSpan) {
        expect(node.span.start).toBeGreaterThanOrEqual(parentSpan.start);
        expect(node.span.end).toBeLessThanOrEqual(parentSpan.end);
      }
      if (node.kind === 'object') {
        for (const property of node.properties) {
          expect(property.span.start).toBeGreaterThanOrEqual(node.span.start);
          expect(property.span.end).toBeLessThanOrEqual(node.span.end);
          expect(property.keySpan).toEqual(property.key.span);
          checkNode(property.key, text, property.span);
          checkNode(property.value, text, property.span);
          if (property.colon) expect(property.colon.end).toBeLessThanOrEqual(property.span.end);
        }
      } else if (node.kind === 'array') {
        for (const item of node.items) checkNode(item, text, node.span);
      }
    };

    for (let round = 0; round < 200; round += 1) {
      let text = '';
      const length = Math.floor(next() * 36);
      for (let index = 0; index < length; index += 1) {
        text += alphabet[Math.floor(next() * alphabet.length)];
      }
      const doc = parseJsonDocument(text);
      checkNode(doc.root, text);
      for (const issue of doc.errors) {
        expect(issue.span.start).toBeGreaterThanOrEqual(0);
        expect(issue.span.end).toBeLessThanOrEqual(text.length);
        expect(issue.span.start).toBeLessThanOrEqual(issue.span.end);
      }
      for (let offset = 0; offset <= text.length; offset += 1) {
        const entries = pathAtOffset(doc, offset);
        const context = contextAtOffset(doc, offset);
        expect(context.keyPosition && context.valuePosition).toBe(false);
        if (context.inString) {
          expect(context.node?.kind).toBe('string');
          expect(typeof context.stringValue).toBe('string');
          expect(context.inKey).toBe(context.property?.key === context.node);
        } else {
          expect(context.inKey).toBe(false);
          expect(context.stringValue).toBeUndefined();
        }
        if (context.container) {
          expect(entries.length).toBeGreaterThanOrEqual(1);
          expect(entries[entries.length - 1].node).toBe(context.container);
        } else {
          expect(entries).toEqual([]);
          expect(context.path).toEqual([]);
          expect(context.existingKeys).toEqual([]);
          expect(context.enclosingObjects).toEqual([]);
        }
      }
    }
  });
});

describe('pathAtOffset', () => {
  it('returns container entries with decoded keys, numeric indexes, and property links', () => {
    const source = '[{"uid": {"type": "User"}, "attrs": {"de‸pt": "Eng"}}]';
    const { text, doc, entries } = pathAt(source);
    expect(entries).toHaveLength(3);

    const rootArray = arrayNode(doc.root);
    expect(entries[0].node).toBe(rootArray);
    expect(entries[0].key).toBeUndefined();
    expect(entries[0].index).toBeUndefined();
    expect(entries[0].property).toBeUndefined();

    const entity = objectNode(rootArray.items[0]);
    expect(entries[1]).toMatchObject({ index: 0, node: entity });
    expect(entries[1].key).toBeUndefined();
    expect(entries[1].property).toBeUndefined();

    const attrsProperty = propertyOf(entity, 'attrs');
    const attrs = objectNode(attrsProperty.value);
    expect(entries[2]).toMatchObject({ key: 'attrs', node: attrs, property: attrsProperty });
    expect(entries[2].index).toBeUndefined();
    expect(entries.slice(1).map((entry) => entry.key ?? entry.index)).toEqual([0, 'attrs']);

    const context = contextAtOffset(doc, source.indexOf('‸'));
    expect(context.path).toEqual([0, 'attrs']);
    expect(context.container).toBe(attrs);
    expect(context.inKey).toBe(true);
    expect(context.key).toBe('dept');
    expect(context.existingKeys).toEqual(['dept']);
    expect(context.enclosingObjects).toEqual([
      { path: [0], start: entity.span.start, end: entity.span.end },
      { path: [0, 'attrs'], start: attrs.span.start, end: attrs.span.end },
    ]);
    expect(text.slice(entity.span.start, entity.span.end)).toContain('"type": "User"');
  });

  it('resolves paths inside string values and nested containers', () => {
    const valueContext = contextAt('[{"uid": {"type": "User"}, "attrs": {"dept": "E‸ng"}}]');
    expect(valueContext.context).toMatchObject({
      path: [0, 'attrs'],
      inString: true,
      inKey: false,
      key: 'dept',
      stringValue: 'Eng',
      existingKeys: ['dept'],
    });
    expect(valueContext.context.container?.kind).toBe('object');
    expect(valueContext.context.node?.kind).toBe('string');
    expect(valueContext.context.parent).toBe(valueContext.context.container);
    expect(valueContext.context.ancestors.map((node) => node.kind)).toEqual([
      'array',
      'object',
      'object',
      'string',
    ]);

    const nestedKey = pathAt('{"a": {"b‸": 1}}');
    expect(nestedKey.entries.map((entry) => entry.key ?? entry.index)).toEqual([undefined, 'a']);
    expect(nestedKey.entries.map((entry) => entry.node.kind)).toEqual(['object', 'object']);

    const atRoot = pathAt('[‸{"a": 1}]');
    expect(atRoot.entries).toHaveLength(1);
    expect(atRoot.entries[0].node).toBe(atRoot.doc.root);

    const beforeNestedObject = pathAt('{"a":‸{}}');
    expect(beforeNestedObject.entries).toHaveLength(1);
    expect(beforeNestedObject.entries[0].node).toBe(beforeNestedObject.doc.root);

    const entityContext = contextAt('[{"uid": "User::\\"alice\\""}, {‸"uid": "User::\\"bob\\""}]');
    expect(entityContext.context.path).toEqual([1]);
    expect(entityContext.context.keyPosition).toBe(true);
    expect(entityContext.context.enclosingObjects).toEqual([
      {
        path: [1],
        start: entityContext.text.indexOf('{', entityContext.text.indexOf('},') + 2),
        end: entityContext.text.lastIndexOf('}') + 1,
      },
    ]);
  });

  it('returns an empty path outside containers and for root primitives', () => {
    const closed = parseJsonDocument('[{"a": 1}]');
    expect(pathAtOffset(closed, 0)).toEqual([]);
    expect(pathAtOffset(closed, closed.text.length)).toEqual([]);

    const rootString = contextAt('"a‸b"');
    expect(rootString.context).toMatchObject({
      node: { kind: 'string', value: 'ab' },
      container: null,
      parent: null,
      path: [],
      property: null,
      key: null,
      inKey: false,
      inString: true,
      stringValue: 'ab',
      existingKeys: [],
      enclosingObjects: [],
      keyPosition: false,
    });
    expect(rootString.context.ancestors).toHaveLength(1);
    expect(pathAtOffset(rootString.doc, rootString.offset)).toEqual([]);
  });
});

describe('contextAtOffset: key and value positions', () => {
  it('reports key positions after { and , with existing keys', () => {
    const afterBrace = contextAt('{‸').context;
    expect(afterBrace).toMatchObject({
      node: { kind: 'object', span: { start: 0, end: 1 } },
      container: { kind: 'object' },
      parent: null,
      path: [],
      property: null,
      key: null,
      inKey: false,
      inString: false,
      keyPosition: true,
      existingKeys: [],
      enclosingObjects: [{ path: [], start: 0, end: 1 }],
    });
    expect(afterBrace.ancestors).toHaveLength(1);
    expect(afterBrace.stringValue).toBeUndefined();

    const openWithFutureKeys = contextAt('{‸"a": 1, "b": 2}').context;
    expect(openWithFutureKeys.keyPosition).toBe(true);
    expect(openWithFutureKeys.existingKeys).toEqual(['a', 'b']);

    const afterComma = contextAt('{"a": 1, ‸').context;
    expect(afterComma).toMatchObject({
      container: { kind: 'object' },
      path: [],
      property: null,
      key: null,
      inKey: false,
      inString: false,
      keyPosition: true,
      existingKeys: ['a'],
    });
    expect(afterComma.node).toBe(afterComma.container);

    const afterCommaNoSpace = contextAt('{"a": 1,‸"b": 2}').context;
    expect(afterCommaNoSpace.keyPosition).toBe(true);
    expect(afterCommaNoSpace.existingKeys).toEqual(['a', 'b']);

    const afterComment = contextAt('{ /* c */ ‸').context;
    expect(afterComment.keyPosition).toBe(true);
    expect(afterComment.key).toBeNull();

    const afterLineComment = contextAt('{"a": 1, // note\n ‸').context;
    expect(afterLineComment.keyPosition).toBe(true);
    expect(afterLineComment.existingKeys).toEqual(['a']);

    const insideComment = contextAt('{"a": 1, // no‸te\n "b": 2}').context;
    expect(insideComment.keyPosition).toBe(true);
    expect(insideComment.container?.kind).toBe('object');
  });

  it('distinguishes inside-key, before-colon, and value-slot contexts', () => {
    const partialKey = contextAt('{"attr‸').context;
    expect(partialKey).toMatchObject({
      inKey: true,
      inString: true,
      key: 'attr',
      stringValue: 'attr',
      path: [],
      keyPosition: true,
      existingKeys: ['attr'],
      property: { key: { value: 'attr' } },
    });
    expect(partialKey.node?.kind).toBe('string');
    expect(stringNode(partialKey.node).terminated).toBe(false);
    expect(partialKey.parent).toBe(partialKey.container);

    const completeKey = contextAt('{"attr‸Long": 1}').context;
    expect(completeKey).toMatchObject({
      inKey: true,
      inString: true,
      key: 'attrLong',
      stringValue: 'attrLong',
      keyPosition: true,
      existingKeys: ['attrLong'],
    });
    expect(completeKey.node?.kind).toBe('string');

    const beforeColon = contextAt('{"a"‸: 1}').context;
    expect(beforeColon).toMatchObject({
      inKey: false,
      inString: false,
      property: null,
      key: null,
      keyPosition: false,
      existingKeys: ['a'],
      path: [],
    });
    expect(beforeColon.container?.kind).toBe('object');
    expect(beforeColon.node).toBe(beforeColon.container);

    const afterColon = contextAt('{"a":‸ 1}').context;
    expect(afterColon).toMatchObject({
      inKey: false,
      inString: false,
      property: { key: { value: 'a' } },
      key: 'a',
      keyPosition: false,
      existingKeys: ['a'],
      path: [],
    });
    expect(afterColon.node).toBe(afterColon.container);

    const missingValue = contextAt('{"a":‸}').context;
    expect(missingValue).toMatchObject({
      property: { key: { value: 'a' }, value: null },
      key: 'a',
      keyPosition: false,
      inString: false,
      existingKeys: ['a'],
    });

    const commentBeforeValue = contextAt('{"a": /* c */ ‸}').context;
    expect(commentBeforeValue).toMatchObject({
      property: { key: { value: 'a' }, value: null },
      key: 'a',
      keyPosition: false,
      inString: false,
    });

    const afterValues = contextAt('{"a": 1‸}').context;
    expect(afterValues).toMatchObject({
      property: null,
      key: null,
      keyPosition: false,
      inString: false,
      existingKeys: ['a'],
      path: [],
    });
    expect(afterValues.node).toBe(afterValues.container);

    const afterStringValue = contextAt('{"a": "x"‸, "b": 2}').context;
    expect(afterStringValue).toMatchObject({
      property: null,
      key: null,
      inKey: false,
      inString: false,
      keyPosition: false,
      existingKeys: ['a', 'b'],
    });

    const commaInValueString = contextAt('{"a": "x,‸"}').context;
    expect(commaInValueString).toMatchObject({
      inString: true,
      inKey: false,
      key: 'a',
      stringValue: 'x,',
      keyPosition: false,
      property: { key: { value: 'a' } },
    });
  });

  it('reports string, number, object, and array value contexts', () => {
    const stringValue = contextAt('{"attrLong": "val‸ue"}').context;
    expect(stringValue).toMatchObject({
      node: { kind: 'string', value: 'value' },
      container: { kind: 'object' },
      parent: { kind: 'object' },
      path: [],
      property: { key: { value: 'attrLong' } },
      key: 'attrLong',
      inKey: false,
      inString: true,
      stringValue: 'value',
      existingKeys: ['attrLong'],
      keyPosition: false,
    });
    expect(stringValue.ancestors.map((node) => node.kind)).toEqual(['object', 'string']);

    const numberValue = contextAt('{"n": 12‸34}').context;
    expect(numberValue).toMatchObject({
      node: { kind: 'number', raw: '1234', value: 1234 },
      container: { kind: 'object' },
      parent: { kind: 'object' },
      property: { key: { value: 'n' } },
      key: 'n',
      inKey: false,
      inString: false,
      keyPosition: false,
      existingKeys: ['n'],
    });
    expect(numberValue.ancestors.map((node) => node.kind)).toEqual(['object', 'number']);

    const beforeValue = contextAt('{"attrLong": ‸').context;
    expect(beforeValue).toMatchObject({
      property: { key: { value: 'attrLong' } },
      key: 'attrLong',
      inKey: false,
      inString: false,
      keyPosition: false,
      existingKeys: ['attrLong'],
      path: [],
    });
    expect(beforeValue.node).toBe(beforeValue.container);

    const beforeExistingValue = contextAt('{"attrLong": ‸55}').context;
    expect(beforeExistingValue).toMatchObject({
      property: { key: { value: 'attrLong' } },
      key: 'attrLong',
      keyPosition: false,
      inString: false,
      node: { kind: 'object' },
    });

    const nestedObject = contextAt('{"outer": {‸').context;
    expect(nestedObject).toMatchObject({
      node: { kind: 'object' },
      container: { kind: 'object' },
      parent: { kind: 'object' },
      path: ['outer'],
      property: null,
      key: null,
      inKey: false,
      inString: false,
      keyPosition: true,
      existingKeys: [],
      enclosingObjects: [
        { path: [], start: 0, end: 11 },
        { path: ['outer'], start: 10, end: 11 },
      ],
    });
    expect(nestedObject.ancestors.map((node) => node.kind)).toEqual(['object', 'object']);
    expect(nestedObject.parent).toBe(nestedObject.ancestors[0]);
    expect(nestedObject.enclosingObjects[1].start).toBe(nestedObject.node?.span.start);

    const nestedObjectWithKey = contextAt('{"outer": {‸"inner": 1}}').context;
    expect(nestedObjectWithKey).toMatchObject({
      container: { kind: 'object' },
      path: ['outer'],
      property: null,
      key: null,
      keyPosition: true,
      existingKeys: ['inner'],
    });

    const nestedPartialKey = contextAt('{"outer": {"in‸').context;
    expect(nestedPartialKey).toMatchObject({
      inKey: true,
      inString: true,
      key: 'in',
      stringValue: 'in',
      keyPosition: true,
      path: ['outer'],
      existingKeys: ['in'],
    });
    expect(nestedPartialKey.ancestors.map((node) => node.kind)).toEqual([
      'object',
      'object',
      'string',
    ]);
    expect(nestedPartialKey.parent).toBe(nestedPartialKey.container);

    const nestedStringValue = contextAt('{"outer": {"inner": "v‸"}}').context;
    expect(nestedStringValue).toMatchObject({
      node: { kind: 'string', value: 'v' },
      container: { kind: 'object' },
      parent: { kind: 'object' },
      path: ['outer'],
      property: { key: { value: 'inner' } },
      key: 'inner',
      inKey: false,
      inString: true,
      stringValue: 'v',
      existingKeys: ['inner'],
      keyPosition: false,
    });
    expect(nestedStringValue.ancestors.map((node) => node.kind)).toEqual([
      'object',
      'object',
      'string',
    ]);
    expect(nestedStringValue.enclosingObjects.map((object) => object.path)).toEqual([
      [],
      ['outer'],
    ]);

    const arrayValue = contextAt('{"arr": [‸').context;
    expect(arrayValue).toMatchObject({
      node: { kind: 'array' },
      container: { kind: 'array' },
      parent: { kind: 'object' },
      path: ['arr'],
      property: null,
      key: null,
      inKey: false,
      inString: false,
      keyPosition: false,
      existingKeys: [],
      enclosingObjects: [{ path: [], start: 0, end: 9 }],
    });
    expect(arrayValue.ancestors.map((node) => node.kind)).toEqual(['object', 'array']);

    const arrayString = contextAt('{"arr": ["x‸"]}').context;
    expect(arrayString).toMatchObject({
      node: { kind: 'string', value: 'x' },
      container: { kind: 'array' },
      parent: { kind: 'array' },
      path: ['arr'],
      property: null,
      key: null,
      inKey: false,
      inString: true,
      stringValue: 'x',
      existingKeys: [],
      keyPosition: false,
    });
    expect(arrayString.ancestors.map((node) => node.kind)).toEqual(['object', 'array', 'string']);

    const arrayNumber = contextAt('{"arr": [12‸34]}').context;
    expect(arrayNumber).toMatchObject({
      node: { kind: 'number', raw: '1234', value: 1234 },
      container: { kind: 'array' },
      parent: { kind: 'array' },
      path: ['arr'],
      property: null,
      key: null,
      inString: false,
      existingKeys: [],
      keyPosition: false,
    });

    const afterArrayItem = contextAt('{"arr": [1‸, 2]}').context;
    expect(afterArrayItem).toMatchObject({
      node: { kind: 'array' },
      container: { kind: 'array' },
      property: null,
      key: null,
      keyPosition: false,
      inString: false,
      existingKeys: [],
    });

    const beforeNestedObject = contextAt('{"a": ‸{}}').context;
    expect(beforeNestedObject).toMatchObject({
      node: { kind: 'object', span: { start: 0, end: 9 } },
      container: { kind: 'object' },
      path: [],
      property: { key: { value: 'a' } },
      key: 'a',
      inString: false,
      keyPosition: false,
    });
  });

  it('computes existingKeys from the whole container and skips empty partial keys', () => {
    const afterBrace = contextAt('{‸"a": 1, "b": 2, "a": 3, "c": 4}').context;
    expect(afterBrace.existingKeys).toEqual(['a', 'b', 'c']);

    const partialKey = contextAt('{"a": 1, "b": 2, "c‸').context;
    expect(partialKey).toMatchObject({ inKey: true, key: 'c', existingKeys: ['a', 'b', 'c'] });

    const nestedRoot = contextAt('{"outer": {"inner": 1}, ‸').context;
    expect(nestedRoot).toMatchObject({ path: [], existingKeys: ['outer'], keyPosition: true });

    const nestedInner = contextAt('{"outer": {‸"inner": 1}, "other": 2}').context;
    expect(nestedInner).toMatchObject({
      path: ['outer'],
      existingKeys: ['inner'],
      keyPosition: true,
    });

    const inArrayObject = contextAt('[{"a": 1}, {‸"b": 2}]').context;
    expect(inArrayObject).toMatchObject({
      path: [1],
      existingKeys: ['b'],
      keyPosition: true,
      enclosingObjects: [{ path: [1], start: 11, end: 19 }],
    });

    const emptyPartial = contextAt('{"a": 1, "‸').context;
    expect(emptyPartial).toMatchObject({
      inKey: true,
      key: '',
      stringValue: '',
      existingKeys: ['a'],
    });
    expect(emptyPartial.property?.key.value).toBe('');

    const emptyTerminated = contextAt('{"": 1, "a‸').context;
    expect(emptyTerminated).toMatchObject({
      inKey: true,
      key: 'a',
      existingKeys: ['', 'a'],
    });
  });

  it('ignores comments and string-like text and decodes escaped keys', () => {
    const stringLikeComment = contextAt('{"a": "// not a comment‸"}').context;
    expect(stringLikeComment).toMatchObject({
      inString: true,
      inKey: false,
      key: 'a',
      stringValue: '// not a comment',
      keyPosition: false,
      property: { key: { value: 'a' } },
    });

    const blockComment = contextAt('{"a": "/* not a comment‸"}').context;
    expect(blockComment).toMatchObject({
      inString: true,
      key: 'a',
      stringValue: '/* not a comment',
      keyPosition: false,
    });

    const commentAfterComma = contextAt('{"a": 1, /* } , " */ ‸').context;
    expect(commentAfterComma).toMatchObject({
      inString: false,
      inKey: false,
      keyPosition: true,
      key: null,
      property: null,
      path: [],
      existingKeys: ['a'],
    });
    expect(commentAfterComma.node).toBe(commentAfterComma.container);

    const commentText = '{"a": 1 /* } , */, "b": 2}';
    const commentDoc = parseJsonDocument(commentText);
    expect(commentDoc.errors).toEqual([]);
    expect(objectNode(commentDoc.root).span).toEqual({ start: 0, end: commentText.length });
    expect(objectNode(commentDoc.root).properties.map((property) => property.key.value)).toEqual([
      'a',
      'b',
    ]);

    const escapedKey = contextAt(String.raw`{"a\u0062": 1, "x‸`);
    expect(escapedKey.context).toMatchObject({
      inKey: true,
      key: 'x',
      existingKeys: ['ab', 'x'],
    });

    const escapedPath = contextAt(String.raw`{"a\u0062": {"c‸": 1}}`);
    expect(escapedPath.context).toMatchObject({
      inKey: true,
      key: 'c',
      path: ['ab'],
      existingKeys: ['c'],
    });
  });

  it('distinguishes value insertion positions from key positions and completed values', () => {
    const objectKey = contextAt('{‸').context;
    expect(objectKey).toMatchObject({ keyPosition: true, valuePosition: false });

    const objectComma = contextAt('{"a": 1, ‸').context;
    expect(objectComma).toMatchObject({ keyPosition: true, valuePosition: false });

    const keyString = contextAt('{"a‸": 1}').context;
    expect(keyString).toMatchObject({
      inKey: true,
      keyPosition: true,
      valuePosition: false,
    });

    const nestedKey = contextAt('{"a": {‸').context;
    expect(nestedKey).toMatchObject({ keyPosition: true, valuePosition: false });

    const valueSlot = contextAt('{"a":‸}').context;
    expect(valueSlot).toMatchObject({
      keyPosition: false,
      valuePosition: true,
      property: { key: { value: 'a' } },
    });

    const afterValue = contextAt('{"a": 1‸}').context;
    expect(afterValue).toMatchObject({
      keyPosition: false,
      valuePosition: false,
      property: null,
    });

    const stringValue = contextAt('{"a": "x‸"}').context;
    expect(stringValue).toMatchObject({
      inString: true,
      keyPosition: false,
      valuePosition: true,
    });

    const rootString = contextAt('"a‸b"').context;
    expect(rootString).toMatchObject({
      container: null,
      inString: true,
      keyPosition: false,
      valuePosition: true,
    });

    const arraySlot = contextAt('{"a": [‸').context;
    expect(arraySlot).toMatchObject({
      container: { kind: 'array' },
      keyPosition: false,
      valuePosition: true,
      property: null,
      key: null,
    });

    const arrayBeforeExisting = contextAt('{"a": [‸1]}').context;
    expect(arrayBeforeExisting).toMatchObject({ keyPosition: false, valuePosition: true });

    const arrayAfterComma = contextAt('{"a": ["x", ‸').context;
    expect(arrayAfterComma).toMatchObject({ keyPosition: false, valuePosition: true });

    const arrayTrailingComma = contextAt('{"a": ["x",‸]}').context;
    expect(arrayTrailingComma).toMatchObject({ keyPosition: false, valuePosition: true });

    const arrayItemString = contextAt('{"a": ["x‸"]}').context;
    expect(arrayItemString).toMatchObject({
      inString: true,
      keyPosition: false,
      valuePosition: true,
    });

    const arrayNumber = contextAt('{"a": [12‸34]}').context;
    expect(arrayNumber).toMatchObject({
      node: { kind: 'number', value: 1234 },
      container: { kind: 'array' },
      keyPosition: false,
      valuePosition: true,
    });

    const objectNumber = contextAt('{"n": 12‸34}').context;
    expect(objectNumber).toMatchObject({
      property: { key: { value: 'n' } },
      keyPosition: false,
      valuePosition: true,
    });

    const rootNumber = contextAt('12‸34').context;
    expect(rootNumber).toMatchObject({
      container: null,
      node: { kind: 'number', value: 1234 },
      keyPosition: false,
      valuePosition: true,
    });

    const arrayAfterItem = contextAt('{"a": ["x"‸]}').context;
    expect(arrayAfterItem).toMatchObject({ keyPosition: false, valuePosition: false });

    const arrayAfterItemComma = contextAt('{"a": ["x"‸, "y"]}').context;
    expect(arrayAfterItemComma).toMatchObject({ keyPosition: false, valuePosition: false });

    const arrayCommentSlot = contextAt('{"a": [1, /* c */ ‸').context;
    expect(arrayCommentSlot).toMatchObject({ keyPosition: false, valuePosition: true });

    const arrayCommentAfterItem = contextAt('{"a": [1 /* c */ ‸]}').context;
    expect(arrayCommentAfterItem).toMatchObject({ keyPosition: false, valuePosition: false });

    const rootArraySlot = contextAt('[1, ‸').context;
    expect(rootArraySlot).toMatchObject({
      container: { kind: 'array' },
      keyPosition: false,
      valuePosition: true,
    });

    const rootArrayAfterItem = contextAt('[1‸]').context;
    expect(rootArrayAfterItem).toMatchObject({ keyPosition: false, valuePosition: false });
  });

  it('uses UTF-16 offsets for keys, spans, and string values', () => {
    const text = '{"emoji": "😀", "after": "ok"}';
    const doc = parseJsonDocument(text);
    expect(doc.errors).toEqual([]);
    const root = objectNode(doc.root);
    const emoji = stringNode(propertyOf(root, 'emoji').value);
    expect(emoji.span).toEqual({
      start: text.indexOf('"😀"'),
      end: text.indexOf('"😀"') + 4,
    });
    expect(emoji.value).toBe('😀');
    const after = propertyOf(root, 'after');
    expect(after.keySpan).toEqual({
      start: text.indexOf('"after"'),
      end: text.indexOf('"after"') + 7,
    });
    expect(after.value?.span).toEqual({
      start: text.indexOf('"ok"'),
      end: text.indexOf('"ok"') + 4,
    });

    const insideEmoji = contextAt('{"emoji": "😀‸", "after": "ok"}').context;
    expect(insideEmoji).toMatchObject({
      inString: true,
      inKey: false,
      key: 'emoji',
      stringValue: '😀',
      property: { key: { value: 'emoji' } },
      path: [],
      keyPosition: false,
    });
    expect(insideEmoji.node?.kind).toBe('string');

    const insideAfterKey = contextAt('{"emoji": "😀", "af‸ter": "ok"}').context;
    expect(insideAfterKey).toMatchObject({
      inKey: true,
      inString: true,
      key: 'after',
      stringValue: 'after',
      keyPosition: true,
      existingKeys: ['emoji', 'after'],
    });

    const insideAfterValue = contextAt('{"emoji": "😀", "after": "o‸k"}').context;
    expect(insideAfterValue).toMatchObject({
      inString: true,
      key: 'after',
      stringValue: 'ok',
      path: [],
    });
  });
});

describe('JSONC trivia scanning', () => {
  it('reports string literal boundaries for escapes and unterminated input', () => {
    const quoted = '{"a": "quote \\" // still string", "b": 1}';
    const stringStart = quoted.indexOf('"quote');
    expect(scanJsonString(quoted, stringStart)).toEqual({
      start: stringStart,
      end: quoted.indexOf('", "b"') + 1,
      terminated: true,
    });
    expect(scanJsonComment(quoted, stringStart)).toBeNull();

    const open = '{"a": "unterminated \\"';
    const openStart = open.indexOf('"unterminated');
    expect(scanJsonString(open, openStart)).toEqual({
      start: openStart,
      end: open.length,
      terminated: false,
    });

    // A dangling backslash at end of input is still an unterminated string.
    const dangling = '{"a": "tail\\';
    const danglingStart = dangling.indexOf('"tail');
    expect(scanJsonString(dangling, danglingStart)).toEqual({
      start: danglingStart,
      end: dangling.length,
      terminated: false,
    });
  });

  it('scans line and block comment bounds across line endings and EOF', () => {
    const crlf = '// one\r\n{"a":1}';
    expect(scanJsonComment(crlf, 0)).toEqual({
      kind: 'line',
      start: 0,
      end: crlf.indexOf('\r'),
      closed: true,
      terminatorIncluded: false,
    });
    const loneCr = '// one\r{"a":1}';
    expect(scanJsonComment(loneCr, 0)).toEqual({
      kind: 'line',
      start: 0,
      end: loneCr.indexOf('\r'),
      closed: true,
      terminatorIncluded: false,
    });
    const tail = '// tail';
    expect(scanJsonComment(tail, 0)).toEqual({
      kind: 'line',
      start: 0,
      end: tail.length,
      closed: true,
      terminatorIncluded: false,
    });
    for (const separator of ['\u2028', '\u2029']) {
      const unicodeLine = `// one${separator}{"a":1}`;
      // U+2028/U+2029 terminate the line comment like JS/TS. They are included
      // in the span because strict JSON whitespace does not cover them.
      expect(scanJsonComment(unicodeLine, 0), JSON.stringify(separator)).toEqual({
        kind: 'line',
        start: 0,
        end: unicodeLine.indexOf(separator) + 1,
        closed: true,
        terminatorIncluded: true,
      });
      const unicodeTail = `// tail${separator}`;
      expect(scanJsonComment(unicodeTail, 0), JSON.stringify(separator)).toEqual({
        kind: 'line',
        start: 0,
        end: unicodeTail.length,
        closed: true,
        terminatorIncluded: true,
      });
    }
    const block = '/* two */ "c"';
    expect(scanJsonComment(block, 0)).toEqual({
      kind: 'block',
      start: 0,
      end: block.indexOf('*/') + 2,
      closed: true,
      terminatorIncluded: false,
    });
    const unclosed = '{"a": 1} /* tail';
    const unclosedStart = unclosed.indexOf('/*');
    expect(scanJsonComment(unclosed, unclosedStart)).toEqual({
      kind: 'block',
      start: unclosedStart,
      end: unclosed.length,
      closed: false,
      terminatorIncluded: false,
    });
    expect(scanJsonComment('{"a": 1}', 0)).toBeNull();
    expect(scanJsonComment('/', 0)).toBeNull();
  });

  it('reports whether a line comment absorbed its U+2028/U+2029 terminator', () => {
    // CR/LF, EOF, and block comments never include their terminator.
    expect(scanJsonComment('// one\r\n', 0)?.terminatorIncluded).toBe(false);
    expect(scanJsonComment('// one\n', 0)?.terminatorIncluded).toBe(false);
    expect(scanJsonComment('// one\r', 0)?.terminatorIncluded).toBe(false);
    expect(scanJsonComment('// one', 0)?.terminatorIncluded).toBe(false);
    expect(scanJsonComment('/* one */', 0)?.terminatorIncluded).toBe(false);
    expect(scanJsonComment('/* one', 0)?.terminatorIncluded).toBe(false);
    for (const separator of ['\u2028', '\u2029']) {
      const label = JSON.stringify(separator);
      // A separator terminates the comment even when it is the only content.
      expect(scanJsonComment(`//${separator}`, 0)?.terminatorIncluded, label).toBe(true);
      expect(scanJsonComment(`// one${separator}`, 0)?.terminatorIncluded, label).toBe(true);
      // The flag agrees with the scanner's own span: the terminator is the last
      // code unit, and only offset checks that use the flag need no rescanning.
      const trailing = `// one${separator}`;
      const scan = scanJsonComment(trailing, 0);
      expect(scan?.end, label).toBe(trailing.length);
      expect(isJsonCommentOffset(trailing, trailing.length - 1), label).toBe(true);
      expect(isJsonCommentOffset(trailing, trailing.length), label).toBe(false);
    }
  });

  it('matches comment offsets to the shared scanner bounds', () => {
    const crlf = '// one\r\n{"a":1}';
    expect(isJsonCommentOffset(crlf, crlf.indexOf('one'))).toBe(true);
    expect(isJsonCommentOffset(crlf, crlf.indexOf('\r'))).toBe(true);
    expect(isJsonCommentOffset(crlf, crlf.indexOf('\n'))).toBe(false);
    expect(isJsonCommentOffset(crlf, crlf.indexOf('{'))).toBe(false);

    const unclosed = '{"a": 1} /* tail';
    expect(isJsonCommentOffset(unclosed, unclosed.indexOf('/*'))).toBe(false);
    expect(isJsonCommentOffset(unclosed, unclosed.length)).toBe(true);

    const escaped = '{"a": "quote \\" // still string", "b": 1}';
    expect(isJsonCommentOffset(escaped, escaped.indexOf('still'))).toBe(false);
    expect(isJsonCommentOffset(escaped, escaped.indexOf('"b"') + 1)).toBe(false);
    expect(isJsonCommentOffset('// tail', 2)).toBe(true);
    expect(isJsonCommentOffset('// tail', 7)).toBe(true);

    for (const separator of ['\u2028', '\u2029']) {
      const unicode = `// one${separator}{"a":1}`;
      expect(isJsonCommentOffset(unicode, unicode.indexOf('one') + 1)).toBe(true);
      // The separator belongs to the comment; the following character does not.
      expect(
        isJsonCommentOffset(unicode, unicode.indexOf(separator)),
        JSON.stringify(separator),
      ).toBe(true);
      expect(
        isJsonCommentOffset(unicode, unicode.indexOf(separator) + 1),
        JSON.stringify(separator),
      ).toBe(false);
      expect(isJsonCommentOffset(unicode, unicode.indexOf('{'))).toBe(false);
    }
    // Line comments separated by Unicode line separators are scanned in turn.
    const repeatedUnicode = '// a\u2028// b\u2029{"c":1}';
    expect(isJsonCommentOffset(repeatedUnicode, repeatedUnicode.indexOf(' a') + 1)).toBe(true);
    expect(isJsonCommentOffset(repeatedUnicode, repeatedUnicode.indexOf(' b') + 1)).toBe(true);
    expect(isJsonCommentOffset(repeatedUnicode, repeatedUnicode.indexOf('{'))).toBe(false);
    // A comment ending at EOF with U+2028/U+2029 includes only the separator.
    const unicodeTail = '// tail\u2028';
    expect(isJsonCommentOffset(unicodeTail, unicodeTail.length - 1)).toBe(true);
    expect(isJsonCommentOffset(unicodeTail, unicodeTail.length)).toBe(false);
    // Even an empty line comment absorbs its Unicode line separator.
    const emptyUnicode = '//\u2028{"a":1}';
    expect(isJsonCommentOffset(emptyUnicode, 2)).toBe(true);
    expect(isJsonCommentOffset(emptyUnicode, 3)).toBe(false);
  });

  it('treats CR/LF and Unicode line-separator line comments as trivia before the cursor', () => {
    for (const eol of ['\r\n', '\r', '\u2028', '\u2029']) {
      const row = contextAt(`{"a": 1, // note${eol} ‸}`);
      expect(row.context.keyPosition, JSON.stringify(eol)).toBe(true);
      expect(row.context.existingKeys, JSON.stringify(eol)).toEqual(['a']);
    }
  });

  it('tokenizes and parses JSON after line comments ending at Unicode separators', () => {
    for (const separator of ['\u2028', '\u2029']) {
      const label = JSON.stringify(separator);
      const between = `{"a": 1 // note${separator}, "b": 2}`;
      const betweenDoc = parseJsonDocument(between);
      expect(betweenDoc.errors, label).toEqual([]);
      expect(
        objectNode(betweenDoc.root).properties.map((property) => property.key.value),
        label,
      ).toEqual(['a', 'b']);
      const leading = `// note${separator}{"a": 1}`;
      const leadingDoc = parseJsonDocument(leading);
      expect(leadingDoc.errors, label).toEqual([]);
      expect(
        objectNode(leadingDoc.root).properties.map((property) => property.key.value),
        label,
      ).toEqual(['a']);
    }
  });

  it('skips broad ECMAScript whitespace and interleaved comments', () => {
    const whitespace = ' \t\n\v\f\r\u00a0\u1680\u2000\u2028\u2029\u202f\u205f\u3000\ufeff';
    const spaced = `${whitespace}{"a":1}`;
    expect(skipJsonTrivia(spaced, 0)).toBe(whitespace.length);

    const crlf = ' // one\r\n/* two */ {';
    expect(skipJsonTrivia(crlf, 0)).toBe(crlf.indexOf('{'));
    const loneCr = ' // one\r/* two */ {';
    expect(skipJsonTrivia(loneCr, 0)).toBe(loneCr.indexOf('{'));
    for (const separator of ['\u2028', '\u2029']) {
      const unicode = ` // one${separator}/* two */ {`;
      expect(skipJsonTrivia(unicode, 0), JSON.stringify(separator)).toBe(unicode.indexOf('{'));
      const keyText = `// note${separator}"key": 1`;
      expect(skipJsonTrivia(keyText, 0), JSON.stringify(separator)).toBe(keyText.indexOf('"key"'));
    }

    const unclosed = '{\n/* unclosed';
    expect(skipJsonTrivia(unclosed, 1)).toBe(unclosed.length);
    expect(skipJsonTrivia('{"a":1}', 0)).toBe(0);
    expect(skipJsonTrivia('   /**/X', 0)).toBe(7);
    expect(skipJsonTrivia('// tail', 0)).toBe(7);
  });

  it('recognizes a key after a Unicode line-separator line comment', () => {
    for (const separator of ['\u2028', '\u2029']) {
      const label = JSON.stringify(separator);
      const text = `// note${separator}"key": 1`;
      expect(skipJsonTrivia(text, 0), label).toBe(text.indexOf('"key"'));
      expect(findJsonStringSpan(text, 'key'), label).toEqual({
        offset: text.indexOf('"key"'),
        length: '"key"'.length,
      });
      // A declaration key is not a semantic reference value.
      expect(findJsonSemanticReferenceSpan(text, 'key'), label).toBeNull();
    }
  });

  it('agrees with the ECMAScript \\s set for every code unit', () => {
    const mismatches: string[] = [];
    for (let code = 0; code <= 0xffff; code += 1) {
      const char = String.fromCharCode(code);
      const expected = /\s/.test(char) ? 1 : 0;
      if (skipJsonTrivia(`${char}x`, 0) !== expected) mismatches.push(code.toString(16));
    }
    expect(mismatches).toEqual([]);
  });

  it('scans large trivia runs in one linear pass', () => {
    const run = ' \t// note\r\n/* block */';
    const trivia = run.repeat(20_000);
    const text = `${trivia}{`;
    const started = performance.now();
    expect(skipJsonTrivia(text, 0)).toBe(trivia.length);
    // Generous budget: catches super-linear or allocation-heavy regressions
    // without depending on machine speed.
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
