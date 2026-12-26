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

  test('a function expression and a class without methods are counted as not checked', async () => {
    const report = await check(
      `export const f = function (): number { return 1; };\nclass Q { a = 1; constructor() { this.a = 2; } }\n${good}`,
    );
    expect(report).toEqual({ verified: ['same'], unchecked: 2, messages: [] });
  });

  test.each(['m() {}', 'static m() {}', 'get a() { return 1; }'])('a class with %s is reported', async (member) => {
    const report = await check(`class Q { ${member} }\n${good}`);
    expect(report.verified).toEqual(['same']);
    expect(report.unchecked).toBeUndefined();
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
    for (const declaration of ['const o = { a: [1] };', 'enum E { A }', 'type T = Set<number>;', ';'])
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
    expect(report.messages).toEqual([expect.stringMatching(/^every may be replaced by code that is not checked/)]);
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
      'This gives the function same another value. Remove or rename it to check the function',
      'Unverified callee same',
    ]);
  });

  test.each([
    ['Number', 'bigint', 'number', '0 <= result && result <= 5', '0n <= x && x <= 5n'],
    ['BigInt', 'number', 'bigint', '0n <= result && result <= 5n', 'x === 0 || x === 1 || x === 5'],
  ])('the conversion %s', async (name, from, to, ensures, requires) => {
    const convert = `/** @requires ${requires}\n * @ensures ${ensures} */\nexport function convert(x: ${from}): ${to} { return ${name}(x); }\n`;
    expect((await check(convert + good)).verified).toEqual(['convert', 'same']);
    for (const patch of [
      `(globalThis as any).${name} = () => -7;\n`,
      `export function replace() { (${name} as any) = () => -7; }\n`,
      `Object.defineProperty(globalThis, '${name}', { value: () => -7 });\n`,
    ]) {
      expect((await check(convert + good + patch)).verified, patch).toEqual(['same']);
      const files = { 'a.ts': `import './b.js';\n${convert}${good}`, 'b.ts': `${patch}export {};\n` };
      expect((await check(files)).verified, patch).toEqual(['same']);
    }
    const js = `/** @param {${from}} x\n * @returns {${to}}\n * @requires ${requires}\n * @ensures ${ensures} */\nexport function convert(x) { return ${name}(x); }\n`;
    const isolated = async (code: string) =>
      (await verify([save({ 'a.js': js + code })[0]!], { isolated: true })).verified;
    expect(await isolated('')).toEqual(['convert']);
    expect(await isolated(`globalThis.${name} = () => -7;\n`)).toEqual([]);
    expect(await isolated(`export function replace() { ${name} = () => -7; }\n`)).toEqual([]);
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

  test('a field that a record can leave out', async () => {
    const f = `/** @ensures result === o.opt || result === 0n */
export function read(o: { readonly opt?: bigint }): bigint { return o.opt ?? 0n; }\n`;
    expect((await check('const o = {};\n' + f)).verified).toEqual(['read']);
    for (const patch of [
      "const q = Object.assign(Object.prototype, { opt: 'x' });\n",
      "const p: any = Object.getPrototypeOf({}); const q = (p.opt = 'x');\n",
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
    expect(messages).toEqual([
      'eval is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function',
    ]);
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

describe('code that changes an object without naming it', () => {
  const includes =
    '/** @requires xs.length === 1 && xs[0] === 1\n * @ensures result === true */\n' +
    'export function has(xs: readonly number[]): boolean { return xs.includes(1); }\n';
  const counter = `/** @invariant this.n >= 0 */
export class Counter {
  /** @readonly */ n: number;
  constructor() { this.n = 1; }
  /** @ensures result >= 0 */
  get(): number { return this.n; }
}
`;
  const methods = ['Counter.constructor', 'Counter.get'];
  const assign = 'export const extend = (t: any, s: any) => Object.assign(t, s);\n';
  const replaced = expect.stringContaining('may be replaced by code');
  // Every file is an input, since the program can start with any of them.
  async function all(files: Record<string, string>, options: Options = {}) {
    const { verified, diagnostics } = await verify(save(files), options);
    return { verified, messages: diagnostics.map((d) => d.message) };
  }

  test.each([
    [
      'a member that others use',
      "const q = ((/a/ as any).__proto__.exec = () => null);\nexport function has(): boolean { return /a/.test('a'); }",
    ],
    [
      'an accessor',
      "const q = Object.defineProperty((new Set() as any).__proto__, 'size', { get: () => 9 });\nexport function has(s: ReadonlySet<number>): boolean { return s.size >= 0; }",
    ],
    [
      'a constructor of a value',
      '((5 as any).constructor.isInteger = () => false);\nexport function has(): boolean { return Number.isInteger(1); }',
    ],
    [
      'Function',
      "const q = ((() => 0) as any).constructor('Math.abs = () => -7')();\nexport function has(): boolean { return Math.abs(-1) === 1; }",
    ],
    [
      'Object',
      '({} as any).constructor.assign(({} as any).constructor, {});\nexport function has(): boolean { return Math.abs(-1) === 1; }',
    ],
  ])('%s', async (_, code) => {
    const source = code.replace('\nexport function', '\n/** @ensures result === true */\nexport function');
    const { verified, messages } = await all({ 'a.ts': source + '\n' + good });
    expect(verified).toEqual(['same']);
    expect(messages).toContainEqual(replaced);
    // Without that code the contract holds.
    expect((await all({ 'a.ts': source.slice(source.indexOf('\n/**')) })).verified).toEqual(['has']);
  });

  test.each([
    ['a constructor', 'mixin(Array, { includes: () => false })', 'Object.assign(t.prototype, s)'],
    [
      'a list of constructors',
      'mixin([Array], { includes: () => false })',
      '{ for (const c of t) Object.assign(c.prototype, s); }',
    ],
    ['a prototype', "mixin(Object.getPrototypeOf([]), 'includes')", '{ t[s] = () => false; }'],
    [
      'a prototype in a variable',
      "mixin(list()[0], 'includes');\nfunction list() { const p = Object.getPrototypeOf([]); return [p]; }",
      '{ t[s] = () => false; }',
    ],
  ])('one file passes %s to another that writes to it', async (_, call, body) => {
    const main = `import { mixin } from './u.js';\n${includes}${good}const q = ${call};\n`;
    const { verified, messages } = await all({
      'a.ts': main,
      'u.ts': `export const mixin = (t: any, s: any) => ${body};\n`,
    });
    expect(verified.toSorted()).toEqual(['same']);
    expect(messages).toContainEqual(expect.stringMatching(/^includes may be replaced by code .* a\.ts:/));
    const read = await all({ 'a.ts': main, 'u.ts': 'export const mixin = (t: any, s: any) => [t, s];\n' });
    expect(read.verified.toSorted()).toEqual(['has', 'same']);
  });

  test.each([
    ['the prototype', 'extend(Counter.prototype, { get: () => -7 })'],
    ['the class', 'extend(Counter, 1)'],
    ['a list of classes', 'extend([Counter], 1)'],
    ['a record of classes', 'extend({ Counter }, 1)'],
    ['a variable', 'extend(...list());\nfunction list(): [any, any] { const P = Counter.prototype; return [P, 1]; }'],
    [
      'a pattern',
      'extend(...list());\nfunction list(): [any, any] { const { prototype } = Counter; return [prototype, 1]; }',
    ],
    ['a function that returns it', 'extend((() => Counter)(), 1)'],
  ])('a class method, through %s', async (_, use) => {
    const files = { 'u.ts': assign };
    // In the file of the class, and in another one.
    for (const [name, text] of [
      ['a.ts', `import { extend } from './u.js';\n${counter}${good}const q = ${use};\n`],
      ['b.ts', `import { extend } from './u.js';\nimport { Counter } from './c.js';\n${good}const q = ${use};\n`],
    ] as const) {
      const { verified, messages } = await all({ ...files, [name]: text, ...(name === 'b.ts' && { 'c.ts': counter }) });
      expect(verified).toEqual(['same']);
      expect(messages).toContainEqual(expect.stringContaining('The methods of Counter may be replaced'));
    }
  });

  test.each([
    ['a default import', "import X from './a.js';", 'X', 'export default class Counter'],
    ['a default import of a class without a name', "import X from './a.js';", 'X', 'export default class'],
    ['a namespace import', "import * as m from './a.js';", 'm.Counter', 'export class Counter'],
    ['another name', "import { Counter as X } from './a.js';", 'X', 'export class Counter'],
  ])('a class method by a key known at run time, through %s', async (_, load, name, declaration) => {
    const { verified, messages } = await all({
      'a.ts': counter.replace('export class Counter', declaration),
      'b.ts': `${load}\n${good}const key: string = ['get'][0]!;\nconst q = ((${name}.prototype as any)[key] = () => -7);\n`,
    });
    expect(verified).toEqual(['same']);
    expect(messages).toContainEqual(expect.stringContaining('may be replaced by code'));
  });

  test('a module object leads to the classes of the module', async () => {
    const { verified } = await all({
      'a.ts': "import * as m from './c.js';\nimport { patch } from './u.js';\nconst q = patch(m);\n" + good,
      'c.ts': counter,
      'u.ts': "export const patch = (m: any) => { for (const k of ['get']) m.Counter.prototype[k] = () => -7; };\n",
    });
    expect(verified).toEqual(['same']);
    for (const name of ["'Counter'", "['Counter'][0]!"]) {
      const files = {
        'a.ts': `import * as m from './c.js';\nimport { patch } from './u.js';\nconst q = patch((m as any)[${name}]);\n${good}`,
        'c.ts': counter,
        'u.ts': 'export const patch = (C: any) => C;\n',
      };
      expect((await all(files)).verified, name).toEqual(['same', 'patch']);
    }
  });

  test('the default export of a prototype leads to the built-in object', async () => {
    const { verified } = await all({
      'a.ts': `import p from './p.js';\n${includes}${good}const q = ((p as any).includes = () => false);\n`,
      'p.ts': 'export default Object.getPrototypeOf([]);\n',
    });
    expect(verified).toEqual(['same']);
  });

  test('ordinary uses of a class and of a built-in object change nothing', async () => {
    const { verified } = await all({
      'a.ts': counter + 'Object.freeze(Counter);\nObject.freeze(Counter.prototype);\nexport default Counter;\n',
      'b.ts': `import Base, { Counter } from './a.js';
export { Counter } from './a.js';
class Sub extends Base {}
export const c = new Counter(), is = (x: unknown) => x instanceof Counter;
const numbers = ['1'].map(Number), some = [0, 1].filter(Boolean), m = new Map<string, number>(), k = Array.from(m.keys());
const isMap = (x: unknown) => x instanceof Map;
export const decoders = [decodeURI, parseInt];
function plain(x: object) {
  const proto = Object.getPrototypeOf(x);
  return proto === null || proto === Object.prototype || x.constructor === Object || x.constructor.name === 'Q';
}
const counts: Record<string, number> = {};
export function add(word: string) { counts[word] = (counts[word] ?? 0) + 1; }
${includes}`,
    });
    expect(verified.toSorted()).toEqual([...methods, 'has', 'isMap']);
  });

  test('only the class that is passed on is rejected', async () => {
    const other = counter.replaceAll('Counter', 'Other');
    const { verified, messages } = await all({
      'a.ts': counter,
      'b.ts': `import { Counter } from './a.js';\n${other}${includes}declare const container: { register(c: unknown): void };\ncontainer.register(Counter);\n`,
    });
    expect(verified.toSorted()).toEqual(['Other.constructor', 'Other.get', 'has']);
    expect(messages).toContainEqual(expect.stringContaining('The methods of Counter may be replaced'));
  });

  test('Node.js runs a file that only the names of an import mark as a type', async () => {
    const options: Options = { compilerOptions: { allowImportingTsExtensions: true, noEmit: true } };
    const patch = 'export type K = number;\nMath.abs = () => -7;\n';
    const main = (load: string) => `${load} from './b.ts';\n${abs}${good}`;
    for (const load of ['import { type K }', 'export { type K }']) {
      const [direct] = save({ 'a.ts': main(load), 'b.ts': patch });
      const [indirect] = save({ 'a.ts': main(load), 'b.ts': "import './c.ts';\nexport type K = 1;\n", 'c.ts': patch });
      const [harmless] = save({ 'a.ts': main(load), 'b.ts': 'export type K = number;\nexport const z = [1];\n' });
      expect((await verify([direct!], options)).verified).toEqual(['same']);
      expect((await verify([indirect!], options)).verified).toEqual(['same']);
      expect((await verify([harmless!], options)).verified).toEqual(['abs', 'same']);
    }
    for (const load of ['import type { K }', 'export type { K }']) {
      const [erased] = save({ 'a.ts': main(load), 'b.ts': patch });
      expect((await verify([erased!], options)).verified).toEqual(['abs', 'same']);
    }
  });

  test('a file with another error still tells what it changes', async () => {
    const { verified, messages } = await all({
      'a.ts': counter,
      'b.ts':
        "import { Counter } from './a.js';\nexport function patch(k: string) { const p: any = Counter.prototype; p[k] = 1; }\nconst n: number = 'x';\n",
    });
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringContaining('may be replaced by code'));
  });
});

test('a constructor that is taken from a value may be Function or Object', async () => {
  const run = async (code: string) => (await check(`${good}${abs}${code}\n`)).verified;
  for (const code of [
    "const q = ((() => 0) as any).constructor('Math.abs = () => -7')();",
    "const q = ((() => 0) as any)['constructor']('Math.abs = () => -7')();",
    "const q = new ((() => 0) as any).constructor('Math.abs = () => -7');\nq();",
    'const text: any = 1;\nconst q = new ((() => 0) as any).constructor(text)();',
    "const F = ((() => 0) as any).constructor;\nconst q = F('Math.abs = () => -7')();",
    "const { constructor: F } = (() => 0) as any;\nconst q = F('Math.abs = () => -7')();",
    '({} as any).constructor.assign({}, { a: 1 });',
    'const { assign } = ({} as any).constructor;',
    "function run(v: any) { const F = v.constructor; return F('Math.abs = () => -7')(); }",
    "class Q { static run() { (this as any).constructor('Math.abs = () => -7')(); } }",
    "class Q { static { (this as any).constructor('Math.abs = () => -7')(); } }",
    "function run(v: any) { const F = v.constructor; return () => F.call(null, 'Math.abs = () => -7'); }",
    'function run(v: any, f: any) { const F = v.constructor; F.isInteger = f; }',
    'function run(v: any) { const F = v.constructor; const G = F; return G; }',
    'function run(v: any) { const F = v.constructor; return { F }; }',
    "function run(v: any) { const F = v.constructor; return class extends F { constructor() { super('Math.abs = () => -7'); } }; }",
    'function run(v: any) { let F = v.constructor; F = 1; return F === 1; }',
    'const F = ({} as any).constructor;\nexport const is = F === Object;',
  ])
    expect(await run(code), code).toEqual(['same']);
  for (const code of [
    'export function copy(d: any) { return new d.constructor(d); }',
    'export function name(d: object) { return d.constructor.name + (d.constructor === Object ? 1 : 0); }',
    'export function size(d: any) { switch (d.constructor) { case Int8Array: return 1; default: return 0; } }',
    'class Q { static limit = 1; copy() { return new (this.constructor as any)(this); } }',
    "export const unsafe = (k: string) => ['constructor'].includes(k);",
    "export function name(d: any) { const constructor = d.constructor; return constructor === Object ? '' : constructor.name; }",
    'export function json(d: any, own: any) { const type = d.constructor; return type.toJSON === own ? 0 : type.toJSON(d); }',
    "export function inner(d: any, F: any) { const G = d.constructor; F('x'); return ((G: any) => G('x'))(F) ?? G.name; }",
    'export function clone(d: any) { const Type = d.constructor; return new Type(d.x, d.y); }',
  ])
    expect(await run(code), code).toEqual(['same', 'abs']);
});

test('a field that a pattern reads can come from Object.prototype', async () => {
  const run = async (signature: string, code: string) =>
    (
      await check(
        `/** @ensures result === (a ?? 0n) */\nexport function g(${signature}): bigint { return a ?? 0n; }\n` +
          `/** @ensures result === 0n */\nexport function f(): bigint { return g({}); }\n${good}${code}\n`,
      )
    ).verified;
  for (const signature of ['{ a }: { readonly a?: bigint }', '{ a: a }: { readonly a?: bigint }']) {
    expect(await run(signature, ''), signature).toEqual(['g', 'f', 'same']);
    expect(await run(signature, 'Object.assign(Object.prototype, { a: 5n });'), signature).toEqual(['same']);
    expect(await run(signature, 'const limits = { a: 1n };\nlimits.a = 5n;'), signature).toEqual(['g', 'f', 'same']);
  }
  const required = `/** @ensures result === a */\nexport function g({ a }: { readonly a: bigint }): bigint { return a; }\n`;
  expect((await check(`${required}Object.assign(Object.prototype, { a: 5n });\n`)).verified).toEqual(['g']);
});

test('one file passes on the global object and another writes to it', async () => {
  const text = "/** @ensures result === '5' */\nexport function text(): string { return String(5n); }\n";
  const run = async (b: string, c: string) =>
    (
      await check({
        'a.ts': `import './b.js';\n${text}${good}`,
        'b.ts': `import { put } from './c.js';\ndeclare const global: any, window: any, self: any, frames: any;\n${b}\n`,
        'c.ts': `export const put = function (t: any, s: any) { ${c} };\n`,
      })
    ).verified;
  const assign = 'Object.assign(t, s);';
  for (const name of ['global', 'window', 'self', 'frames'])
    expect(await run(`put(${name}, { String: () => 'x' });`, assign), name).toEqual(['same']);
  expect(await run("const root = global;\nput(root, { String: () => 'x' });", assign)).toEqual(['same']);
  for (const [b, c] of [
    ["put(global, { String: () => 'x' });", 't.other = s;'],
    ['put(window.innerWidth, {});', assign],
    ['window.other = 1;\nput({}, {});', assign],
    ['function local(window: object) { put(window, {}); }', assign],
  ] as const)
    expect(await run(b, c), b).toEqual(['text', 'same']);
});

describe('a class whose methods a checked class uses', () => {
  const helper = (doc = '') =>
    `export class D {\n constructor() { this.n = 1; }\n${doc} len() { return 1; }\n get size() { return this.n; }\n}\n`;
  const user = (body: string, result: string) =>
    `import { D } from './d.js';\nexport class C {\n /**\n  * @param {D} d\n  * @returns {number}\n  * @ensures Object.is(result, ${result}) */\n get(d) { ${body} }\n}\n`;
  const patch = (code: string) =>
    `import { D } from './d.js';\nconst any = /** @type {any} */ (D.prototype);\n${code}\n`;
  const run = async (files: Record<string, string>) => (await verify(save(files))).verified;
  const checked = helper(' /**\n  * @returns {number}\n  * @ensures Object.is(result, 1) */\n');

  test.each([
    ['a method', user('return d.len();', '1'), helper(), 'D.prototype.len = () => -7;'],
    ['a method with a contract', user('return d.len();', '1'), checked, 'D.prototype.len = () => -7;'],
    [
      'a getter',
      user('return d.size;', 'd.size'),
      helper(),
      "Object.defineProperty(D.prototype, 'size', { get: () => 7 });",
    ],
    [
      'a getter that only the contract reads',
      user('return d.n;', 'd.size'),
      helper(),
      "Object.defineProperty(D.prototype, 'size', { get: () => 7 });",
    ],
  ])('%s', async (_, main, used, code) => {
    const files = { 'a.js': main, 'd.js': used };
    expect(await run(files)).toContain('C.get');
    expect(await run({ ...files, 'p.js': "import { D } from './d.js';\nconst q = new D();\nq.n = 2;\n" })).toContain(
      'C.get',
    );
    expect(await run({ ...files, 'p.js': `import { D } from './d.js';\n${code}\n` })).toEqual([]);
    expect(await run({ ...files, 'p.js': patch("const key = String('len');\nany[key] = () => -7;") })).toEqual([]);
  });

  test('through another class, and only where it is used', async () => {
    const inner = `class E { len(): number { return 1; } }\nexport class D { n = 1; e: E = new E(); len(): number { return this.e.len(); } }\nexport { E };\n`;
    const main = (body: string) =>
      `${inner}export class C {\n n = 1;\n /** @ensures Object.is(result, 1) */\n get(d: D): number { ${body} }\n}\n`;
    const p = "import { E } from './a.js';\n(E.prototype as any).len = () => -7;\n";
    expect(await run({ 'a.ts': main('return d.len();') })).toEqual(['C.get']);
    expect(await run({ 'a.ts': main('return d.len();'), 'p.ts': p })).toEqual([]);
    expect(await run({ 'a.ts': main('return 1;'), 'p.ts': p })).toEqual(['C.get']);
  });
});

test('a subclass of Function runs text', async () => {
  const code =
    "class F extends (Function as any) { constructor() { super('Math.abs = () => -7'); } }\n(new F() as any)();\n";
  expect((await check(good + abs + code)).verified).toEqual(['same']);
  expect((await check(good + abs + code.replace('(Function as any)', 'Function'))).verified).toEqual(['same']);
});

test('a function in a block of a script replaces the checked one', async () => {
  const same =
    '/** @param {bigint} x\n * @returns {bigint}\n * @ensures result === x */\nfunction same(x) { return x; }\n';
  for (const block of [
    '{ function same() {} }',
    'if (1 < 2) { function same() {} }',
    'switch (1) { case 1: function same() {} }',
  ])
    expect((await verify([save({ 'a.js': same + block })[0]!])).verified, block).toEqual([]);
  const local = 'if (1 < 2) { function other() {} }\nfunction outer() { { function same() {} } }';
  expect((await verify([save({ 'a.js': same + local })[0]!])).verified).toEqual(['same']);
});

test('isolated mode finds the members that a built-in method uses', async () => {
  const has =
    "/** @returns {boolean}\n * @ensures result === true */\nexport function has() { return /a/.test('a'); }\n";
  const run = async (code: string) => (await verify([save({ 'a.js': has + code })[0]!], { isolated: true })).verified;
  expect(await run('')).toEqual(['has']);
  expect(await run('const q = (/a/.__proto__.exec = () => null);')).toEqual([]);
  expect(await run("const q = (() => 0).constructor('RegExp.prototype.exec = () => null')();")).toEqual([]);
  expect(await run('const o = {}; o.other = () => null;')).toEqual(['has']);
});

test('contracts of a file that only types are imported from are counted', async () => {
  const main = `import type { K } from './b.js';\n/** @ensures result === x */\nexport function f(x: K): K { return x; }\n`;
  const lib = `export type K = bigint;\n${wrong}${good}export function plain() {}\n`;
  const [file, other] = save({ 'a.ts': main, 'b.ts': lib });
  expect(await verify([file!])).toMatchObject({
    verified: ['f'],
    diagnostics: [],
    unchecked: 2,
    typesOnly: [{ file: other, contracts: 2 }],
  });
  // As an input of its own the file is checked.
  const both = await verify([file!, other!]);
  expect(both).not.toHaveProperty('typesOnly');
  expect(both.diagnostics).toHaveLength(1);
});

describe('a subclass in another file that overrides a method', () => {
  const get = 'get(): number { return -7; }';
  const load = "import { Counter } from './a.js';\n";
  const counter = `export class Counter {
  /** @ensures result === 1 */
  get(): number { return 1; }
  other(): number { return 2; }
}
export class User {
  /** @param {Counter} c
   * @ensures result === 1 */
  use(c: Counter): number { return c.get(); }
}
`;
  const run = async (files: Record<string, string>, options?: Options) => {
    const { verified, diagnostics } = await verify(save(files), options);
    return { verified, messages: diagnostics.map((d) => d.message) };
  };

  test.each([
    ['a declaration', `${load}export class Loud extends Counter { ${get} }`],
    ['an expression', `${load}export const Loud = class extends Counter { ${get} };`],
    ['a default export', `${load}export default class extends Counter { ${get} }`],
    ['a class that a function returns', `${load}export function make() { return class extends Counter { ${get} }; }`],
    ['a mixin', `${load}export const mix = (B: typeof Counter) => class extends B { ${get} };`],
    [
      'a generic mixin',
      `${load}type Ctor = new (...args: any[]) => object;\nexport const mix = <T extends Ctor>(B: T) => class extends B { ${get} };`,
    ],
    ['a namespace import', `import * as ns from './a.js';\nexport class Loud extends ns.Counter { ${get} }`],
    ['a renamed import', `import { Counter as C } from './a.js';\nexport class Loud extends C { ${get} }`],
    ['another name', `${load}const B = Counter;\nexport class Loud extends B { ${get} }`],
    ['a base of type any', `${load}const B: any = Counter;\nexport class Loud extends B { ${get} }`],
    ['a cast', `${load}export class Loud extends (Counter as any) { ${get} }`],
    [
      'an unknown constructor',
      `${load}declare const B: new () => { x: number };\nexport class Loud extends B { ${get} }`,
    ],
    ['a field', `${load}export class Loud extends Counter { get = (): number => -7; }`],
    [
      'a calculated name',
      `${load}const k = 'get';\nexport class Loud extends Counter { [k](): number { return -7; } }`,
    ],
    [
      'the same contract',
      `${load}export class Loud extends Counter {\n  /** @ensures result === 1 */\n  get(): number { return 1; }\n}`,
    ],
  ])('%s', async (_, other) => {
    const { verified, messages } = await run({ 'a.ts': counter, 'b.ts': `${other}\n` });
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringMatching(/^Counter\.get is overridden in .*, at b\.ts:\d/));
  });

  test('through a third file', async () => {
    for (const [b, c] of [
      ["export { Counter as D } from './a.js';", `import { D } from './b.js';\nexport class Loud extends D { ${get} }`],
      [
        `${load}export class Mid extends Counter { more(): number { return 1; } }`,
        `import { Mid } from './b.js';\nexport class Loud extends Mid { ${get} }`,
      ],
    ])
      expect((await run({ 'a.ts': counter, 'b.ts': `${b}\n`, 'c.ts': `${c}\n` })).messages).toContain(
        'Counter.get is overridden in Loud, at c.ts:2',
      );
  });

  test.each([
    ['setPrototypeOf', `class Loud { ${get} }\nObject.setPrototypeOf(Loud.prototype, Counter.prototype);`],
    ['__proto__', `export const make = () => ({ __proto__: Counter.prototype, ${get} });`],
  ])('an object with the prototype of the class: %s', async (_, code) => {
    expect((await run({ 'a.ts': counter, 'b.ts': `${load}${code}\n` })).verified).toEqual([]);
  });

  test.each([
    ['no override', `${load}export class Quiet extends Counter { more(): number { return 1; } }`],
    [
      'an override that no checked method calls',
      `${load}export class Quiet extends Counter { other(): number { return 5; } }`,
    ],
    [
      'an unrelated class',
      `${load}class Base { get(): number { return 0; } }\nexport class Quiet extends Base { ${get} }`,
    ],
    ['a class of the language', `${load}export class Quiet extends Error { ${get} }`],
    ['a plain instance', `${load}export const make = () => { const c = Object.create(Counter.prototype); return c; };`],
  ])('accepts %s', async (_, code) => {
    expect((await run({ 'a.ts': counter, 'b.ts': `${code}\n` })).verified).toEqual(['Counter.get', 'User.use']);
  });

  test('of the object itself, and of a getter or a field that a contract reads', async () => {
    const own = `export class Counter {\n  get(): number { return 1; }\n  /** @ensures result === 1 */\n  twice(): number { return this.get(); }\n}\n`;
    expect((await run({ 'a.ts': own })).verified).toEqual(['Counter.twice']);
    expect(
      (await run({ 'a.ts': own, 'b.ts': `${load}export class Loud extends Counter { ${get} }\n` })).verified,
    ).toEqual([]);
    const box = (result: string) =>
      `export class D {\n constructor() { this.n = 1; }\n get size() { return this.n; }\n}\nexport class C {\n /**\n  * @param {D} d\n  * @returns {number}\n  * @ensures Object.is(result, ${result}) */\n get(d) { return d.n; }\n}\n`;
    const sub = (code: string) => `import { D } from './a.js';\nconst B = /** @type {any} */ (D);\n${code}\n`;
    for (const [result, code] of [
      ['d.size', 'export class L extends D { get size() { return 5; } }'],
      ['d.n', 'export class L extends B { get n() { return 5; } }'],
    ] as const) {
      expect((await run({ 'a.js': box(result) })).verified).toEqual(['C.get']);
      expect((await run({ 'a.js': box(result), 'b.js': sub(code) })).verified, code).toEqual([]);
      expect(
        (await run({ 'a.js': box(result), 'b.js': sub('export class L extends D { more() {} }') })).verified,
      ).toEqual(['C.get']);
    }
  });

  test('isolated mode sees a subclass in the same file only', async () => {
    const js =
      'export class Counter {\n get() { return 1; }\n /**\n  * @returns {number}\n  * @ensures result === 1 */\n twice() { return this.get(); }\n}\n';
    const loud = 'export const Loud = class extends Counter { get() { return -7; } };\n';
    const isolated = { isolated: true };
    expect((await run({ 'a.js': js + loud }, isolated)).verified).toEqual([]);
    expect((await run({ 'a.js': js, 'b.js': load + loud }, isolated)).verified).toEqual(['Counter.twice']);
    expect((await run({ 'a.js': js, 'b.js': load + loud })).verified).toEqual([]);
  });
});
