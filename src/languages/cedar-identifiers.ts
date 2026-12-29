import { quoteCedarString } from '../core/cedar/strings.js';

/**
 * Cedar identifier helpers shared by policy/schema quick fixes and action
 * completion. This module is intentionally a leaf: it pulls no schema data,
 * schema model, or CST, so policy-only and JSON-only editor graphs can use it
 * without importing the schema-intelligence graph.
 */

/** Identifier words reserved by the Cedar policy grammar (`IDENT`). */
export const RESERVED_IDENTIFIERS: ReadonlySet<string> = new Set([
  'true',
  'false',
  'if',
  'then',
  'else',
  'in',
  'like',
  'has',
  'is',
  // Built-in namespace kept as a literal so this leaf does not import the
  // schema completion data tables.
  '__cedar',
]);

/**
 * Plain ASCII Cedar identifier matching the whole string. The explicit
 * end-of-input lookahead makes the whole-text requirement obvious; in JS `$`
 * without the `m` flag already matches only end of input.
 */
export const SIMPLE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*(?![\s\S])/;

/** True when `value` can be written as a bare (unquoted) Cedar identifier. */
export function isCedarIdentifier(value: string): boolean {
  return SIMPLE_IDENTIFIER.test(value) && !RESERVED_IDENTIFIERS.has(value);
}

/**
 * Bare action reference spelling for `id`: a plain identifier when Cedar
 * accepts `Name := IDENT`, otherwise a quoted string (`Name := STR`).
 */
export function bareActionName(id: string): string {
  return isCedarIdentifier(id) ? id : quoteCedarString(id);
}
