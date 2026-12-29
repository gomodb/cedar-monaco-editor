import type { languages } from 'monaco-editor';

export const cedarSchemaLanguageConfig: languages.LanguageConfiguration = {
  comments: {
    lineComment: '//',
  },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"', notIn: ['string'] },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
  ],
};

export const cedarSchemaMonarchLanguage: languages.IMonarchLanguage = {
  keywords: [
    'namespace',
    'type',
    'entity',
    'action',
    'appliesTo',
    'in',
    'enum',
    'tags',
    'external',
  ],

  symbols: /[=:?<>]+/,

  tokenizer: {
    root: [
      // comments
      [/\/\/.*$/, 'comment'],

      // annotations (`@doc`, `@custom`, ...)
      [/@[A-Za-z_][A-Za-z0-9_]*/, 'annotation'],
      [/@/, 'annotation'],

      // fully-qualified built-in / extension types (`__cedar::ipaddr`)
      [/__cedar::[A-Za-z_][A-Za-z0-9_]*/, 'type.identifier'],

      // namespace path (e.g. My::Namespace::Path)
      [/[A-Z_a-z][A-Za-z0-9_]*(?:::[A-Z_a-z][A-Za-z0-9_]*)+/, 'entity.name.namespace'],

      // properties (identifier followed by optional ? then : but not ::).
      // `principal`/`resource`/`context` are contextual keywords only as
      // appliesTo keys; the dedicated appliesTo states below emit `keyword`
      // for them there. Everywhere else (including keyword-named attributes
      // such as `type:`, `tags:`, and `context:`) `name:` is a property.
      [/[_a-zA-Z][_a-zA-Z0-9]*(?=\??\s*:(?!:))/, 'variable.property'],

      // `appliesTo` opens a block whose keys are contextual keywords. Enter a
      // pending state, switch to the block body on `{`, and return to root on
      // its closing `}`; elsewhere these words stay plain identifiers.
      [/\bappliesTo\b/, { token: 'keyword', next: '@appliesTo' }],

      // built-in extension type names
      [/\b(?:ipaddr|decimal|datetime|duration)\b/, 'type.identifier'],

      // JSON-only schema type keywords are ordinary identifiers in Cedar text.
      [/\b(?:Record|Entity|Extension)\b/, 'identifier'],

      // identifiers and keywords
      [
        /[a-z_][A-Za-z0-9_]*/,
        {
          cases: {
            '@keywords': 'keyword',
            '@default': 'identifier',
          },
        },
      ],

      // type identifiers (capitalized)
      [/[A-Z][A-Za-z0-9_]*/, 'type.identifier'],

      // whitespace
      [/[ \t\r\n]+/, ''],

      // brackets
      [/[{}()[\]]/, '@brackets'],

      // operators / symbols
      [/@symbols/, 'operator'],

      // optional marker
      [/\?/, 'operator'],

      // strings
      [/"([^"\\]|\\.)*$/, 'string.invalid'],
      [/"/, { token: 'string.quote', bracket: '@open', next: '@string' }],

      // delimiter
      [/[;,.]/, 'delimiter'],
    ],

    // After `appliesTo`: wait for `{` to start the block. If the keyword is
    // not followed by a block (for example an entity or attribute name), pop
    // and re-tokenize the character in the parent state.
    appliesTo: [
      [/\/\/.*$/, 'comment'],
      [/[ \t\r\n]+/, ''],
      [/\{/, { token: '@brackets', switchTo: '@appliesToBody' }],
      [/./, { token: '@rematch', next: '@pop' }],
    ],

    // Direct keys of `appliesTo { ... }` are keywords; nested context records
    // push `appliesToNested` so their attributes stay properties.
    appliesToBody: [
      [/\/\/.*$/, 'comment'],
      [/\b(?:principal|resource|context)\b(?=\s*:)/, 'keyword'],
      [/\{/, { token: '@brackets', next: '@appliesToNested' }],
      [/\}/, { token: '@brackets', next: '@pop' }],
      { include: '@root' },
    ],

    // Bodies of records/sets nested in an appliesTo block (e.g. the context
    // record). Closing `}` returns to the appliesTo body.
    appliesToNested: [
      [/\/\/.*$/, 'comment'],
      [/\{/, { token: '@brackets', next: '@appliesToNested' }],
      [/\}/, { token: '@brackets', next: '@pop' }],
      { include: '@root' },
    ],

    string: [
      [/[^\\"]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"/, { token: 'string.quote', bracket: '@close', next: '@pop' }],
    ],
  },
};
