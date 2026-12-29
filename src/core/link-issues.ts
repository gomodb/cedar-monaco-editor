import type { CedarSchemaLinkIssue, SchemaInput } from '../types.js';
import { findTargetReferenceSpan } from './link-diagnostics.js';
import {
  byteOffsetToUtf16,
  byteRangeFits,
  type CedarErrorLike,
  findJsonSemanticReferenceSpan,
  locateJsonReference,
  parseFailedToResolveTypes,
  rangeFromOffsets,
  schemaSourceFormat,
  schemaSourceText,
  type TextMatch,
} from './schema-diagnostics.js';
import { jsonTargetMatch } from './schema-json-diagnostics.js';
import { cedarTargetMatch, issueTarget } from './schema-targets.js';

export {
  linkIssuesToDiagnostics,
  mapLinkDiagnostics,
  mapSchemaLinkDiagnostics,
} from './link-diagnostics.js';
export type { TargetRange } from './schema-diagnostics.js';
export {
  byteOffsetToUtf16,
  byteRangeFits,
  findJsonStringSpan,
  locateJsonReference,
  positionAt,
  positionAtByteOffset,
  referencedJsonNames,
  schemaSourceFormat,
  schemaSourceText,
  utf8ByteLength,
} from './schema-diagnostics.js';

export type LinkErrorLike = CedarErrorLike;

function targetMatch(input: SchemaInput, target: string): TextMatch | null {
  const text = schemaSourceText(input);
  if (schemaSourceFormat(input) === 'json') {
    return jsonTargetMatch(text, target);
  }
  return cedarTargetMatch(text, target);
}

function locateTarget(
  inputs: SchemaInput[],
  target: string,
): { schemaIndex: number; offset: number; length: number } | null {
  for (let index = inputs.length - 1; index >= 0; index -= 1) {
    const match = targetMatch(inputs[index]!, target);
    if (match) return { schemaIndex: index, ...match };
  }
  return null;
}

/** Extracts the exact source token referenced by an error message, if any. */
function exactReferenceToken(message: string): string | null {
  const unexpectedToken = /unexpected token `([^`]+)`/.exec(message);
  if (unexpectedToken) return unexpectedToken[1]!;
  // Share the `failed to resolve type(s):` grammar with schema diagnostics so
  // attribution and JSON name extraction cannot drift; the first listed type
  // is the one the reported source location refers to.
  const firstResolved = parseFailedToResolveTypes(message)[0];
  if (firstResolved) return firstResolved;
  const cycle = /cycle in common type references containing `([^`]+)`/.exec(message);
  return cycle?.[1] ?? null;
}

/**
 * Attributes an error to an input without wasm by matching the referenced token
 * at the reported byte offset (Cedar text) or a semantic reference position
 * (JSON text). Never guesses from input length alone, and never prefers the
 * current schema over a linked one for ambiguous JSON candidates: JSON
 * `sourceLocations` are name-relative, so a byte-offset check is meaningless
 * there and a JSON input is accepted only when it is the unique semantic
 * candidate. Target-based attribution is resolved once by `mapLinkIssues` and
 * reused for the fallback range.
 */
function inferSchemaIndexFromToken(
  error: LinkErrorLike,
  inputs: SchemaInput[],
): number | undefined {
  if (inputs.length === 1) return 0;
  const locations = error.sourceLocations ?? [];
  const reference = exactReferenceToken(error.message);
  if (reference && locations.length > 0) {
    const location = locations[0]!;
    const cedarCandidates: number[] = [];
    const jsonCandidates: number[] = [];
    for (let index = 0; index < inputs.length; index += 1) {
      const input = inputs[index]!;
      const text = schemaSourceText(input);
      if (schemaSourceFormat(input) === 'json') {
        // Name-relative JSON locations cannot confirm a byte offset; use only
        // semantic reference positions and require a unique JSON candidate.
        if (findJsonSemanticReferenceSpan(text, reference)) jsonCandidates.push(index);
        continue;
      }
      if (!byteRangeFits(text, location.start, location.end)) continue;
      const offset = byteOffsetToUtf16(text, location.start);
      if (text.startsWith(reference, offset)) cedarCandidates.push(index);
    }
    if (cedarCandidates.length === 1) return cedarCandidates[0];
    if (cedarCandidates.length === 0 && jsonCandidates.length === 1) {
      return jsonCandidates[0];
    }
    if (cedarCandidates.includes(0)) return 0;
  }
  return undefined;
}

/** Accepts a schema index hint only when it is an integer inside `[0, length)`. */
function validSchemaIndex(value: number | undefined, inputCount: number): number | undefined {
  if (value === undefined || !Number.isInteger(value)) return undefined;
  return value >= 0 && value < inputCount ? value : undefined;
}

/**
 * Resolves the position of a link error inside an attributed schema input.
 * Cedar text uses byte-offset `sourceLocations`; JSON object inputs report
 * name-relative spans, so the referenced name is located in the raw JSON text.
 */
function locateErrorRange(
  input: SchemaInput,
  error: LinkErrorLike,
  target: string | undefined,
  targetDeclaration?: TextMatch,
): TextMatch | null {
  const text = schemaSourceText(input);
  const format = schemaSourceFormat(input);
  const locations = error.sourceLocations ?? [];
  if (format === 'cedar' && locations.length > 0) {
    const location = locations[0]!;
    if (byteRangeFits(text, location.start, location.end)) {
      const start = byteOffsetToUtf16(text, location.start);
      const end = byteOffsetToUtf16(text, location.end);
      return { offset: start, length: end - start };
    }
  }
  if (target) {
    const declaration = targetDeclaration ?? targetMatch(input, target);
    if (declaration) return declaration;
  }
  if (format === 'json') {
    return locateJsonReference(text, error.message, error.help, locations);
  }
  if (target) {
    // Allow target references in Cedar text as a last resort (for example
    // undeclared action UIDs echoed in the message are not declarations).
    return findTargetReferenceSpan(text, target);
  }
  return null;
}

export interface MapLinkIssuesOptions {
  /**
   * Precomputed zero-based schema index for each error (from wasm-based
   * attribution). An `undefined` entry falls back to exact token/target
   * matching; errors are never attributed from input length alone.
   */
  schemaIndices?: Array<number | undefined>;
  /** Optional per-error resolver consulted when `schemaIndices` has no entry. */
  resolveSchemaIndex?: (error: LinkErrorLike, errorIndex: number) => number | undefined;
}

/** Maps Cedar link errors to schema indices and source positions where possible. */
export function mapLinkIssues(
  errors: LinkErrorLike[],
  inputs: SchemaInput[],
  options: MapLinkIssuesOptions = {},
): CedarSchemaLinkIssue[] {
  return errors.map((error, errorIndex) => {
    const target = issueTarget(error.message);
    const issue: CedarSchemaLinkIssue = {
      message: error.message,
      ...(error.help ? { help: error.help } : {}),
      ...(target ? { target } : {}),
    };
    // Validate hints before inference: an invalid hint (NaN, fractional, or
    // out of range) must fall back to token/target attribution instead of
    // suppressing it or indexing `inputs` with a non-integer.
    let schemaIndex = validSchemaIndex(options.schemaIndices?.[errorIndex], inputs.length);
    if (schemaIndex === undefined && options.resolveSchemaIndex) {
      schemaIndex = validSchemaIndex(options.resolveSchemaIndex(error, errorIndex), inputs.length);
    }
    if (schemaIndex === undefined) {
      schemaIndex = inferSchemaIndexFromToken(error, inputs);
    }
    // Resolve the target declaration at most once: it both attributes errors
    // that token matching could not place and supplies the fallback range.
    let locatedTarget: { schemaIndex: number; offset: number; length: number } | null = null;
    if (schemaIndex === undefined && target) {
      locatedTarget = locateTarget(inputs, target);
      if (locatedTarget) schemaIndex = locatedTarget.schemaIndex;
    }

    if (schemaIndex !== undefined) {
      const input = inputs[schemaIndex]!;
      const text = schemaSourceText(input);
      const declaration = locatedTarget?.schemaIndex === schemaIndex ? locatedTarget : undefined;
      const range = locateErrorRange(input, error, target, declaration);
      if (range) {
        const position = rangeFromOffsets(text, range.offset, range.length);
        issue.schemaIndex = schemaIndex;
        issue.startLineNumber = position.startLineNumber;
        issue.startColumn = position.startColumn;
        issue.endLineNumber = position.endLineNumber;
        issue.endColumn = position.endColumn;
      } else {
        issue.schemaIndex = schemaIndex;
      }
    }
    return issue;
  });
}
