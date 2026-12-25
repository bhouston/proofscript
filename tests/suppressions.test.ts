import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-suppressions-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** Verified names, and `file:line name` for each hidden error. Any other message is kept as it is. */
async function check(files: Record<string, string>, options: Options = {}, names = Object.keys(files)) {
  const dir = join(root, String(count++));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const report = await verify(
    names.map((name) => join(dir, name)),
    options,
  );
  const hidden =
    /^TypeScript diagnostic suppressions are unsupported in (?:code that )?(\S+?)(?: uses)?\. Fix the error and remove this comment$/;
  return {
    verified: report.verified.toSorted(),
    problems: report.diagnostics.map(
      (d) => `${d.file.slice(dir.length + 1)}:${d.line} ${hidden.exec(d.message)?.[1] ?? d.message}`,
    ),
  };
}

const same = '/** @ensures result === a */\nexport function same(a: string): string { return a; }\n';
const one = '/** @ensures result === 1 */\nexport function one(): number { return 1; }\n';

test('a suppression comment rejects only the function that it belongs to', async () => {
  const other = '// @ts-ignore\nexport const other = (a: number): number => a;\n';
  expect(await check({ 'a.ts': same + other })).toEqual({ verified: ['same'], problems: ['a.ts:3 other'] });
  const inside = "export function bad(): number {\n  // @ts-ignore\n  return 'x';\n}\n";
  expect(await check({ 'a.ts': same + inside })).toEqual({ verified: ['same'], problems: ['a.ts:4 bad'] });
  const expected = "export function bad(): number {\n  /* @ts-expect-error */\n\n  // why\n  return 'x';\n}\n";
  expect(await check({ 'a.ts': same + expected })).toEqual({ verified: ['same'], problems: ['a.ts:4 bad'] });
  // The comment points at the source, also when contracts are added before it.
  const contract = "/** @ensures result === 1 */\nexport function bad(): number {\n  // @ts-ignore\n  return 'x';\n}\n";
  expect(await check({ 'a.ts': contract + same })).toEqual({ verified: ['same'], problems: ['a.ts:3 bad'] });
});

test('a function that uses suppressed code is rejected, through any chain of names', async () => {
  const cases: [string, string, string[]][] = [
    ['a call', "// @ts-ignore\nfunction g(): number { return 'x'; }\nfunction f(): number { return g(); }", ['g', 'f']],
    ['a constant', "// @ts-ignore\nconst N: number = 'abc';\nfunction f(): number { return N; }", ['f']],
    [
      'a type',
      '// @ts-ignore\ninterface P extends Missing { readonly x: number }\nfunction f(p: P): number { return p.x; }',
      ['P', 'f'],
    ],
    [
      'an inferred type',
      "// @ts-ignore\nfunction g(): number { return 'x'; }\nconst h = () => g();\nfunction f(): number { return h(); }",
      ['g', 'h', 'f'],
    ],
    [
      'a type of a type',
      "// @ts-ignore\nconst N: number = 'abc';\ntype T = typeof N;\ninterface P { readonly x: T }\nfunction f(p: P): number { return p.x; }",
      ['f'],
    ],
  ];
  for (const [name, code, rejected] of cases) {
    const { verified, problems } = await check({ 'a.ts': same + code });
    expect(verified, name).toEqual(['same']);
    for (const fn of rejected.filter((r) => r !== 'P')) expect(problems, name).toContain('a.ts:3 ' + fn);
  }
});

test('imports carry a hidden error, but only for the names that have one', async () => {
  const lib = "// @ts-expect-error\nexport function g(): number { return 'x'; }\n" + one;
  const use = (name: string) =>
    `import { ${name} } from './lib.js';\n/** @ensures result === 1 */\nexport function f(): number { return ${name}(); }\n`;
  expect(await check({ 'a.ts': use('one'), 'lib.ts': lib }, {}, ['a.ts'])).toEqual({
    verified: ['f', 'one'],
    problems: ['lib.ts:1 g'],
  });
  expect(await check({ 'a.ts': use('g') + same, 'lib.ts': lib }, {}, ['a.ts'])).toEqual({
    verified: ['one', 'same'],
    problems: expect.arrayContaining(['lib.ts:1 g', 'lib.ts:1 f']),
  });
  const star = await check({
    'a.ts': "import * as m from './b.js';\nexport function f(): number { return m.g(); }\n" + same,
    'b.ts': "export { g } from './lib.js';\n",
    'lib.ts': lib,
  });
  expect(star.verified).toEqual(['one', 'same']);
  expect(star.problems).toContain('lib.ts:1 f');
  // A type that is only imported as a type.
  const typed = await check({
    'a.ts': "export function f(x: import('./t.js').T): number { return x; }\n" + same,
    't.ts': "// @ts-ignore\nconst N: number = 'abc';\nexport type T = typeof N;\n",
  });
  expect(typed.verified).toEqual(['same']);
  expect(typed.problems).toContain('t.ts:1 f');
});

test('code that runs when the module loads must not depend on a hidden error', async () => {
  // `A * 2` throws a TypeError, so the module never loads.
  const load = '// @ts-ignore\nconst A: number = 1n;\nconst B = A * 2;\n';
  expect(await check({ 'a.ts': same + load })).toEqual({ verified: [], problems: ['a.ts:3 B'] });
  expect((await check({ 'a.ts': same + '// @ts-ignore\nconst A: number = 1n * 2;\n' })).verified).toEqual([]);
  expect((await check({ 'a.ts': same + '// @ts-ignore\nsame = (() => 1) as any;\n' })).verified).toEqual([]);
  const missing = "// @ts-ignore\nimport { nope } from './b.js';\n";
  expect((await check({ 'a.ts': missing + same, 'b.ts': one })).verified).toEqual([]);
  const folder = "// @ts-ignore\nimport { nope } from '.';\n";
  expect((await check({ 'a.ts': folder + same, 'index.ts': one })).verified).toEqual([]);
  const exported = "// @ts-ignore\nexport { nope } from './b.js';\n";
  expect((await check({ 'a.ts': exported + same, 'b.ts': one })).verified).toEqual([]);
});

test('a hidden line can replace a function', async () => {
  const replace = (target: string) => `export function evil(): void {\n  // @ts-ignore\n  ${target};\n}\n`;
  for (const target of ['one = (() => 2) as any', '[one] = [() => 2] as any', '({ one } = { one: () => 2 } as any)']) {
    const { verified, problems } = await check({ 'a.ts': one + replace(target) + same });
    expect(verified, target).toEqual(['same']);
    expect(problems, target).toContain('a.ts:4 one');
  }
});

test('an augmentation with a hidden error stops every check', async () => {
  const augment = 'export {};\ndeclare global {\n  // @ts-ignore\n  interface Array<T> { extra: Missing }\n}\n';
  expect(await check({ 'a.ts': one, 'b.ts': augment })).toEqual({ verified: [], problems: ['b.ts:3 global'] });
});

test('@ts-nocheck and an unused @ts-expect-error', async () => {
  const bad = "\nexport function bad(): number { return 'x'; }\n";
  for (const isolated of [false, true]) {
    const file = isolated ? 'a.js' : 'a.ts';
    const text = '// @ts-nocheck\n' + (isolated ? jsOne : one + bad);
    const report = await check({ [file]: text }, { isolated });
    expect(report).toEqual({
      verified: [],
      problems: [file + ':1 TypeScript diagnostic suppressions are unsupported'],
    });
  }
  // TypeScript reports this one itself.
  const unused = await check({ 'a.ts': '// @ts-expect-error\n' + one });
  expect(unused.problems).toEqual(["a.ts:1 TS2578 Unused '@ts-expect-error' directive."]);
});

const jsOne = '/** @returns {number} @ensures result === 1 */\nexport function one() { return 1; }\n';
const cls = (name: string, body = 'return this.x;') =>
  `export class ${name} {\n  x: number = 1;\n  /** @ensures Object.is(result, this.x) */\n  get(): number {\n    ${body}\n  }\n}\n`;

test('a class with a hidden error is left out, and the other classes are checked', async () => {
  const bad = cls('A', '// @ts-ignore\n    return "x";');
  expect(await check({ 'a.ts': bad + cls('B') + one })).toEqual({
    verified: ['B.get', 'one'],
    problems: ['a.ts:5 A'],
  });
  // B depends on A.
  const { verified, problems } = await check({ 'a.ts': bad + cls('B').replace('get()', 'get(a: A)') });
  expect(verified).toEqual([]);
  expect(problems).toEqual(['a.ts:5 A', 'a.ts:5 B']);
  const js = (name: string, body: string) =>
    `class ${name} {\n  constructor() { this.x = 1; }\n  /** @returns {number} @ensures Object.is(result, this.x) */\n  get() {\n    ${body}\n  }\n}\n`;
  const mixed = js('A', '// @ts-ignore\n    return this.x;') + js('B', 'return this.x;');
  for (const isolated of [false, true])
    expect(await check({ 'a.js': mixed }, { isolated })).toEqual({ verified: ['B.get'], problems: ['a.js:5 A'] });
});

test('an isolated check leaves out functions with a hidden error', async () => {
  const bad = "/** @returns {number} @ensures result === 1 */\nfunction bad() {\n  // @ts-ignore\n  return 'x';\n}\n";
  const use = '/** @returns {number} @ensures result === 1 */\nfunction use() { return bad(); }\n';
  const isolated = { isolated: true };
  expect(await check({ 'a.js': bad + jsOne }, isolated)).toEqual({ verified: ['one'], problems: ['a.js:3 bad'] });
  expect(await check({ 'a.js': bad }, isolated)).toEqual({ verified: [], problems: ['a.js:3 bad'] });
  const both = await check({ 'a.js': bad + use + jsOne }, isolated);
  expect(both).toEqual({ verified: ['one'], problems: ['a.js:3 bad', 'a.js:3 use'] });
  // A function without a contract is not part of an isolated check.
  const plain = await check({ 'a.js': bad.replace(/^.*\n/, '') + jsOne }, isolated);
  expect(plain).toEqual({ verified: ['one'], problems: [] });
});

test('a .rts function with a hidden error', async () => {
  const text = `// @ts-ignore
spec isSmall(x: number): boolean { return x < 10; }
type Small = number where isSmall;
export function f(x: Small): number ensures result < 10; { return x; }
export function g(x: bigint): bigint ensures result === x; { return x; }
`;
  const { verified } = await check({ 'a.rts': text });
  expect(verified).not.toContain('f');
});

test('a derived class with a hidden error can break its base class', async () => {
  const derived = "export class D extends A {\n  // @ts-ignore\n  x: string = 'a';\n}\n";
  const { verified, problems } = await check({ 'a.ts': cls('A') + derived + cls('B') });
  expect(verified).toEqual(['B.get']);
  expect(problems).toContain('a.ts:9 A');
});

test('a hidden error can make the type of a parameter wrong', async () => {
  // `target[k] = ...` is harmless for a number, but here `k` is 'get'.
  const put = 'function put(target: any, k: number): void { target[k] = () => 2; }\n';
  const evil = "export function evil(): void {\n  // @ts-ignore\n  put(A.prototype, 'get');\n}\n";
  const user = '  /** @ensures Object.is(result, this.x) */\n  use(): number { return this.get(); }\n}\n';
  const text = cls('A').replace(/}\n$/, user) + put;
  expect((await check({ 'a.ts': text })).verified).toEqual(['A.get', 'A.use']);
  expect((await check({ 'a.ts': text + evil })).verified).not.toContain('A.use');
});

test.each([
  '{@link Theme.label}',
  '{@linkcode Theme.label}',
  '{@linkplain Theme.label the label}',
  '\n * @see Theme.label',
])('a reference in a comment is no TypeScript error: %s', async (reference) => {
  const text = `export type Theme = { readonly label: string };\n/** See ${reference} */\nexport interface Other { x: number }\n`;
  // Both a suppression and an added overload make the checker look up names.
  const ignored = '// @ts-expect-error\nconst bad: number = "x";\n';
  expect((await check({ 'a.ts': text + ignored + same })).verified).toEqual(['same']);
  const added = 'declare global { interface Array<T> { includes(x: T, from: string): boolean } }\n';
  const { problems } = await check({ 'a.ts': text + added + same });
  expect(problems.filter((p) => /TS\d/.test(p))).toEqual([]);
});
