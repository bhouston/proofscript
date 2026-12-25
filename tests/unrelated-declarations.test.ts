import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-unrelated-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

function save(files: Record<string, string>) {
  const dir = join(root, String(count++));
  mkdirSync(dir);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  });
}
async function check(source: string | Record<string, string>, options: Options = {}) {
  const [main] = save(typeof source === 'string' ? { 'a.ts': source } : source);
  const { verified, diagnostics, unchecked } = await verify([main!], options);
  return { verified, unchecked, messages: diagnostics.map((d) => d.message) };
}

const good = '/** @ensures result === x */\nexport function same(x: bigint): bigint { return x; }\n';
const wrong = '/** @ensures result === 5 */\nexport function wrong(): number { return 1; }\n';
const abs =
  '/** @requires x > -5 && x < 5\n * @ensures result >= 0 */\nexport function abs(x: number): number { return Math.abs(x); }\n';
const unknown = 'whose value is unknown here';

describe('declarations that no checked function uses', () => {
  test.each([
    'const o = { a: 1 };',
    'export const r = /x+/;',
    'const now = Date.now(), map = new Map<string, number>();',
    'let count = [1].length;',
    'const { a, b: [c] } = { a: 1, b: [2] };',
    'type T = Set<number> | { kind: 1 } | ((x: number) => void);',
    'type Keys = keyof { a: 1 };',
    'interface Shape extends Iterable<number> { [key: string]: unknown }',
    'enum E { A, B = "b".length }',
    'const enum E { A = 1 }',
    'declare const limit: number; declare function g(): number; declare class C {}',
    'declare namespace N { const x: number }',
    'export {}; declare global { interface Window { extra: number } }',
    ';',
  ])('%s', async (declaration) => {
    const report = await check(`${declaration}\n${good}${wrong}`);
    expect(report).toEqual({ verified: ['same'], unchecked: undefined, messages: ['Postcondition failed'] });
  });

  test('a function expression is counted as not checked', async () => {
    const report = await check(`export const f = function (): number { return 1; };\nclass Q {}\n${good}`);
    expect(report.verified).toEqual(['same']);
    expect(report.unchecked).toBe(1);
    expect(report.messages).toEqual([expect.stringContaining('Unsupported top-level class')]);
  });

  test.each([
    ['namespace N { export const x = 1; }', 'a namespace'],
    ['export default { a: 1 };', 'the export of an expression'],
    ['if (Date.now() > 1) {}', 'IfStatement'],
    ['export async function later() {}', 'an async function'],
    ['export function* many() {}', 'a generator function'],
  ])('%s is reported', async (statement, message) => {
    const report = await check(statement + '\n' + good);
    expect(report.verified).toEqual(['same']);
    expect(report.messages).toEqual([expect.stringContaining('Unsupported top-level statement: ' + message)]);
  });

  test('a contract is never skipped', async () => {
    for (const code of [
      'export const f = function (): number { return 1; };',
      'export const f = async (): Promise<number> => 1;',
      'export const f = { m(): number { return 1; } };',
      'namespace N { export function f(): number { return 1; } }',
      'export default (): number => 1;',
      'export async function f(): Promise<number> { return 1; }',
    ]) {
      const at = code.replace(/(m\(\)|export function|^export (?!function))/, '/** @ensures result === 2 */ $1');
      const { messages } = await check(at + '\n' + good);
      expect(messages, at).not.toEqual([]);
    }
    const calls = `import { ensures } from '@rattlescript/core';
      const f = function (): number { ensures((r: number) => r === 2); return 1; };\n${good}`;
    expect((await check(calls)).messages).toEqual([expect.stringContaining('Contracts are unsupported here')]);
  });

  test('every problem of a module that is rejected is listed in one run', async () => {
    const report = await check(
      `const s: string = 5;\nnamespace N { export const x = 1; }\nexport default {};\n/** @ensure x */\n${good}`,
    );
    expect(report.verified).toEqual([]);
    expect(report.unchecked).toBe(1);
    expect(report.messages).toEqual([
      expect.stringContaining('Unknown contract tag @ensure'),
      expect.stringContaining('TS2322'),
      expect.stringContaining('a namespace'),
      expect.stringContaining('the export of an expression'),
    ]);
  });

  test('a .rts file accepts only supported declarations', async () => {
    const rts = 'export function f(n: bigint): bigint ensures result === n; { return n; }\n';
    expect((await check({ 'a.rts': rts })).messages).toEqual([]);
    for (const declaration of ['const o = { a: 1 };', 'enum E { A }', 'type T = Set<number>;', ';'])
      expect((await check({ 'a.rts': declaration + '\n' + rts })).messages, declaration).toHaveLength(1);
  });
});

describe('a value that the check does not know', () => {
  const uses = (body: string, tag = 'result === result') =>
    `/** @ensures ${tag} */\nexport function use(): number { ${body} }\n`;
  test.each([
    ['a body', uses('return k;')],
    ['a postcondition', uses('return 1;', 'result >= k || result < k')],
    ['a precondition', uses('return 1;', 'false').replace('@ensures', '@requires k !== k\n * @ensures')],
    [
      'an invariant',
      uses('let i = 0;\n/** @invariant i <= k\n * @decreases 9 - i */\nwhile (i < 9) i++;\nreturn i;', 'result <= k'),
    ],
    ['a default', '/** @ensures result === x */\nexport function use(x: number = k): number { return x; }\n'],
    ['a helper', 'function helper(): number { return k; }\n' + uses('return helper();')],
    ['another constant', 'const also = k;\n' + uses('return also;')],
  ])('is not used in %s', async (_, code) => {
    // The initializer breaks the precondition, so its value has no meaning.
    const { verified, messages } = await check(`${abs}const k = abs(-9);\n${good}${code}`);
    expect(verified).toEqual(['abs', 'same']);
    expect(messages[0]).toMatch(new RegExp(unknown + '|Parameter defaults must be closed'));
  });

  test('is not used through an import', async () => {
    const b = 'export const k = Date.now();\nconst d = [1];\nexport default d.length;\n';
    for (const [names, value] of [
      ["import { k } from './b.js';", 'k'],
      ["import * as b from './b.js';", 'b.k'],
      ["import { k } from './c.js';", 'k'],
    ]) {
      const main = `${names}\n${good}${uses(`return ${value};`)}`;
      const report = await check({ 'a.ts': main, 'b.ts': b, 'c.ts': "export * from './b.js';" });
      expect(report.verified).toEqual(['same']);
      expect(report.messages.join()).toContain(`${value} is an imported constant ${unknown}`);
    }
  });

  test('can share its name with a local or a property', async () => {
    const report = await check(
      `const v = Date.now();\n${uses('const v = 3; return v;', 'result === 3')}
/** @ensures result === p.v */\nexport function read(p: { readonly v: bigint }): bigint { return p.v; }`,
    );
    expect(report).toMatchObject({ verified: ['use', 'read'], messages: [] });
  });

  test.each([
    ['enum E { A, B }', 'E', 'Numeric enums are unsupported'],
    ['enum E { A, B }\ntype T = E;', 'T', 'Numeric enums are unsupported'],
    ['type T = Set<number>;', 'T', 'Expected'],
    ['interface T { [key: string]: number }', 'T', 'Index signatures are unsupported'],
  ])('a signature cannot use %s', async (declaration, type, message) => {
    const { verified, messages } = await check(
      `${declaration}\n${good}/** @ensures true */\nexport function f(x: ${type}): number { return 1; }`,
    );
    expect(verified).toEqual(['same']);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
});

describe('code that is not checked but changes what a proof relies on', () => {
  test.each([
    'const q = (Math.abs = () => -7);',
    'const q = (() => { Math.abs = () => -7; return 1; })();',
    'const q = Object.assign(Math, { abs: () => -7 });',
    "const q = Object.defineProperty(Math, 'abs', { value: () => -7 });",
    'export const m = Math;',
    'export function patch() { Math.abs = () => -7; }',
    'export const patch = () => { Math.abs = () => -7; };',
    'export function patch(m = Math) { m.abs = () => -7; }',
    'export function patch() { (globalThis as any).Math = { abs: () => -7 }; }',
    "const q = Reflect.set(Math, 'abs', () => -7);",
    'const q = { p: (Math.abs = () => -7) };',
    'export class C { patch() { Math.abs = () => -7; } }',
    'const { a = (Math.abs = () => -7) } = {} as { a?: unknown };',
    'enum E { A = ((Math.abs = () => -7), 1) as number }',
    'export const f = function () { Math.abs = () => -7; };',
    "const q = new Function('Math.abs = () => -7')();",
    'Math.abs = () => -7;',
    'namespace N { Math.abs = () => -7; }',
    'export async function f() { Math.abs = () => -7; }',
    'export function f(xs: Set<number>) { Math.abs = () => -7; }',
    'export class C { static q = (Math.abs = () => -7); }',
  ])('a built-in: %s', async (code) => {
    const caller = abs.replace('abs(x: n', 'caller(x: n').replace('Math.abs', 'abs');
    const { verified, messages } = await check(`${code}\n${good}${abs}${caller}`);
    expect(verified).toEqual(['same']);
    expect(messages).toContainEqual(
      expect.stringMatching(/^Math may be replaced by code that is not checked, at a\.ts:1/),
    );
    expect(messages).toContain('Unverified callee abs');
  });

  test('a method of an array', async () => {
    const every =
      '/** @ensures result === true */\nexport function every(xs: readonly number[]): boolean { return xs.every((x) => true || x === 1); }\n';
    expect((await check('const q = [1].map(String);\n' + every)).verified).toEqual(['every']);
    const patch = 'const p = ([] as any).__proto__; const q = (p.every = () => false);\n';
    const report = await check(patch + good + every);
    expect(report.verified).toEqual(['same']);
    expect(report.messages).toEqual(['The method every may be replaced in this file']);
  });

  test('in another file of the program', async () => {
    const main = `import { k } from './b.js';\n${good}${abs.replace('Math.abs(x)', 'Math.abs(x) + k')}`;
    const report = await check({ 'a.ts': main, 'b.ts': 'export const k = 1;\nconst q = (Math.abs = () => -7);' });
    expect(report.verified).toEqual(['same']);
  });

  test.each([
    'const q = ((same as any) = () => 7n);',
    '(same as any) = () => 7n;',
    '[(same as any)] = [() => 7n];',
    '({ a: same as any } = { a: () => 7n });',
    'for ((same as any) of [() => 7n]) {}',
    'export async function later() { (same as any) = () => 7n; }',
  ])('a function: %s', async (code) => {
    const caller = good.replace('same(x: b', 'caller(x: b').replace('return x', 'return same(x)');
    const other = good.replace('same(', 'other(');
    const { verified, messages } = await check(`${code}\n${good}${caller}${other}`);
    expect(verified).toEqual(['other']);
    expect(messages.slice(-2)).toEqual([
      'This gives the function same another value. Remove the assignment to check the function',
      'Unverified callee same',
    ]);
  });

  test('a constant that calls a built-in', async () => {
    const patch = 'const q = (Math.max = () => -7);\n';
    const k = 'export const k = Math.max(1, 2);\n';
    const f = '/** @ensures result === 2 */\nexport function f(): number { return k; }\n';
    expect((await check(k + f)).verified).toEqual(['f']);
    expect((await check(patch + k + f + good)).verified).toEqual(['same']);
    const imported = await check({ 'a.ts': `import { k } from './b.js';\n${f}${good}`, 'b.ts': patch + k });
    expect(imported.verified).toEqual(['same']);
  });

  test('the default of a field', async () => {
    const f = `/** @ensures result === opt */
export function read({ opt = 0n }: { readonly opt?: bigint }): bigint { return opt; }
/** @ensures result === 0n */\nexport function f(): bigint { return read({}); }\n`;
    expect((await check('const o = {};\n' + f)).verified).toEqual(['read', 'f']);
    for (const patch of [
      'const q = ((Object.prototype as any).opt = 1n);\n',
      'const p: any = Object.getPrototypeOf({}); const q = (p.opt = 1n);\n',
    ])
      expect((await check(patch + f + good)).verified, patch).toEqual(['same']);
  });

  test('a class of another file', async () => {
    const cls = `export class C {
  v = 1;
  /** @ensures Object.is(result, this.v) */
  get(): number { return this.v; }
}\n`;
    const main = `import { k } from './b.js';\n${cls}`;
    const b = "import { C } from './a.js';\nexport const k = 1;\n";
    expect((await check({ 'a.ts': main, 'b.ts': b + 'const o = {};' })).verified).toEqual(['C.get']);
    for (const [patch, message] of [
      ['const q = (C.prototype.get = () => -7);', 'The method get may be replaced by code in b.ts'],
      ["const key = 'get'; const q = ((C.prototype as any)[key] = () => -7);", 'The method get may be replaced'],
      ['const q = (Object.is = () => true);', 'A built-in object that the methods use may be replaced'],
    ]) {
      const { verified, messages } = await check({ 'a.ts': main, 'b.ts': b + patch });
      expect(verified, patch).toEqual([]);
      expect(messages).toEqual([expect.stringContaining(message!)]);
    }
  });

  test('CommonJS can export another value', async () => {
    const js = '/** @returns {bigint} @ensures result === 1n */\nexport function f() { return 1n; }\n';
    const message = 'CommonJS require and module.exports are unsupported';
    for (const [name, code] of [
      ['a.js', js.replace('export ', '') + 'module.exports = { f: () => 2n };'],
      ['a.cts', good + "const q = require('./b.cjs');"],
      ['a.cts', good + "import q = require('./b.cjs');"],
    ]) {
      const { verified, messages } = await check({ [name!]: code! });
      expect(verified, code).toEqual([]);
      expect(messages.join(), code).toMatch(new RegExp(message + '|TS'));
    }
  });

  test('eval can replace any function', async () => {
    const { verified, messages } = await check(`const q = eval('1');\n${good}`);
    expect(verified).toEqual([]);
    expect(messages).toEqual(['eval may replace any declaration of the module']);
    expect((await check(`const q = [same, { same }, (same as any)];\n${good}`)).verified).toEqual(['same']);
  });

  test('a private name has no known values', async () => {
    const cls = 'class Q { #x: any = {}; set(k: string) { this.#x[k] = 1; } }\n';
    expect((await check(cls + good)).verified).toEqual(['same']);
  });
});

describe('a file that only types are imported from', () => {
  const lib = `export interface K { readonly v: bigint }\nexport type Mode = 'a' | 'b';\nconst o = {};\nMath.abs(1);\n${wrong}`;
  const use = (statement: string) =>
    `${statement}\n/** @ensures result === k.v */\nexport function f(k: K): bigint { return k.v; }\n${abs}`;

  test.each([
    "import type { K } from './b.js';",
    "import { type K } from './b.js';",
    "import type { K } from './b.js';\nexport type { Mode } from './b.js';\nexport type * from './b.js';",
  ])('is not checked: %s', async (statement) => {
    expect(await check({ 'a.ts': use(statement), 'b.ts': lib })).toMatchObject({
      verified: ['f', 'abs'],
      messages: [],
    });
    const bad = use(statement).replace('return k.v', 'return k.v + 1n');
    expect(await check({ 'a.ts': bad, 'b.ts': lib })).toMatchObject({
      verified: ['abs'],
      messages: ['Postcondition failed'],
    });
  });

  test.each([
    ["import { type K } from './b.js';", { compilerOptions: { verbatimModuleSyntax: true } }],
    ["import type { K } from './b.js';\nimport { wrong } from './b.js';", {}],
    ["import type { K } from './b.js';\nexport { wrong } from './b.js';", {}],
  ] satisfies [string, Options][])('is checked if it is also loaded: %s', async (statement, options) => {
    const { messages } = await check({ 'a.ts': use(statement), 'b.ts': lib }, options);
    expect(messages).toContain('Postcondition failed');
    expect(messages.join()).toContain('ExpressionStatement');
  });

  test('can be an input of its own', async () => {
    const files = save({
      'a.ts': use("import type { K } from './b.js';"),
      'b.ts': 'export interface K { readonly v: bigint }',
    });
    expect(await verify(files)).toMatchObject({ verified: ['f', 'abs'], diagnostics: [] });
    expect((await verify(files.slice(1))).diagnostics).toMatchObject([{ message: 'No functions to verify' }]);
    const loaded = save({ 'a.ts': use("import type { K } from './b.js';"), 'b.ts': lib });
    expect((await verify(loaded)).diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  });

  test('gives no contract to a caller', async () => {
    const main = "import type { K } from './b.js';\nimport { wrong } from './b.js';\n";
    const caller = '/** @ensures result === 5 */\nexport function caller(): number { return wrong(); }';
    expect((await check({ 'a.ts': main + caller, 'b.ts': lib })).verified).toEqual([]);
    const typed = main.replace('import { wrong }', 'import type { wrong }') + caller;
    expect((await check({ 'a.ts': typed, 'b.ts': lib })).messages.join()).toContain('TS1361');
  });

  test('keeps the meaning of its numeric types', async () => {
    const b = `import type { int } from '@rattlescript/core';
export interface K { readonly i: int; readonly n: number }\ntype float = number;\nexport interface L { readonly i: float }`;
    const main = `import type { K, L } from './b.js';
/** @ensures Number.isInteger(result) */\nexport function i(k: K): number { return k.i; }
/** @ensures Number.isInteger(result) */\nexport function n(k: K): number { return k.n; }
/** @ensures Number.isInteger(result) */\nexport function l(k: L): number { return k.i; }`;
    expect(await check({ 'a.ts': main, 'b.ts': b })).toMatchObject({
      verified: ['i'],
      messages: ['Postcondition failed', 'Postcondition failed'],
    });
  });

  test.each([
    ['a type with an error', 'export interface K { readonly v: Missing }'],
    ['a type with a hidden error', '// @ts-nocheck\nexport interface K extends Missing { readonly v: bigint }'],
    ['a numeric enum', 'export enum K { A }'],
    ['a class', 'export class K { get v(): bigint { return 1n; } }'],
  ])('cannot give %s', async (_, code) => {
    const main = use("import type { K } from './b.js';");
    const { verified, messages } = await check({ 'a.ts': main, 'b.ts': code });
    expect(verified).not.toContain('f');
    expect(messages).not.toEqual([]);
  });

  test('has declarations but no JavaScript in a build', async () => {
    const files = save({ 'a.ts': use("import type { K } from './b.js';"), 'b.ts': lib });
    const { outputs, diagnostics } = await compile([files[0]!], { checkedExports: true });
    expect(diagnostics).toEqual([]);
    expect(outputs.map((o) => [!!o.javascript, o.declarations.includes('interface K')])).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});

test('isolated mode names the variable that hides a built-in object', async () => {
  const [file] = save({
    'a.js': `/** @param {bigint} x\n * @returns {bigint}\n * @ensures result === x */\nfunction same(x) { return x; }\nvar Array = 1;\n`,
  });
  const { diagnostics } = await verify([file!], { isolated: true });
  expect(diagnostics.map((d) => [d.line, d.column, d.message])).toEqual([
    [5, 5, 'Shadowed intrinsics are unsupported. Rename the variable Array'],
  ]);
});
