/**
 * JSONC comment detection used to suppress JSON completion/hover inside
 * comments. The scanner lives in `core/json/trivia.ts` so comment handling
 * shares its string/comment rules with the tolerant JSON tokenizer and cursor
 * helpers. Kept separate from `json-context.ts` so the AST adapter stays within
 * the repository's per-file size guard.
 */

export { isJsonCommentOffset } from '../core/json/trivia.js';
