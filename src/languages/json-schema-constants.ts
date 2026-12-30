/**
 * Shared Cedar JSON schema type vocabulary and extension mapping.
 *
 * Kept separate from `json-schema-data.ts` so low-level name/common-type
 * classification and completion/hover metadata use the same type names without
 * importing each other (and without a dependency cycle).
 */

import {
  extensionTypeForFunction as policyExtensionTypeForFunction,
  POLICY_EXTENSION_FUNCTIONS,
} from './policy-language-data.js';

/** Built-in primitive names accepted in JSON schema `type`/`name` positions. */
export const JSON_SCHEMA_PRIMITIVE_TYPE_VALUES = ['String', 'Long', 'Boolean', 'Bool'] as const;

/** Compound and reference type kinds accepted in JSON schema `type` positions. */
export const JSON_SCHEMA_COMPOUND_TYPE_VALUES = [
  'Set',
  'Record',
  'Entity',
  'EntityOrCommon',
  'Extension',
] as const;

/** Every built-in (non-extension) type name offered for schema `type`. */
export const JSON_SCHEMA_TYPE_VALUES = [
  ...JSON_SCHEMA_PRIMITIVE_TYPE_VALUES,
  ...JSON_SCHEMA_COMPOUND_TYPE_VALUES,
] as const;

/**
 * Single extension table: `[schema type name, constructor function]`.
 * Derived from the policy-side extension functions so JSON schema completion,
 * hover, and policy intelligence cannot drift apart.
 */
export const JSON_SCHEMA_EXTENSIONS: readonly (readonly [type: string, fn: string])[] =
  POLICY_EXTENSION_FUNCTIONS.map(({ name, returns }) => [returns, name] as const);

/** Extension type names accepted in schema `type` positions. */
export const JSON_SCHEMA_EXTENSION_VALUES: readonly string[] = JSON_SCHEMA_EXTENSIONS.map(
  ([type]) => type,
);

/** Extension constructor functions accepted in policy and `__extn` `fn` positions. */
export const JSON_SCHEMA_EXTENSION_FUNCTIONS: readonly string[] = JSON_SCHEMA_EXTENSIONS.map(
  ([, fn]) => fn,
);

const EXTENSION_FUNCTION_BY_TYPE: ReadonlyMap<string, string> = new Map(
  JSON_SCHEMA_EXTENSIONS.map(([type, fn]) => [type, fn]),
);

/**
 * Type names that can never resolve to a record common type: primitives, `Set`,
 * `Entity`, `Extension`, and extension type names. `Record` and
 * `EntityOrCommon` are resolved structurally by the common-type classifier.
 */
export const JSON_SCHEMA_NON_RECORD_TYPE_VALUES: readonly string[] = [
  ...JSON_SCHEMA_PRIMITIVE_TYPE_VALUES,
  ...JSON_SCHEMA_COMPOUND_TYPE_VALUES.filter(
    (type) => type !== 'Record' && type !== 'EntityOrCommon',
  ),
  ...JSON_SCHEMA_EXTENSION_VALUES,
];

/** Extension constructor function for a declared extension type name. */
export function extensionFunctionForType(name: string | undefined): string | undefined {
  return name ? EXTENSION_FUNCTION_BY_TYPE.get(name) : undefined;
}

/** Extension type name for an extension constructor function. */
export function extensionTypeForFunction(fn: string | undefined): string | undefined {
  return fn ? policyExtensionTypeForFunction(fn) : undefined;
}

/**
 * Extracts the argument example from a documented extension signature such as
 * `ip("127.0.0.1")`. Signatures carry the example as a JSON string literal.
 */
function argumentExampleFromSignature(signature: string): string | undefined {
  const open = signature.indexOf('(');
  const close = signature.lastIndexOf(')');
  if (open === -1 || close <= open) return undefined;
  try {
    const parsed: unknown = JSON.parse(signature.slice(open + 1, close).trim());
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Example argument per extension function, derived from
 * `POLICY_EXTENSION_FUNCTIONS` signatures so completion suggestions and policy
 * docs cannot drift apart.
 */
const EXTENSION_ARGUMENT_EXAMPLES: ReadonlyMap<string, string> = new Map(
  POLICY_EXTENSION_FUNCTIONS.flatMap(({ name, signature }) => {
    const example = argumentExampleFromSignature(signature);
    return example === undefined ? [] : [[name, example] as const];
  }),
);

/** Example argument for an extension function, or undefined when unknown. */
export function extensionArgumentExample(fn: string | undefined): string | undefined {
  return fn ? EXTENSION_ARGUMENT_EXAMPLES.get(fn) : undefined;
}

/**
 * Extension function used for an argument position: a recognized sibling `fn`
 * wins, otherwise fall back to the declared extension type's function.
 */
export function extensionFunctionForArgument(
  siblingFn: string | undefined,
  declaredTypeName: string | undefined,
): string | undefined {
  return extensionFunctionForType(extensionTypeForFunction(siblingFn) ?? declaredTypeName);
}
