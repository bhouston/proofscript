import ts from 'typescript';
import { expect, test } from 'vitest';
import { clauseExpression, clauseText } from '../packages/core/src/contract-expression.js';

function tag(text: string) {
  const file = ts.createSourceFile('a.js', `/** @ensures${text} */\nfunction f() {}`, ts.ScriptTarget.ES2022, true);
  return ts.getJSDocTags(file.statements[0]!)[0]!;
}
const parse = (text: string, strings = false) =>
  clauseExpression(tag(text), 'malformed', 'invalid', strings).expression.getText();

test('parses one expression and expands numeric limits', () => {
  expect(parse(' result <= Uint8.MAX_VALUE;')).toBe('result <= 255');
  expect(parse(' result === "a; b"', true)).toBe('result === "a; b"');
});

test.each([
  ['', 'malformed'],
  ['(result)', 'malformed'],
  ['\n * result', 'malformed'],
  [' result; true', 'malformed'],
  [' result) || (true', 'malformed'],
  [' $x === 1', 'malformed'],
  [' result === "a"', 'malformed'],
  [' result ===', 'invalid'],
])('rejects the clause %j as %s', (text, message) => {
  expect(() => parse(text)).toThrow(message);
});

test('a quote inside a regular expression cannot hide a second statement', () => {
  expect(() => parse(' /"/); f(); (/"/', true)).toThrow('invalid');
});

test('reads the text only when it follows the tag name in the source', () => {
  expect(clauseText(tag(' appended(this.a, {x});'))).toBe('appended(this.a, {x});');
  expect(clauseText(tag('\n * true'))).toBe('');
});
