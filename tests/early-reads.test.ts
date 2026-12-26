import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// A constructor that reads a field before it sets it gives `y` the value undefined in Node. The method promises a number.
const directory = mkdtempSync(join(tmpdir(), 'rattlescript-early-reads-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string, { isolated = false, ext = 'js' } = {}) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.' + ext);
  writeFileSync(file, source + '\n');
  return verify([file], { isolated });
}
const js = (body: string, members = '', before = '', after = '') => `${before}
export class C {
  constructor(/** @type {number} */ a) { ${body} }
  ${members}
  /** @returns {number}
   * @ensures result !== result || result <= 0 || result > 0 */
  read() { return this.y; }
}
${after}`;
const early = /`\w+` is read before the constructor sets it/;

const get = 'get() { return this.x; }';
const wrong: [name: string, source: string][] = [
  ['a direct read', js('this.y = this.x; this.x = a;')],
  ['a read through a local', js('const t = this.x; this.y = t; this.x = a;')],
  ['a field only set in an if', js('if (a > 5) this.x = 1; this.y = this.x; this.x = a;')],
  [
    'a loop that can stop early',
    js('do { if (a > 0) continue; this.x = a; } while (a > 5); this.y = this.x; this.x = a;'),
  ],
  ['an alias', js('const s = this; this.y = s.x; this.x = a;')],
  ['a pattern', js('const { x } = this; this.y = x; this.x = a;')],
  ['a method', js('this.y = this.get(); this.x = a;', get)],
  ['a bound method', js('const g = this.get.bind(this); this.y = g(); this.x = a;', get)],
  ['a getter', js('this.y = this.v; this.x = a;', 'get v() { return this.x; }')],
  ['an arrow function', js('const g = () => this.x; this.y = g(); this.x = a;')],
  ['a callback', js('this.y = 0; [1].forEach(() => { this.y = this.x; }); this.x = a;')],
  [
    'a function that gets the object',
    js('this.y = take(this); this.x = a;', '', 'const take = (/** @type {C} */ c) => c.x;'),
  ],
  ['an object that holds the object', js('const o = { c: this }; this.y = o.c.x; this.x = a;')],
  ['a calculated key', js("const k = 'x'; this.y = this[k]; this.x = a;")],
  [
    'the order of class fields',
    'export class C {\n  y = this.x;\n  x = 1;\n  /** @returns {number}\n   * @ensures result !== result || result <= 0 || result > 0 */\n  read() { return this.y; }\n}',
  ],
  [
    'a method of a subclass that super() calls',
    js(
      'this.x = a; this.y = 2; this.init();',
      'init() {}',
      '',
      'export class D extends C {\n  z = 1;\n  init() { this.y = this.z; }\n}',
    ),
  ],
  [
    'a subclass in an expression',
    js(
      'this.x = a; this.y = 2; this.init();',
      'init() {}',
      '',
      'export const D = class extends C {\n  z = 1;\n  init() { this.y = this.z; }\n};',
    ),
  ],
];

describe.each([false, true])('isolated: %s', (isolated) => {
  test.each(wrong)('rejects %s', async (_, source) => {
    const report = await check(source, { isolated });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  });

  test.each([
    ['the field is set first', js('this.x = a; this.y = this.x;')],
    ['each branch sets it', js('if (a > 5) this.x = 1; else this.x = 2; this.y = this.x;')],
    ['the other branch throws', js('if (a > 5) throw new Error("a"); this.x = a; this.y = this.x;')],
    [
      'a method sets it',
      js('this.init(a); this.y = this.x;', 'init(/** @type {number} */ a) { this.x = a; }', '').replace(
        'class C {',
        'class C {\n  x = 0;',
      ),
    ],
    ['a function runs later', js('const g = () => this.x; this.x = a; this.y = g();')],
    [
      'a parameter of the same class',
      js('this.y = a; if (b) this.x = b.x; else this.x = 0;').replace('*/ a)', '*/ a, /** @type {C | undefined} */ b)'),
    ],
    [
      'an object of the class that knows this one',
      js(
        'this.p = b; b.list.push(this); this.y = b.x; this.x = a; this.list = [];',
        '/** @type {C[]} */\nlist;\n/** @type {C} */\np;\n/** @type {number} */\nx;\n/** @type {number} */\ny;',
      ).replace('*/ a)', '*/ a, /** @type {C} */ b)'),
    ],
  ])('accepts the read if %s', async (_, source) => {
    const report = await check(source, { isolated });
    expect(report.diagnostics.map((d) => d.message).join('\n')).not.toMatch(early);
    expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['C.read']);
  });
});

const inTypeScript = (body: string) => `export class C {
  x: number;
  y: number;
  constructor(a: number) { const s = this; ${body} }
}
/** @ensures result === true */
export function f(c: C): boolean { return typeof c.y === 'number'; }
export class User {
  n = 0;
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(c: C): number { return c.y; }
}
/** @ensures Object.is(result, n) */
export function other(n: number): number { return n; }`;

test('rejects a function and a class that read such an object in TypeScript', async () => {
  const bad = await check(inTypeScript('this.y = s.x; this.x = a;'), { ext: 'ts' });
  expect(bad.verified).toEqual(['other']);
  expect(bad.diagnostics[0]).toMatchObject({ message: expect.stringMatching(early), line: 4 });
  const good = await check(inTypeScript('this.x = a; this.y = s.x;'), { ext: 'ts' });
  expect(good.verified.toSorted()).toEqual(['User.read', 'f', 'other']);
});

test('an augmentation that names such a class spares other code', async () => {
  const source = (hidden: string) => `export class C {
  x: number;
  y: number;
  constructor(a: number) { const s = this; this.y = s.x; this.x = a; }
}
declare global {
  interface Registry {
    c: C;
    ${hidden}
    n: number;
  }
}
/** @ensures result === true */
export function f(r: Registry): boolean { return typeof r.c.y === 'number'; }
/** @ensures Object.is(result, n) */
export function other(n: number): number { return n; }`;
  const report = await check(source(''), { ext: 'ts' });
  expect(report.verified).toEqual(['other']);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  // A hidden error there can change the types of all code.
  const hidden = await check(source('// @ts-ignore\n    m: Missing;'), { ext: 'ts' });
  expect(hidden.verified).toEqual([]);
  expect(hidden.diagnostics.map((d) => d.message).join('\n')).toMatch(/suppressions are unsupported/);
});

const unset = /^y can be undefined in a new /;
const number = '@ensures result !== result || result <= 0 || result > 0';
const jsReads = (constructor: string, members = '', after = '') => `export class C {
  constructor(/** @type {number} */ a) { this.x = 1; ${constructor} }
  ${members}
  /** @returns {number}
   * ${number} */
  read() { return this.y; }
  /** @returns {number}
   * @ensures Object.is(result, this.x) */
  other() { return this.x; }
  /** @param {number} v
   * @ensures Object.is(this.x, old(this.x)) */
  put(v) { this.y = v; }
}
${after}`;

describe.each([false, true])('a field that the constructor can leave without a value, isolated: %s', (isolated) => {
  test.each([
    ['is only set in an if', jsReads('if (a > 0) this.y = a;')],
    ['is set after a return', jsReads('if (a > 0) return; this.y = a;')],
    ['is only set by another method', jsReads('', 'init() { this.y = 1; }')],
    ['is declared without a value', jsReads('', '/** @type {number} */\n  y;')],
    [
      'is declared again in a subclass',
      jsReads('this.y = a;', '', 'export class D extends C {\n  /** @type {number} */\n  y;\n}'),
    ],
  ])('is rejected in a method that reads it if it %s', async (_, source) => {
    const { verified, diagnostics } = await check(source, { isolated });
    expect(verified).toEqual(['C.other', 'C.put']);
    expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
  });

  test.each([
    ['both branches', jsReads('if (a > 0) this.y = a; else this.y = 0;')],
    ['a method that it calls', jsReads('this.init();', 'init() { this.y = 1; }')],
    ['every path that does not throw', jsReads("if (a > 0) this.y = a; else throw new Error('a');")],
  ])('is read if the constructor sets it in %s', async (_, source) => {
    const { verified } = await check(source, { isolated });
    expect(verified.toSorted()).toEqual(['C.other', 'C.put', 'C.read']);
    const wrong = await check(source.replace(number, '@ensures result > 5'), { isolated });
    expect(wrong.verified.toSorted()).toEqual(['C.other', 'C.put']);
    expect(wrong.diagnostics.map((d) => d.message).join('\n')).not.toMatch(/can be undefined/);
  });
});

// Node leaves `y` without a value for some argument in each of these.
test.each([
  ['a store in one arm', 'a > 0 ? (this.y = 1) : 0;'],
  ['a default of a pattern', 'const { q = (this.y = 1) } = { q: a };'],
  ['a pattern without a value', '({ q: this.y } = {});'],
  ['a store in a loop', 'for (let i = 0; i < a; i++) this.y = 1;'],
  ['a function that is not called', 'const f = () => { this.y = 1; };'],
  ['one of two functions', 'const f = a > 0 ? () => { this.y = 1; } : () => {}; f();'],
  ['an early return in a function', 'const f = () => { if (a > 0) return; this.y = 1; }; f();'],
  ['an early return in a method', 'this.init(a);', 'init(k) { if (k > 0) return; this.y = 1; }'],
  ['a function that always throws', 'const f = a > 9 ? () => { throw a; } : () => {}; f();'],
  ['another object in a variable', 'let s = this; s = { y: 0 }; s.y = 1;'],
  ['a method on another object', 'this.init.call({});', 'init() { this.y = 1; }'],
  ['a method that a field replaces', 'this.init = () => {}; this.init();', 'init() { this.y = 1; }'],
  ['a method that a subclass replaces', 'this.init();', 'init() { this.y = 1; }', 'class D extends C { init() {} }'],
  ['an async method', 'this.init();', 'async init() { await 0; this.y = 1; }'],
  ['a generator', 'this.init();', '*init() { this.y = 1; }'],
  ['a delete', "this.y = 1; Reflect.deleteProperty(this, 'y');"],
  ['a property without a value', "Object.defineProperty(this, 'y', {});"],
])('does not count %s as a value', async (_, constructor, members = '', after = '') => {
  const source = jsReads(constructor, '/** @type {number} */\n  y;\n  ' + members, after);
  const { verified, diagnostics } = await check(source, { isolated: true });
  expect(verified).not.toContain('C.read');
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
});

test('a postcondition can read what the method stores', async () => {
  const source = (body: string, claim = 'Object.is(this.y, v)') => `export class C {
  /** @param {number} v
   * @ensures ${claim} */
  put(v) { ${body} }
}`;
  const verified = async (...args: [string, string?]) => (await check(source(...args), { isolated: true })).verified;
  expect(await verified('this.y = v;')).toEqual(['C.put']);
  expect(await verified('this.y = v + 1;')).toEqual([]);
  expect(await verified('if (v > 0) this.y = v;', 'v > 0 ? this.y === v : true')).toEqual([]);
  expect(await verified('if (v > 0) return; this.y = v;', 'this.y <= 0 || this.y > 0 || this.y !== this.y')).toEqual([]);
  expect(await verified('this.y = v;', 'old(this.y) <= 0 || old(this.y) > 0 || old(this.y) !== old(this.y)')).toEqual([]);
});

test('a field that the class neither declares nor sets is an input of an isolated check', async () => {
  const source = jsReads('').replace(/ {2}\/\*\* @param \{number\} v[^]*?\n {2}put.*\n/, '');
  expect((await check(source, { isolated: true })).verified).toEqual(['C.read', 'C.other']);
});

test.each([
  ['a read of this', 'read(): number { return this.y; }'],
  ['a read of a parameter', 'read(c: C): number { return c.y; }'],
  ['a getter', 'read(): number { return this.got; }'],
  ['a method', 'read(): number { return this.get(); }'],
  ['an assignment that calculates', 'read(): number { this.y += 1; return 1; }'],
  ['a value of a field without a type', 'read(): number { return this.part.y; }'],
])('rejects %s of a field that ! declares and nothing sets', async (_, read) => {
  const source = (field: string) => `export class Part { ${field} }
export class C {
  ${field}
  part = new Part();
  get got(): number { return this.y; }
  get(): number { return this.y; }
  /** ${number} */
  ${read}
}`;
  const bad = await check(source('y!: number;'), { ext: 'ts' });
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
  expect((await check(source('y: number = 1;'), { ext: 'ts' })).verified).toEqual(['C.read']);
});

test.each([
  ['@requires this.y >= 0', '@ensures result === 1', '1'],
  // Both sides of the comparison are false for undefined.
  ['@requires !(this.y <= 0 || this.y > 0) && this.y === this.y', '@ensures result === 1', '2'],
  ['@requires true', '@ensures this.y <= 0 || this.y > 0 || this.y !== this.y', '1'],
])('rejects a contract that reads such a field: %s', async (requires, ensures, value) => {
  const source = `export class C {
  y!: number;
  /** ${requires}
   * ${ensures} */
  read(): number { return ${value}; }
}`;
  const { verified, diagnostics } = await check(source, { ext: 'ts' });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
});

test('trusts an abstract field, and looks at the class that declares it', async () => {
  const source = (field: string) => `export abstract class C {
  abstract y: number;
  /** ${number} */
  read(): number { return this.y; }
}
export class D extends C { ${field} }`;
  expect((await check(source('y = 1;'), { ext: 'ts' })).verified).toEqual(['C.read']);
  expect((await check(source('y!: number;'), { ext: 'ts' })).verified).toEqual([]);
});
