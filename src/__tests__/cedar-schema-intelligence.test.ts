import { describe, expect, it } from 'vitest';

import {
  buildSchemaCompletions,
  buildSchemaHover,
} from '../languages/cedar-schema-intelligence.js';
import { buildSchemaSymbolHover } from '../languages/cedar-schema-symbol-hover.js';
import { normalizeCedarSchema } from '../languages/schema-model.js';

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

  it('handles multi-name declarations, namespace action refs, and annotations', () => {
    expect(labels('entity UserA, UserB, UserC;\nentity Group in [‸')).toEqual(
      expect.arrayContaining(['UserA', 'UserB', 'UserC', 'Group']),
    );
    expect(labels('action "read", "write";\naction "admin" in [‸')).toEqual(
      expect.arrayContaining(['Action::"read"', 'Action::"write"']),
    );
    expect(labels('namespace App { action "read" {}; action "write" in [‸')).toEqual(
      expect.arrayContaining(['App::Action::"read"']),
    );
    expect(
      labels(
        'namespace Other { action "other"; }\naction "root";\nnamespace App { action "read"; action "write" in [‸',
      ),
    ).toEqual(expect.arrayContaining(['App::Action::"read"', 'Action::"root"']));
    expect(
      labels(
        'namespace Other { action "other"; }\naction "root";\nnamespace App { action "read"; action "write" in [‸',
      ),
    ).not.toContain('Other::Action::"other"');
    expect(labels('namespace App { action "read"; }\naction "root"; action "write" in [‸')).toEqual(
      ['Action::"root"', 'Action::"write"'],
    );
    expect(labels('@custom("x")\n@‸')).toEqual(expect.arrayContaining(['doc', 'custom']));
    expect(labels('@‸')).toContain('doc');
    expect(labels('@doc(‸')).toEqual(['"..."']);
    expect(labels('@doc("‸')).toEqual([]);
    expect(labels('@doc("a)" ‸')).toEqual([]);
    expect(labels('@doc("a)") entity ‸')).toEqual(expect.arrayContaining(['entity', 'String']));
    expect(labels('@doc("x") entity ‸')).toEqual(expect.arrayContaining(['entity', 'String']));
  });

  it('offers types after tags and appliesTo keys plus in-list names', () => {
    const tagItems = labels('entity User tags ‸');
    expect(tagItems).toEqual(expect.arrayContaining(['String', 'Long', 'Set']));
    expect(tagItems).not.toContain('entity');
    expect(labels('action "read" appliesTo { ‸')).toEqual(['principal', 'resource', 'context']);
    const inItems = labels('action "read" {};\nentity User {}\nentity Group {}\nentity User in [‸');
    expect(inItems).toEqual(expect.arrayContaining(['User', 'Group', 'Action::"read"']));
  });

  it('offers action names inside action UID strings and stops in comments', () => {
    const text = 'action "read" {};\naction "write" in [Action::"‸';
    const items = labels(text);
    expect(items).toEqual(['read', 'write']);
    expect(labels('namespace App { action "read"; action "write" in [Action::"‸')).toEqual([
      'read',
      'write',
    ]);
    expect(
      labels('namespace App { action "read"; }\naction "root"; action "write" in [Action::"‸'),
    ).toEqual(['root', 'write']);
    expect(
      labels(
        'namespace Other { action "other"; }\naction "root";\nnamespace App { action "read"; action "write" in [Action::"‸',
      ),
    ).toEqual(['read', 'root', 'write']);
    expect(
      labels(
        '@doc("namespace Fake {")\nnamespace App { action "read"; }\naction "write" in [Action::"‸',
      ),
    ).toEqual(['write']);
    expect(completions('// entity ‸')).toEqual([]);
    expect(completions('action "read" {};\nentity User { name: "‸')).toEqual([]);
  });
});

describe('Cedar schema editor hover', () => {
  it('includes linked schema names in completion', () => {
    const linked = normalizeCedarSchema({
      App: {
        commonTypes: { RemoteCtx: { type: 'Record', attributes: {} } },
        entityTypes: { Folder: { shape: { type: 'Record', attributes: {} } } },
        actions: {
          read: {
            appliesTo: { principalTypes: ['Folder'], resourceTypes: ['Folder'] },
          },
        },
      },
    });
    const linkedLabels = (textWithCursor: string) => {
      const offset = textWithCursor.indexOf(MARKER);
      return buildSchemaCompletions(
        textWithCursor.replace(MARKER, ''),
        offset,
        range,
        kinds,
        linked,
      ).map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
    };
    expect(linkedLabels('namespace App { entity User in [‸')).toEqual(
      expect.arrayContaining(['App::Folder', 'App::Action::"read"']),
    );
    expect(linkedLabels('namespace App { entity User { x: ‸')).toEqual(
      expect.arrayContaining(['App::Folder', 'App::RemoteCtx']),
    );
    expect(linkedLabels('namespace App { action "r" in [Action::"‸')).toEqual(
      expect.arrayContaining(['read']),
    );
  });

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

describe('Cedar schema symbol hover', () => {
  const text = `namespace App {
  // User mention in a comment
  type Ctx = {
    photo: {
      file_size: Long,
    },
  };
  @doc("User docs")
  entity User {
    department: String,
    nickname?: String,
    profile: {
      bio: String,
    },
  };
  entity Color enum ["red", "blue"];
  entity ColorA, ColorB enum ["green", "blue"];
  action "read" appliesTo {
    principal: User,
    resource: User,
    context: Ctx,
  };
  action "write" in [App::Action::"read"];
}`;
  const model = normalizeCedarSchema({
    App: {
      commonTypes: {
        Ctx: {
          type: 'Record',
          attributes: {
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
              department: { type: 'String' },
              nickname: { type: 'String', required: false },
              profile: {
                type: 'Record',
                attributes: { bio: { type: 'String' } },
              },
            },
          },
        },
        Color: { enum: ['red', 'blue'] },
        ColorA: { enum: ['green', 'blue'] },
        ColorB: { enum: ['green', 'blue'] },
      },
      actions: {
        read: {
          appliesTo: {
            principalTypes: ['User'],
            resourceTypes: ['User'],
            context: { type: 'Ctx' },
          },
        },
        write: { memberOf: [{ type: 'App::Action', id: 'read' }] },
      },
    },
  });

  function hoverAt(needle: string, occurrence = 0): ReturnType<typeof buildSchemaSymbolHover> {
    let index = -1;
    let from = 0;
    for (let count = 0; count <= occurrence; count += 1) {
      index = text.indexOf(needle, from);
      expect(index).toBeGreaterThanOrEqual(0);
      from = index + 1;
    }
    const start = index;
    const end = start + needle.length;
    return buildSchemaSymbolHover(model, text, {
      offset: start + 1,
      word: needle,
      wordStartOffset: start,
      wordEndOffset: end,
      lineNumber: 1,
      startColumn: start + 1,
      endColumn: end + 1,
    });
  }

  function hoverMarkdown(needle: string, occurrence = 0): string | undefined {
    const hover = hoverAt(needle, occurrence);
    return hover ? String(hover.contents[0]?.value) : undefined;
  }

  it('documents entities, common types, namespaces, attributes, and actions', () => {
    expect(hoverMarkdown('User', 2)).toContain('**Entity type** `App::User`');
    expect(hoverMarkdown('User', 2)).toContain('department');
    expect(hoverMarkdown('Ctx', 1)).toContain('**Common type** `App::Ctx`');
    expect(hoverMarkdown('Ctx', 1)).toContain('Record');
    expect(hoverMarkdown('App')).toContain('**Namespace** `App`');
    expect(hoverMarkdown('App')).toContain('App::User');
    expect(hoverMarkdown('App')).toContain('App::Action::"read"');
    expect(hoverMarkdown('department')).toContain('**Attribute** `department`');
    expect(hoverMarkdown('department')).toContain('String');
    expect(hoverMarkdown('nickname')).toContain('**Attribute** `nickname`');
    expect(hoverMarkdown('nickname')).toContain('Optional attribute');
    expect(hoverMarkdown('bio')).toContain('**Attribute** `bio`');
    expect(hoverMarkdown('read')).toContain('**Action** `App::Action::"read"`');
    expect(hoverMarkdown('read', 1)).toContain('**Action** `App::Action::"read"`');
    expect(hoverMarkdown('red')).toContain('**Enum value** `red`');
    expect(hoverMarkdown('red')).toContain('App::Color');
    expect(hoverMarkdown('red')).toContain('blue');
    expect(hoverMarkdown('green')).toContain('**Enum value** `green`');
    expect(hoverMarkdown('green')).toContain('App::ColorB');
  });

  it('does not document comments, annotation strings, or unknown names', () => {
    expect(hoverMarkdown('User', 0)).toBeUndefined();
    expect(hoverMarkdown('User docs')).toBeUndefined();
    expect(
      buildSchemaSymbolHover(model, text, {
        offset: text.indexOf('MissingWord'),
        word: 'MissingWord',
        wordStartOffset: text.indexOf('MissingWord'),
        wordEndOffset: text.indexOf('MissingWord') + 'MissingWord'.length,
        lineNumber: 1,
        startColumn: 1,
        endColumn: 12,
      }),
    ).toBeNull();

    const rootReferenceText =
      'namespace App { entity User; action "read" appliesTo { principal: User, resource: User }; action "write" in [Action::"read"]; }';
    const referenceStart = rootReferenceText.lastIndexOf('Action::"read"') + 'Action::"'.length;
    expect(
      buildSchemaSymbolHover(model, rootReferenceText, {
        offset: referenceStart + 1,
        word: 'read',
        wordStartOffset: referenceStart,
        wordEndOffset: referenceStart + 'read'.length,
        lineNumber: 1,
        startColumn: referenceStart + 1,
        endColumn: referenceStart + 5,
      }),
    ).toBeNull();
  });
});
