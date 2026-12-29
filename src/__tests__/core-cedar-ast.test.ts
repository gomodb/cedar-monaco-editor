import { describe, expect, it } from 'vitest';

import {
  type CedarDocument,
  type CedarNode,
  findAllNodes,
  findFirstNode,
  isInsideStringOrComment,
  lexCedar,
  lexCedarWithIssues,
  nodeAtOffset,
  nodePathAtOffset,
  parsePolicySet,
  parseSchema,
  spanContainsOffset,
  type TextSpan,
  tokenAtOffset,
  walkNodes,
} from '../core/cedar/index.js';
import { decodeCedarStringContent, quoteCedarString } from '../core/cedar/strings.js';
import { unescapeCedarString } from '../core/schema-diagnostics.js';

function nodesOf(doc: CedarDocument, kind: string): CedarNode[] {
  return findAllNodes(doc.root, kind);
}

function findNode(
  doc: CedarDocument,
  kind: string,
  predicate: (node: CedarNode) => boolean = () => true,
): CedarNode {
  const node = findAllNodes(doc.root, kind).find(predicate);
  expect(node, `expected a ${kind} node`).toBeDefined();
  return node!;
}

function withAttr(doc: CedarDocument, kind: string, key: string, value: unknown): CedarNode {
  return findNode(doc, kind, (node) => node.attrs?.[key] === value);
}

/** Span of the `occurrence`-th occurrence of `substring` in `text`. */
function spanOf(text: string, substring: string, occurrence = 0): TextSpan {
  let index = -1;
  let from = 0;
  for (let count = 0; count <= occurrence; count += 1) {
    index = text.indexOf(substring, from);
    if (index === -1) throw new Error(`Missing substring: ${substring}`);
    from = index + 1;
  }
  return { start: index, end: index + substring.length };
}

/** Every node's text matches its span, children stay inside parents, errors are in range. */
function expectWellFormed(doc: CedarDocument): void {
  expect(doc.root.text).toBe(doc.text);
  walkNodes(doc.root, (node) => {
    expect(node.text).toBe(doc.text.slice(node.span.start, node.span.end));
    expect(node.span.start).toBeGreaterThanOrEqual(0);
    expect(node.span.end).toBeLessThanOrEqual(doc.text.length);
    expect(node.span.start).toBeLessThanOrEqual(node.span.end);
    for (const child of node.children) {
      expect(
        child.span.start,
        `child ${child.kind} starts before parent ${node.kind}`,
      ).toBeGreaterThanOrEqual(node.span.start);
      expect(
        child.span.end,
        `child ${child.kind} ends after parent ${node.kind}`,
      ).toBeLessThanOrEqual(node.span.end);
    }
  });
  for (const error of doc.errors) {
    expect(error.span.start).toBeGreaterThanOrEqual(0);
    expect(error.span.end).toBeLessThanOrEqual(doc.text.length);
    expect(error.span.start).toBeLessThanOrEqual(error.span.end);
  }
  const sorted = [...doc.errors].sort(
    (a, b) => a.span.start - b.span.start || a.span.end - b.span.end,
  );
  expect(doc.errors).toEqual(sorted);
}

function errorCodes(doc: CedarDocument): Array<string | undefined> {
  return doc.errors.map((error) => error.code);
}

describe('Cedar CST lexer', () => {
  it('lexes comments, escaped strings, numbers, qualified names, and multi-char punctuation', () => {
    const text = String.raw`@doc("a\n\"b\" \u0041") permit(principal, action == App::Action::"read", resource) when { x == 1.5e2 && y != "z" /* block */ }; // tail`;
    const tokens = lexCedar(text);
    for (const token of tokens) {
      expect(text.slice(token.span.start, token.span.end)).toBe(token.text);
    }
    expect(tokens.filter((token) => token.kind === 'comment').map((token) => token.text)).toEqual([
      '/* block */',
      '// tail',
    ]);
    expect(tokens.filter((token) => token.kind === 'string').map((token) => token.value)).toEqual([
      'a\n"b" A',
      'read',
      'z',
    ]);
    expect(tokens.find((token) => token.text === 'App')?.kind).toBe('word');
    expect(tokens.filter((token) => token.text === '::')).toHaveLength(2);
    const punct = new Set(
      tokens.filter((token) => token.kind === 'punct').map((token) => token.text),
    );
    for (const symbol of ['@', '(', ')', ',', '==', '::', '{', '}', '&&', '!=', ';']) {
      expect(punct.has(symbol), symbol).toBe(true);
    }
    const number = tokens.find((token) => token.kind === 'number');
    expect(number).toMatchObject({ text: '1.5e2', value: '1.5e2' });
    expect(tokens.find((token) => token.text === '$')).toBeUndefined();
  });

  it('shares one Cedar string decoder between the lexer and unescapeCedarString', () => {
    const cases: Array<[literal: string, expected: string]> = [
      [String.raw`"a\nb\tc\rd\be\ff\0g"`, 'a\nb\tc\rd\be\ff\0g'],
      [String.raw`"\\\"\'\/"`, '\\"\'/'],
      [String.raw`"a\x62c"`, 'abc'],
      [String.raw`"a\x41b"`, 'aAb'],
      [String.raw`"a\u{62}c"`, 'abc'],
      [String.raw`"a\u{000041}b"`, 'aAb'],
      [String.raw`"a\u0041b"`, 'aAb'],
      [String.raw`"a\u{1F600}b"`, 'a😀b'],
      [String.raw`"don\'t"`, "don't"],
      [String.raw`"a\0b"`, 'a\0b'],
      // Malformed escapes keep the escape letter and the remaining characters
      // literal; trailing/truncated forms follow the same best-effort rule.
      [String.raw`"a\xZZc"`, 'axZZc'],
      [String.raw`"a\x4"`, 'ax4'],
      [String.raw`"a\u{}c"`, 'au{}c'],
      [String.raw`"a\u{ZZ}c"`, 'au{ZZ}c'],
      // Braced form allows 1–6 hex digits; 7+ digits are malformed and keep
      // the best-effort `u{...}` fallback instead of decoding a prefix.
      [String.raw`"a\u{0000041}b"`, 'au{0000041}b'],
      [String.raw`"a\u{00000041}b"`, 'au{00000041}b'],
      [String.raw`"a\u{110000}c"`, 'au{110000}c'],
      [String.raw`"a\uZZZZc"`, 'auZZZZc'],
      [String.raw`"a\u12c"`, 'au12c'],
      [String.raw`"a\qb"`, 'aqb'],
      // Escaped quotes and escaped newlines stay inside the literal.
      [String.raw`"a\"b"`, 'a"b'],
      ['"a\\\nb"', 'a\nb'],
    ];
    for (const [literal, expected] of cases) {
      const raw = literal.slice(1, -1);
      expect(decodeCedarStringContent(raw)).toBe(expected);
      expect(unescapeCedarString(raw)).toBe(expected);
      expect(lexCedar(literal)[0]).toMatchObject({
        kind: 'string',
        text: literal,
        value: expected,
      });
    }

    // A trailing backslash at EOF is literal content and keeps the literal
    // unterminated, for both the lexer and the shared decoder.
    expect(decodeCedarStringContent('abc\\')).toBe('abc\\');
    expect(unescapeCedarString('abc\\')).toBe('abc\\');
    expect(lexCedar('"abc\\')[0]).toMatchObject({
      kind: 'string',
      text: '"abc\\',
      value: 'abc\\',
      unterminated: true,
    });
  });

  it('quotes Cedar string literals canonically from the core strings module', () => {
    expect(quoteCedarString('read')).toBe('"read"');
    expect(quoteCedarString('a"b')).toBe(String.raw`"a\"b"`);
    expect(quoteCedarString('line\nbreak')).toBe(String.raw`"line\nbreak"`);
    expect(quoteCedarString('tab\there')).toBe(String.raw`"tab\there"`);
    expect(quoteCedarString('back\\slash')).toBe(String.raw`"back\\slash"`);
    expect(quoteCedarString("don't")).toBe('"don\'t"');
    expect(quoteCedarString('')).toBe('""');

    // Quoting and the shared decoder round-trip; the literal lexes to the same
    // value the encoder was given.
    for (const value of ['read', 'g g', 'a"b', 'line\nbreak', 'back\\slash', '😀', "don't"]) {
      const literal = quoteCedarString(value);
      expect(literal.startsWith('"') && literal.endsWith('"')).toBe(true);
      expect(decodeCedarStringContent(literal.slice(1, -1))).toBe(value);
      expect(lexCedar(literal)[0]).toMatchObject({ kind: 'string', text: literal, value });
    }
  });

  it('uses Cedar braced escapes for control characters instead of JSON \\uXXXX', () => {
    expect(quoteCedarString('a\u0000b')).toBe(String.raw`"a\u{0}b"`);
    expect(quoteCedarString('a\u0001b')).toBe(String.raw`"a\u{1}b"`);
    expect(quoteCedarString('a\u000bb')).toBe(String.raw`"a\u{b}b"`);
    expect(quoteCedarString('a\u001fb')).toBe(String.raw`"a\u{1f}b"`);

    // JSON's short escapes stay as-is rather than becoming braced escapes.
    expect(quoteCedarString('\b\f\n\r\t')).toBe(String.raw`"\b\f\n\r\t"`);
    // A literal backslash + `u...` is not a Unicode escape and stays escaped.
    expect(quoteCedarString('\\u0001')).toBe(String.raw`"\\u0001"`);
    // Valid astral characters stay verbatim. Cedar strings are UTF-8, so
    // unpaired surrogates (which have no UTF-8 form and are rejected by
    // cedar-wasm) use a deterministic braced escape rather than JSON's
    // non-braced `\uXXXX`.
    expect(quoteCedarString('😀')).toBe('"😀"');
    expect(quoteCedarString('a\ud800b')).toBe(String.raw`"a\u{d800}b"`);
    expect(quoteCedarString('\udfff')).toBe(String.raw`"\u{dfff}"`);

    for (const value of [
      'a\u0000b',
      'a\u0001b',
      'a\u000bb',
      'a\u001fb',
      '\b\f\n\r\t',
      '\\u0001',
      'a\ud800b',
    ]) {
      const literal = quoteCedarString(value);
      expect(decodeCedarStringContent(literal.slice(1, -1))).toBe(value);
      expect(lexCedar(literal)[0]).toMatchObject({ kind: 'string', text: literal, value });
    }
  });

  it('marks unknown characters and unterminated literals without throwing', () => {
    expect(lexCedar('@ $').map((token) => token.kind)).toEqual(['punct', 'unknown']);
    expect(lexCedar('')).toEqual([]);

    const string = lexCedarWithIssues('"abc\npermit');
    expect(string.tokens[0]).toMatchObject({
      kind: 'string',
      text: '"abc',
      value: 'abc',
      unterminated: true,
      span: { start: 0, end: 4 },
    });
    expect(string.tokens[1]).toMatchObject({
      kind: 'word',
      text: 'permit',
      span: { start: 5, end: 11 },
    });
    expect(string.errors).toEqual([
      {
        message: 'Unterminated string literal',
        span: { start: 0, end: 4 },
        code: 'unterminated-string',
      },
    ]);

    const block = lexCedarWithIssues('/* open');
    expect(block.tokens[0]).toMatchObject({
      kind: 'comment',
      text: '/* open',
      unterminated: true,
    });
    expect(block.errors[0]?.code).toBe('unterminated-comment');
  });

  it('locates tokens and suppresses offsets inside strings and comments', () => {
    const text = String.raw`permit(principal, action, resource) when { principal.note == "a \"quoted\" value" }; // trailing`;
    const tokens = lexCedar(text);
    const quoted = text.indexOf('quoted');
    expect(tokenAtOffset(tokens, quoted)).toMatchObject({ kind: 'string' });
    expect(isInsideStringOrComment(tokens, quoted)).toBe(true);

    const principal = text.indexOf('principal');
    expect(tokenAtOffset(tokens, principal)?.text).toBe('principal');
    expect(isInsideStringOrComment(tokens, principal)).toBe(false);
    expect(isInsideStringOrComment(tokens, text.indexOf('when'))).toBe(false);

    const commentStart = text.indexOf('// trailing');
    expect(tokenAtOffset(tokens, commentStart)?.kind).toBe('comment');
    expect(isInsideStringOrComment(tokens, commentStart)).toBe(true);
    // A cursor at the end of a line comment (here also EOF) is still in the comment.
    expect(isInsideStringOrComment(tokens, text.length)).toBe(true);

    const closed = lexCedar('"x" y');
    expect(isInsideStringOrComment(closed, 0)).toBe(true);
    expect(isInsideStringOrComment(closed, 2)).toBe(true);
    expect(isInsideStringOrComment(closed, 3)).toBe(false);
    expect(tokenAtOffset(closed, 3)).toBeUndefined();

    const unterminated = lexCedar('"abc');
    expect(isInsideStringOrComment(unterminated, 4)).toBe(true);
    expect(tokenAtOffset(unterminated, 4)?.unterminated).toBe(true);

    const commented = lexCedar('// c\nx');
    expect(isInsideStringOrComment(commented, 3)).toBe(true);
    expect(isInsideStringOrComment(commented, 4)).toBe(true);
    expect(isInsideStringOrComment(commented, 5)).toBe(false);
    expect(tokenAtOffset(commented, 5)?.text).toBe('x');
  });
});

const SCOPE_POLICY = String.raw`// user read policy
@id("read-user")
@doc("Read policy")
permit(
  principal is App::User in [App::Group::"readers", App::Group::"staff"],
  action in [App::Action::"read", App::Action::"list"],
  resource == App::Photo::"vacation.jpg"
) when { principal.department == "engineering" }
unless { resource has "archived" };

forbid(principal, action == App::Action::"delete", resource);
`;

describe('Cedar policy CST', () => {
  it('parses annotations, scope forms, action/entity UIDs, and conditions with exact spans', () => {
    const doc = parsePolicySet(SCOPE_POLICY);
    expect(doc.kind).toBe('policySet');
    expect(doc.errors).toEqual([]);
    expect(doc.root.attrs?.policyCount).toBe(2);
    expectWellFormed(doc);

    const policies = nodesOf(doc, 'policy');
    expect(policies).toHaveLength(2);
    const [first, second] = policies as [CedarNode, CedarNode];

    const firstStart = SCOPE_POLICY.indexOf('@id');
    const firstEnd = SCOPE_POLICY.indexOf(';', SCOPE_POLICY.indexOf('archived')) + 1;
    expect(first.span).toEqual({ start: firstStart, end: firstEnd });
    expect(first.text).toBe(SCOPE_POLICY.slice(firstStart, firstEnd));
    expect(first.attrs).toMatchObject({ effect: 'permit', terminated: true });
    expect(first.children.map((child) => child.kind)).toEqual([
      'annotation',
      'annotation',
      'scope',
      'condition',
      'condition',
    ]);

    const secondStart = SCOPE_POLICY.indexOf('forbid');
    const secondEnd = SCOPE_POLICY.lastIndexOf(';') + 1;
    expect(second.span).toEqual({ start: secondStart, end: secondEnd });
    expect(second.attrs).toMatchObject({ effect: 'forbid', terminated: true });
    expect(second.children.map((child) => child.kind)).toEqual(['scope']);

    // Annotations: attrs plus a child string carrying the argument span.
    const annotations = nodesOf(doc, 'annotation');
    expect(annotations.map((node) => [node.attrs?.name, node.attrs?.value])).toEqual([
      ['id', 'read-user'],
      ['doc', 'Read policy'],
    ]);
    const idAnnotation = annotations[0]!;
    expect(idAnnotation.span).toEqual(spanOf(SCOPE_POLICY, '@id("read-user")'));
    const idValue = idAnnotation.children[0]!;
    expect(idValue.kind).toBe('string');
    expect(idValue.span).toEqual(spanOf(SCOPE_POLICY, '"read-user"'));
    expect(idValue.attrs?.value).toBe('read-user');
    expect(annotations[1]!.children[0]!.span).toEqual(spanOf(SCOPE_POLICY, '"Read policy"'));

    // Scope clauses: bare, is/in, action list, equality UID.
    const scope = first.children[2]!;
    expect(scope.kind).toBe('scope');
    expect(scope.attrs?.clauseCount).toBe(3);
    expect(scope.span).toEqual(
      spanOf(
        SCOPE_POLICY,
        `(
  principal is App::User in [App::Group::"readers", App::Group::"staff"],
  action in [App::Action::"read", App::Action::"list"],
  resource == App::Photo::"vacation.jpg"
)`,
      ),
    );
    const clauses = scope.children;
    expect(clauses.map((clause) => clause.attrs?.variable)).toEqual([
      'principal',
      'action',
      'resource',
    ]);
    expect(clauses.map((clause) => clause.attrs?.operator)).toEqual(['is', 'in', '==']);
    expect(clauses[0]!.attrs?.membership).toBe('in');

    const principalClause = clauses[0]!;
    expect(principalClause.attrs?.entityType).toBe('App::User');
    expect(principalClause.children.map((child) => child.kind)).toEqual(['entityType', 'set']);
    expect(principalClause.children[0]).toMatchObject({
      kind: 'entityType',
      text: 'App::User',
      attrs: { name: 'App::User' },
      span: spanOf(SCOPE_POLICY, 'App::User'),
    });
    const principalSet = principalClause.children[1]!;
    expect(principalSet.kind).toBe('set');
    expect(principalSet.text).toBe('[App::Group::"readers", App::Group::"staff"]');
    expect(principalSet.attrs).toEqual({ scope: true });
    expect(principalSet.children.map((child) => child.kind)).toEqual(['entityUid', 'entityUid']);
    expect(principalSet.children[0]!.attrs).toEqual({
      entityType: 'App::Group',
      id: 'readers',
      namespace: 'App',
    });
    expect(principalSet.children[0]!.children[0]).toMatchObject({
      kind: 'string',
      text: '"readers"',
      span: spanOf(SCOPE_POLICY, '"readers"'),
      attrs: { value: 'readers' },
    });

    const actionClause = clauses[1]!;
    expect(actionClause.children.map((child) => child.kind)).toEqual(['set']);
    const actionSet = actionClause.children[0]!;
    expect(actionSet.children.map((child) => child.kind)).toEqual(['actionUid', 'actionUid']);
    expect(actionSet.children[0]!.attrs).toEqual({
      actionType: 'App::Action',
      id: 'read',
      namespace: 'App',
    });
    expect(actionSet.children[0]!.children[0]!.span).toEqual(spanOf(SCOPE_POLICY, '"read"'));
    expect(actionSet.children[1]!.attrs).toEqual({
      actionType: 'App::Action',
      id: 'list',
      namespace: 'App',
    });

    const resourceClause = clauses[2]!;
    expect(resourceClause.attrs).toEqual({
      variable: 'resource',
      operator: '==',
      entityType: 'App::Photo',
      uid: 'App::Photo::"vacation.jpg"',
    });
    const resourceUid = resourceClause.children[0]!;
    expect(resourceUid.kind).toBe('entityUid');
    expect(resourceUid.attrs).toEqual({
      entityType: 'App::Photo',
      id: 'vacation.jpg',
      namespace: 'App',
    });
    expect(resourceUid.span).toEqual(spanOf(SCOPE_POLICY, 'App::Photo::"vacation.jpg"'));

    // Conditions: when equality (attribute/string), unless has (string id).
    const [when, unless] = first.children.slice(3) as [CedarNode, CedarNode];
    expect(when).toMatchObject({ kind: 'condition', attrs: { keyword: 'when' } });
    expect(when.span).toEqual(
      spanOf(SCOPE_POLICY, 'when { principal.department == "engineering" }'),
    );
    expect(when.children.map((child) => child.kind)).toEqual(['expression']);
    const equality = when.children[0]!.children[0]!;
    expect(equality).toMatchObject({ kind: 'binary', attrs: { operator: '==' } });
    expect(equality.text).toBe('principal.department == "engineering"');
    expect(equality.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'department' },
      text: 'principal.department',
    });
    expect(equality.children[0]!.children[0]).toMatchObject({
      kind: 'identifier',
      attrs: { name: 'principal' },
    });
    expect(equality.children[1]).toMatchObject({
      kind: 'string',
      attrs: { value: 'engineering' },
      span: spanOf(SCOPE_POLICY, '"engineering"'),
    });

    expect(unless).toMatchObject({ kind: 'condition', attrs: { keyword: 'unless' } });
    const has = unless.children[0]!.children[0]!;
    expect(has).toMatchObject({
      kind: 'binary',
      attrs: { operator: 'has', name: 'archived' },
    });
    expect(has.children[1]).toMatchObject({
      kind: 'string',
      attrs: { value: 'archived' },
    });

    // Second policy: bare clauses and an action equality UID.
    const forbidScope = second.children[0]!;
    expect(forbidScope.children[0]!.attrs).toEqual({
      variable: 'principal',
      operator: 'bare',
    });
    expect(forbidScope.children[0]!.children).toEqual([]);
    expect(forbidScope.children[1]!.attrs).toEqual({
      variable: 'action',
      operator: '==',
      actionType: 'App::Action',
      actionId: 'delete',
      uid: 'App::Action::"delete"',
    });
    expect(forbidScope.children[1]!.children[0]!.attrs).toEqual({
      actionType: 'App::Action',
      id: 'delete',
      namespace: 'App',
    });
    expect(forbidScope.children[2]!.attrs).toEqual({ variable: 'resource', operator: 'bare' });

    // Comments stay in the token stream but never appear in the tree.
    expect(
      doc.tokens.some((token) => token.kind === 'comment' && token.text === '// user read policy'),
    ).toBe(true);
    expect(nodesOf(doc, 'comment')).toEqual([]);
  });

  it('parses precedence, unary/logical operators, has/like/is, calls, methods, sets, and records', () => {
    const text = String.raw`permit(principal, action, resource)
when {
  principal.profile.age + 2 * 3 >= 21 &&
  !context.suspended &&
  context has "meta" &&
  context.meta has photo &&
  principal.tags like "eng*"
}
when {
  ip("10.0.0.1").isInRange(ip("10.0.0.0/8")) &&
  context.flags == { active: true, count: 2 } &&
  context.ids == [1, 2, 3,] &&
  if context.suspended then "blocked" else "active"
}
unless { resource.owner == principal || resource in [Photo::"a", Photo::"b"] };
`;
    const doc = parsePolicySet(text);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);
    const conditions = nodesOf(doc, 'condition');
    expect(conditions.map((condition) => condition.attrs?.keyword)).toEqual([
      'when',
      'when',
      'unless',
    ]);

    // First condition: precedence chain with >=, +, * and nested attributes.
    const first = conditions[0]!;
    expect(first.children[0]).toMatchObject({ kind: 'expression' });
    expect(first.children[0]!.children[0]).toMatchObject({
      kind: 'binary',
      attrs: { operator: '&&' },
    });
    const comparison = findNode(doc, 'binary', (node) => node.attrs?.operator === '>=');
    expect(comparison.children[0]).toMatchObject({
      kind: 'binary',
      attrs: { operator: '+' },
    });
    const plus = comparison.children[0]!;
    expect(plus.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'age' },
      text: 'principal.profile.age',
    });
    expect(plus.children[0]!.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'profile' },
      text: 'principal.profile',
    });
    expect(plus.children[0]!.children[0]!.children[0]).toMatchObject({
      kind: 'identifier',
      attrs: { name: 'principal' },
    });
    expect(plus.children[1]).toMatchObject({
      kind: 'binary',
      attrs: { operator: '*' },
    });
    expect(plus.children[1]!.children.map((child) => child.attrs?.value)).toEqual([2, 3]);
    expect(plus.children[1]!.children[0]!.attrs).toMatchObject({ value: 2, raw: '2' });
    expect(comparison.children[1]).toMatchObject({ kind: 'number', attrs: { value: 21 } });

    const negation = findNode(doc, 'unary', (node) => node.attrs?.operator === '!');
    expect(negation.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'suspended' },
      text: 'context.suspended',
    });

    const hasNodes = findAllNodes(doc.root, 'binary').filter(
      (node) => node.attrs?.operator === 'has',
    );
    expect(hasNodes).toHaveLength(2);
    expect(hasNodes[0]).toMatchObject({ attrs: { name: 'meta' } });
    expect(hasNodes[0]!.children[0]).toMatchObject({
      kind: 'identifier',
      attrs: { name: 'context' },
    });
    expect(hasNodes[0]!.children[1]).toMatchObject({
      kind: 'string',
      attrs: { value: 'meta' },
    });
    expect(hasNodes[1]).toMatchObject({ attrs: { name: 'photo' } });
    expect(hasNodes[1]!.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'meta' },
    });
    expect(hasNodes[1]!.children[1]).toMatchObject({
      kind: 'identifier',
      attrs: { name: 'photo' },
    });

    const like = findNode(doc, 'binary', (node) => node.attrs?.operator === 'like');
    expect(like.children[0]).toMatchObject({ kind: 'attribute', attrs: { name: 'tags' } });
    expect(like.children[1]).toMatchObject({ kind: 'string', attrs: { value: 'eng*' } });

    // Second condition: method call on an extension call, record, set with trailing comma.
    const methodCall = findNode(doc, 'methodCall');
    expect(methodCall.attrs).toEqual({ name: 'isInRange' });
    expect(methodCall.text).toBe('ip("10.0.0.1").isInRange(ip("10.0.0.0/8"))');
    expect(methodCall.span).toEqual(spanOf(text, 'ip("10.0.0.1").isInRange(ip("10.0.0.0/8"))'));
    expect(methodCall.children.map((child) => child.kind)).toEqual(['call', 'call']);
    const calls = nodesOf(doc, 'call');
    expect(calls.map((call) => call.attrs?.name)).toEqual(['ip', 'ip']);
    expect(calls.map((call) => call.children[0]?.attrs?.value)).toEqual(['10.0.0.1', '10.0.0.0/8']);

    const record = findNode(doc, 'record');
    expect(record.text).toBe('{ active: true, count: 2 }');
    expect(record.children.map((entry) => entry.kind)).toEqual(['recordEntry', 'recordEntry']);
    expect(record.children.map((entry) => entry.attrs?.name)).toEqual(['active', 'count']);
    expect(record.children[0]!.children[0]).toMatchObject({
      kind: 'boolean',
      attrs: { value: true },
      text: 'true',
    });
    expect(record.children[1]!.children[0]).toMatchObject({
      kind: 'number',
      attrs: { value: 2 },
      text: '2',
    });

    const set = findNode(doc, 'set', (node) => node.text === '[1, 2, 3,]');
    expect(set.children.map((child) => child.attrs?.value)).toEqual([1, 2, 3]);
    expect(set.span).toEqual(spanOf(text, '[1, 2, 3,]'));

    const conditional = findNode(doc, 'if');
    expect(conditional.text).toBe('if context.suspended then "blocked" else "active"');
    expect(conditional.children.map((child) => child.kind)).toEqual([
      'attribute',
      'string',
      'string',
    ]);

    // Third condition: || with == and in/set.
    const third = conditions[2]!;
    const orNode = third.children[0]!.children[0]!;
    expect(orNode).toMatchObject({ kind: 'binary', attrs: { operator: '||' } });
    expect(orNode.children[0]).toMatchObject({ kind: 'binary', attrs: { operator: '==' } });
    expect(orNode.children[0]!.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'owner' },
    });
    expect(orNode.children[0]!.children[1]).toMatchObject({
      kind: 'identifier',
      attrs: { name: 'principal' },
    });
    expect(orNode.children[1]).toMatchObject({ kind: 'binary', attrs: { operator: 'in' } });
    const membershipSet = orNode.children[1]!.children[1]!;
    expect(membershipSet.kind).toBe('set');
    expect(membershipSet.children.map((child) => child.attrs)).toEqual([
      { entityType: 'Photo', id: 'a' },
      { entityType: 'Photo', id: 'b' },
    ]);
  });

  it('distinguishes action UIDs from entity UIDs and keeps id literal spans', () => {
    const text = String.raw`permit(principal, action, resource) when {
  action == App::Action::"read" ||
  action == Action::"write" ||
  principal == App::User::"alice" ||
  principal == ActionGroup::"staff"
};`;
    const doc = parsePolicySet(text);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);

    const actionUids = nodesOf(doc, 'actionUid');
    expect(actionUids.map((node) => node.attrs)).toEqual([
      { actionType: 'App::Action', id: 'read', namespace: 'App' },
      { actionType: 'Action', id: 'write' },
    ]);
    expect(actionUids[0]!.span).toEqual(spanOf(text, 'App::Action::"read"'));
    expect(actionUids[0]!.children[0]).toMatchObject({
      kind: 'string',
      text: '"read"',
      span: spanOf(text, '"read"'),
      attrs: { value: 'read' },
    });
    expect(actionUids[1]!.span).toEqual(spanOf(text, 'Action::"write"'));

    const entityUids = nodesOf(doc, 'entityUid');
    expect(entityUids.map((node) => node.attrs)).toEqual([
      { entityType: 'App::User', id: 'alice', namespace: 'App' },
      { entityType: 'ActionGroup', id: 'staff' },
    ]);
    expect(entityUids[1]!.children[0]!.span).toEqual(spanOf(text, '"staff"'));
    // Action UID ids are string children; actionId nodes are reserved for declarations.
    expect(nodesOf(doc, 'actionId')).toEqual([]);
    expect(nodesOf(doc, 'string').map((node) => node.attrs?.value)).toEqual([
      'read',
      'write',
      'alice',
      'staff',
    ]);
  });

  it('parses keyword-named entity types in UID positions', () => {
    const text = String.raw`permit(principal == when::"x", action, resource) when {
  principal == unless::"a" &&
  principal == permit::"b" &&
  principal == forbid::"c" &&
  principal == then::"d" &&
  principal == else::"e"
};`;
    const doc = parsePolicySet(text);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);
    expect(
      nodesOf(doc, 'entityUid').map((node) => [node.attrs?.entityType, node.attrs?.id]),
    ).toEqual([
      ['when', 'x'],
      ['unless', 'a'],
      ['permit', 'b'],
      ['forbid', 'c'],
      ['then', 'd'],
      ['else', 'e'],
    ]);
    expect(findAllNodes(doc.root, 'binary').map((node) => node.attrs?.operator)).toEqual([
      '&&',
      '&&',
      '&&',
      '&&',
      '==',
      '==',
      '==',
      '==',
      '==',
    ]);
  });

  it('parses template slots and is/in membership expressions', () => {
    const text = String.raw`permit(principal == ?principal, action in [Action::"read"], resource == ?resource)
when { principal is App::User in [App::Group::"g"] };
`;
    const doc = parsePolicySet(text);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);

    const clauses = nodesOf(doc, 'scopeClause');
    expect(clauses.map((clause) => clause.attrs?.operator)).toEqual(['==', 'in', '==']);
    expect(clauses[0]!.attrs).toMatchObject({ uid: '?principal' });
    expect(clauses[0]!.children[0]).toMatchObject({
      kind: 'templateSlot',
      text: '?principal',
      attrs: { name: 'principal' },
    });
    expect(clauses[2]!.children[0]).toMatchObject({
      kind: 'templateSlot',
      text: '?resource',
      attrs: { name: 'resource' },
    });
    const actionUid = clauses[1]!.children[0]!.children[0]!;
    expect(actionUid).toMatchObject({
      kind: 'actionUid',
      attrs: { actionType: 'Action', id: 'read' },
    });
    expect(actionUid.attrs?.namespace).toBeUndefined();

    const isNode = findNode(doc, 'binary', (node) => node.attrs?.operator === 'is');
    expect(isNode.attrs).toEqual({
      operator: 'is',
      entityType: 'App::User',
      membership: 'in',
    });
    expect(isNode.children.map((child) => child.kind)).toEqual(['identifier', 'entityType', 'set']);
    expect(isNode.children[1]).toMatchObject({
      kind: 'entityType',
      attrs: { name: 'App::User' },
    });
    expect(isNode.children[2]!.children[0]).toMatchObject({
      kind: 'entityUid',
      attrs: { entityType: 'App::Group', id: 'g', namespace: 'App' },
    });
  });

  it('recovers from incomplete policies and unterminated strings while keeping the cursor in the tree', () => {
    const open = parsePolicySet('permit(');
    expect(open.errors.length).toBeGreaterThan(0);
    expect(errorCodes(open)).toEqual(['unclosed-delimiter', 'missing-semicolon']);
    expect(open.root.attrs?.policyCount).toBe(1);
    const openPolicy = open.root.children[0]!;
    expect(openPolicy.attrs).toEqual({ effect: 'permit', terminated: false });
    expect(openPolicy.span).toEqual({ start: 0, end: 7 });
    expect(openPolicy.children[0]).toMatchObject({
      kind: 'scope',
      attrs: { clauseCount: 0 },
      text: '(',
      span: { start: 6, end: 7 },
    });
    expect(nodePathAtOffset(open.root, 7).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'scope',
    ]);
    expectWellFormed(open);

    const noScope = parsePolicySet('permit');
    expect(errorCodes(noScope)).toEqual(['expected-token', 'missing-semicolon']);
    expect(noScope.root.children[0]!.children[0]).toMatchObject({
      kind: 'scope',
      attrs: { clauseCount: 0 },
      span: { start: 6, end: 6 },
    });

    const text =
      'permit(principal, action, resource) when { principal.name == "oops\n// next line\npermit(principal, action, resource);';
    const doc = parsePolicySet(text);
    expect(doc.errors.map((error) => error.code)).toEqual([
      'unterminated-string',
      'unclosed-delimiter',
      'missing-semicolon',
    ]);
    expect(doc.root.attrs?.policyCount).toBe(2);
    const string = findNode(doc, 'string');
    expect(string).toMatchObject({ text: '"oops', attrs: { value: 'oops', unterminated: true } });
    expect(string.span).toEqual({ start: text.indexOf('"oops'), end: text.indexOf('"oops') + 5 });
    const oopsOffset = text.indexOf('oops');
    expect(isInsideStringOrComment(doc.tokens, oopsOffset)).toBe(true);
    expect(nodePathAtOffset(doc.root, oopsOffset).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
      'expression',
      'binary',
      'string',
    ]);
    const commentOffset = text.indexOf('// next line');
    expect(isInsideStringOrComment(doc.tokens, commentOffset)).toBe(true);
    expect(nodePathAtOffset(doc.root, commentOffset).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
    ]);
    expectWellFormed(doc);
  });

  it('keeps partial nodes and reports issues for malformed tokens, annotations, and scopes', () => {
    const invalidExpression = parsePolicySet(
      'permit(principal, action, resource) when { principal.x == $ };',
    );
    expect(errorCodes(invalidExpression)).toEqual(['unexpected-token']);
    const binary = findNode(invalidExpression, 'binary');
    expect(binary.children[1]).toMatchObject({ kind: 'error', text: '$' });
    expectWellFormed(invalidExpression);

    const annotationOnly = parsePolicySet('@doc("note")');
    expect(errorCodes(annotationOnly)).toEqual(['expected-effect']);
    const annotationPolicy = annotationOnly.root.children[0]!;
    expect(annotationPolicy.kind).toBe('policy');
    expect(annotationPolicy.attrs).toEqual({ effect: undefined, terminated: false });
    expect(annotationPolicy.span).toEqual({ start: 0, end: 12 });
    expect(annotationPolicy.children.map((child) => child.kind)).toEqual(['annotation']);
    const noteOffset = '@doc("note")'.indexOf('note');
    expect(nodePathAtOffset(annotationOnly.root, noteOffset).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'annotation',
      'string',
    ]);
    expectWellFormed(annotationOnly);

    const arity = parsePolicySet('permit(principal, action);');
    expect(errorCodes(arity)).toEqual(['incomplete-scope']);
    expect(arity.root.children[0]!.children[0]!.attrs).toEqual({ clauseCount: 2 });
    expectWellFormed(arity);

    const unclosedScope = parsePolicySet(
      'permit(principal, action, resource when { true }; permit(principal, action, resource);',
    );
    expect(unclosedScope.root.attrs?.policyCount).toBe(2);
    expect(unclosedScope.errors.some((error) => error.code === 'unclosed-delimiter')).toBe(true);
    const firstScope = unclosedScope.root.children[0]!.children[0]!;
    expect(firstScope).toMatchObject({ kind: 'scope', attrs: { clauseCount: 3 } });
    expect(firstScope.span.end).toBe(unclosedScope.text.indexOf('when'));
    const whenOffset = unclosedScope.text.indexOf('when');
    expect(nodePathAtOffset(unclosedScope.root, whenOffset).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
    ]);
    expectWellFormed(unclosedScope);

    const junk = parsePolicySet(
      'permit(principal, action, resource); garbage $$$ permit(principal, action, resource);',
    );
    expect(junk.root.attrs?.policyCount).toBe(2);
    expect(errorCodes(junk)).toEqual(['unexpected-token']);
    expect(junk.root.children.map((child) => child.kind)).toEqual(['policy', 'error', 'policy']);
    expect(junk.root.children[1]!.text).toBe('garbage $$$');
    expectWellFormed(junk);

    const closers = parsePolicySet(')))');
    expect(errorCodes(closers)).toEqual(['unexpected-token']);
    expect(closers.root.children[0]).toMatchObject({ kind: 'error', text: ')))' });
    expectWellFormed(closers);

    const empty = parsePolicySet('  // only a comment\n');
    expect(empty.errors).toEqual([]);
    expect(empty.root.children).toEqual([]);
    expect(empty.root.attrs).toEqual({ policyCount: 0 });
    expectWellFormed(empty);
  });
});

describe('Cedar CST tree helpers', () => {
  const text = String.raw`permit(principal, action == Action::"read", resource) when { principal.department == "engineering" };`;

  it('walks nodes, filters by kind, and finds the deepest node at an offset', () => {
    const doc = parsePolicySet(text);
    expect(doc.errors).toEqual([]);
    const { root } = doc;

    const readOffset = text.indexOf('read');
    const readPath = nodePathAtOffset(root, readOffset);
    expect(readPath.map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'scope',
      'scopeClause',
      'actionUid',
      'string',
    ]);
    expect(readPath[readPath.length - 1]?.attrs?.value).toBe('read');
    expect(nodeAtOffset(root, readOffset)).toBe(readPath[readPath.length - 1]);
    expect(readPath.find((node) => node.kind === 'scopeClause')?.attrs?.variable).toBe('action');
    expect(isInsideStringOrComment(doc.tokens, readOffset)).toBe(true);

    const conditionStart = text.indexOf('when');
    const conditionPrincipal = text.indexOf('principal', conditionStart);
    expect(nodePathAtOffset(root, conditionPrincipal).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
      'expression',
      'binary',
      'attribute',
      'identifier',
    ]);
    expect(nodeAtOffset(root, conditionPrincipal)?.attrs?.name).toBe('principal');

    const departmentOffset = text.indexOf('department');
    const departmentPath = nodePathAtOffset(root, departmentOffset);
    expect(departmentPath.map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
      'expression',
      'binary',
      'attribute',
    ]);
    expect(departmentPath[departmentPath.length - 1]?.attrs?.name).toBe('department');

    expect(nodePathAtOffset(root, conditionStart).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
    ]);
    // The cursor before the semicolon is still at the end of the condition;
    // after it, only the policy (inclusive end) remains.
    expect(nodePathAtOffset(root, text.length - 1).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
    ]);
    expect(nodePathAtOffset(root, text.length).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
    ]);
    expect(nodePathAtOffset(root, -1)).toEqual([]);
    expect(nodePathAtOffset(root, text.length + 5)).toEqual([]);
    expect(nodeAtOffset(root, -1)).toBeUndefined();

    expect(spanContainsOffset({ start: 2, end: 5 }, 1)).toBe(false);
    expect(spanContainsOffset({ start: 2, end: 5 }, 2)).toBe(true);
    expect(spanContainsOffset({ start: 2, end: 5 }, 5)).toBe(true);
    expect(spanContainsOffset({ start: 2, end: 5 }, 6)).toBe(false);

    expect(nodesOf(doc, 'scopeClause')).toHaveLength(3);
    expect(nodesOf(doc, 'expression')).toHaveLength(1);
    expect(nodesOf(doc, 'attribute').map((node) => node.attrs?.name)).toEqual(['department']);
    expect(nodesOf(doc, 'policy')).toEqual([findFirstNode(root, 'policy')]);
    expect(findAllNodes(root).length).toBeGreaterThan(10);
    expect(findAllNodes(root, [])).toEqual([]);
    expect(findFirstNode(root, ['attribute'])).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'department' },
    });

    const visited: string[] = [];
    walkNodes(root, (node, depth) => {
      visited.push(`${depth}:${node.kind}`);
    });
    expect(visited[0]).toBe('0:policySet');
    expect(visited[1]).toBe('1:policy');
    expect(visited).toContain('5:attribute');

    const withoutScopeChildren: string[] = [];
    walkNodes(root, (node) => {
      withoutScopeChildren.push(node.kind);
      if (node.kind === 'scope') return false;
      return undefined;
    });
    expect(withoutScopeChildren).not.toContain('scopeClause');
    expect(withoutScopeChildren).toContain('condition');
  });

  it('keeps a trailing-dot expression addressable at end of input', () => {
    const incomplete = 'permit(principal, action, resource) when { principal.';
    const doc = parsePolicySet(incomplete);
    expect(doc.errors.length).toBeGreaterThan(0);
    const path = nodePathAtOffset(doc.root, incomplete.length);
    expect(path.map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'condition',
      'expression',
      'attribute',
    ]);
    expect(path[path.length - 1]?.attrs?.name).toBe('');
    expect(path[path.length - 1]?.children[0]).toMatchObject({
      kind: 'identifier',
      attrs: { name: 'principal' },
    });
    expectWellFormed(doc);
  });

  it('exposes incomplete action UID prefixes in scopes for completion', () => {
    const text = 'permit(principal, action == App::Action::';
    const doc = parsePolicySet(text);
    expect(errorCodes(doc)).toEqual([
      'expected-uid-string',
      'unclosed-delimiter',
      'missing-semicolon',
    ]);
    const uid = findNode(doc, 'actionUid');
    expect(uid.attrs).toEqual({
      actionType: 'App::Action',
      id: '',
      namespace: 'App',
      incomplete: true,
    });
    expect(uid.span).toEqual({ start: text.indexOf('App::Action::'), end: text.length });
    expect(uid.children[0]).toMatchObject({
      kind: 'string',
      text: '',
      span: { start: text.length, end: text.length },
      attrs: { value: '' },
    });
    const clause = findNode(doc, 'scopeClause', (node) => node.attrs?.variable === 'action');
    expect(clause.attrs).toEqual({
      variable: 'action',
      operator: '==',
      actionType: 'App::Action',
      uid: 'App::Action::',
    });
    expect(clause.attrs?.actionId).toBeUndefined();
    expect(nodePathAtOffset(doc.root, text.length).map((node) => node.kind)).toEqual([
      'policySet',
      'policy',
      'scope',
      'scopeClause',
      'actionUid',
      'string',
    ]);
    expectWellFormed(doc);
  });
});

const SCHEMA = String.raw`// Shared Cedar schema
@doc("common context")
type Ctx = {
  request: { id: String, path?: String },
  color?: Color,
};

entity Group;
entity Device, Session;
entity User in [Group] {
  @doc("display name") name: String,
  age?: Long,
  tags: Set<String>,
  profile: { city: String, address?: { zip?: String } },
} tags String;

entity Color enum ["red", "green", "blue"];
entity Asset = { owner: User, labels?: Set<String> } tags Set<{ key: String }>;
external entity Folder;

namespace App {
  @doc("app actions")
  action "read", "write"
    in [Action::"admin"]
    appliesTo {
      principal: [User, Team],
      resource: [Asset, Folder],
      context: Ctx,
    };
  action "admin";
  action "ping" appliesTo { principal: User, resource: User, context: {} };
  external action "legacy";
  entity Team;
  entity Badge in [Group];
  type Local = { nested: { ok?: Bool }, values: Set<Long> };
}

@doc("nested namespace")
namespace Other::Nested {
  entity Thing;
}
`;

describe('Cedar schema CST', () => {
  it('parses namespaces, declarations, annotations, and nested types into spans', () => {
    const doc = parseSchema(SCHEMA);
    expect(doc.kind).toBe('schema');
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);
    const { root } = doc;

    expect(root.children.map((child) => child.kind)).toEqual([
      'commonTypeDecl',
      'entityDecl',
      'entityDecl',
      'entityDecl',
      'entityDecl',
      'entityDecl',
      'entityDecl',
      'namespace',
      'namespace',
    ]);

    const namespaces = nodesOf(doc, 'namespace');
    expect(namespaces.map((node) => node.attrs?.name)).toEqual(['App', 'Other::Nested']);
    const app = namespaces[0]!;
    expect(app.span).toEqual(
      spanOf(
        SCHEMA,
        `namespace App {
  @doc("app actions")
  action "read", "write"
    in [Action::"admin"]
    appliesTo {
      principal: [User, Team],
      resource: [Asset, Folder],
      context: Ctx,
    };
  action "admin";
  action "ping" appliesTo { principal: User, resource: User, context: {} };
  external action "legacy";
  entity Team;
  entity Badge in [Group];
  type Local = { nested: { ok?: Bool }, values: Set<Long> };
}`,
      ),
    );
    expect(app.children.map((child) => child.kind)).toEqual([
      'actionDecl',
      'actionDecl',
      'actionDecl',
      'actionDecl',
      'entityDecl',
      'entityDecl',
      'commonTypeDecl',
    ]);
    expect(app.text.startsWith('namespace App {')).toBe(true);
    expect(app.text.endsWith('}')).toBe(true);

    const nested = namespaces[1]!;
    expect(nested.span.start).toBe(SCHEMA.indexOf('@doc("nested namespace")'));
    expect(nested.span).toEqual(
      spanOf(
        SCHEMA,
        `@doc("nested namespace")
namespace Other::Nested {
  entity Thing;
}`,
      ),
    );
    expect(nested.children.map((child) => child.kind)).toEqual(['annotation', 'entityDecl']);

    // Declared names expose both written and namespace-qualified forms with spans.
    const entityNames = nodesOf(doc, 'entityName');
    expect(entityNames.map((node) => [node.attrs?.name, node.attrs?.qualifiedName])).toEqual([
      ['Group', 'Group'],
      ['Device', 'Device'],
      ['Session', 'Session'],
      ['User', 'User'],
      ['Color', 'Color'],
      ['Asset', 'Asset'],
      ['Folder', 'Folder'],
      ['Team', 'App::Team'],
      ['Badge', 'App::Badge'],
      ['Thing', 'Other::Nested::Thing'],
    ]);
    for (const node of entityNames) {
      expect(SCHEMA.slice(node.span.start, node.span.end)).toBe(node.text);
      expect(node.text).toBe(node.attrs?.name);
    }
    expect(
      findNode(doc, 'entityName', (node) => node.attrs?.qualifiedName === 'App::Team').text,
    ).toBe('Team');

    const actionIds = nodesOf(doc, 'actionId');
    expect(actionIds.map((node) => node.attrs?.value)).toEqual([
      'read',
      'write',
      'admin',
      'ping',
      'legacy',
    ]);
    expect(actionIds.map((node) => node.attrs?.actionType)).toEqual([
      'App::Action',
      'App::Action',
      'App::Action',
      'App::Action',
      'App::Action',
    ]);
    expect(actionIds[0]!.span).toEqual(spanOf(SCHEMA, '"read"'));
    expect(SCHEMA.slice(actionIds[3]!.span.start, actionIds[3]!.span.end)).toBe('"ping"');

    const identifiers = nodesOf(doc, 'identifier');
    expect(identifiers.map((node) => [node.attrs?.name, node.attrs?.qualifiedName])).toEqual([
      ['Ctx', 'Ctx'],
      ['Local', 'App::Local'],
    ]);
    expect(identifiers[0]!.span).toEqual(spanOf(SCHEMA, 'Ctx', 0));

    const annotations = nodesOf(doc, 'annotation');
    expect(annotations.map((node) => [node.attrs?.name, node.attrs?.value])).toEqual([
      ['doc', 'common context'],
      ['doc', 'display name'],
      ['doc', 'app actions'],
      ['doc', 'nested namespace'],
    ]);
    for (const annotation of annotations) {
      const value = annotation.children[0]!;
      expect(value.kind).toBe('string');
      expect(value.attrs?.value).toBe(annotation.attrs?.value);
      expect(SCHEMA.slice(value.span.start, value.span.end)).toBe(`"${annotation.attrs?.value}"`);
    }

    // Comments stay lexical only.
    expect(doc.tokens[0]).toMatchObject({ kind: 'comment', text: '// Shared Cedar schema' });
    expect(nodesOf(doc, 'comment')).toEqual([]);
  });

  it('parses entity declarations: membership, shape, optional/annotated attributes, enum, tags, external', () => {
    const doc = parseSchema(SCHEMA);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);

    const group = withAttr(doc, 'entityDecl', 'names', 'Group');
    expect(group.children.map((child) => child.kind)).toEqual(['entityName']);
    expect(group.span).toEqual(spanOf(SCHEMA, 'entity Group;'));

    const multi = withAttr(doc, 'entityDecl', 'names', 'Device, Session');
    expect(multi.children.map((child) => child.kind)).toEqual(['entityName', 'entityName']);
    expect(multi.children.map((child) => child.attrs?.qualifiedName)).toEqual([
      'Device',
      'Session',
    ]);
    expect(multi.span).toEqual(spanOf(SCHEMA, 'entity Device, Session;'));

    const user = withAttr(doc, 'entityDecl', 'names', 'User');
    expect(user.children.map((child) => child.kind)).toEqual([
      'entityName',
      'memberOf',
      'recordType',
      'tagsType',
    ]);
    expect(user.attrs?.namespace).toBeUndefined();
    expect(user.text.endsWith('} tags String;')).toBe(true);

    const userMemberOf = user.children[1]!;
    expect(userMemberOf).toMatchObject({
      kind: 'memberOf',
      attrs: { target: 'entity' },
      text: 'in [Group]',
      span: spanOf(SCHEMA, 'in [Group]'),
    });
    expect(userMemberOf.children.map((child) => child.kind)).toEqual(['entityRef']);
    expect(userMemberOf.children[0]).toMatchObject({
      kind: 'entityRef',
      attrs: { name: 'Group', entityType: 'Group' },
      span: spanOf(SCHEMA, 'Group', 1),
    });

    const shape = user.children[2]!;
    expect(shape.kind).toBe('recordType');
    expect(shape.children.map((child) => child.attrs?.name)).toEqual([
      'name',
      'age',
      'tags',
      'profile',
    ]);

    const nameAttr = shape.children[0]!;
    expect(nameAttr.kind).toBe('attribute');
    expect(nameAttr.attrs).toEqual({ name: 'name' });
    expect(nameAttr.span).toEqual(spanOf(SCHEMA, '@doc("display name") name: String'));
    expect(nameAttr.children.map((child) => child.kind)).toEqual(['annotation', 'typeRef']);
    expect(nameAttr.children[0]).toMatchObject({
      kind: 'annotation',
      attrs: { name: 'doc', value: 'display name' },
    });
    expect(nameAttr.children[1]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'String' },
      span: spanOf(SCHEMA, 'String', 2),
    });

    const ageAttr = shape.children[1]!;
    expect(ageAttr.attrs).toEqual({ name: 'age', optional: true });
    expect(ageAttr.children.map((child) => child.kind)).toEqual(['typeRef']);
    expect(ageAttr.children[0]!.attrs?.name).toBe('Long');
    expect(ageAttr.text).toBe('age?: Long');

    const tagsAttr = shape.children[2]!;
    expect(tagsAttr.children.map((child) => child.kind)).toEqual(['setType']);
    expect(tagsAttr.children[0]!.attrs).toEqual({ name: 'Set' });
    expect(tagsAttr.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'String' },
    });
    expect(tagsAttr.text).toBe('tags: Set<String>');

    const profileAttr = shape.children[3]!;
    expect(profileAttr.children.map((child) => child.kind)).toEqual(['recordType']);
    const profile = profileAttr.children[0]!;
    expect(profile.children.map((child) => child.attrs?.name)).toEqual(['city', 'address']);
    expect(profile.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'String' },
    });
    const addressAttr = profile.children[1]!;
    expect(addressAttr.attrs).toEqual({ name: 'address', optional: true });
    const address = addressAttr.children[0]!;
    expect(address.kind).toBe('recordType');
    expect(address.children.map((child) => child.attrs?.name)).toEqual(['zip']);
    expect(address.children[0]!.attrs).toEqual({ name: 'zip', optional: true });
    expect(address.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'String' },
    });

    const userTags = user.children[3]!;
    expect(userTags).toMatchObject({
      kind: 'tagsType',
      text: 'tags String',
      span: spanOf(SCHEMA, 'tags String', 0),
    });
    expect(userTags.children.map((child) => child.kind)).toEqual(['typeRef']);
    expect(userTags.children[0]!.attrs?.name).toBe('String');

    // enum values are string children with literal spans.
    const color = withAttr(doc, 'entityDecl', 'names', 'Color');
    expect(color.children.map((child) => child.kind)).toEqual(['entityName', 'enumList']);
    const enumList = color.children[1]!;
    expect(enumList.span).toEqual(spanOf(SCHEMA, 'enum ["red", "green", "blue"]'));
    expect(enumList.children.map((child) => child.kind)).toEqual(['string', 'string', 'string']);
    expect(enumList.children.map((child) => child.attrs?.value)).toEqual(['red', 'green', 'blue']);
    expect(enumList.children[2]!.span).toEqual(spanOf(SCHEMA, '"blue"'));
    expect(enumList.text).toBe('enum ["red", "green", "blue"]');

    // `=` shape followed by a tags type.
    const asset = withAttr(doc, 'entityDecl', 'names', 'Asset');
    expect(asset.children.map((child) => child.kind)).toEqual([
      'entityName',
      'recordType',
      'tagsType',
    ]);
    expect(asset.text.startsWith('entity Asset = {')).toBe(true);
    const assetShape = asset.children[1]!;
    expect(assetShape.children.map((child) => child.attrs?.name)).toEqual(['owner', 'labels']);
    expect(assetShape.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'User' },
    });
    expect(assetShape.children[1]!.attrs).toEqual({ name: 'labels', optional: true });
    expect(assetShape.children[1]!.children[0]).toMatchObject({ kind: 'setType' });
    const assetTags = asset.children[2]!;
    expect(assetTags.children[0]!.kind).toBe('setType');
    expect(assetTags.children[0]!.children[0]!.kind).toBe('recordType');
    expect(assetTags.children[0]!.children[0]!.children[0]).toMatchObject({
      kind: 'attribute',
      attrs: { name: 'key' },
    });
    expect(assetTags.children[0]!.children[0]!.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'String' },
    });

    const folder = withAttr(doc, 'entityDecl', 'names', 'Folder');
    expect(folder.attrs).toEqual({ names: 'Folder', external: true });
    expect(folder.span).toEqual(spanOf(SCHEMA, 'external entity Folder;'));
    expect(folder.children.map((child) => child.kind)).toEqual(['entityName']);

    // Namespaced entity declarations carry namespace-qualified names.
    const team = withAttr(doc, 'entityDecl', 'names', 'Team');
    expect(team.attrs).toEqual({ names: 'Team', namespace: 'App' });
    expect(team.children[0]).toMatchObject({
      kind: 'entityName',
      attrs: { name: 'Team', qualifiedName: 'App::Team' },
    });
    const namespacedBadge = findNode(
      doc,
      'entityDecl',
      (node) => node.attrs?.names === 'Badge' && node.attrs?.namespace === 'App',
    );
    expect(namespacedBadge.attrs).toEqual({ names: 'Badge', namespace: 'App' });
    expect(namespacedBadge.children.map((child) => child.kind)).toEqual(['entityName', 'memberOf']);
    expect(namespacedBadge.children[1]).toMatchObject({
      kind: 'memberOf',
      attrs: { target: 'entity' },
    });
  });

  it('parses action declarations: multi ids, action refs, appliesTo lists/context, external, annotations', () => {
    const doc = parseSchema(SCHEMA);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);

    const declarations = nodesOf(doc, 'actionDecl');
    expect(declarations.map((node) => node.attrs?.ids)).toEqual([
      'read, write',
      'admin',
      'ping',
      'legacy',
    ]);
    expect(declarations.map((node) => node.attrs?.actionType)).toEqual([
      'App::Action',
      'App::Action',
      'App::Action',
      'App::Action',
    ]);
    expect(declarations.map((node) => node.attrs?.namespace)).toEqual(['App', 'App', 'App', 'App']);

    const readWrite = declarations[0]!;
    expect(readWrite.attrs?.external).toBeUndefined();
    expect(readWrite.children.map((child) => child.kind)).toEqual([
      'annotation',
      'actionId',
      'actionId',
      'memberOf',
      'appliesTo',
    ]);
    expect(readWrite.span.start).toBe(SCHEMA.indexOf('@doc("app actions")'));
    expect(readWrite.span.end).toBe(SCHEMA.indexOf(';', SCHEMA.indexOf('context: Ctx')) + 1);
    expect(readWrite.children[0]).toMatchObject({
      kind: 'annotation',
      attrs: { name: 'doc', value: 'app actions' },
    });
    expect(readWrite.children[1]).toMatchObject({
      kind: 'actionId',
      text: '"read"',
      span: spanOf(SCHEMA, '"read"'),
      attrs: { value: 'read', actionType: 'App::Action' },
    });

    const memberOf = readWrite.children[3]!;
    expect(memberOf).toMatchObject({
      kind: 'memberOf',
      attrs: { target: 'action' },
      text: 'in [Action::"admin"]',
    });
    expect(memberOf.children.map((child) => child.kind)).toEqual(['actionRef']);
    const actionRef = memberOf.children[0]!;
    expect(actionRef).toMatchObject({
      kind: 'actionRef',
      attrs: { actionType: 'App::Action', writtenType: 'Action', id: 'admin' },
      span: spanOf(SCHEMA, 'Action::"admin"'),
    });
    expect(actionRef.children.map((child) => child.kind)).toEqual(['string']);
    expect(actionRef.children[0]).toMatchObject({
      text: '"admin"',
      span: spanOf(SCHEMA, '"admin"'),
      attrs: { value: 'admin' },
    });

    const appliesTo = readWrite.children[4]!;
    expect(appliesTo.kind).toBe('appliesTo');
    expect(appliesTo.text.startsWith('appliesTo {')).toBe(true);
    expect(appliesTo.text.endsWith('}')).toBe(true);
    expect(appliesTo.children.map((child) => child.kind)).toEqual([
      'principalTypes',
      'resourceTypes',
      'contextType',
    ]);
    const [principalTypes, resourceTypes, contextType] = appliesTo.children as [
      CedarNode,
      CedarNode,
      CedarNode,
    ];
    expect(principalTypes.children.map((child) => child.kind)).toEqual(['entityRef', 'entityRef']);
    expect(principalTypes.children.map((child) => child.attrs?.name)).toEqual(['User', 'Team']);
    expect(principalTypes.span).toEqual(spanOf(SCHEMA, 'principal: [User, Team]'));
    expect(resourceTypes.children.map((child) => child.attrs?.name)).toEqual(['Asset', 'Folder']);
    expect(resourceTypes.span).toEqual(spanOf(SCHEMA, 'resource: [Asset, Folder]'));
    expect(contextType.children.map((child) => child.kind)).toEqual(['typeRef']);
    expect(contextType.children[0]!.attrs?.name).toBe('Ctx');
    expect(contextType.span).toEqual(spanOf(SCHEMA, 'context: Ctx'));
    expect(appliesTo.span).toEqual(
      spanOf(
        SCHEMA,
        `appliesTo {
      principal: [User, Team],
      resource: [Asset, Folder],
      context: Ctx,
    }`,
      ),
    );

    const ping = declarations[2]!;
    expect(ping.children.map((child) => child.kind)).toEqual(['actionId', 'appliesTo']);
    const pingAppliesTo = ping.children[1]!;
    expect(pingAppliesTo.children.map((child) => child.kind)).toEqual([
      'principalTypes',
      'resourceTypes',
      'contextType',
    ]);
    expect(pingAppliesTo.children[0]!.children.map((child) => child.attrs?.name)).toEqual(['User']);
    expect(pingAppliesTo.children[1]!.children.map((child) => child.attrs?.name)).toEqual(['User']);
    expect(pingAppliesTo.children[2]!.children[0]).toMatchObject({
      kind: 'recordType',
      children: [],
      text: '{}',
    });

    const legacy = declarations[3]!;
    expect(legacy.attrs).toEqual({
      ids: 'legacy',
      actionType: 'App::Action',
      namespace: 'App',
      external: true,
    });
    expect(legacy.children.map((child) => child.kind)).toEqual(['actionId']);
    expect(legacy.span).toEqual(spanOf(SCHEMA, 'external action "legacy";'));

    expect(nodesOf(doc, 'actionRef').map((node) => node.attrs)).toEqual([
      { actionType: 'App::Action', writtenType: 'Action', id: 'admin' },
    ]);
    expect(nodesOf(doc, 'memberOf').map((node) => node.attrs?.target)).toEqual([
      'entity',
      'action',
      'entity',
    ]);

    // Cedar also accepts bare identifier action ids, including keyword-like ones.
    const bareIds = parseSchema('action appliesTo; action entity;');
    expect(bareIds.errors).toEqual([]);
    expect(nodesOf(bareIds, 'actionDecl').map((node) => node.attrs?.ids)).toEqual([
      'appliesTo',
      'entity',
    ]);
    expect(nodesOf(bareIds, 'appliesTo')).toEqual([]);
    expectWellFormed(bareIds);
  });

  it('parses bare action references (identifiers and quoted names) without false errors', () => {
    const text =
      'namespace App { action "g", "g g"; action "r" in [g, "g g", App::Action::"g", B::Action::"w"]; }';
    const doc = parseSchema(text);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);

    const memberOf = nodesOf(doc, 'memberOf')[0]!;
    expect(memberOf.attrs).toEqual({ target: 'action' });
    expect(memberOf.children.map((child) => child.kind)).toEqual([
      'actionRef',
      'actionRef',
      'actionRef',
      'actionRef',
    ]);
    // Bare refs record the resolved-current-namespace guess plus the written
    // `name`; typed refs keep their previous `actionType`/`writtenType`/`id`.
    expect(memberOf.children.map((child) => child.attrs)).toEqual([
      { actionType: 'App::Action', writtenType: 'Action', id: 'g', name: 'g' },
      { actionType: 'App::Action', writtenType: 'Action', id: 'g g', name: 'g g' },
      { actionType: 'App::Action', writtenType: 'App::Action', id: 'g' },
      { actionType: 'B::Action', writtenType: 'B::Action', id: 'w' },
    ]);
    expect(memberOf.children[0]!.children).toEqual([]);
    expect(memberOf.children[1]!.children.map((child) => child.kind)).toEqual(['string']);
    expect(memberOf.children[1]!.children[0]!.attrs?.value).toBe('g g');
    const quotedRefStart = text.indexOf('"g g"', text.indexOf('"g g"') + 1);
    expect(memberOf.children[1]!.span).toEqual({
      start: quotedRefStart,
      end: quotedRefStart + '"g g"'.length,
    });
    expect(memberOf.children[2]!.span).toEqual(spanOf(text, 'App::Action::"g"'));
    expect(memberOf.children[3]!.span).toEqual(spanOf(text, 'B::Action::"w"'));

    // Bare refs in the root namespace resolve to root `Action`.
    const root = parseSchema('action "read"; action "r" in [read, "read"]; action "s" in read;');
    expect(root.errors).toEqual([]);
    expectWellFormed(root);
    expect(nodesOf(root, 'actionRef').map((node) => node.attrs)).toEqual([
      { actionType: 'Action', writtenType: 'Action', id: 'read', name: 'read' },
      { actionType: 'Action', writtenType: 'Action', id: 'read', name: 'read' },
      { actionType: 'Action', writtenType: 'Action', id: 'read', name: 'read' },
    ]);

    // The quoted form is a complete `Name` reference, not a missing type prefix.
    const quotedOnly = parseSchema('namespace App { action "read"; action "w" in ["read"]; }');
    expect(quotedOnly.errors).toEqual([]);
    expect(nodesOf(quotedOnly, 'actionRef')[0]!.attrs).toEqual({
      actionType: 'App::Action',
      writtenType: 'Action',
      id: 'read',
      name: 'read',
    });
    expectWellFormed(quotedOnly);
  });

  it('supports Cedar keyword names for entities, attributes, and type references', () => {
    const text =
      'entity action; entity entity; entity type; entity namespace; entity external; ' +
      'entity E { action: action, entity?: entity, type: type, namespace: namespace, external: external };';
    const doc = parseSchema(text);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);
    expect(nodesOf(doc, 'entityName').map((node) => node.attrs?.name)).toEqual([
      'action',
      'entity',
      'type',
      'namespace',
      'external',
      'E',
    ]);
    const shape = withAttr(doc, 'entityDecl', 'names', 'E').children[1]!;
    expect(shape.kind).toBe('recordType');
    expect(
      shape.children.map((child) => [
        child.attrs?.name,
        child.attrs?.optional,
        child.children[0]?.attrs?.name,
      ]),
    ).toEqual([
      ['action', undefined, 'action'],
      ['entity', true, 'entity'],
      ['type', undefined, 'type'],
      ['namespace', undefined, 'namespace'],
      ['external', undefined, 'external'],
    ]);
  });

  it('parses common types, nested namespace declarations, and exposes namespace/annotation context', () => {
    const doc = parseSchema(SCHEMA);
    expect(doc.errors).toEqual([]);
    expectWellFormed(doc);

    const ctx = withAttr(doc, 'commonTypeDecl', 'name', 'Ctx');
    expect(ctx.attrs).toEqual({ name: 'Ctx', qualifiedName: 'Ctx' });
    expect(ctx.span).toEqual(
      spanOf(
        SCHEMA,
        `@doc("common context")
type Ctx = {
  request: { id: String, path?: String },
  color?: Color,
};`,
      ),
    );
    expect(ctx.children.map((child) => child.kind)).toEqual([
      'annotation',
      'identifier',
      'recordType',
    ]);
    const ctxShape = ctx.children[2]!;
    expect(ctxShape.children.map((child) => child.attrs?.name)).toEqual(['request', 'color']);
    expect(ctxShape.children[0]!.children[0]!.kind).toBe('recordType');
    expect(ctxShape.children[0]!.children[0]!.children.map((child) => child.attrs?.name)).toEqual([
      'id',
      'path',
    ]);
    expect(ctxShape.children[0]!.children[0]!.children[1]!.attrs).toEqual({
      name: 'path',
      optional: true,
    });
    expect(ctxShape.children[1]!.attrs).toEqual({ name: 'color', optional: true });
    expect(ctxShape.children[1]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'Color' },
    });

    const local = withAttr(doc, 'commonTypeDecl', 'name', 'Local');
    expect(local.attrs).toEqual({
      name: 'Local',
      qualifiedName: 'App::Local',
      namespace: 'App',
    });
    expect(local.children.map((child) => child.kind)).toEqual(['identifier', 'recordType']);
    expect(local.children[0]!.attrs).toEqual({ name: 'Local', qualifiedName: 'App::Local' });
    const localShape = local.children[1]!;
    expect(localShape.children.map((child) => child.attrs?.name)).toEqual(['nested', 'values']);
    const nestedType = localShape.children[0]!.children[0]!;
    expect(nestedType.kind).toBe('recordType');
    expect(nestedType.children[0]!.attrs).toEqual({ name: 'ok', optional: true });
    expect(nestedType.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'Bool' },
    });
    expect(localShape.children[1]!.children[0]).toMatchObject({ kind: 'setType' });
    expect(localShape.children[1]!.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'Long' },
    });

    const nestedNamespace = withAttr(doc, 'namespace', 'name', 'Other::Nested');
    const thing = nestedNamespace.children[1]!;
    expect(thing.attrs).toEqual({ names: 'Thing', namespace: 'Other::Nested' });
    expect(thing.children[0]).toMatchObject({
      kind: 'entityName',
      attrs: { name: 'Thing', qualifiedName: 'Other::Nested::Thing' },
    });

    // Current namespace at an offset is the nearest `namespace` ancestor.
    const readOffset = SCHEMA.indexOf('"read"') + 2;
    const readPath = nodePathAtOffset(doc.root, readOffset);
    expect(readPath.map((node) => node.kind)).toEqual([
      'schema',
      'namespace',
      'actionDecl',
      'actionId',
    ]);
    expect(readPath.find((node) => node.kind === 'namespace')?.attrs?.name).toBe('App');

    const rootUserOffset = SCHEMA.indexOf('entity User in') + 'entity '.length + 1;
    const rootUserPath = nodePathAtOffset(doc.root, rootUserOffset);
    expect(rootUserPath.map((node) => node.kind)).toEqual(['schema', 'entityDecl', 'entityName']);
    expect(rootUserPath.find((node) => node.kind === 'namespace')).toBeUndefined();

    const annotationArgOffset = SCHEMA.indexOf('nested namespace');
    const annotationPath = nodePathAtOffset(doc.root, annotationArgOffset);
    expect(annotationPath.map((node) => node.kind)).toEqual([
      'schema',
      'namespace',
      'annotation',
      'string',
    ]);
    expect(annotationPath[1]?.attrs?.name).toBe('Other::Nested');
    expect(annotationPath[2]?.attrs).toEqual({ name: 'doc', value: 'nested namespace' });
    expect(annotationPath[3]?.span).toEqual(annotationPath[2]?.children[0]?.span);
    expect(isInsideStringOrComment(doc.tokens, annotationArgOffset)).toBe(true);
    expect(nodePathAtOffset(doc.root, SCHEMA.indexOf('namespace Other::Nested') + 2)[0]?.kind).toBe(
      'schema',
    );
    expect(
      nodePathAtOffset(doc.root, SCHEMA.indexOf('Other::Nested')).map((node) => node.kind),
    ).toEqual(['schema', 'namespace']);
  });

  it('recovers from unclosed records/namespaces, missing semicolons, and missing list/delimiter tokens', () => {
    const unclosed = parseSchema('namespace App { entity User { name: String');
    expect(errorCodes(unclosed)).toEqual([
      'unclosed-delimiter',
      'missing-semicolon',
      'unclosed-delimiter',
    ]);
    expect(unclosed.root.children.map((child) => child.kind)).toEqual(['namespace']);
    const unclosedNamespace = unclosed.root.children[0]!;
    expect(unclosedNamespace.attrs?.name).toBe('App');
    expect(unclosedNamespace.span).toEqual({ start: 0, end: unclosed.text.length });
    const unclosedEntity = unclosedNamespace.children[0]!;
    expect(unclosedEntity.kind).toBe('entityDecl');
    expect(unclosedEntity.attrs).toEqual({ names: 'User', namespace: 'App' });
    expect(unclosedEntity.span.end).toBe(unclosed.text.length);
    expect(unclosedEntity.children.map((child) => child.kind)).toEqual([
      'entityName',
      'recordType',
    ]);
    const unclosedRecord = unclosedEntity.children[1]!;
    expect(unclosedRecord.children.map((child) => child.attrs?.name)).toEqual(['name']);
    expect(unclosedRecord.children[0]!.children[0]).toMatchObject({
      kind: 'typeRef',
      attrs: { name: 'String' },
    });
    expect(nodePathAtOffset(unclosed.root, unclosed.text.length).map((node) => node.kind)).toEqual([
      'schema',
      'namespace',
      'entityDecl',
      'recordType',
      'attribute',
      'typeRef',
    ]);
    expectWellFormed(unclosed);

    // A missing `}` before the next declaration closes the record and lets both entities parse.
    const missingBrace = parseSchema('entity User { name: String entity Team;');
    const teamStart = missingBrace.text.indexOf('entity Team');
    expect(errorCodes(missingBrace)).toEqual(['unclosed-delimiter', 'missing-semicolon']);
    expect(missingBrace.errors.map((error) => error.span)).toEqual([
      { start: teamStart, end: teamStart },
      { start: teamStart, end: teamStart },
    ]);
    expect(
      nodesOf(missingBrace, 'entityDecl').map((node) => [node.attrs?.names, node.span.end]),
    ).toEqual([
      ['User', teamStart],
      ['Team', missingBrace.text.length],
    ]);
    expect(findNode(missingBrace, 'recordType').text).toBe('{ name: String ');
    expectWellFormed(missingBrace);

    // Missing `}` but present `;`: the next entity still parses; namespace closes normally.
    const missingBraceWithSemicolon = parseSchema(
      'namespace App { entity User { name: String } entity Team; }',
    );
    expect(errorCodes(missingBraceWithSemicolon)).toEqual(['missing-semicolon']);
    expect(
      nodesOf(missingBraceWithSemicolon, 'entityDecl').map((node) => node.attrs?.names),
    ).toEqual(['User', 'Team']);
    expect(missingBraceWithSemicolon.errors[0]!.span).toEqual({
      start: missingBraceWithSemicolon.text.indexOf('entity Team'),
      end: missingBraceWithSemicolon.text.indexOf('entity Team'),
    });
    expect(missingBraceWithSemicolon.root.children[0]!.span.end).toBe(
      missingBraceWithSemicolon.text.length,
    );
    expectWellFormed(missingBraceWithSemicolon);

    // Missing attribute type: the attribute survives without a type child.
    const missingType = parseSchema('entity A { name: }');
    expect(errorCodes(missingType)).toEqual(['expected-type', 'missing-semicolon']);
    const missingTypeAttr = findNode(missingType, 'attribute');
    expect(missingTypeAttr.attrs).toEqual({ name: 'name' });
    expect(missingTypeAttr.children).toEqual([]);
    expect(missingTypeAttr.span).toEqual({
      start: 'entity A { '.length,
      end: 'entity A { name: '.length,
    });
    expect(missingTypeAttr.span.end).toBe(missingType.text.indexOf('}'));
    expectWellFormed(missingType);

    // Missing `]` in an appliesTo list: the next field still parses.
    const missingBracket = parseSchema(
      'namespace App { action "a" appliesTo { principal: [User, resource: [Asset] }; entity User; entity Asset; }',
    );
    expect(errorCodes(missingBracket)).toEqual(['unclosed-delimiter', 'expected-token']);
    const appliesTo = findNode(missingBracket, 'appliesTo');
    expect(appliesTo.children.map((child) => child.kind)).toEqual([
      'principalTypes',
      'resourceTypes',
    ]);
    expect(appliesTo.children[0]!.children.map((child) => child.attrs?.name)).toEqual(['User']);
    expect(appliesTo.children[1]!.children.map((child) => child.attrs?.name)).toEqual(['Asset']);
    const resourceStart = missingBracket.text.indexOf('resource:');
    expect(missingBracket.errors[0]!.span).toEqual({
      start: resourceStart,
      end: resourceStart,
    });
    expect(nodesOf(missingBracket, 'entityDecl').map((node) => node.attrs?.names)).toEqual([
      'User',
      'Asset',
    ]);
    expectWellFormed(missingBracket);

    // Extra/missing tokens in lists are reported without throwing.
    const emptyEnum = parseSchema('entity Color enum ["red", ];');
    expect(emptyEnum.errors).toEqual([]);
    expect(nodesOf(emptyEnum, 'enumList')[0]!.children.map((child) => child.attrs?.value)).toEqual([
      'red',
    ]);
    const badEnum = parseSchema('entity Color enum [red, "blue"];');
    expect(errorCodes(badEnum)).toEqual(['expected-string']);
    expect(nodesOf(badEnum, 'enumList')[0]!.children.map((child) => child.kind)).toEqual([
      'error',
      'string',
    ]);
    expectWellFormed(badEnum);
  });

  it('handles unterminated annotations, unknown tokens, and empty documents', () => {
    const text = 'entity A; @doc("oops';
    const doc = parseSchema(text);
    expect(errorCodes(doc)).toEqual([
      'unterminated-string',
      'unclosed-delimiter',
      'expected-declaration',
    ]);
    expect(doc.root.children.map((child) => child.kind)).toEqual(['entityDecl', 'error']);
    const error = doc.root.children[1]!;
    expect(error.children.map((child) => child.kind)).toEqual(['annotation']);
    const annotation = error.children[0]!;
    expect(annotation.attrs).toEqual({ name: 'doc', value: 'oops' });
    expect(annotation.children[0]).toMatchObject({
      kind: 'string',
      text: '"oops',
      attrs: { value: 'oops', unterminated: true },
    });
    const oopsOffset = text.indexOf('oops');
    expect(isInsideStringOrComment(doc.tokens, oopsOffset)).toBe(true);
    expect(nodePathAtOffset(doc.root, oopsOffset).map((node) => node.kind)).toEqual([
      'schema',
      'error',
      'annotation',
      'string',
    ]);
    expect(nodePathAtOffset(doc.root, text.length).map((node) => node.kind)).toEqual([
      'schema',
      'error',
      'annotation',
      'string',
    ]);
    expectWellFormed(doc);

    const junk = parseSchema('namespace App { $ entity A; }');
    expect(errorCodes(junk)).toEqual(['unexpected-token']);
    const app = junk.root.children[0]!;
    expect(app.children.map((child) => child.kind)).toEqual(['error', 'entityDecl']);
    expect(app.children[0]!.text).toBe('$');
    expect(app.children[1]!.attrs).toEqual({ names: 'A', namespace: 'App' });
    expectWellFormed(junk);

    const empty = parseSchema('');
    expect(empty.errors).toEqual([]);
    expect(empty.root.children).toEqual([]);
    expect(empty.root.span).toEqual({ start: 0, end: 0 });
    const commentsOnly = parseSchema('// nothing yet\n');
    expect(commentsOnly.errors).toEqual([]);
    expect(commentsOnly.root.children).toEqual([]);
    expect(commentsOnly.root.span).toEqual({ start: 0, end: commentsOnly.text.length });
    expectWellFormed(commentsOnly);

    const annotationsOnly = parseSchema('@doc("x")');
    expect(errorCodes(annotationsOnly)).toEqual(['expected-declaration']);
    expect(annotationsOnly.root.children[0]).toMatchObject({
      kind: 'error',
      attrs: { message: 'Expected a declaration after annotation' },
    });
    expect(annotationsOnly.root.children[0]!.children.map((child) => child.kind)).toEqual([
      'annotation',
    ]);
    expectWellFormed(annotationsOnly);
  });

  it('reports enum/combination issues and resynchronizes at declaration boundaries', () => {
    const enumWithIn = parseSchema('entity Group; entity A in [Group] enum ["x"];');
    expect(errorCodes(enumWithIn)).toEqual(['unexpected-token']);
    expect(enumWithIn.errors[0]?.message).toBe("Enum entities cannot declare 'in' or a shape");
    expect(findNode(enumWithIn, 'memberOf').children[0]!.attrs?.name).toBe('Group');
    expect(nodesOf(enumWithIn, 'enumList')[0]!.children.map((child) => child.attrs?.value)).toEqual(
      ['x'],
    );
    expectWellFormed(enumWithIn);

    const enumWithShape = parseSchema('entity A { x: String } enum ["y"];');
    expect(errorCodes(enumWithShape)).toEqual(['unexpected-token']);
    expect(nodesOf(enumWithShape, 'enumList')[0]!.children[0]!.attrs?.value).toBe('y');
    expectWellFormed(enumWithShape);

    // An unclosed appliesTo block stops before the next declaration.
    const missingAppliesBrace = parseSchema(
      'namespace App { action "a" appliesTo { principal: User entity User; }',
    );
    expect(errorCodes(missingAppliesBrace)).toEqual([
      'unclosed-delimiter',
      'missing-semicolon',
      'expected-token',
    ]);
    const app = missingAppliesBrace.root.children[0]!;
    expect(app.children.map((node) => node.kind)).toEqual(['actionDecl', 'entityDecl']);
    expect(nodesOf(missingAppliesBrace, 'appliesTo')[0]!.children.map((node) => node.kind)).toEqual(
      ['principalTypes'],
    );
    expect(
      nodesOf(missingAppliesBrace, 'principalTypes')[0]!.children.map((node) => node.attrs?.name),
    ).toEqual(['User']);
    expect(nodesOf(missingAppliesBrace, 'entityName').map((node) => node.attrs?.name)).toEqual([
      'User',
    ]);
    expectWellFormed(missingAppliesBrace);

    // Missing names after commas in entity/action lists still parse the following clauses.
    const entityComma = parseSchema('entity B; entity A, in [B];');
    expect(errorCodes(entityComma)).toEqual(['expected-entity-name']);
    expect(nodesOf(entityComma, 'entityDecl').map((node) => node.attrs?.names)).toEqual(['B', 'A']);
    expect(findNode(entityComma, 'memberOf').children[0]!.attrs?.name).toBe('B');
    expectWellFormed(entityComma);

    const actionComma = parseSchema('namespace App { action "a", in [Action::"b"]; action "b"; }');
    expect(errorCodes(actionComma)).toEqual(['expected-action-id']);
    expect(nodesOf(actionComma, 'actionDecl').map((node) => node.attrs?.ids)).toEqual(['a', 'b']);
    expect(nodesOf(actionComma, 'actionRef')[0]!.attrs?.actionType).toBe('App::Action');
    expectWellFormed(actionComma);

    // A dangling `Action::` in an action reference keeps a zero-width id slot at the cursor.
    const danglingRefText = 'namespace App { action "a" in [Action::';
    const danglingRef = parseSchema(danglingRefText);
    expect(errorCodes(danglingRef)).toEqual([
      'expected-action-id',
      'unclosed-delimiter',
      'missing-semicolon',
      'unclosed-delimiter',
    ]);
    const actionRef = findNode(danglingRef, 'actionRef');
    expect(actionRef.attrs).toEqual({
      actionType: 'App::Action',
      writtenType: 'Action',
      id: '',
      incomplete: true,
    });
    expect(actionRef.children[0]).toMatchObject({
      kind: 'string',
      text: '',
      span: { start: danglingRefText.length, end: danglingRefText.length },
      attrs: { value: '' },
    });
    expect(
      nodePathAtOffset(danglingRef.root, danglingRefText.length).map((node) => node.kind),
    ).toEqual(['schema', 'namespace', 'actionDecl', 'memberOf', 'actionRef', 'string']);
    expectWellFormed(danglingRef);
  });
});

describe('Cedar CST tolerance', () => {
  const nastyInputs = [
    'permit(((((',
    'permit(principal, action, resource) when { ((((((((((',
    'permit(principal, action, resource) when { {a: } };',
    'permit(principal, action, resource) when { [1,,2 } };',
    'permit(principal, action, resource) when { foo(, ) };',
    'permit(principal, action, resource) when { principal. };',
    'permit(principal, action, resource) when { principal..x };',
    'permit(principal, action, resource) when { "unterminated',
    'permit(principal, action, resource) when { /* unterminated',
    'permit(principal, action, resource) when { when }',
    'permit(principal, action, resource) when { principal has };',
    'permit(principal, action, resource) when { principal is };',
    'permit(principal, action, resource) when { principal in };',
    'permit(principal, action, resource) when { ! };',
    'permit(principal, action, resource) when { ip( };',
    'permit(principal, action, resource) when { {a: 1}; };',
    '@@@@',
    'permit @doc',
    '@doc("x" permit(principal, action, resource);',
    'namespace { entity; action; type = ; }',
    'entity in [',
    'action in [',
    'entity A { @ }',
    'action "a" appliesTo {',
    'type T = Set<Set<',
    'namespace App { entity A { x: Set< } }',
    'entity A in [B, , C] tags',
    'entity A enum',
    'action "a", "b" in [Action::"',
    'action "a" appliesTo { principal: [A, resource: : B }',
    'namespace App { namespace }',
    'entity "quoted";',
    'type T = App::;',
    'permit(principal == App::Action::"x", action, resource)',
  ];

  it('never throws and always returns a well-formed partial tree for nasty inputs', () => {
    for (const text of nastyInputs) {
      for (const parse of [parsePolicySet, parseSchema]) {
        const doc = parse(text);
        expect(doc.text, text).toBe(text);
        expect(
          doc.errors.filter((error) => error.code === 'internal-error'),
          text,
        ).toEqual([]);
        expectWellFormed(doc);
      }
    }
  });

  it('survives deterministic pseudo-random token soup', () => {
    const pieces = [
      'permit',
      'forbid',
      'when',
      'unless',
      'principal',
      'action',
      'resource',
      'entity',
      'type',
      'namespace',
      'external',
      '@doc',
      '@',
      '(',
      ')',
      '[',
      ']',
      '{',
      '}',
      ',',
      ':',
      ';',
      '.',
      '::',
      '==',
      '!=',
      '<=',
      '>=',
      '&&',
      '||',
      '+',
      '-',
      '*',
      '!',
      '?',
      '"str"',
      '"unterminated',
      '/* c */',
      '// line\n',
      '1',
      '2.5',
      'App::User::"x"',
      'App::Action::"read"',
      'Set',
      '<',
      '>',
      'appliesTo',
      'enum',
      'tags',
      'in',
      'has',
      'like',
      'is',
    ];
    let seed = 48271;
    const next = (): number => {
      seed = (seed * 48271) % 2147483647;
      return seed;
    };
    for (let round = 0; round < 150; round += 1) {
      const count = 1 + (next() % 24);
      const parts: string[] = [];
      for (let index = 0; index < count; index += 1) {
        parts.push(pieces[next() % pieces.length]!);
      }
      // Alternate spaced and adjacent tokens to exercise lexer boundaries.
      const text = parts.join(next() % 2 === 0 ? '' : ' ');
      for (const parse of [parsePolicySet, parseSchema]) {
        const doc = parse(text);
        expect(
          doc.errors.filter((error) => error.code === 'internal-error'),
          text,
        ).toEqual([]);
        expectWellFormed(doc);
      }
    }
  });
});
