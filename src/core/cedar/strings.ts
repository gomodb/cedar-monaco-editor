/**
 * Shared Cedar string-literal helpers (escaping and escape decoding). Both the
 * Cedar lexer and schema diagnostic/target helpers (`schema-diagnostics`'s
 * `unescapeCedarString`) use this decoder so decoded action ids, annotation
 * values, and target matches cannot drift. `quoteCedarString` is the canonical
 * encoder used for action UIDs, annotation targets, and external declarations.
 */

/**
 * Renders a Cedar string literal for `value`. Shared by action UIDs
 * (`fullName`/`memberOf`), annotation targets, external-declaration matching,
 * and quick-fix/completion insertions so quoted ids stay valid Cedar and match
 * across callers.
 *
 * Escaping follows JSON for the escapes Cedar shares (`\"`, `\\`, `\b`, `\f`,
 * `\n`, `\r`, `\t`), but JSON's non-braced `\uXXXX` form is not valid Cedar:
 * control characters without a short escape (U+0000–U+001F) and unpaired
 * surrogates are emitted as Cedar's braced `\u{...}` escapes instead
 * (U+0000 → `\u{0}`, U+0001 → `\u{1}`, U+000B → `\u{b}`, U+001F → `\u{1f}`).
 * All other valid Unicode text is emitted verbatim.
 *
 * Cedar strings are UTF-8, so an unpaired surrogate has no representation in
 * Cedar at all. It is still escaped as `\u{d800}`–`\u{dfff}` (rather than
 * dropped or replaced with U+FFFD) so the encoding stays unambiguous and
 * reversible through `decodeCedarStringContent`; cedar-wasm rejects the
 * resulting literal as an invalid escape.
 */
export function quoteCedarString(value: string): string {
  const json = JSON.stringify(value);
  let result = '';
  for (let index = 0; index < json.length; index += 1) {
    const char = json[index]!;
    if (char !== '\\') {
      result += char;
      continue;
    }
    const escape = json[index + 1];
    if (escape === 'u') {
      // JSON.stringify only emits \uXXXX for control characters without a
      // short escape and for unpaired surrogates. Cedar spells those \u{...};
      // hex is lower-cased without padding (U+0001 -> \u{1}).
      result += `\\u{${Number.parseInt(json.slice(index + 2, index + 6), 16).toString(16)}}`;
      index += 5;
      continue;
    }
    // Preserve JSON's short escapes (\" \\ \b \f \n \r \t) verbatim. A `\\`
    // escape consumes both backslashes, so a following literal `u...` is not
    // mistaken for a Unicode escape.
    result += char + (escape ?? '');
    index += 1;
  }
  return result;
}

const CEDAR_STRING_ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  '0': '\0',
  '\\': '\\',
  '"': '"',
  "'": "'",
  '/': '/',
};

const HEX_ESCAPE = /^[0-9a-fA-F]+$/;

/**
 * Decodes the raw content of a Cedar string literal (without its surrounding
 * quotes). Supports Cedar's escapes (`\n`, `\r`, `\t`, `\b`, `\f`, `\0`, `\\`,
 * `\"`, `\'`, `\/`, `\xHH`, `\u{...}`) plus `\uXXXX` for symmetry.
 *
 * `\xHH` follows Cedar's grammar: a two-digit ASCII hex escape (`0x00`–`0x7F`),
 * decoded to the corresponding code unit. It is NOT a UTF-8 byte sequence, and
 * cedar-wasm rejects `\x80`–`\xFF`; tolerant decoding keeps its best-effort
 * per-code-unit behavior for such malformed input.
 *
 * Decoding is tolerant and matches the lexer's best-effort values: a malformed
 * `\x`/`\u` escape drops the backslash and emits the escape letter (`x`/`u`,
 * leaving the remaining characters literal), an unknown escape drops the
 * backslash and emits the escaped character, and a trailing backslash at the
 * end of the content is kept as a literal `\`.
 */
export function decodeCedarStringContent(raw: string): string {
  let result = '';
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char !== '\\') {
      result += char;
      index += 1;
      continue;
    }
    const escape = raw[index + 1];
    if (escape === undefined) {
      result += '\\';
      break;
    }
    if (escape === 'x') {
      const hex = raw.slice(index + 2, index + 4);
      if (hex.length === 2 && HEX_ESCAPE.test(hex)) {
        result += String.fromCharCode(Number.parseInt(hex, 16));
        index += 4;
        continue;
      }
      result += 'x';
      index += 2;
      continue;
    }
    if (escape === 'u') {
      const braced = raw[index + 2] === '{';
      let hex = '';
      let nextIndex = index + 2;
      if (braced) {
        const close = raw.indexOf('}', index + 3);
        if (close !== -1) {
          hex = raw.slice(index + 3, close);
          nextIndex = close + 1;
        }
      } else {
        hex = raw.slice(index + 2, index + 6);
        nextIndex = index + 6;
      }
      // Cedar's braced Unicode escape permits 1–6 hex digits; longer braced
      // forms are malformed, not a prefix to decode (the code-point check
      // below still rejects 6-digit values above U+10FFFF).
      const validLength = braced ? hex.length > 0 && hex.length <= 6 : hex.length === 4;
      if (validLength && HEX_ESCAPE.test(hex)) {
        const codePoint = Number.parseInt(hex, 16);
        if (codePoint <= 0x10ffff) {
          result += String.fromCodePoint(codePoint);
          index = nextIndex;
          continue;
        }
      }
      result += 'u';
      index += 2;
      continue;
    }
    result += CEDAR_STRING_ESCAPES[escape] ?? escape;
    index += 2;
  }
  return result;
}
