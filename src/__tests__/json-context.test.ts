import { describe, expect, it } from 'vitest';

import { getJsonCompletionContext } from '../languages/json-context.js';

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
});
