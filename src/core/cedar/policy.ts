import { lexCedarWithIssues } from './lexer.js';
import { PolicyStructureParser } from './policy-scope.js';
import type { CedarDocument, CedarNode, CedarParseIssue, CedarToken } from './types.js';

class PolicyParser extends PolicyStructureParser {
  constructor(text: string, tokens: readonly CedarToken[], errors: CedarParseIssue[]) {
    super(text, tokens, errors);
  }

  parsePolicySet(): CedarNode {
    const policies: CedarNode[] = [];
    while (!this.atEnd()) {
      const token = this.peek()!;
      if (this.isPolicyStartToken(token)) {
        policies.push(this.parsePolicy());
        continue;
      }
      const start = token.span.start;
      let end = token.span.end;
      const message = `Expected a policy ('permit' or 'forbid'), found '${token.text}'`;
      this.issue(message, token.span, 'unexpected-token');
      this.advance();
      while (!this.atEnd() && !this.isPolicyStartToken(this.peek())) {
        end = this.advance()!.span.end;
      }
      policies.push(this.errorNode(message, start, end));
    }
    return this.node('policySet', 0, this.text.length, policies, {
      policyCount: policies.filter((policy) => policy.kind === 'policy').length,
    });
  }

  private parsePolicy(): CedarNode {
    const annotations = this.parseAnnotations();
    let start = annotations[0]?.span.start ?? this.currentOffset();
    const effectToken = this.matchWord('permit') ?? this.matchWord('forbid');
    let effect: string | undefined;
    if (effectToken) {
      effect = effectToken.text;
      if (annotations.length === 0) start = effectToken.span.start;
    } else {
      this.issue(
        "Expected 'permit' or 'forbid'",
        this.peek()?.span ?? this.zeroSpanAtCurrent(),
        'expected-effect',
      );
      if (!this.at('(')) {
        // Annotation-only prefix: leave the following tokens for top-level recovery.
        const end = Math.max(this.previousEnd(start), this.currentOffset());
        return this.node('policy', start, end, annotations, {
          effect: undefined,
          terminated: false,
        });
      }
    }
    const scope = this.parseScope();
    const conditions: CedarNode[] = [];
    while (this.atWord('when') || this.atWord('unless')) conditions.push(this.parseCondition());
    const children = [...annotations, scope, ...conditions];
    let terminated = false;
    let end = this.previousEnd(scope.span.end);
    if (this.at(';')) {
      end = this.advance()!.span.end;
      terminated = true;
    } else {
      this.issue("Expected ';' after policy", this.zeroSpanAtCurrent(), 'missing-semicolon');
      end = Math.max(end, this.currentOffset());
      while (
        !this.atEnd() &&
        !this.at(';') &&
        !this.at('}') &&
        !this.isPolicyStartToken(this.peek())
      ) {
        end = this.advance()!.span.end;
      }
      if (this.at(';')) end = this.advance()!.span.end;
    }
    return this.node('policy', start, end, children, { effect, terminated });
  }
}

const policyCache = new Map<string, CedarDocument>();
const MAX_POLICY_CACHE = 8;

/**
 * Parses Cedar policy-set text into a tolerant CST. Never throws; malformed
 * and incomplete input yields partial nodes plus `errors`. Results are cached
 * by source text so completion/hover/scope queries in one keystroke share a
 * single parse.
 */
export function parsePolicySet(text: string): CedarDocument {
  const cached = policyCache.get(text);
  if (cached) return cached;
  const { tokens, errors: lexErrors } = lexCedarWithIssues(text);
  const errors: CedarParseIssue[] = [...lexErrors];
  let root: CedarNode;
  try {
    const parser = new PolicyParser(text, tokens, lexErrors);
    root = parser.parsePolicySet();
    errors.splice(0, errors.length, ...parser.errors);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push({
      message: `Internal parser error: ${message}`,
      span: { start: 0, end: text.length },
      code: 'internal-error',
    });
    root = { kind: 'policySet', span: { start: 0, end: text.length }, text, children: [] };
  }
  errors.sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end);
  const document: CedarDocument = { kind: 'policySet', text, root, tokens, errors };
  policyCache.set(text, document);
  while (policyCache.size > MAX_POLICY_CACHE) {
    const oldest = policyCache.keys().next().value;
    if (oldest === undefined) break;
    policyCache.delete(oldest);
  }
  return document;
}
