/**
 * Stable issue messages emitted by the tolerant JSON lexer/parser. Consumers
 * that branch on recoverable errors (e.g. quick fixes) compare against these
 * constants instead of duplicating string literals.
 */
export const JSON_ISSUE_MESSAGES = {
  invalidUnicodeEscapeSequence: 'Invalid unicode escape sequence',
  invalidEscapeSequence: 'Invalid escape sequence',
  unescapedControlCharacter: 'Unescaped control character in string',
  unclosedString: 'Unclosed string',
  invalidNumber: 'Invalid number',
  numberOutOfRange: 'Number out of range',
  unclosedComment: 'Unclosed comment',
  unexpectedToken: 'Unexpected token',
  unexpectedTokenAfterRootValue: 'Unexpected token after root value',
  unexpectedEndOfInput: 'Unexpected end of input',
  trailingComma: 'Trailing comma is not allowed',
  expectedPropertyName: 'Expected property name',
  expectedCommaOrClosingBrace: 'Expected comma or closing brace',
  expectedCommaOrClosingBracket: 'Expected comma or closing bracket',
  unclosedObject: 'Unclosed object',
  unclosedArray: 'Unclosed array',
  expectedColon: 'Expected colon',
  expectedValue: 'Expected value',
} as const;
