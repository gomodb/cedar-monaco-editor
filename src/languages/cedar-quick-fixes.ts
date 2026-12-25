import type { CedarEditorDiagnostic, MonacoApi } from '../types.js';
import { type CedarQuickFix, registerVerifiedQuickFixProvider } from './quick-fix-shared.js';

export type { QuickFixTextEdit } from './quick-fix-shared.js';
export { applyQuickFixEdits } from './quick-fix-shared.js';

const cedarQuickFixProvidersRegistered = new WeakSet<MonacoApi>();

const SEMICOLON_TITLE = 'Add missing semicolon';
const CLOSER_TITLE = 'Insert missing closing characters';

function positionToOffset(text: string, lineNumber: number, column: number): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let index = 0; index < lineNumber - 1 && index < lines.length; index += 1) {
    offset += lines[index].length + 1;
  }
  return Math.max(0, Math.min(text.length, offset + Math.max(0, column - 1)));
}

function diagnosticRange(
  text: string,
  diagnostic: CedarEditorDiagnostic,
): { start: number; end: number } {
  return {
    start: positionToOffset(text, diagnostic.startLineNumber, diagnostic.startColumn),
    end: positionToOffset(text, diagnostic.endLineNumber, diagnostic.endColumn),
  };
}

const HELP_PATTERN = /did you mean `([^`]+)`\?/;
const ORIGINAL_PATTERNS = [
  /unrecognized entity type `([^`]+)`/,
  /unrecognized action `([^`]+)`/,
  /attribute `([^`]+)`/,
];

function originalSymbol(message: string): string | undefined {
  for (const pattern of ORIGINAL_PATTERNS) {
    const match = pattern.exec(message);
    if (match) return match[1];
  }
  return undefined;
}

function typoFix(text: string, diagnostic: CedarEditorDiagnostic): CedarQuickFix | null {
  const help = HELP_PATTERN.exec(diagnostic.message);
  if (!help) return null;
  const suggestion = help[1];
  const { start, end } = diagnosticRange(text, diagnostic);
  if (start >= end || end > text.length) return null;
  const rangeText = text.slice(start, end);
  const original = originalSymbol(diagnostic.message);

  if (/attribute `/.test(diagnostic.message)) {
    const oldAttribute = original ?? rangeText;
    const suffix = `.${oldAttribute}`;
    const suffixIndex = rangeText.lastIndexOf(suffix);
    const attributeStart =
      suffixIndex >= 0 ? start + suffixIndex + 1 : rangeText === oldAttribute ? start : -1;
    if (attributeStart === -1) return null;
    const attributeEnd = attributeStart + oldAttribute.length;
    if (text.slice(attributeStart, attributeEnd) !== oldAttribute) return null;
    if (oldAttribute === suggestion) return null;
    return {
      title: `Replace \`${oldAttribute}\` with \`${suggestion}\``,
      edits: [{ start: attributeStart, end: attributeEnd, text: suggestion }],
    };
  }

  if (original && rangeText !== original) return null;
  if (rangeText === suggestion) return null;
  return {
    title: `Replace \`${rangeText}\` with \`${suggestion}\``,
    edits: [{ start, end, text: suggestion }],
  };
}

interface BalanceInfo {
  suffix: string;
  unterminatedString: boolean;
}

const CLOSING_BRACKETS: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
};

/**
 * Builds the minimal suffix that closes open strings/brackets and terminates
 * the final policy. The candidate is always verified by the Cedar worker before
 * being offered, so heuristic guesses never reach the user as broken fixes.
 */
function missingTail(text: string): BalanceInfo | null {
  const stack: string[] = [];
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (char === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (char === '\\') index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '(' || char === '[' || char === '{') {
      stack.push(char);
    } else if (char === ')' || char === ']' || char === '}') {
      const expected = stack[stack.length - 1];
      if (expected && CLOSING_BRACKETS[expected] === char) stack.pop();
    }
  }

  let suffix = '';
  if (inString) suffix += '"';
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    suffix += CLOSING_BRACKETS[stack[index]];
  }

  if (inString || !text.trimEnd().endsWith(';')) suffix += ';';
  if (!suffix) return null;
  return {
    suffix,
    unterminatedString: inString,
  };
}

function innerSemicolonFix(
  text: string,
  diagnostics: CedarEditorDiagnostic[],
): CedarQuickFix | null {
  for (const diagnostic of diagnostics) {
    if (!diagnostic.message.includes('unexpected token')) continue;
    const { start } = diagnosticRange(text, diagnostic);
    if (start <= 0 || start >= text.length) continue;
    if (text.slice(0, start).trimEnd().endsWith(';')) continue;
    const token = /^(?:[A-Za-z_]\w*|[{}()[\]@])/.exec(text.slice(start))?.[0];
    if (!token) continue;
    const isDeclarationStart = /^(?:entity|type|action|namespace|permit|forbid|external)$/.test(
      token,
    );
    if (token !== '}' && token !== '@' && !isDeclarationStart) continue;
    return {
      title: SEMICOLON_TITLE,
      edits: [{ start, end: start, text: ';' }],
    };
  }
  return null;
}

function tailFix(text: string, diagnostics: CedarEditorDiagnostic[]): CedarQuickFix | null {
  const tail = missingTail(text);
  if (!tail) return null;
  const trimmedEnd = text.trimEnd().length;

  let insertionOffset: number | null = null;
  for (const diagnostic of diagnostics) {
    const { start, end } = diagnosticRange(text, diagnostic);
    if (diagnostic.message.includes('unexpected end of input') && end >= start) {
      // Insert at the parser's end-of-input offset, which sits before trailing
      // comments/newlines (the text may legally continue after the last token).
      insertionOffset = end;
      break;
    }
    if (
      tail.unterminatedString &&
      diagnostic.message.includes('invalid token') &&
      text[start] === '"'
    ) {
      insertionOffset = trimmedEnd;
      break;
    }
  }
  if (insertionOffset === null) return null;

  return {
    title: tail.suffix === ';' ? SEMICOLON_TITLE : `${CLOSER_TITLE} (\`${tail.suffix}\`)`,
    edits: [{ start: insertionOffset, end: insertionOffset, text: tail.suffix }],
  };
}

/**
 * Builds candidate quick fixes for Cedar diagnostics. Candidates are not
 * guaranteed to be valid on their own; the code action provider verifies each
 * candidate with the Cedar worker before presenting it.
 */
export function buildCedarQuickFixes(
  text: string,
  diagnostics: CedarEditorDiagnostic[],
): CedarQuickFix[] {
  const fixes: CedarQuickFix[] = [];
  const seen = new Set<string>();

  for (const diagnostic of diagnostics) {
    const fix = typoFix(text, diagnostic);
    if (!fix) continue;
    const key = fix.edits.map((edit) => `${edit.start}:${edit.end}:${edit.text}`).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    fixes.push(fix);
  }

  const inner = innerSemicolonFix(text, diagnostics);
  if (inner) {
    const key = inner.edits.map((edit) => `${edit.start}:${edit.end}:${edit.text}`).join('|');
    if (!seen.has(key)) {
      seen.add(key);
      fixes.push(inner);
    }
  }

  const eof = tailFix(text, diagnostics);
  if (eof) {
    const key = eof.edits.map((edit) => `${edit.start}:${edit.end}:${edit.text}`).join('|');
    if (!seen.has(key)) {
      seen.add(key);
      fixes.push(eof);
    }
  }

  return fixes;
}

/** Registers verified quick fixes for policy and Cedar schema editors. */
export function ensureCedarQuickFixesRegistered(monaco: MonacoApi): void {
  if (cedarQuickFixProvidersRegistered.has(monaco)) return;
  cedarQuickFixProvidersRegistered.add(monaco);

  registerVerifiedQuickFixProvider(monaco, 'cedar', {
    buildCandidates: buildCedarQuickFixes,
    validateCandidate: ({ service, candidateText, schema, linkedSchemas }) =>
      service.validatePolicy(candidateText, schema, linkedSchemas),
  });
  registerVerifiedQuickFixProvider(monaco, 'cedarschema', {
    buildCandidates: buildCedarQuickFixes,
    validateCandidate: ({ binding, service, candidateText, linkedSchemas }) => {
      const client = binding.getClient?.();
      return client
        ? client.validateSchema(candidateText, linkedSchemas)
        : service.validateSchema(candidateText);
    },
  });
}
