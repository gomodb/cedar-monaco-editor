import { describe, expect, it } from 'vitest';

import { isJsonCommentOffset } from '../languages/json-comments.js';
import {
  currentActionIdFromPath,
  currentAncestorTypes,
  currentEntityType,
  entityAttributeContext,
  findExactEntity,
  findSchemaAttributeAtPath,
  getJsonCompletionContext,
  isActionMemberOfPath,
  isParentUidPath,
  isTopLevelUidPath,
  type JsonCompletionContext,
  resolveSchemaPath,
  resolveSchemaPathInType,
  selectedSiblingBoolean,
  selectedSiblingType,
  selectedSiblingValue,
  tagValueType,
} from '../languages/json-context.js';
import { isAnnotationsPath, isUserNamedKeyContainer } from '../languages/json-schema-paths.js';
import { findAction, normalizeCedarSchema } from '../languages/schema-model.js';

const MARKER = '‸';

function at(textWithCursor: string): { text: string; offset: number } {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return { text: textWithCursor.replace(MARKER, ''), offset };
}

function context(textWithCursor: string) {
  const { text, offset } = at(textWithCursor);
  return getJsonCompletionContext(text, offset);
}

function contextWithText(textWithCursor: string): {
  text: string;
  context: JsonCompletionContext;
} {
  const { text, offset } = at(textWithCursor);
  return { text, context: getJsonCompletionContext(text, offset) };
}

describe('JSON completion context', () => {
  it('detects top-level key positions, including existing keys', () => {
    expect(context('{‸')).toMatchObject({ kind: 'key', path: [], inString: false });
    expect(context('{ "attr‸')).toMatchObject({
      kind: 'key',
      path: [],
      inString: true,
      stringValue: 'attr',
    });
    expect(context('{ "attrLong": 55, ‸')).toMatchObject({
      kind: 'key',
      path: [],
      existingKeys: ['attrLong'],
      inString: false,
    });
    expect(context('{"attrLong": ‸')).toMatchObject({
      kind: 'value',
      path: [],
      key: 'attrLong',
      inString: false,
    });
    expect(context('{"attrLong": 55‸')).toMatchObject({ kind: 'none' });
    expect(context('{"principalTypes":[‸')).toMatchObject({
      kind: 'value',
      path: ['principalTypes'],
      key: null,
    });
    expect(context('{"principalTypes":["User", ‸')).toMatchObject({
      kind: 'value',
      path: ['principalTypes'],
      key: null,
    });
    expect(getJsonCompletionContext('', 0)).toMatchObject({ kind: 'none' });
  });

  it('tracks entity objects, uid, attrs, and parent UID objects', () => {
    expect(context('[{‸')).toMatchObject({
      kind: 'key',
      path: ['0'],
      inString: false,
    });
    expect(context('[{"‸')).toMatchObject({
      kind: 'key',
      path: ['0'],
      inString: true,
    });
    expect(context('[{"uid":{"‸')).toMatchObject({
      kind: 'key',
      path: ['0', 'uid'],
      inString: true,
    });
    expect(context('[{"uid":{"type":"App::User‸')).toMatchObject({
      kind: 'value',
      path: ['0', 'uid'],
      key: 'type',
      inString: true,
    });
    expect(context('[{"uid":{"type":"App::User"},"attrs":{‸')).toMatchObject({
      kind: 'key',
      path: ['0', 'attrs'],
      inString: false,
    });
    expect(context('[{"uid":{"type":"App::User"},"attrs":{"dep‸')).toMatchObject({
      kind: 'key',
      path: ['0', 'attrs'],
      inString: true,
    });
    expect(context('[{"uid":{"type":"App::User"},"parents":[{‸')).toMatchObject({
      kind: 'key',
      path: ['0', 'parents', '0'],
      inString: false,
    });
  });

  it('reports enclosing object ranges for entity type recovery', () => {
    const { text, offset } = at('[{"uid":{"type":"App::User"},"attrs":{"‸');
    const result = getJsonCompletionContext(text, offset);
    expect(result.enclosingObjects.map((object) => object.path)).toEqual([['0'], ['0', 'attrs']]);
    const entityObject = result.enclosingObjects.find((object) => object.path.length === 1);
    expect(entityObject).toBeDefined();
    expect(text.slice(entityObject!.start, entityObject!.end)).toContain('"type":"App::User"');
  });

  it('ignores incomplete strings inside values and comments', () => {
    expect(context('[{"uid":{"type":"App::User"},"attrs":{"department":"Eng‸')).toMatchObject({
      kind: 'value',
      path: ['0', 'attrs'],
      key: 'department',
      inString: true,
    });
  });

  it('exposes the source span of in-string contexts', () => {
    const { text, offset } = at('[{"uid":{"type":"App::Us‸","id":"u"}}]');
    const result = getJsonCompletionContext(text, offset);
    const stringStart = text.indexOf('"App::Us"');
    expect(result.stringSpan).toEqual({
      start: stringStart,
      end: stringStart + '"App::Us"'.length,
      terminated: true,
    });

    const open = at('{"a":"foo‸');
    expect(getJsonCompletionContext(open.text, open.offset).stringSpan).toEqual({
      start: open.text.indexOf('"foo'),
      end: open.text.length,
      terminated: false,
    });

    // An unterminated string absorbs trailing closers too, so its span still
    // reaches end of input (boolean completion clamps that span to the caret).
    const openWithClosers = at('{"a":"foo‸}}}');
    expect(
      getJsonCompletionContext(openWithClosers.text, openWithClosers.offset).stringSpan,
    ).toEqual({
      start: openWithClosers.text.indexOf('"foo'),
      end: openWithClosers.text.length,
      terminated: false,
    });
  });
});

describe('JSON context AST helpers', () => {
  it('reads the entity top-level uid from the AST without nested hijacking', () => {
    const nestedFirst = contextWithText(
      '[{"attrs":{"uid":{"type":"App::Photo"}},"uid":{"type":"App::User"},"attrs":{"‸',
    );
    expect(currentEntityType(nestedFirst.text, nestedFirst.context)).toBe('App::User');

    const stringUid = contextWithText('[{"uid":"App::User","attrs":{"‸');
    expect(currentEntityType(stringUid.text, stringUid.context)).toBe('App::User');

    const stringUidWithId = contextWithText('[{"uid":"User::\\"alice\\"","attrs":{"‸');
    expect(currentEntityType(stringUidWithId.text, stringUidWithId.context)).toBe('User');

    const namespacedStringUid = contextWithText('[{"uid":"App::User::\\"alice\\"","attrs":{"‸');
    expect(currentEntityType(namespacedStringUid.text, namespacedStringUid.context)).toBe(
      'App::User',
    );

    const plainStringUid = contextWithText('[{"uid":"App::User","attrs":{"‸');
    expect(currentEntityType(plainStringUid.text, plainStringUid.context)).toBe('App::User');

    const nestedOnly = contextWithText('[{"attrs":{"uid":{"type":"App::Photo"}},"parents":[‸');
    expect(currentEntityType(nestedOnly.text, nestedOnly.context)).toBeNull();

    const noType = contextWithText('[{"uid":{"id":"x"},"attrs":{"‸');
    expect(currentEntityType(noType.text, noType.context)).toBeNull();

    // Not inside an entity array element.
    const contextDocument = contextWithText('{"attrs":{"‸');
    expect(currentEntityType(contextDocument.text, contextDocument.context)).toBeNull();
  });

  it('resolves string-form UIDs for attributes, parents, and tags', () => {
    const model = normalizeCedarSchema({
      '': {
        entityTypes: {
          Group: { enum: ['g1', 'g2'] },
          User: {
            memberOfTypes: ['Group'],
            shape: { type: 'Record', attributes: { department: { type: 'String' } } },
            tags: { type: 'Record', attributes: { env: { type: 'String' } } },
          },
        },
        actions: {},
      },
      App: {
        entityTypes: {
          User: {
            memberOfTypes: ['Group'],
            shape: { type: 'Record', attributes: { title: { type: 'String' } } },
            tags: { type: 'Record', attributes: { tier: { type: 'String' } } },
          },
        },
        actions: {},
      },
    });

    const rootUser = contextWithText('[{"uid":"User::\\"alice\\"","attrs":{"‸');
    expect(currentEntityType(rootUser.text, rootUser.context)).toBe('User');
    expect(
      entityAttributeContext(model, rootUser.text, rootUser.context)?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['department']);
    expect(currentAncestorTypes(model, rootUser.text, rootUser.context)).toEqual(['Group']);

    const rootUserTags = contextWithText('[{"uid":"User::\\"alice\\"","attrs":{},"tags":{"‸');
    expect(tagValueType(rootUserTags.context, model, rootUserTags.text)).toMatchObject({
      kind: 'record',
    });

    const namespacedUser = contextWithText('[{"uid":"App::User","attrs":{"‸');
    expect(
      entityAttributeContext(model, namespacedUser.text, namespacedUser.context)?.map(
        (attribute) => attribute.name,
      ),
    ).toEqual(['title']);
  });

  it('reads the selected sibling type without matching nested type properties', () => {
    const entityName = contextWithText(
      '{"App":{"entityTypes":{"User":{"shape":{"type":"Record","attributes":{"owner":{"type":"Entity","name":"U‸ser"}}}}}}}',
    );
    expect(selectedSiblingType(entityName.text, entityName.context)).toBe('Entity');

    const memberOfId = contextWithText(
      '{"App":{"actions":{"read":{"memberOf":[{"type":"App::Action","id":"r‸ead"}]}}}}',
    );
    expect(selectedSiblingType(memberOfId.text, memberOfId.context)).toBe('App::Action');

    // Only nested attribute types are present; the shape itself has no `type`.
    const nestedOnly = contextWithText(
      '{"App":{"entityTypes":{"User":{"shape":{"attributes":{"a":{"type":"String"}},"‸',
    );
    expect(selectedSiblingType(nestedOnly.text, nestedOnly.context)).toBeUndefined();
  });

  it('reads direct boolean siblings without matching nested or string values', () => {
    const externalFalse = contextWithText('{"App":{"entityTypes":{"User":{"external":false,"‸');
    expect(selectedSiblingBoolean(externalFalse.text, externalFalse.context, 'external')).toBe(
      false,
    );
    expect(selectedSiblingBoolean(externalFalse.text, externalFalse.context, 'missing')).toBe(
      undefined,
    );

    const externalString = contextWithText('{"App":{"entityTypes":{"User":{"external":"false","‸');
    expect(selectedSiblingBoolean(externalString.text, externalString.context, 'external')).toBe(
      undefined,
    );

    // Only direct members of the enclosing object count.
    const nestedOnly = contextWithText(
      '{"App":{"entityTypes":{"User":{"shape":{"external":false},"‸',
    );
    expect(selectedSiblingBoolean(nestedOnly.text, nestedOnly.context, 'external')).toBe(undefined);
  });

  it('classifies schema and entity paths for type/id handling', () => {
    expect(isActionMemberOfPath(['App', 'actions', 'read', 'memberOf', '0'])).toBe(true);
    expect(isActionMemberOfPath(['App', 'actions', 'read', 'memberOf'])).toBe(true);
    expect(isActionMemberOfPath(['actions', 'read', 'memberOf', '0'])).toBe(false);
    expect(isActionMemberOfPath(['App', 'actions', 'read'])).toBe(false);
    expect(isAnnotationsPath(['App', 'entityTypes', 'User', 'annotations'])).toBe(true);
    expect(isAnnotationsPath(['App', 'entityTypes', 'User'])).toBe(false);
    // Declaration/attribute names may themselves be `annotations` or
    // `attributes`; classification follows the structural parent.
    expect(isAnnotationsPath(['App', 'entityTypes', 'attributes', 'annotations'])).toBe(true);
    expect(isAnnotationsPath(['App', 'commonTypes', 'attributes', 'annotations'])).toBe(true);
    expect(
      isAnnotationsPath(['App', 'commonTypes', 'attributes', 'attributes', 'annotations']),
    ).toBe(false);
    expect(
      isAnnotationsPath(['App', 'entityTypes', 'User', 'shape', 'attributes', 'annotations']),
    ).toBe(false);
    expect(
      isAnnotationsPath(['App', 'entityTypes', 'User', 'shape', 'attributes', 'x', 'annotations']),
    ).toBe(true);
    expect(
      isAnnotationsPath([
        'App',
        'commonTypes',
        'attributes',
        'attributes',
        'attributes',
        'annotations',
      ]),
    ).toBe(true);
    // `isUserNamedKeyContainer` is the single source of truth used by hover and
    // completion for annotations maps as well as namespaces/attributes maps.
    for (const path of [
      ['App', 'annotations'],
      ['App', 'entityTypes', 'User', 'annotations'],
      ['App', 'entityTypes', 'User', 'shape', 'attributes', 'x', 'annotations'],
      ['App', 'entityTypes', 'User', 'shape', 'attributes'],
    ]) {
      expect(isUserNamedKeyContainer(path), JSON.stringify(path)).toBe(true);
    }
    expect(isUserNamedKeyContainer(['App', 'entityTypes', 'User'])).toBe(false);
    expect(isUserNamedKeyContainer(['App', 'actions', 'read', 'memberOf'])).toBe(false);
    expect(isTopLevelUidPath(['0', 'uid'])).toBe(true);
    expect(isTopLevelUidPath(['0', 'attrs', 'uid'])).toBe(false);
    expect(isParentUidPath(['0', 'parents', '0'])).toBe(true);
    expect(isParentUidPath(['0', 'parents'])).toBe(false);
    expect(isParentUidPath(['0', 'uid'])).toBe(false);

    expect(currentActionIdFromPath(['App', 'actions', 'read', 'memberOf', '0'])).toBe('read');
    expect(currentActionIdFromPath(['actions', 'actions', 'read', 'memberOf', '0'])).toBe('read');
    expect(currentActionIdFromPath(['', 'actions', 'read', 'memberOf', '0'])).toBe('read');
    expect(currentActionIdFromPath(['App', 'entityTypes', 'read'])).toBeUndefined();
  });

  it('resolves record attributes through Set array elements and nested records', () => {
    const model = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                records: {
                  type: 'Set',
                  element: {
                    type: 'Record',
                    attributes: {
                      label: { type: 'String' },
                      nested: {
                        type: 'Record',
                        attributes: { flag: { type: 'Boolean' } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        actions: {},
      },
    });
    const attributes = model.entityTypes[0]!.attributes;
    expect(resolveSchemaPath(attributes, [])?.attributes?.map((item) => item.name)).toEqual([
      'records',
    ]);
    expect(resolveSchemaPath(attributes, ['records'])?.attributes).toBeNull();
    expect(resolveSchemaPath(attributes, ['records'])?.typeInfo?.kind).toBe('set');
    expect(
      resolveSchemaPath(attributes, ['records', '0'])?.attributes?.map((item) => item.name),
    ).toEqual(['label', 'nested']);
    expect(
      resolveSchemaPath(attributes, ['records', '0', 'nested'])?.attributes?.map(
        (item) => item.name,
      ),
    ).toEqual(['flag']);
    expect(findSchemaAttributeAtPath(attributes, ['records', '0', 'nested', 'flag'])?.name).toBe(
      'flag',
    );
    expect(findSchemaAttributeAtPath(attributes, ['records', '0', 'missing'])).toBeUndefined();

    // Tag-like values whose type is a Set<Record> resolve from the type directly.
    const recordsType = attributes[0]!.typeInfo;
    expect(
      resolveSchemaPathInType(recordsType, ['0'])?.attributes?.map((item) => item.name),
    ).toEqual(['label', 'nested']);
    expect(
      resolveSchemaPathInType(recordsType, ['0', 'nested'])?.attributes?.map((item) => item.name),
    ).toEqual(['flag']);
    expect(resolveSchemaPathInType(recordsType, [])?.attributes).toBeNull();
  });

  it('treats numeric and empty segments as literal record attribute names', () => {
    const model = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                '0': { type: 'Record', attributes: { nested: { type: 'String' } } },
                '': { type: 'Record', attributes: { inner: { type: 'String' } } },
                records: {
                  type: 'Set',
                  element: { type: 'Record', attributes: { label: { type: 'String' } } },
                },
              },
            },
          },
        },
        actions: {},
      },
    });
    const attributes = model.entityTypes[0]!.attributes;
    expect(resolveSchemaPath(attributes, ['0'])?.attributes?.map((item) => item.name)).toEqual([
      'nested',
    ]);
    expect(resolveSchemaPath(attributes, ['0', 'nested'])?.attributes).toBeNull();
    expect(resolveSchemaPath(attributes, ['0', 'nested'])?.typeInfo?.kind).toBe('primitive');
    expect(findSchemaAttributeAtPath(attributes, ['0', 'nested'])?.name).toBe('nested');
    expect(resolveSchemaPath(attributes, [''])?.attributes?.map((item) => item.name)).toEqual([
      'inner',
    ]);
    expect(findSchemaAttributeAtPath(attributes, ['', 'inner'])?.name).toBe('inner');
    expect(resolveSchemaPath(attributes, ['0'])?.typeInfo?.kind).toBe('record');
    // Numeric segments still index Set elements when the current type is a set.
    expect(
      resolveSchemaPath(attributes, ['records', '0'])?.attributes?.map((item) => item.name),
    ).toEqual(['label']);
    expect(findSchemaAttributeAtPath(attributes, ['records', '0', 'label'])?.name).toBe('label');
  });
});

describe('JSON comment suppression and value-type resolution', () => {
  it('detects line and block comment offsets without flagging strings', () => {
    const text = '// first\n{"url": "http://example.com", "a": 1} /* third */';
    expect(isJsonCommentOffset(text, text.indexOf('first') + 2)).toBe(true);
    expect(isJsonCommentOffset(text, text.indexOf('// first') + 1)).toBe(true);
    expect(isJsonCommentOffset(text, text.indexOf('http'))).toBe(false);
    expect(isJsonCommentOffset(text, text.indexOf('"a"') + 1)).toBe(false);
    expect(isJsonCommentOffset(text, text.indexOf('third') + 2)).toBe(true);
    expect(isJsonCommentOffset(text, text.indexOf('*/') + 2)).toBe(false);
    expect(isJsonCommentOffset(text, text.length)).toBe(false);

    const escaped = '{"a": "quote \\" // still string", "b": 1}';
    expect(isJsonCommentOffset(escaped, escaped.indexOf('still'))).toBe(false);
    expect(isJsonCommentOffset(escaped, escaped.indexOf('"b"') + 1)).toBe(false);

    const multi = '["a", // one\n "b", /* two */ "c"]';
    expect(isJsonCommentOffset(multi, multi.indexOf('one') + 1)).toBe(true);
    expect(isJsonCommentOffset(multi, multi.indexOf('two') + 1)).toBe(true);
    expect(isJsonCommentOffset(multi, multi.indexOf('"c"') + 1)).toBe(false);

    // A trailing unclosed block comment runs to EOF.
    const unclosed = '{"a": 1} /* tail';
    expect(isJsonCommentOffset(unclosed, unclosed.length)).toBe(true);
    const tail = '{"a": 1} // tail';
    expect(isJsonCommentOffset(tail, tail.length)).toBe(true);
  });

  it('handles CRLF, lone CR, repeated, and EOF-terminated line comments', () => {
    const crlf = '// one\r\n{"a":1}';
    expect(isJsonCommentOffset(crlf, crlf.indexOf('one') + 1)).toBe(true);
    // The caret at CR still belongs to the comment; the LF starts the next line.
    expect(isJsonCommentOffset(crlf, crlf.indexOf('\r'))).toBe(true);
    expect(isJsonCommentOffset(crlf, crlf.indexOf('\n'))).toBe(false);
    expect(isJsonCommentOffset(crlf, crlf.indexOf('{'))).toBe(false);
    expect(isJsonCommentOffset(crlf, crlf.length)).toBe(false);

    const loneCr = '// one\r{"a":1}';
    expect(isJsonCommentOffset(loneCr, loneCr.indexOf('one') + 1)).toBe(true);
    expect(isJsonCommentOffset(loneCr, loneCr.indexOf('\r'))).toBe(true);
    expect(isJsonCommentOffset(loneCr, loneCr.indexOf('{'))).toBe(false);
    expect(isJsonCommentOffset(loneCr, loneCr.length)).toBe(false);

    // A second line comment after CRLF is still detected at its own offsets.
    const repeated = '// a\r\n// b\r\n{"c":1}';
    expect(isJsonCommentOffset(repeated, repeated.indexOf(' a') + 1)).toBe(true);
    expect(isJsonCommentOffset(repeated, repeated.indexOf(' b') + 1)).toBe(true);
    expect(isJsonCommentOffset(repeated, repeated.lastIndexOf('\r'))).toBe(true);
    expect(isJsonCommentOffset(repeated, repeated.lastIndexOf('\n'))).toBe(false);
    expect(isJsonCommentOffset(repeated, repeated.indexOf('{'))).toBe(false);

    // A line comment terminated by CRLF or running to EOF includes the EOF offset.
    const crlfTail = '// tail\r\n';
    expect(isJsonCommentOffset(crlfTail, crlfTail.length - 1)).toBe(false);
    expect(isJsonCommentOffset(crlfTail, crlfTail.length)).toBe(false);
    const eofTail = '{"a":1} // tail';
    expect(isJsonCommentOffset(eofTail, eofTail.indexOf('tail') + 1)).toBe(true);
    expect(isJsonCommentOffset(eofTail, eofTail.length)).toBe(true);
  });

  it('handles U+2028/U+2029-terminated line comments before the next key', () => {
    for (const separator of ['\u2028', '\u2029']) {
      const label = JSON.stringify(separator);
      const leading = `// one${separator}{"a":1}`;
      expect(isJsonCommentOffset(leading, leading.indexOf('one') + 1), label).toBe(true);
      expect(isJsonCommentOffset(leading, leading.indexOf(separator)), label).toBe(true);
      expect(isJsonCommentOffset(leading, leading.indexOf('{')), label).toBe(false);
      expect(context(`{"a": 1, // note${separator} ‸}`), label).toMatchObject({
        kind: 'key',
        existingKeys: ['a'],
      });
      expect(context(`{"a": 1, // note${separator}"b‸": 2}`), label).toMatchObject({
        kind: 'key',
        key: 'b',
        existingKeys: ['a', 'b'],
      });
    }
  });

  it('returns no context inside comments so completion and hover stay silent', () => {
    expect(context('[{"uid":{"type":"App::User"},"attrs":{} // comment‸')).toMatchObject({
      kind: 'none',
    });
    expect(context('[{"attrs":{/* comment‸ */}}]')).toMatchObject({ kind: 'none' });
    expect(context('[{"attrs":{"‸ // comment')).toMatchObject({ kind: 'key', inString: true });
  });

  it('resolves declared types at nested record and Set paths', () => {
    const model = normalizeCedarSchema({
      App: {
        entityTypes: {
          User: {
            shape: {
              type: 'Record',
              attributes: {
                records: {
                  type: 'Set',
                  element: {
                    type: 'Record',
                    attributes: {
                      label: { type: 'String' },
                      nested: { type: 'Record', attributes: { flag: { type: 'Boolean' } } },
                    },
                  },
                },
              },
            },
          },
        },
        actions: {},
      },
    });
    const attributes = model.entityTypes[0]!.attributes;
    expect(resolveSchemaPath(attributes, ['records'])?.typeInfo?.kind).toBe('set');
    expect(resolveSchemaPath(attributes, ['records', '0'])?.typeInfo?.kind).toBe('record');
    expect(resolveSchemaPath(attributes, ['records', '0', 'label'])?.typeInfo?.kind).toBe(
      'primitive',
    );
    const recordsType = resolveSchemaPath(attributes, ['records'])?.typeInfo;
    expect(resolveSchemaPathInType(recordsType, ['0', 'nested', 'flag'])?.typeInfo?.kind).toBe(
      'primitive',
    );
    expect(findExactEntity(model, 'App::User')?.name).toBe('App::User');
  });

  it('re-exports exact entity lookup and resolves actions through schema-model', () => {
    const model = normalizeCedarSchema({
      App: {
        entityTypes: { User: { shape: { type: 'Record', attributes: {} } } },
        actions: {
          read: {
            appliesTo: {
              principalTypes: [],
              resourceTypes: [],
              context: { type: 'Record', attributes: {} },
            },
          },
        },
      },
    });
    expect(findExactEntity(model, 'App::User')?.name).toBe('App::User');
    expect(findExactEntity(model, 'User')).toBeUndefined();
    expect(findAction(model, 'App::Action', 'read')?.id).toBe('read');
    expect(findAction(model, '', 'read')).toBeUndefined();
    expect(findAction(model, 'App::Action', 'missing')).toBeUndefined();
  });

  it('reads arbitrary direct sibling strings such as extension function names', () => {
    const fn = contextWithText('{"ip": {"__extn": {"fn": "i‸p", "arg": "1.1.1.1"}}}');
    expect(selectedSiblingValue(fn.text, fn.context, 'fn')).toBe('ip');
    expect(selectedSiblingValue(fn.text, fn.context, 'missing')).toBeUndefined();
  });

  it('exposes the parsed AST for reuse by context helpers', () => {
    const { text, offset } = at('{"App":{"entityTypes":{"User":{"shape":{"type":"Record","‸');
    const context = getJsonCompletionContext(text, offset);
    expect(context.document?.text).toBe(text);
    expect(context.document?.root?.kind).toBe('object');
    // Helpers read direct siblings from the same AST instead of re-parsing the
    // enclosing object slice.
    expect(selectedSiblingType(text, context)).toBe('Record');
  });

  it('memoizes object-node traversal per parsed document', () => {
    const { text, context } = contextWithText(
      '[{"uid":{"type":"App::User"},"attrs":{"x":{"type":"‸String"}}}]',
    );
    const root = context.document?.root;
    expect(root?.kind).toBe('array');
    if (root?.kind !== 'array') throw new Error('expected an array root');
    const items = root.items;
    let traversals = 0;
    Object.defineProperty(root, 'items', {
      get() {
        traversals += 1;
        return items;
      },
    });

    expect(currentEntityType(text, context)).toBe('App::User');
    // Building the span index walks the document once.
    expect(traversals).toBe(1);
    // Repeated entity/sibling lookups reuse the cached index instead of walking again.
    expect(currentEntityType(text, context)).toBe('App::User');
    expect(selectedSiblingType(text, context)).toBe('String');
    expect(selectedSiblingValue(text, context, 'type')).toBe('String');
    expect(selectedSiblingBoolean(text, context, 'type')).toBeUndefined();
    expect(traversals).toBe(1);
  });

  it('keeps memoized object nodes scoped to each document', () => {
    const first = contextWithText(
      '[{"uid":{"type":"App::User"},"attrs":{"x":{"type":"‸String"}}}]',
    );
    const second = contextWithText(
      '[{"uid":{"type":"App::Role"},"attrs":{"x":{"type":"‸ipaddr"}}}]',
    );
    // Identical spans in different documents must never share cached nodes.
    expect(first.text.length).toBe(second.text.length);
    expect(currentEntityType(first.text, first.context)).toBe('App::User');
    expect(currentEntityType(second.text, second.context)).toBe('App::Role');
    expect(selectedSiblingType(first.text, first.context)).toBe('String');
    expect(selectedSiblingType(second.text, second.context)).toBe('ipaddr');
  });
});
