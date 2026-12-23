import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Any assignment may state the type of a field, so every one of them counts.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-nested-field-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = true, ext = 'js', others: Record<string, string> = {}) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(others)) writeFileSync(join(folder, name), text);
  const path = join(folder, 'main.' + ext);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated, numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

// `new A([1, 2]).m()` is NaN, and neither the array nor its field is NaN.
const read = `
  /** @returns {float64}
   * @ensures Object.is(result, this.a) || Number.isNaN(this.a) */
  m() { return this.a * 1; }
`;
const cls = (members: string, head = 'A') => `export class ${head} {\n  ${members}\n${read}}\n`;
const array = '\n/** @type {Array<number>} */\n';
const zero = 'constructor() { this.a = 0; }\n';
const nested = (type = 'Array<number>', name = 'a') =>
  `Field ${name} is declared as ${type} outside the top level of the constructor of its class. ` +
  'Declare the type there or on a class field';
const conflict = (own: string, other: string, name = 'a') =>
  `Field ${name} is declared as ${own} and also as ${other}. Declare one type`;

const undeclared: [string, string][] = [
  ['method', cls(`${zero} set(v) {${array}this.a = v; }`)],
  ['if', cls(`constructor(a) { if (a) {${array}this.a = a; } }`)],
  ['if without a block', cls(`constructor(a) { if (a)${array}this.a = a; }`)],
  ['else', cls(`constructor(a) { if (!a) this.a = 0; else {${array}this.a = a; } }`)],
  ['loop', cls(`constructor(a) { for (const v of a) {${array}this.a = v; } }`)],
  ['try', cls(`constructor(a) { try {${array}this.a = a; } catch {} }`)],
  ['switch', cls(`constructor(a) { switch (a) { default:${array}this.a = a; } }`)],
  ['block', cls(`constructor(a) { {${array}this.a = a; } }`)],
  ['label', cls(`constructor(a) { x: {${array}this.a = a; } }`)],
  ['arrow', cls(`${zero} set(v) { const f = () => {${array}this.a = v; }; f(); }`)],
  ['function', cls(`${zero} set(v) { (function () {${array}this.a = v; }).call(this); }`)],
  ['setter', cls(`${zero} set b(v) {${array}this.a = v; }`)],
  ['quoted name', cls(`${zero} set(v) {${array}this['a'] = v; }`)],
  ['parentheses', cls(`${zero} set(v) {${array}(this.a) = v; }`)],
  ['parenthesized assignment', cls(`${zero} set(v) {${array}(this.a = v); }`)],
  ['logical assignment', cls(`${zero} set(v) {${array}this.a ||= v; }`)],
  ['chain', cls(`${zero} set(v) {${array}this.a = this.b = v; }`)],
  ['second in a chain', cls(`${zero} set(v) {${array}this.b = this.a = v; }`)],
  ['return', cls(`${zero} set(v) {${array}return this.a = v; }`)],
  ['no value, in the constructor', cls(`constructor() {${array}this.a; }`)],
  ['no value, in a method', cls(`${zero} set(v) {${array}this.a; this.a = v; }`)],
  ['alias of this', cls(`${zero} set(v) { const self = this;${array}self.a = v; }`)],
  ['Object.assign', cls(`constructor(v) { Object.assign(this, {${array}a: v }); }`)],
  ['defineProperty', cls(`constructor(v) {${array}Object.defineProperty(this, 'a', { value: v }); }`)],
  [
    'defineProperties in a method',
    cls(`${zero} set(v) { Object.defineProperties(this, {${array}a: { value: v } }); }`),
  ],
  ['static block', cls(`${zero} static { const b = new A();${array}b.a = [1]; }`)],
  ['parameter of a function', cls(zero) + `/** @param {A} b */\nexport function f(b, v) {${array}b.a = v; }\n`],
  ['untyped parameter', cls(zero) + `export function f(b, v) {${array}b.a = v; }\n`],
  ['derived class', cls(zero) + `export class B extends A { set(v) {${array}this.a = v; } }\n`],
  [
    'constructor of a derived class',
    cls(zero) + `export class B extends A { constructor(v) { super();${array}this.a = v; } }\n`,
  ],
  ['field of a derived class', cls(zero) + `export class B extends A {${array}a = K; }\n`],
  ['derived class expression', cls(zero) + `export const B = class extends A { set(v) {${array}this.a = v; } };\n`],
  [
    'base class',
    `export class B { set(v) {${array}this.a = v; } }\n` + cls('constructor() { super(); this.a = 0; }', 'A extends B'),
  ],
];

test.each(undeclared)('does not read a field as a number that is typed elsewhere: %s', async (_, code) => {
  expect(await check(code)).toMatchObject({ verified: [], messages: [nested()] });
});

// Reading the field as a number needs its type at the top level of the constructor.
test.each([true, false])('names the place for the declaration, isolated: %s', async (isolated) => {
  // Without isolated mode, TypeScript reports the same mismatch as well.
  const { verified, messages } = await check(undeclared[0]![1], isolated);
  expect(verified).toEqual([]);
  expect(messages).toContain(nested());
});

test('finds a type in the module of an imported class and in the module that imports it', async () => {
  const base = `export class Base { constructor() { this.a = 0; }\n set(v) {${array}this.a = v; } }\n`;
  const use = "import { Base } from './base.js';\n";
  const reader = `export class R {
  /** @param {Base} b
   * @returns {float64}
   * @ensures Object.is(result, b.a) || Number.isNaN(b.a) */
  f(b) { return b.a * 1; }
}
`;
  expect(await check(use + cls('', 'A extends Base'), true, 'js', { 'base.js': base })).toMatchObject({
    verified: [],
    messages: [nested()],
  });
  expect(await check(use + reader, true, 'js', { 'base.js': base })).toMatchObject({
    verified: [],
    messages: [nested()],
  });
  const plain = { 'base.js': 'export class Base { constructor() { this.a = 0; } }\n' };
  expect(await check(use + reader, true, 'js', plain)).toMatchObject({ verified: ['R.f'], messages: [] });
  expect(await check(use + reader + `export function g(b, v) {${array}b.a = v; }\n`, true, 'js', plain)).toMatchObject({
    verified: [],
    messages: [nested()],
  });
});

const same = (field: string, returns = 'float64') =>
  `\n/** @returns {${returns}}\n * @ensures Object.is(result, this.${field}) */\nget() { return this.${field}; }\n`;
const typed = (type: string, value = '0') => `constructor() {\n/** @type {${type}} */\nthis.a = ${value}; }\n`;
const later = (type: string, value = 'v') => `set(v) {\n/** @type {${type}} */\nthis.a = ${value}; }\n`;
const plain = (members: string) => `export class A {\n${members}\n}\n`;

test.each([
  ['number', 'Array<number>'],
  ['uint8', 'number'],
  ['float64', 'string'],
  ['number', 'number|null'],
  ['boolean', 'number'],
  ['Array<number>', 'Array<string>'],
  ['string', 'number'],
])('rejects a field declared as %s and as %s', async (own, other) => {
  for (const [first, second] of [
    [typed(own), later(other)],
    [`\n/** @type {${own}} */\na = K;\n`, later(other)],
    [`constructor(v) {\n/** @type {${own}} */\nthis.a = 0;\n/** @type {${other}} */\nthis.a = v; }\n`, ''],
  ] as const) {
    const { verified, messages } = await check(plain(first + second + same('a')));
    expect(verified).toEqual([]);
    expect(messages[0]).toMatch(/^(?:Conflicting field types for a|Field a is declared as .* and also as .*)$/);
  }
});

test('does not fall back to a string field whose types disagree', async () => {
  const members = typed('string', "''") + later('number');
  const claim =
    '/** @returns {boolean}\n * @ensures result === true */\n' +
    'm() { return this.eq(); }\n eq(\n/** @type {string} */\ns = this.a) { return s === s; }\n';
  expect((await check(plain(members + claim))).verified).toEqual([]);
  // Another method of the class does not depend on the field.
  const other = 'b = 1;\n/** @returns {float64}\n * @ensures Object.is(result, this.b) */\nm() { return this.b; }\n';
  expect(await check(plain(members + other))).toMatchObject({ verified: ['A.m'], messages: [] });
});

test.each([
  ['number', '0', 'number'],
  ['float64', '0', 'float64'],
  ['boolean', 'true', 'boolean'],
])('accepts a nested type that agrees with the constructor: %s', async (type, value) => {
  for (const place of [
    later(type),
    `constructor2() {}\nset(v) { if (v) {\n/** @type {${type}} */\nthis.a = v; } }\n`,
    `set(v) { const self = this;\n/** @type {${type}} */\nself.a = v; }\n`,
  ]) {
    const returns = type === 'boolean' ? 'boolean' : 'float64';
    const claim = `\n/** @returns {${returns}}\n * @ensures result === this.a || !(this.a === this.a) */\nget() { return this.a; }\n`;
    expect(await check(plain(typed(type, value) + place + claim))).toMatchObject({ verified: ['A.get'], messages: [] });
  }
});

test.each([
  [
    'a plain number without a type in the constructor',
    plain('constructor() { this.a = 0; }\n' + later('number') + same('a')),
  ],
  ['a type that the declared one covers', plain(typed('number|null') + later('null', 'null') + read)],
  ['another spelling', plain(typed('?number') + later('number | null') + read)],
  ['a static field', plain(`constructor() { this.a = 0; }\nstatic set(v) {${array}this.a = v; }\n` + same('a'))],
  ['a static block', plain(`constructor() { this.a = 0; }\nstatic {${array}this.a = K; }\n` + same('a'))],
  ['another class', plain(typed('number') + same('a')) + `class B { constructor(v) {${array}this.a = v; } }\n`],
  [
    'a class with a base class from elsewhere',
    "import { E } from 'events';\n" +
      plain(typed('number') + same('a')) +
      `class B extends E { constructor(v) { super();${array}this.a = v; } }\n` +
      `class D extends E.Emitter { constructor(v) { super();${array}this.a = v; } }\n` +
      `class C extends EventTarget { constructor(v) { super();${array}this.a = v; } }\n`,
  ],
  ['a different field', plain(`constructor(v) { this.a = 0; if (v) {${array}this.b = v; } }\n` + same('a'))],
])('accepts %s', async (_, code) => {
  const { verified, messages } = await check(
    code
      .replaceAll('this.a * 1', 'this.a === null ? 1 : 1')
      .replaceAll('Object.is(result, this.a) || Number.isNaN(this.a)', 'result === 1'),
  );
  expect({ verified: verified.length, messages }).toEqual({ verified: 1, messages: [] });
});

test('rejects a class whose base may be this class', async () => {
  const mixin = `export const mix = (Base) => class extends Base { set(v) {${array}this.a = v; } };\n`;
  expect(await check(cls(zero) + mixin)).toMatchObject({ verified: [], messages: [nested()] });
});

test('checks a TypeScript class', async () => {
  const code = (type: string) =>
    `export class A {\n  a: number = 0;\n  set(v: number) {\n/** @type {${type}} */\nthis.a = v; }\n` +
    '  /** @ensures Object.is(result, this.a) */\n  get(): number { return this.a; }\n}\n';
  expect(await check(code('Array<number>'), false, 'ts')).toMatchObject({
    verified: [],
    messages: [conflict('number', 'Array<number>')],
  });
  expect(await check(code('number'), false, 'ts')).toMatchObject({ verified: ['A.get'], messages: [] });
});

test('asks for a nested comment on its own line', async () => {
  const code = cls(`${zero} set(v) { /** @type {Array<number>} */ this.a = v; }`);
  const message = 'Put the @type comment of this.a on its own line';
  expect(await check(code)).toMatchObject({ verified: [], messages: [message] });
  const inner = cls(`${zero} set(v) { if (v && (/** @type {Array<number>} */ this.a = v)) return; }`);
  expect(await check(inner)).toMatchObject({ verified: [], messages: [message] });
});
