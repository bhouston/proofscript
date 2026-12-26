import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { loadProject } from '../packages/core/src/project.js';
import { verify, verifyWithEvidence } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-contracts-only-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

function project(files: Record<string, string>) {
  const dir = join(root, String(++id));
  mkdirSync(dir);
  const compilerOptions = { target: 'es2022', module: 'esnext', moduleResolution: 'bundler', allowJs: true, types: [] };
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions, include: ['*'] }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

async function check(files: Record<string, string>, contractsOnly = true) {
  const dir = project(files);
  const { files: paths, compilerOptions } = loadProject([], { project: dir });
  const report = await verify(paths, { compilerOptions, contractsOnly });
  return {
    verified: report.verified.toSorted(),
    problems: report.diagnostics.map((d) => `${d.file.slice(dir.length + 1)}:${d.line} ${d.message}`),
    without: report.withoutContract,
    calls: report.uncheckedCalls?.map((c) => `${c.file.slice(dir.length + 1)}:${c.line} ${c.name}`),
  };
}

const contains = (text: string) => expect.stringContaining(text);
const one = '/** @ensures result === 1 */\nexport function one(): number { return 1; }\n';
// Not supported, so a check of it reports a problem.
const broken = 'export async function broken(): Promise<void> { await null; }\n';

test('a function without a contract is checked only if one with a contract uses it', async () => {
  const helper = 'const twice = (x: bigint): bigint => half(x) * 4n;\n';
  const half = 'export function half(x: bigint): bigint { return x / (x - x); }\n';
  const use = "import { half } from './half';\n" + helper;
  const f = '/** @ensures true */\nexport function f(x: bigint): bigint { return twice(x); }\n';
  // The division by zero is two calls and one file away.
  const files = { 'a.ts': use + f + broken, 'half.ts': half };
  expect(await check(files)).toMatchObject({
    verified: [],
    problems: [contains('half.ts:1 '), contains('Unverified callee half'), contains('Unverified callee twice')],
    without: 1,
  });
  expect((await check({ ...files, 'half.ts': half.replace('x - x', '2n') })).verified).toEqual(['f', 'half', 'twice']);
}, 60000);

test('nothing is reported for the code that no contract needs', async () => {
  const files = {
    'a.ts':
      one +
      broken +
      'export function wrong(n: number): number { const x: string = n; return x; }\n' +
      'export function hidden(): number {\n  // @ts-ignore\n  return "x";\n}\n' +
      'export class Plain { run(): void {} stop(): void {} }\n' +
      'console.log(broken);\n' +
      'export default function (): void {}\n',
  };
  expect(await check(files)).toEqual({ verified: ['one'], problems: [], without: 6, calls: undefined });
  const all = await check({ 'a.ts': one + broken }, false);
  expect(all).toEqual({ verified: ['one'], problems: [contains('async function')], without: undefined });
}, 60000);

test('a type error counts where a proof depends on it', async () => {
  const wrong = "export function wrong(): number {\n  return 'x';\n}\nexport const other = () => wrong();\n";
  const use = '/** @ensures true */\nexport function f(): number { return other(); }\n';
  expect(await check({ 'a.ts': one + wrong })).toMatchObject({ verified: ['one'], problems: [] });
  expect(await check({ 'a.ts': one + wrong + use })).toMatchObject({
    verified: ['one'],
    problems: [
      contains('a.ts:4 TS2322'),
      contains('a.ts:4 other uses code with a type error. TS2322'),
      contains('a.ts:4 f uses code with a type error. TS2322'),
    ],
  });
  // The type of another file, which only a type import reaches.
  const type = 'export interface Point extends Missing { readonly x: number }\n';
  const read =
    "import type { Point } from './b';\n/** @ensures result === p.x */\nexport function x(p: Point): number { return p.x; }\n";
  expect(await check({ 'a.ts': read, 'b.ts': one + type })).toMatchObject({
    verified: ['one'],
    problems: [contains('x uses code with a type error. TS2304')],
  });
  // Such code cannot load at all.
  expect(await check({ 'a.ts': one + 'let a = 1;\nlet a = 2;\n' })).toMatchObject({ verified: [] });
}, 60000);

const max = '/** @ensures result >= x */\nexport function f(x: number): number { return Math.max(x, x + 0); }\n';
const counter = `/** @invariant this.count >= 0 */
export class Counter {
  count: number = 0;
  /** @ensures result >= 0 */
  get(): number { return this.count; }
}
`;
const small = `import type { uint8 } from '@rattlescript/core';
export class Small {
  n: uint8 = 0;
  /** @ensures result <= 255 */
  get(): number { return this.n; }
}
`;
const load = (name: string) => `import { ${name} } from './a';\n${one}`;

test.each<[string, Record<string, string>, string, string]>([
  ['a built-in', { 'a.ts': max + 'export function g(): void { Math.max = () => 0; }\n' }, 'f', 'may be replaced'],
  [
    'a built-in, in another file',
    {
      'a.ts': "import { g } from './b';\n" + max + 'export const h = g;\n',
      'b.ts': 'export const g = (): void => { Math.max = () => 0; };\n',
    },
    'f',
    'may be replaced',
  ],
  [
    'the function itself',
    { 'a.ts': one + 'export function g(): void {\n  // @ts-ignore\n  one = () => 2;\n}\n' },
    'one',
    'suppressions are unsupported',
  ],
  [
    'a method',
    { 'a.ts': counter, 'b.ts': load('Counter') + 'export function g(): void { Counter.prototype.get = () => -1; }\n' },
    'Counter.get',
    'may be replaced',
  ],
  [
    'a field, with a value of another type',
    {
      'a.ts': counter,
      'b.ts': load('Counter') + "export function g(c: Counter): void {\n  // @ts-ignore\n  c.count = 'x';\n}\n",
    },
    'Counter.get',
    'given a value of another type',
  ],
  [
    'a field, with a type error that nothing hides',
    { 'a.ts': counter, 'b.ts': load('Counter') + "export function g(c: Counter): void { c.count = 'x'; }\n" },
    'Counter.get',
    'given a value of another type',
  ],
  [
    'a field, against an invariant',
    { 'a.ts': counter, 'b.ts': load('Counter') + 'export function g(c: Counter): void { c.count = -1; }\n' },
    'Counter.get',
    'can break an invariant',
  ],
  [
    'a field, against an invariant, in a derived class',
    {
      'a.ts': counter,
      'b.ts': load('Counter') + 'export class D extends Counter { down(): void { this.count--; } }\n',
    },
    'Counter.get',
    'can break an invariant',
  ],
  [
    'a field, against the range of its type',
    { 'a.ts': small, 'b.ts': load('Small') + 'export const g = (s: Small): void => { s.n = 1000; };\n' },
    'Small.get',
    'the range of its type',
  ],
  [
    'a variable',
    {
      'a.ts':
        'let n = 1;\nexport function g(): void { n = 2; }\n/** @ensures result === 1 */\nexport function f(): number { return n; }\n',
    },
    'f',
    'variable that can change',
  ],
  [
    'a table',
    {
      'a.ts':
        'const t = [1, 2];\nexport function g(): void { t[0] = 5; }\n/** @ensures result === 1 */\nexport function f(): number { return t[0]; }\n',
    },
    'f',
    'can change it',
  ],
  [
    'the exports of CommonJS',
    { 'a.ts': one + 'declare const exports: any;\nexport function g(): void { exports.one = () => 2; }\n' },
    'one',
    'module.exports are unsupported',
  ],
  [
    'the exports of CommonJS, which nothing declares',
    { 'a.js': one.replace(': number', '') + 'export function g() { module.exports.one = () => 2; }\n' },
    'one',
    'module.exports are unsupported',
  ],
])('code that is not checked still stops a proof if it changes %s', async (_, files, name, message) => {
  const report = await check(files);
  expect(report.verified).not.toContain(name);
  expect(report.problems).toContainEqual(contains(message));
});

test('a call that breaks a precondition is counted, and checked with all functions', async () => {
  const files = {
    'a.ts':
      '/** @requires x > 0n\n * @ensures result > 0n */\nexport function f(x: bigint): bigint { return x; }\n' +
      'export function g(): bigint { return f(0n); }\n',
    'b.ts': "import { f as h } from './a';\n" + one + 'export const k = [h(-1n)];\n',
  };
  expect(await check(files)).toEqual({
    verified: ['f', 'one'],
    problems: [],
    without: 1,
    calls: ['a.ts:4 f', 'b.ts:4 h'],
  });
  expect((await check(files, false)).problems).toContainEqual(contains('Precondition'));
  // A function with a contract is a checked caller.
  const needed = files['a.ts'].replace('export function g', '/** @ensures true */\nexport function g');
  expect(await check({ 'a.ts': needed })).toMatchObject({ verified: ['f'], problems: [contains('Precondition')] });
}, 60000);

test('the evidence is that of a check of all functions', async () => {
  const dir = project({ 'a.ts': one + 'export function two(): number { return 2; }\n' });
  const { files, compilerOptions } = loadProject([], { project: dir });
  const { evidence } = await verifyWithEvidence(files, { compilerOptions, contractsOnly: true });
  const all = await verifyWithEvidence(files, { compilerOptions });
  expect(evidence).toEqual(all.evidence.filter(({ name }) => name === 'one'));
}, 30000);

test('rts check leaves functions without a contract out of a project, unless --all or a file asks for them', () => {
  const cwd = project({ 'a.ts': one + broken });
  const run = (...args: string[]) => {
    const { stdout, stderr, status } = spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        join(import.meta.dirname, '../packages/cli/src/cli.ts'),
        'check',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    );
    return { stdout, stderr, status };
  };
  const line = '1 function has no contract and was not checked (--all checks it too)';
  expect(run()).toMatchObject({ status: 0, stdout: contains(line), stderr: '' });
  expect(JSON.parse(run('--json').stdout)).toMatchObject({ verified: ['one'], withoutContract: 1 });
  for (const args of [['--all'], ['a.ts'], ['--require-postconditions']])
    expect(run(...args)).toMatchObject({ status: 1, stderr: contains('async function') });
  writeFileSync(join(cwd, 'a.ts'), broken);
  expect(run()).toMatchObject({ status: 2, stdout: '', stderr: contains('No file with contracts') });
}, 60000);
