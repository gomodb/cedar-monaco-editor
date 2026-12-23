import { describe, expect, it } from 'vitest';

import {
  buildSchemaCompletions,
  buildSchemaHover,
} from '../languages/cedar-schema-intelligence.js';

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
  TypeParameter: 25,
} as never;

function completions(textWithCursor: string) {
  const offset = textWithCursor.indexOf(MARKER);
  expect(offset).toBeGreaterThanOrEqual(0);
  return buildSchemaCompletions(textWithCursor.replace(MARKER, ''), offset, range, kinds);
}

function labels(textWithCursor: string): string[] {
  return completions(textWithCursor).map((item) =>
    typeof item.label === 'string' ? item.label : item.label.label,
  );
}

describe('Cedar schema editor completions', () => {
  it('offers keywords, types, and declared names in general positions', () => {
    const items = labels('entity User {}\ntype Department = String;\naction "read" {};\n‸');
    expect(items).toEqual(
      expect.arrayContaining(['entity', 'type', 'appliesTo', 'String', 'external', 'ipaddr']),
    );
    expect(items).toEqual(expect.arrayContaining(['User', 'Department']));
    expect(labels('// entity Commented\n‸')).not.toContain('Commented');
  });

  it('offers types and declared names after a colon', () => {
    const items = labels('entity User { department: ‸');
    expect(items).toEqual(
      expect.arrayContaining(['String', 'Long', 'Bool', 'Set', 'ipaddr', 'datetime']),
    );
    expect(items).toEqual(expect.arrayContaining(['User']));
    expect(items).not.toContain('entity');
  });

  it('offers appliesTo keys and in-list names', () => {
    expect(labels('action "read" appliesTo { ‸')).toEqual(['principal', 'resource', 'context']);
    const inItems = labels('action "read" {};\nentity User {}\nentity Group {}\nentity User in [‸');
    expect(inItems).toEqual(expect.arrayContaining(['User', 'Group', 'Action::"read"']));
  });

  it('offers action names inside action UID strings and stops in comments', () => {
    const text = 'action "read" {};\naction "write" in [Action::"‸';
    const items = labels(text);
    expect(items).toEqual(['read', 'write']);
    expect(completions('// entity ‸')).toEqual([]);
    expect(completions('action "read" {};\nentity User { name: "‸')).toEqual([]);
  });
});

describe('Cedar schema editor hover', () => {
  it('documents keywords and built-in types', () => {
    const hover = buildSchemaHover('entity', 2, 1, 7);
    expect(String(hover?.contents[0]?.value)).toContain('Declares an entity type');
    const typeHover = buildSchemaHover('String', 3, 5, 11);
    expect(String(typeHover?.contents[0]?.value)).toContain('Cedar string type');
    expect(buildSchemaHover('User', 3, 5, 9)).toBeNull();
    const comment = '// entity';
    expect(buildSchemaHover('entity', 1, 4, 10, comment, comment.indexOf('entity') + 1)).toBeNull();
  });
});
