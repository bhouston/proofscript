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

// Each verifies if `x` is set at the top.
const S = 'const s = this;';
const some =
  '/** @returns {{ x?: number }} */ function some(/** @type {number} */ a) { return a > 5 ? { x: a } : {}; }';
const twins: [name: string, body: string, members?: string, before?: string][] = [
  ['an object method that returns', `${S} const o = { m() { return 1; } }; this.y = s.x; o.m(); this.x = a;`],
  ['an object method that sets it later', `${S} const o = { m() { s.x = 1; } }; this.y = s.x; o.m(); this.x = a;`],
  [
    'a setter after its getter',
    'this.y = 0; this.v = 1; this.x = a;',
    'get v() { return 1; } set v(/** @type {number} */ n) { this.y = this.x; }',
  ],
  [
    'a getter after its setter',
    'this.y = this.v; this.x = a;',
    'set v(/** @type {number} */ n) {} get v() { return this.x; }',
  ],
  ['a switch without default', `${S} let t = 0; switch (a) { case 1: t = s.x; } this.y = t; this.x = a;`],
  ['finally', `${S} let t = 0; try { t = s.x; } finally { a++; } this.y = t; this.x = a;`],
  [
    'the second round of a loop',
    `${S} let t = 0; this.y = 0; for (let i = 0; i < 2; i++) { this.y = t; t = s.x; } this.x = a;`,
  ],
  [
    'the second round after continue',
    `${S} let t = 0; this.y = 0; for (let i = 0; i < 2; i++) { this.y = t; t = s.x; if (a) continue; } this.x = a;`,
  ],
  [
    'a function that runs again',
    `${S} let t = 0; this.y = 0; const g = () => { this.y = t; }; g(); t = s.x; g(); this.x = a;`,
  ],
  [
    'a function that runs when each field is set',
    `${S} this.y = 0; const t = s.x; this.x = a; const g = () => { this.y = t; }; g();`,
  ],
  ['an async method', 'this.init(); this.y = this.x; this.x = a;', 'async init() { await null; this.x = 1; }'],
  ['a generator', 'this.init(); this.y = this.x; this.x = a;', '*init() { this.x = 1; }'],
  [
    'a tagged template',
    'this.y = tag`${this}`; this.x = a;',
    '',
    '/** @param {TemplateStringsArray} _ @param {C} c */ function tag(_, c) { return c.x; }',
  ],
  ['Object.assign with an optional field', 'Object.assign(this, some(a)); this.y = this.x; this.x = a;', '', some],
];

describe.each([false, true])('with a twin that sets the field first, isolated: %s', (isolated) => {
  test.each(twins)('%s', async (_, body, members, before) => {
    const bad = await check(js(body, members, before), { isolated });
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
    const good = await check(js('this.x = a; ' + body, members, before), { isolated });
    expect(good.verified, JSON.stringify(good.diagnostics)).toEqual(['C.read']);
  });

  const fields = '/** @type {number} */\nx;\n/** @type {number} */\ny;';
  // The second constructor differs only in a read that can give undefined.
  test.each<[name: string, good: string, bad: string, members?: string, before?: string]>([
    [
      'an object method that runs later',
      `${S} const o = { m() { return s.x; } }; this.x = a; this.y = o.m();`,
      `${S} const o = { m() { return s.x; } }; this.y = o.m(); this.x = a;`,
    ],
    [
      'a setter that returns early for the same value',
      'this.v = a; this.y = this.x;',
      'this.y = this.x; this.v = a;',
      'get v() { return this.x; } set v(/** @type {number} */ n) { if (this.x === n) return; this.x = n; }',
    ],
    [
      'a setter that reads the old value first',
      'this.v = a; this.y = this.x;',
      'this.y = this.x; this.v = a;',
      'get v() { return this.x; } set v(/** @type {number} */ n) { const old = this.x; if (old === n) return; this.x = n; }',
    ],
    ['??=', 'this.x ??= a; this.y = this.x;', 'this.x &&= a; this.y = this.x;'],
    ['||=', 'this.x ||= a; this.y = this.x;', 'this.y = this.x; this.x ||= a;'],
    [
      'Object.assign with a typed object',
      'Object.assign(this, some(a)); this.y = this.x;',
      'this.y = this.x; Object.assign(this, some(a));',
      '',
      'const some = (/** @type {number} */ x) => ({ x });',
    ],
    [
      'Object.assign with options of any type',
      'Object.assign(this, some); this.y = this.x;',
      'this.y = this.x; Object.assign(this, some);',
      '',
      '/** @type {any} */\nconst some = JSON.parse(\'{"x":1}\');',
    ],
  ])('accepts %s', async (_, good, bad, members = '', before = '') => {
    const report = await check(js(good, `${fields} ${members}`, before), { isolated });
    expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['C.read']);
    const rejected = await check(js(bad, `${fields} ${members}`, before), { isolated });
    expect(rejected.verified).toEqual([]);
    expect(rejected.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  });
});

test('trusts the fields of a class without a source, and follows a store through super', async () => {
  const contract = '/** @ensures result === true */';
  const source = (base: string, body: string) => `${base}
export class C extends B {
  y: number;
  constructor() { super(); ${body} }
}
${contract}
export function f(c: C): boolean { return typeof c.y === 'number'; }`;
  const read = 'this.y = this.x;';
  const declared = await check(source('declare class B { x: number; constructor(); }', read), { ext: 'ts' });
  expect(declared.verified, JSON.stringify(declared.diagnostics)).toEqual(['f']);
  const written = 'class B { x!: number; set v(n: number) { this.x = n; } }';
  const missing = await check(source(written, `const s = this; this.y = s.x;`), { ext: 'ts' });
  expect(missing.verified).toEqual([]);
  expect(missing.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  const stored = await check(source(written, `super.v = 1; const s = this; this.y = s.x;`), { ext: 'ts' });
  expect(stored.verified, JSON.stringify(stored.diagnostics)).toEqual(['f']);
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
