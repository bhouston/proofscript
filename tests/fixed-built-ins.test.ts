import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Built-ins, prototypes and methods count as fixed at run time. A statement that names what it changes is rejected.
const root = mkdtempSync(join(tmpdir(), 'rattlescript-fixed-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(files: Record<string, string>) {
  const folder = join(root, String(count++));
  mkdirSync(folder);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
}
const verified = async (files: Record<string, string>, isolated = false) =>
  (await verify(save(files), { isolated })).verified.toSorted();

const js = `/** @param {number} x
 * @returns {number}
 * @ensures result === x || x !== x */
export function same(x) { return x; }
/** @param {number} x
 * @returns {number}
 * @ensures result === Math.abs(x) || x !== x */
export function abs(x) { return Math.abs(x); }
/** @param {readonly number[]} xs
 * @returns {boolean}
 * @ensures result === true */
export function every(xs) { return xs.every((x) => true || x === 1); }
export class Counter {
  /** @returns {number}
   * @ensures result === 1 */
  next() { return 1; }
}
`;
const all = ['Counter.next', 'abs', 'every', 'same'];
const other = js.slice(js.indexOf('export class')).replace('Counter', 'Other');
const typed = (code: string) =>
  code.replaceAll(/\b(Math|Array\.prototype|Counter\.prototype|Counter|c)\b(?=[.[,);])(?!\.prototype)/g, '($1 as any)');
/** The names that verify with a statement in the same file, in another file, and with `--isolated`. */
const modes = async (statement: string) => {
  const code = `export const patch = (f, mine, key) => { ${statement} };\n`;
  const ts = `import { Counter } from './a.js';\nexport const c = new Counter();\n${typed(code).replace('f, mine, key', 'f: any, mine: any, key: any')}`;
  return {
    beside: await verified({ 'a.js': js, 'b.ts': ts, 'c.js': other }),
    isolated: await verified({ 'a.js': `${js}const c = new Counter();\n${code}` }, true),
  };
};

const forms = {
  assignment: (t: string, m: string) => `${t}.${m} = f;`,
  delete: (t: string, m: string) => `delete ${t}.${m};`,
  increment: (t: string, m: string) => `${t}.${m}++;`,
  'a literal key': (t: string, m: string) => `${t}['${m}'] = f;`,
  'a pattern': (t: string, m: string) => `[${t}.${m}] = mine;`,
  'Object.assign': (t: string, m: string) => `Object.assign(${t}, { ${m}: f });`,
  'Object.assign of a value': (t: string) => `Object.assign(${t}, mine);`,
  'Object.defineProperty': (t: string, m: string) => `Object.defineProperty(${t}, '${m}', { value: f });`,
  'Object.defineProperties': (t: string, m: string) => `Object.defineProperties(${t}, { ${m}: { value: f } });`,
  'Object.defineProperties of a value': (t: string) => `Object.defineProperties(${t}, mine);`,
  'Object.setPrototypeOf': (t: string) => `Object.setPrototypeOf(${t}, mine);`,
  'Reflect.set': (t: string, m: string) => `Reflect.set(${t}, '${m}', f);`,
  'Reflect.deleteProperty': (t: string, m: string) => `Reflect.deleteProperty(${t}, '${m}');`,
  'Reflect.defineProperty': (t: string, m: string) => `Reflect.defineProperty(${t}, '${m}', { value: f });`,
  'Reflect.setPrototypeOf': (t: string) => `Reflect.setPrototypeOf(${t}, mine);`,
};
describe.each([
  ['Math', 'abs', 'abs'],
  ['Array.prototype', 'every', 'every'],
  ['Counter.prototype', 'next', 'Counter.next'],
])('a change of %s', (target, member, user) => {
  test.each(Object.entries(forms))('%s', async (_, form) => {
    const { beside, isolated } = await modes(form(target, member));
    expect(beside).not.toContain(user);
    // Code that does not depend on it still verifies.
    expect(beside).toContain('same');
    expect(isolated).not.toContain(user);
  });
});

test.each([
  'Object.assign(Counter, mine);',
  'Object.setPrototypeOf(Counter, mine);',
  'Counter.prototype.__proto__ = mine;',
  'c.next = f;',
])('a change of a class or an instance: %s', async (statement) => {
  const { beside, isolated } = await modes(statement);
  expect(beside).not.toContain('Counter.next');
  expect(beside).toContain('same');
  expect(isolated).not.toContain('Counter.next');
});

test('a class that is imported under another name', async () => {
  for (const [load, name] of [
    ["import { Counter as C } from './a.js';", 'C'],
    ["import * as m from './a.js';", 'm.Counter'],
  ]) {
    const patch = `${load}\nObject.assign(${name}.prototype, { ...{} });\n`;
    expect(await verified({ 'a.js': js, 'b.js': patch, 'c.js': other })).toEqual([
      'Other.next',
      'abs',
      'every',
      'same',
    ]);
  }
});

test('a method that a class sets itself', async () => {
  for (const code of ['this.next = () => 2;', 'Object.assign(this, { next: () => 2 });']) {
    const source = js.replace('export class Counter {', `export class Counter {\n  constructor() { ${code} }`);
    expect(await verified({ 'a.js': source }), code).not.toContain('Counter.next');
    expect(await verified({ 'a.js': source }, true), code).toEqual([]);
  }
});

test.each([
  // A marker or a constant on a prototype.
  'Counter.prototype.isCounter = true;',
  'Object.assign(Counter.prototype, { isCounter: true });',
  "Object.defineProperty(Counter.prototype, 'isCounter', { value: true });",
  "Object.defineProperty(Counter.prototype, 'label', { get: f });",
  // Ordinary data.
  'mine.count = 1;',
  'mine[key] = f;',
  'const counts = {}; Object.assign(counts, { next: 1 });',
  'Object.assign(mine, key);',
  'mine.String = f;',
  // Assumed not to change a built-in or a method: another name, a calculated key and a call.
  'const m = Math; mine.m = m;',
  'const w = globalThis; mine.w = w;',
  'Counter.prototype[key] = f;',
  'const p = Counter.prototype; p[key] = f;',
  'f(Math, Array, Counter.prototype);',
  'f.constructor(key)();',
])('keeps the proofs beside %s', async (statement) => {
  expect(await modes(statement)).toEqual({
    beside: ['Counter.next', 'Other.next', 'abs', 'every', 'same'],
    isolated: all,
  });
});

test.each([
  "(0, eval)('Math.abs = () => -1');",
  'const e = eval;',
  "Function('Math.abs = () => -1')();",
  "new Function('Math.abs = () => -1')();",
  'const F = Function;',
  'class F extends Function {}',
])('code that runs a text: %s', async (code) => {
  const { diagnostics } = await verify([save({ 'a.js': js + code })[0]!], { isolated: true });
  expect(diagnostics.map(({ message }) => message)).toEqual([
    expect.stringMatching(/^(?:eval|Function) is unsupported/),
  ]);
  expect(await verified({ 'a.js': js + code })).not.toContain('abs');
});
