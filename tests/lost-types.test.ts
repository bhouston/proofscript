import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript does not attach a JSDoc comment that follows other code on its line.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-lost-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = true, ext = 'js') {
  const path = join(dir, ++index + '.' + ext);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated, numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message), lines: diagnostics.map((d) => d.line) };
}

const same = (body: string) =>
  `/** @param {float64} x\n * @returns {float64}\n * @ensures Object.is(result, x) */\nexport function same(x) ${body}\n`;
const method = (members: string, body: string, contract = 'Object.is(result, this.a) || Number.isNaN(this.a)') =>
  `export class A { ${members}\n  /** @returns {float64}\n   * @ensures ${contract} */\n  m() { ${body} }\n}\n`;
const onOwnLine = (name: string, tag = 'type') => `Put the @${tag} comment of ${name} on its own line`;
const general = 'Put the @type comment on its own line before the declaration';

describe.each([true, false])('isolated: %s', (isolated) => {
  test.each([
    ['after a brace', '{ /** @type {uint8} */ const y = x; return y; }', onOwnLine('y')],
    ['let', '{ /** @type {uint8} */ let y = x; return y; }', onOwnLine('y')],
    ['several lines', '{ /**\n * @type {uint8}\n */\n const y = x; return y; }', onOwnLine('y')],
    ['after text', '{ /** A byte. @type {uint8} */ const y = x; return y; }', onOwnLine('y')],
    ['after a statement', '{\n const z = x; /** @type {uint8} */ const y = z; return y; }', onOwnLine('y')],
    ['first of several', '{ /** @type {uint8} */ const y = x, z = x; return y; }', onOwnLine('y')],
    ['nested block', '{ if (x > 0) { /** @type {uint8} */ const y = x; return y; } return x; }', onOwnLine('y')],
    ['after the declaration', '{ const y = x; /** @type {uint8} */\n return y; }', general],
    ['before a closing brace', '{ if (x > 0) { const y = x; /** @type {uint8} */ } return x; }', general],
    [
      'for loop',
      '{ for (/** @type {uint8} */ let i = 0; i < 1000; i++) {} return x; }',
      'Put the @type comment of i directly before its name',
    ],
    [
      'for loop, own line',
      '{ for (\n /** @type {uint8} */\n let i = 0; i < 1000; i++) {} return x; }',
      'Put the @type comment of i directly before its name',
    ],
  ])('rejects a lost type on a local: %s', async (_, body, message) => {
    const { verified, messages, lines } = await check(same(body), isolated);
    expect(verified).toEqual([]);
    expect(messages).toEqual([message]);
    expect(lines[0]).toBeGreaterThanOrEqual(4);
  });

  test.each([
    ['own line', '{\n /** @type {uint8} */\n const y = x; return y; }'],
    ['before the name', '{ const /** @type {uint8} */ y = x; return y; }'],
    ['second declarator', '{ const z = x, /** @type {uint8} */ y = z; return y; }'],
  ])('enforces an attached type: %s', async (_, body) => {
    const { verified, messages } = await check(same(body), isolated);
    expect(verified).toEqual([]);
    expect(messages).toEqual(['Conversion to int requires a safe integer']);
  });

  test.each([
    ['own line', '{\n /** @type {float64} */\n const y = x; return y; }'],
    ['cast', '{ const y = /** @type {float64} */ (x); return y; }'],
    ['cast in return', '{ return /** @type {float64} */ (x); }'],
    ['loop variable', '{ for (let /** @type {uint8} */ i = 0; i < 9; i++) {} return x; }'],
    ['prose', '{ /** Has a @type tag, a `@type {uint8}` and a @typedef {uint8}. */ const y = x; return y; }'],
    ['ordinary comments', '{ /* @type {uint8} */ const y = x; // @type {uint8}\n return y; }'],
    ['strings', '{ const s = "; /** @type {uint8} */ "; const t = `{ /** @type {uint8} */ `; return x; }'],
  ])('accepts %s', async (_, body) => {
    expect(await check(same(body), isolated)).toMatchObject({ verified: ['same'], messages: [] });
  });
});

test('ignores a lost type in a function that is not checked', async () => {
  const other = 'export function other(x) { /** @type {uint8} */ const y = x; return y; }\n';
  expect(await check(same('{ return x; }') + other)).toMatchObject({ verified: ['same'], messages: [] });
});

test('rejects a lost type on a helper, an arrow function and a module constant', async () => {
  const use = (value: string) =>
    `/** @returns {float64}\n * @ensures result === 300 */\nexport function f() { return ${value}; }\n`;
  for (const [code, message] of [
    ['const a = 1; /** @returns {uint8} */ function g() { return 300; }\n' + use('g()'), onOwnLine('g', 'returns')],
    ['const a = 1; /** @returns {uint8} */ const g = () => 300;\n' + use('g()'), onOwnLine('g', 'returns')],
    ['const a = 1; /** @type {uint8} */ const K = 300;\n' + use('K'), onOwnLine('K')],
  ] as const) {
    const { verified, messages } = await check(code, false);
    expect(verified).toEqual([]);
    expect(messages).toContain(message);
  }
});

// `new A([1, 2]).m()` is NaN, and neither the array nor its field is NaN.
test.each([
  ['array', 'constructor(a) { /** @type {Array<number>} */ this.a = a; }', onOwnLine('this.a')],
  ['array brackets', 'constructor(a) { /** @type {number[]} */ this.a = a; }', onOwnLine('this.a')],
  ['property', '/** @type {Array<number>} */ a = K;', onOwnLine('a')],
  ['after the field', 'a = 300; /** @type {uint8} */', onOwnLine('a')],
  [
    'descriptor',
    'constructor(a) { Object.defineProperties(this, { /** @type {Array<number>} */ a: { value: a } }); }',
    onOwnLine('a'),
  ],
  [
    'parameter',
    'n = 0; /** @param {string} a */ constructor(a) { this.a = a; }',
    onOwnLine('the constructor', 'param'),
  ],
])('does not read a field with a lost type as a number: %s', async (_, members, message) => {
  expect(await check(method(members, 'return this.a * 1;'))).toMatchObject({ verified: [], messages: [message] });
});

test('does not read an inherited field with a lost type as a number', async () => {
  const base = 'class B { constructor(a) { /** @type {Array<number>} */ this.a = a; } }\n';
  const code = base + method('', 'return this.a * 1;').replace('class A', 'class A extends B');
  expect(await check(code)).toMatchObject({ verified: [], messages: [onOwnLine('this.a')] });
});

test('rejects a lost type in a method, a callee and a getter', async () => {
  const field = '\n /** @type {float64} */\n a = 300;';
  for (const [members, body, message] of [
    ['', '/** @type {uint8} */ const y = this.a; return y;', onOwnLine('y')],
    ['', '/** @type {uint8} */ const y = this.a; this.a = y; return y;', onOwnLine('y')],
    ['n = 0; /** @returns {uint8} */ g() { return 300; }', 'this.a = 1; return this.g();', onOwnLine('g', 'returns')],
    ['n = 0; /** @returns {uint8} */ get g() { return this.a; }', 'return this.g;', onOwnLine('g', 'returns')],
  ] as const)
    expect(await check(method(field + members, body, 'true'))).toMatchObject({ verified: [], messages: [message] });
});

test('a TypeScript class reports a lost type', async () => {
  const code = (comment: string) =>
    `export class A {\n  v: number = 0;\n  /** @ensures Object.is(result, x) */\n  m(x: number): number { ${comment} const y = x; this.v = y; return y; }\n}\n`;
  expect(await check(code('/** @type {uint8} */'), false, 'ts')).toMatchObject({ messages: [onOwnLine('y')] });
  expect(await check(code(''), false, 'ts')).toMatchObject({ verified: ['A.m'], messages: [] });
});
