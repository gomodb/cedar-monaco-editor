# Cedar CST/AST foundation

Dependency-free, tolerant lexer + recursive-descent CST for Cedar policy sets
and Cedar textual schemas. It is the syntactic foundation for editor
intelligence (completion, hover, scopes, annotations) and the schema registry;
`cedar-wasm` remains the semantic/validation oracle. Parsing never throws on
malformed or incomplete input: it returns a partial tree plus `CedarParseIssue`
entries with source spans.

```ts
import {
  findAllNodes,
  isInsideStringOrComment,
  nodePathAtOffset,
  parsePolicySet,
  parseSchema,
} from './core/cedar/index.js';

const doc = parsePolicySet(text);
const actionUids = findAllNodes(doc.root, 'actionUid');
const path = nodePathAtOffset(doc.root, cursorOffset); // root -> deepest node
const insideStringOrComment = isInsideStringOrComment(doc.tokens, cursorOffset);
```

## Lexer

- `lexCedar(text): CedarToken[]` — comments included; whitespace excluded.
- `lexCedarWithIssues(text): { tokens, errors }` — also reports unterminated
  strings/block comments.
- Token kinds: `word`, `string`, `number`, `punct`, `comment`, `unknown`.
  Punct includes `( ) [ ] { } , . : ; @ = < > + - * ! ?` and `:: == != <= >= && ||`.
  Qualified names are tokenized as `word` + `::` + `word`; the parser assembles
  qualified names/UDIDs. Action/entity UID types are followed by `::` + `string`.
- `string` tokens carry `value` (decoded; `\n \r \t \b \f \0 \\ \" \' \/ \xHH \uXXXX \u{...}`
  supported; unknown escapes drop the backslash). `number` tokens carry the raw
  text in `value`; `unterminated: true` marks unterminated strings/comments.
  `\xHH` is Cedar's two-digit ASCII hex escape (`0x00`–`0x7F`), not a UTF-8
  byte sequence: cedar-wasm rejects `\x80`–`\xFF`, while tolerant decoding
  keeps its best-effort per-code-unit behavior. Braced `\u{...}` accepts
  1–6 hex digits (Cedar's grammar); longer braced forms are malformed and
  tolerant decoding falls back to best-effort `u{...}`.
  Decoding is shared with schema diagnostics/target matching through
  `strings.ts` (`decodeCedarStringContent`), so the lexer and
  `unescapeCedarString` cannot drift. `strings.ts` also hosts the canonical
  `quoteCedarString` encoder (re-exported from schema-types/actions). It preserves
  JSON's short escapes (`\"`, `\\`, `\b`, `\f`, `\n`, `\r`, `\t`) and astral text,
  re-emits JSON's non-braced `\uXXXX` control escapes as Cedar braced `\u{...}`
  (`U+0000` → `\u{0}`, `U+0001` → `\u{1}`, `U+001F` → `\u{1f}`), and emits
  unpaired surrogates as braced `\u{d800}`–`\u{dfff}` for reversibility (Cedar's
  UTF-8 strings have no such code points, so cedar-wasm rejects them).
- `referenceTokens(text)` in `token-cache.ts` returns non-comment lexer tokens
  through a shared bounded 8-entry text-keyed LRU, so target matching and link
  diagnostics reuse one lex per document.
- `tokenAtOffset(tokens, offset)` returns the token under the cursor. For
  unterminated strings/block comments and line comments, a cursor at the token
  end (EOL/EOF) still counts as inside. `isInsideStringOrComment` wraps this.
- Token spans are half-open `[start, end)` UTF-16 offsets (Monaco offsets).

## Tree helpers

- `nodePathAtOffset(root, offset): CedarNode[]` — ancestors root -> deepest node
  containing `offset`. Node spans are treated as inclusive at the end, so a
  cursor directly after a node is still in it; sibling spans touching at a
  boundary resolve to the later sibling. Offsets outside the root span return `[]`.
- `nodeAtOffset(root, offset)` — deepest node (or `undefined`).
- `findAllNodes(root, kinds?)`, `findFirstNode(root, kinds?)` — pre-order;
  `kinds` is a kind string, array, or Set; omit to match everything.
- `walkNodes(root, visit)` — iterative pre-order; returning `false` skips children.
- `spanContainsOffset(span, offset)` — inclusive-end containment.

Complete nodes are trimmed to their first/last token. Incomplete constructs
extend to the current token boundary (or EOF) so the cursor remains inside the
partial node. Root documents span `[0, text.length)`.

## Policy CST

`parsePolicySet(text): CedarDocument` (`kind: 'policySet'`, root `policySet`,
attrs `{ policyCount }`). Children are `policy` nodes and top-level `error`
nodes for junk outside policies.

| kind | attrs | children |
| --- | --- | --- |
| `policySet` | `policyCount` | `policy`*, `error`* |
| `policy` | `effect` (`permit`/`forbid`, omitted if missing), `terminated` | `annotation`*, `scope`, `condition`* |
| `annotation` | `name`, `value?` | `string` (only when `@name("value")`) |
| `scope` | `clauseCount` | `scopeClause`* |
| `scopeClause` | `variable`, `operator`, `membership?`, `entityType?`, `actionType?`, `actionId?`, `uid?` | see below |
| `condition` | `keyword` (`when`/`unless`) | `expression` (one, if present) |
| `expression` | — | root expression node |
| `binary` | `operator`, `name?` (`has`), `entityType?` (`is`), `membership?` (`is ... in`) | `[left, right]`; `is`: `[left, entityType, rhs?]`; `has`: `[left, identifier\|string]` |
| `unary` | `operator` (`!`/`-`) | `[operand]` |
| `if` | — | `[condition, thenBranch, elseBranch]` (missing branches are `error` nodes) |
| `paren` | — | `[inner]` |
| `attribute` | `name` (empty when missing) | `[target]` |
| `methodCall` | `name` | `[target, ...args]` |
| `call` | `name` | args |
| `entityUid` | `entityType`, `id`, `namespace?`, `incomplete?` | `[string]` (id literal; zero-width synthetic when incomplete) |
| `actionUid` | `actionType`, `id`, `namespace?`, `incomplete?` | `[string]` |
| `templateSlot` | `name` | — |
| `entityType` | `name` | — |
| `string` | `value`, `unterminated?` | — |
| `number` | `value`, `raw` | — |
| `boolean` | `value` | — |
| `identifier` | `name`, `qualified?` | — |
| `set` | `scope?` (membership list) | elements (`actionUid`/`entityUid`/`entityType`/... in scope lists) |
| `record` | — | `recordEntry`*, `error`? |
| `recordEntry` | `name` | `[value]` or `[]` |
| `error` | `message` | — |

Scope clause semantics:

- `operator`: first constraint operator, `'bare' | 'is' | 'in' | '=='`.
  When `is ... in ...` (or `== ... in ...`) is present, `operator` is the first
  operator and `membership: 'in'` is added.
- `entityType`: `is` target type, or the entity UID type of an `==` target.
- `actionType` (also for incomplete UIDs) and `actionId` (only for complete UIDs
  with a quoted id): direct action UID target of `==` or single `in` (not a
  list). `uid` is the target text for `==`/single `in` targets (including
  template slots and incomplete UIDs).
- Children: `entityType` for `is`; `set` for `in [...]`; a UID/templateSlot/
  entityType node for single `in`/`==` targets.
- List membership is represented as `set` with `attrs.scope: true`.

Expression notes:

- Each `condition` wraps its root in an `expression` node; the concrete node
  (`binary`, `unary`, `call`, ...) is `expression.children[0]`.
- Precedence (low -> high): `||`, `&&`, `== != < <= > >= in has like is`,
  `+ -`, `*`, unary `! -`, postfix `.attr` / `.method(args)`, calls, literals.
- `if condition then expression else expression` is parsed as an expression
  (lowest-precedence form); `then`/`else` are expression stop words, while
  keyword-like UID type names such as `then::"x"` remain valid.
- `is` children are `[left, entityType]`, or `[left, entityType, membershipExpr]`
  with `membership: 'in'`.
- Action UID detection: type path's final segment is exactly `Action`
  (`Action`, `App::Action`, `Other::Action`, ...). Everything else is `entityUid`.
- Keyword-like type names in UIDs (`when::"x"`, `permit::"x"`, `forbid::"x"`,
  `unless::"x"`) are valid Cedar and are parsed as UIDs, not as policy
  boundaries.
- `has` accepts an identifier or string attribute name; `attrs.name` is decoded.
- UID id literals are child `string` nodes with `.span` covering the quoted
  literal and `.attrs.value` decoded. `Action::""` is a valid empty id.
- Incomplete UID prefixes (`Action::` or `App::Action::` with no quoted id)
  become `actionUid`/`entityUid` with `incomplete: true`, `id: ''`, and a
  zero-width `string` child at the cursor (EOF or next token).
- A trailing dot (`principal.`) produces an `attribute` with `name: ''` ending at
  the cursor.

## Schema CST

`parseSchema(text): CedarDocument` (`kind: 'schema'`, root `schema`, span
`[0, text.length)`, children: annotations/declarations/namespaces/errors).
`namespace` spans cover their declarations and carry the full name (nested
namespaces, though invalid in Cedar, are combined as `A::B`). Declarations carry
`namespace` only when non-root.

| kind | attrs | children |
| --- | --- | --- |
| `namespace` | `name` | `annotation`*, declarations, `error`* |
| `entityDecl` | `names` (`"A, B"`), `namespace?`, `external?` | `annotation`*, `entityName`+, `memberOf`?, shape `recordType`?, `enumList`?, `tagsType`? |
| `entityName` | `name`, `qualifiedName` | — |
| `actionDecl` | `ids` (`"read, write"`), `actionType`, `namespace?`, `external?` | `annotation`*, `actionId`+, `memberOf`?, `appliesTo`? |
| `actionId` | `value`, `actionType` | — (span covers the quoted/bare id literal) |
| `commonTypeDecl` | `name`, `qualifiedName`, `namespace?` | `annotation`*, `identifier`, type |
| `annotation` | `name`, `value?` | `string` (argument) |
| `recordType` | — | `attribute`*, `error`? |
| `attribute` | `name`, `optional?` | `annotation`*, type node |
| `setType` | `name` (`Set`) | `[type]` |
| `typeRef` | `name` (as written, may be qualified) | — |
| `enumList` | — | `string`*, `error`? |
| `tagsType` | — | `[type]` |
| `memberOf` | `target`: `'entity'`/`'action'` | `entityRef`* or `actionRef`* |
| `appliesTo` | — | `principalTypes`?, `resourceTypes`?, `contextType`?, `error`* |
| `principalTypes` / `resourceTypes` | — | `entityRef`* |
| `contextType` | — | `[type]` |
| `actionRef` | `actionType` (resolved/current-namespace guess), `writtenType`, `id?`, `name?`, `incomplete?` | `[string]` (typed/bare-string id literal or zero-width synthetic); none for a bare identifier |
| `entityRef` | `name`, `entityType` (both as written; aliases) | — |
| `identifier` | `name`, `qualifiedName` (common type name) | — |
| `string` | `value`, `unterminated?` | — |
| `error` | `message` | annotations when the error covers an annotation-only prefix |

Schema notes:

- Supported declarations: `entity A, B [in [X, ...]] [{ ... } | = { ... }]
  [enum [...]] [tags Type];`, `action "a", "b" [in [...]] [appliesTo {...}];`,
  `type T = Type;`, `external entity|action ...;`, annotations before
  declarations/attributes/namespaces.
- `entity` attribute names may themselves be keywords (`type: String`,
  `action: String`, ...); lookahead distinguishes them from a following
  declaration when recovering a missing `}`/`;`.
- Cedar also allows many keywords as entity/action names and type references
  (`entity action;`, `entity when;`, `x: action`); lookahead distinguishes a
  declaration from a type reference. Only `in` is excluded as a name.
- `entity enum` must not combine with `in`, a shape, or `tags`; such input is
  still parsed but reports an `unexpected-token` issue.
- `actionRef` supports all legal `Ref` forms: qualified `Action::"id"` /
  `NS::Action::"id"` and bare `Name` references (`in [ReadActions]`,
  `in ["read"]`). Bare refs carry `writtenType: 'Action'` plus both `id` and
  `name`; `actionType` is the enclosing namespace's action type
  (`App::Action`), but, matching Cedar, an unqualified `Action` reference (or a
  bare name) resolves current-namespace-first with root `Action` fallback.
  Qualified refs like `Other::Action` are absolute; `writtenType` preserves the
  source spelling. Hover/completion consumers implement the current→root
  fallback from `writtenType`/`name`.
- `actionId` nodes are only declared action ids. Action reference/UID id literals
  are child `string` nodes, so `findAllNodes(schema, 'actionId')` gives
  declarations only.
- `entityName.qualifiedName` and `commonTypeDecl.qualifiedName` always combine
  the enclosing namespace; `entityRef`/`typeRef` names stay as written
  (resolution belongs to the schema model/registry).
- Incomplete `Action::` in a ref list yields `actionRef` with
  `incomplete: true`, `id: ''`, and a zero-width `string` child at the cursor.

## Current namespace / annotation / action UID recipes

```ts
// Current namespace: nearest `namespace` ancestor of the cursor.
const namespace = nodePathAtOffset(doc.root, offset)
  .reverse()
  .find((node) => node.kind === 'namespace')?.attrs?.name;

// Annotation argument: path ends [..., annotation, string]; the string span is
// the argument span. `annotation.attrs.name` / `.value` give the declaration.
const annotation = nodePathAtOffset(doc.root, offset).find((n) => n.kind === 'annotation');

// Action UID completion: find actionUid/actionRef; its child string span is the
// id literal (or zero-width insertion point when incomplete). actionType is the
// resolved/absolute action type; id is decoded.
const ref = findAllNodes(doc.root, ['actionUid', 'actionRef']).find((n) =>
  spanContainsOffset(n.span, offset),
);
```

## Issues

Issues are sorted by span start then end. `CedarParseIssue.code` is a stable
machine-readable hint; common codes include `unterminated-string`,
`unterminated-comment`, `unexpected-token`, `expected-token`,
`unclosed-delimiter`, `missing-semicolon`, `expected-expression`,
`expected-type`, `expected-attribute-name`, `expected-entity-name`,
`expected-action-id`, `expected-action-ref`, `expected-entity-ref`,
`expected-uid-string`, `expected-declaration`, `expected-then`, `expected-else`,
`incomplete-scope`, `unexpected-external`, and `unexpected-field`.
`internal-error` only appears if an unexpected exception is caught (the parsers
are designed not to throw).

## Tests

`src/__tests__/core-cedar-ast.test.ts` covers lexer spans/escapes/offset
suppression, scope forms, UID kinds, expression precedence/literals/calls,
incomplete UID prefixes, tree helpers, schema declarations/annotations/enums/
tags/appliesTo/action refs, namespace and annotation-argument context, malformed
input recovery, and deterministic token-soup tolerance.
