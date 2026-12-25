import type { CedarEditorDiagnostic, CedarSchemaLinkIssue, SchemaInput } from '../types.js';

export interface LinkErrorLike {
  message: string;
  help?: string | null;
  sourceLocations?: Array<{ start: number; end: number }>;
}

function schemaSourceText(input: SchemaInput): string {
  return typeof input === 'string' ? input : input.value;
}

function positionAt(text: string, offset: number): { lineNumber: number; column: number } {
  const bounded = Math.max(0, Math.min(text.length, offset));
  let lineNumber = 1;
  let column = 1;
  for (let index = 0; index < bounded; index += 1) {
    if (text[index] === '\n') {
      lineNumber += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { lineNumber, column };
}

function issueTarget(message: string): string | undefined {
  const action = /action `([^`]+)` is defined twice/.exec(message);
  if (action) return action[1];
  const entity = /entity type `([^`]+)` is defined twice/.exec(message);
  if (entity) return entity[1];
  return undefined;
}

function findSourceIndex(inputs: SchemaInput[], start: number, token: string | undefined): number {
  for (let index = inputs.length - 1; index >= 0; index -= 1) {
    const text = schemaSourceText(inputs[index]);
    if (start > text.length) continue;
    if (!token) return index;
    if (token.length > 0 && text.startsWith(token, start)) return index;
  }
  return -1;
}

function targetMatch(
  input: SchemaInput,
  target: string,
): { offset: number; length: number } | null {
  const text = schemaSourceText(input);
  const actionUid = /^(?:(.*?)::)?Action::"([^"]*)"$/.exec(target);
  if (actionUid) {
    const id = actionUid[2];
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const declaration = new RegExp(
      `\\baction\\s+(?:"(?:[^"\\\\]|\\\\.)*"\\s*,\\s*)*(?:"${escapedId}")`,
      'g',
    );
    let found: RegExpExecArray | null = null;
    for (const match of text.matchAll(declaration)) found = match;
    if (found) {
      const quote = found[0].lastIndexOf(`"${id}"`);
      return { offset: found.index + quote + 1, length: id.length };
    }
    let jsonFound: RegExpExecArray | null = null;
    for (const match of text.matchAll(new RegExp(`"${escapedId}"\\s*:`, 'g'))) {
      jsonFound = match;
    }
    if (jsonFound) return { offset: jsonFound.index + 1, length: id.length };
    return null;
  }

  const shortName = target.includes('::') ? target.slice(target.lastIndexOf('::') + 2) : target;
  const escaped = shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let cedar: RegExpExecArray | null = null;
  for (const match of text.matchAll(
    new RegExp(`\\bentity\\s+(?:[A-Za-z_]\\w*\\s*,\\s*)*${escaped}\\b`, 'g'),
  )) {
    cedar = match;
  }
  if (cedar) {
    const offset = cedar.index + cedar[0].lastIndexOf(shortName);
    return { offset, length: shortName.length };
  }
  let json: RegExpExecArray | null = null;
  for (const match of text.matchAll(new RegExp(`"${escaped}"\\s*:`, 'g'))) {
    json = match;
  }
  if (json) return { offset: json.index + 1, length: shortName.length };
  return null;
}

interface TargetRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

function targetRange(content: string, target: string): TargetRange | null {
  const match = targetMatch({ type: 'cedarFormat', value: content }, target);
  if (!match) return null;
  const start = positionAt(content, match.offset);
  const end = positionAt(content, match.offset + match.length);
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  };
}

/**
 * Builds schema-editor incomplete-external warnings, anchored to the matching
 * `external entity` / `external action` declaration when it can be located.
 */
export function mapIncompleteExternalWarnings(
  schemaText: string,
  externalEntityTypes: string[],
  externalActions: string[],
): CedarEditorDiagnostic[] {
  const warnings: CedarEditorDiagnostic[] = [];
  const push = (message: string, target: string) => {
    const range = targetRange(schemaText, target);
    warnings.push({
      message,
      severity: 'warning',
      startLineNumber: range?.startLineNumber ?? 1,
      startColumn: range?.startColumn ?? 1,
      endLineNumber: range?.endLineNumber ?? 1,
      endColumn: range?.endColumn ?? 1,
    });
  };
  for (const entity of externalEntityTypes) {
    push(
      `Schema is incomplete: external entity type \`${entity}\` is not defined by a linked schema.`,
      entity,
    );
  }
  for (const action of externalActions) {
    push(
      `Schema is incomplete: external action \`${action}\` is not defined by a linked schema.`,
      action,
    );
  }
  return warnings;
}

function locateTarget(
  inputs: SchemaInput[],
  target: string,
): { schemaIndex: number; offset: number; length: number } | null {
  for (let index = inputs.length - 1; index >= 0; index -= 1) {
    const match = targetMatch(inputs[index], target);
    if (match) return { schemaIndex: index, ...match };
  }
  return null;
}

/** Maps Cedar link errors to schema indices and source positions where possible. */
export function mapLinkIssues(
  errors: LinkErrorLike[],
  inputs: SchemaInput[],
): CedarSchemaLinkIssue[] {
  return errors.map((error) => {
    const target = issueTarget(error.message);
    const issue: CedarSchemaLinkIssue = {
      message: error.message,
      ...(error.help ? { help: error.help } : {}),
      ...(target ? { target } : {}),
    };
    const locations = error.sourceLocations ?? [];
    if (locations.length > 0) {
      const location = locations[0];
      const token = /unexpected token `([^`]+)`/.exec(error.message)?.[1];
      const schemaIndex = findSourceIndex(inputs, location.start, token);
      if (schemaIndex !== -1) {
        const text = schemaSourceText(inputs[schemaIndex]);
        const start = positionAt(text, location.start);
        const end = positionAt(text, location.end);
        issue.schemaIndex = schemaIndex;
        issue.startLineNumber = start.lineNumber;
        issue.startColumn = start.column;
        issue.endLineNumber = end.lineNumber;
        issue.endColumn = end.column;
      }
    } else if (target) {
      const found = locateTarget(inputs, target);
      if (found) {
        const text = schemaSourceText(inputs[found.schemaIndex]);
        const start = positionAt(text, found.offset);
        const end = positionAt(text, found.offset + found.length);
        issue.schemaIndex = found.schemaIndex;
        issue.startLineNumber = start.lineNumber;
        issue.startColumn = start.column;
        issue.endLineNumber = end.lineNumber;
        issue.endColumn = end.column;
      }
    }
    return issue;
  });
}

/**
 * Moves link-failure diagnostics (normally reported at 1:1) onto the matching
 * symbol reference in the edited policy/JSON text when one is known.
 */
export function mapLinkDiagnostics(
  diagnostics: CedarEditorDiagnostic[],
  issues: CedarSchemaLinkIssue[] | undefined,
  content: string,
): CedarEditorDiagnostic[] {
  if (!issues || issues.length !== diagnostics.length) return diagnostics;
  return diagnostics.map((diagnostic, index) => {
    const target = issues[index]?.target;
    if (!target) return diagnostic;
    const offset = content.indexOf(target);
    if (offset === -1) return diagnostic;
    const start = positionAt(content, offset);
    return {
      ...diagnostic,
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: start.lineNumber,
      endColumn: start.column + target.length,
    };
  });
}

/** Builds editor diagnostics for a failed schema-link resolution. */
export function linkIssuesToDiagnostics(
  issues: CedarSchemaLinkIssue[],
  errors: string[],
  content: string,
): CedarEditorDiagnostic[] {
  const base: CedarEditorDiagnostic[] =
    issues.length > 0
      ? issues.map((issue) => ({
          message: issue.help ? `${issue.message}, ${issue.help}` : issue.message,
          severity: 'error',
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        }))
      : errors.map((message) => ({
          message,
          severity: 'error',
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        }));
  return mapLinkDiagnostics(base, issues, content);
}

/**
 * Maps schema-editor link issues to the current schema text. Issues belonging to
 * the current schema use their reported positions/targets; issues from linked
 * schemas are surfaced with a linked-schema prefix at 1:1.
 */
export function mapSchemaLinkDiagnostics(
  issues: CedarSchemaLinkIssue[],
  errors: string[],
  schemaText: string,
): CedarEditorDiagnostic[] {
  if (issues.length === 0) {
    return errors.map((message) => ({
      message,
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    }));
  }
  return issues.map((issue) => {
    const message = issue.help ? `${issue.message}, ${issue.help}` : issue.message;
    if (issue.schemaIndex !== undefined && issue.schemaIndex > 0) {
      const linkedIndex = issue.schemaIndex - 1;
      return {
        message: `Linked schema #${issue.schemaIndex} (linkedSchemas[${linkedIndex}]): ${message}`,
        severity: 'error',
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      };
    }
    if (
      issue.schemaIndex === 0 &&
      issue.startLineNumber !== undefined &&
      issue.startColumn !== undefined &&
      issue.endLineNumber !== undefined &&
      issue.endColumn !== undefined
    ) {
      return {
        message,
        severity: 'error',
        startLineNumber: issue.startLineNumber,
        startColumn: issue.startColumn,
        endLineNumber: issue.endLineNumber,
        endColumn: issue.endColumn,
      };
    }
    const target = issue.target;
    if (target) {
      const offset = schemaText.indexOf(target);
      if (offset !== -1) {
        const start = positionAt(schemaText, offset);
        return {
          message,
          severity: 'error',
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: start.lineNumber,
          endColumn: start.column + target.length,
        };
      }
    }
    return {
      message,
      severity: 'error',
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
    };
  });
}
