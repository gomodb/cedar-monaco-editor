import { lexCedarWithIssues } from './lexer.js';
import type { CedarToken } from './types.js';

/** Bounded LRU of lexed reference tokens: one lex serves every lookup on a text. */
const MAX_REFERENCE_TOKEN_CACHE = 8;
const referenceTokenCache = new Map<string, readonly CedarToken[]>();

/**
 * Shared lexer tokens in source order, with comments dropped. Mapping a batch
 * of link diagnostics asks for the same document's tokens once per diagnostic
 * (and target matching asks again while locating declarations), so the token
 * list is memoized per text in a bounded LRU (mirroring the JSON string-index
 * cache): callers pay one O(n) lex per document per batch, while unrelated
 * documents cannot grow the cache without bound.
 */
export function referenceTokens(text: string): readonly CedarToken[] {
  const cached = referenceTokenCache.get(text);
  if (cached) {
    referenceTokenCache.delete(text);
    referenceTokenCache.set(text, cached);
    return cached;
  }
  const tokens = lexCedarWithIssues(text).tokens.filter((token) => token.kind !== 'comment');
  referenceTokenCache.set(text, tokens);
  while (referenceTokenCache.size > MAX_REFERENCE_TOKEN_CACHE) {
    const oldest = referenceTokenCache.keys().next().value;
    if (oldest === undefined) break;
    referenceTokenCache.delete(oldest);
  }
  return tokens;
}
