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
