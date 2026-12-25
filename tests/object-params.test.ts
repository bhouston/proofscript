import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-object-params-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const run = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
const load = (source: string) => run(stripTypeScriptTypes(source));
const messages = (report: { diagnostics: { message: string }[] }) => report.diagnostics.map((d) => d.message);
const state = 'type S = { v: bigint; w: bigint };\n';

test('reads fields that are not readonly and ignores fields that it does not use', async () => {
  const source = `import type { int } from '@rattlescript/core';
interface Bus { emit(name: string): void }
interface State {
  gap: string; readonly kind: 'a' | 'b'; pos: { x: int; y: int };
  bus: Bus; items: number[]; note?: string; next: State | null; on(): void; [key: string]: unknown;
}
/** @ensures result === state.gap */
export function selectGap(state: State): string { return state.gap; }
/** @ensures result === (s.kind === 'a') */
export function isA(s: State): boolean { return s.kind === 'a'; }
/** @requires 0 <= p.x && p.x < 100
 * @ensures result === p.x + 1 */
function next(p: { x: int }): int { return p.x + 1; }
/** @requires 0 <= s.pos.x && s.pos.x < 100
 * @ensures result > s.pos.x */
export const move = (s: State): int => next(s.pos);`;
  expect(await verify([save(source)])).toEqual({ verified: ['selectGap', 'isA', 'next', 'move'], diagnostics: [] });
});

test('JSDoc object types need no readonly either, with and without --isolated', async () => {
  const file = save(
    `const LIMIT = 10;
/**
 * @param {{ gap: int, on: () => void }} state
 * @returns {int}
 * @requires state.gap < 10
 * @ensures result < 10
 */
export function selectGap(state) { return state.gap; }
/**
 * @param {{ gap: int, scale?: int }} options
 * @returns {int}
 * @requires 0 <= gap && gap < 10 && 0 <= scale && scale < 10
 * @ensures result === gap + scale
 */
export function add({ gap, scale = 2 }) { return gap < LIMIT ? gap + scale : 0; }
`,
    'js',
  );
  for (const isolated of [false, true])
    expect(await verify([file], { isolated })).toEqual({ verified: ['selectGap', 'add'], diagnostics: [] });
});

test('two object parameters can be one object, or one inside the other', async () => {
  const source = `${state}/** @ensures result === a.v - b.v */
export function minus(a: S, b: S): bigint { return a.v - b.v; }
/** @ensures result === 0n */
export function self(a: S): bigint { return minus(a, a); }
/** @ensures result !== 0n */
export function differ(a: S, b: S): bigint { return a.v - b.v; }
/** @ensures result === a.b.v */
export function inner(a: { b: S }, b: S): bigint { return b.v; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['minus', 'self']);
  expect(messages(report)).toEqual(['Postcondition failed', 'Postcondition failed']);
  const { differ, inner } = await load(source);
  const s = { v: 3n, w: 0n };
  expect(differ(s, s)).toBe(0n);
  expect(inner({ b: { v: 1n } }, s)).toBe(3n);
  const model = report.diagnostics[1]!.counterexample!;
  expect(model['a.b.v']).not.toBe(model['b.v']);
});

test('a function parameter could change the object', async () => {
  const report = await verify([
    save(`${state}/** @ensures true */\nexport function f(s: S, k: (s: S) => void): bigint { k(s); return s.v; }`),
  ]);
  expect(messages(report)).toEqual([expect.stringContaining('Expected bigint, number, boolean or string')]);
});

const changed = 'is changed here, but a checked function can only read it';
test.each([
  ['an assignment', 's.v = 1n; return s.v;', changed],
  ['an update', 's.v++; return s.v;', changed],
  ['a compound assignment', 's.v += 1n; return s.v;', changed],
  ['an assignment by key', "s['v'] = 1n; return s.v;", changed],
  ['a new object for the parameter', 's = t; return s.v;', changed],
  ['a delete', 'delete s.o; return s.v;', changed],
  ['an assignment in an expression', 'return (s.v = 2n) + s.v;', 'Unsupported binary operator ='],
  ['an array pattern', '[s.v] = [1n]; return s.v;', 'Assignment only supported'],
  ['an object pattern', '({ v: s.v } = t); return s.v;', 'Unsupported statement'],
  ['a loop', 'for (s.v = 0n; s.v < 3n; s.v++) {} return s.v;', 'Expected a let declaration'],
  ['Object.assign', 'Object.assign(s, t); return s.v;', 'Unsupported statement'],
  ['an alias', 'const q = s; q.v = 1n; return s.v;', 'Pass a record directly'],
  ['a method', 's.set(1n); return s.v;', 's.set is a function of an object parameter'],
  ['a method with a result', 'return s.next();', 's.next is a function of an object parameter'],
  ['a function of a nested object', 'return s.in.next();', 's.in.next is a function of an object parameter'],
  ['a getter', 'return s.live;', 'Expected a data field, not a method or signature'],
  ['an array field', 'return s.xs.length === 1 ? 1n : 2n;', 'Record fields must be'],
  ['an array field by index', 'return s.xs[0] === 1 ? 1n : 2n;', 'Record fields must be'],
  ['an optional field', 'return s.o === 1n ? 1n : 2n;', 'Optional record fields are unsupported'],
  ['a field that can be null', 'return s.nil === null ? 1n : 2n;', 'Record fields cannot be null'],
  ['an undeclared field by key', "return s['v'];", 'Read record fields by name'],
  ['identity', 'return s === t ? 1n : 2n;', 'Pass a record directly'],
])('rejects %s', async (_, body, message) => {
  const report = await verify([
    save(`interface S {
  v: bigint; o?: bigint; nil: bigint | null; xs: number[]; in: { v: bigint; next(): bigint };
  set(v: bigint): void; next(): bigint; get live(): bigint;
}
/** @ensures true */
export function f(s: S, t: S): bigint { ${body} }`),
  ]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join('\n')).toContain(message);
});

test('a built-in object can change between two reads', async () => {
  const file = save(`/// <reference lib="dom" />
/** @ensures result === 0 */
export function f(s: History): number { return s.length - s.length; }
/** @ensures result === 0 */
export function g(s: { v: number; store: History }): number { return s.store.length - s.store.length; }`);
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(messages(report)).toEqual(Array(2).fill(expect.stringContaining('History is a built-in object')));
});

test('the fields of a type limit how much is read', async () => {
  const names = 'abcdefgh'.split('');
  const fields = names.map((x) => `${x}: N${x}`).join('; ');
  const source =
    names.map((x) => `interface N${x} { v: bigint; ${fields} }`).join('\n') +
    '\n/** @ensures true */\nexport function f(a: Na): bigint { return a.v; }';
  expect(messages(await verify([save(source)]))).toEqual([expect.stringContaining('too many nested fields')]);
  const list = `interface N { v: bigint; next: N }
/** @ensures result === n.v */
export function f(n: N): bigint { return n.v; }
/** @ensures true */
export function g(n: N): bigint { return n.next.v; }`;
  const report = await verify([save(list)]);
  expect(report.verified).toEqual(['f']);
  expect(messages(report)).toEqual(['Recursive record types are unsupported']);
});

test('the type of an unused field can come from anywhere', async () => {
  save('export class Bus { emit() {} }\nexport type Kind = "a" | "b";');
  const source = `import type { Bus, Kind } from './case${count - 1}.js';
interface State { gap: Kind; bus: Bus }
/** @ensures result === s.gap */
export function f(s: State): string { return s.gap; }`;
  const good = await verify([save(source)]);
  expect(good.verified).toEqual(['f']);
  expect(messages(good)).toEqual([expect.stringContaining('Unsupported top-level class')]);
  const used = await verify([save(source.replace('return s.gap', 'return s.bus.name'))]);
  expect(used.verified).toEqual([]);
});

test('a package function cannot take an object that it could change', async () => {
  const root = join(dir, 'project');
  mkdirSync(join(root, 'node_modules/acme'), { recursive: true });
  writeFileSync(join(root, 'node_modules/acme/package.json'), '{ "name": "acme", "types": "index.d.ts" }');
  writeFileSync(
    join(root, 'node_modules/acme/index.d.ts'),
    `/** @ensures result >= 0n */
export declare function bump(s: { v: bigint }): bigint;
/** @ensures result >= 0n */
export declare function deep(s: { readonly in: { v: bigint } }): bigint;
/** @ensures result >= 0n */
export declare function part({ v }: { v: bigint }): bigint;
/** @ensures result >= v */
export declare function peek({ v }: { readonly v: bigint }): bigint;
`,
  );
  const file = join(root, 'main.ts');
  writeFileSync(
    file,
    `import { bump, deep, part, peek } from 'acme';
type S = { v: bigint; in: { v: bigint } };
/** @ensures result === 0n */
export function a(s: S): bigint { const v = s.v; const r = bump(s); return s.v - v; }
/** @ensures true */
export function b(s: S): bigint { return deep(s); }
/** @ensures true */
export function c(s: S): bigint { return part(s); }
/** @ensures result >= s.v */
export function d(s: S): bigint { return peek(s); }
`,
  );
  const report = await verify([file]);
  expect(report.verified).toEqual(['d']);
  const text = messages(report).join('\n');
  expect(text).toContain('it can change the field s.v. Only readonly fields are supported');
  expect(text).toContain('it can change the field s.in.v. Only readonly fields are supported');
  expect(text).toContain('it can change the field v. Only readonly fields are supported');
});

const patterns = `import type { int, uint8 } from '@rattlescript/core';
interface Options { low: bigint; size?: bigint; step?: bigint; on?: () => void }
/** @ensures result === a + b */
export function sum({ a, b }: { readonly a: bigint; readonly b: bigint }): bigint { return a + b; }
/** @ensures result === c - a */
export function diff({ a, b: c }: { a: bigint; b: bigint }): bigint { return c - a; }
/** @ensures result === low + size * by */
export function last({ low, size = 4n, step: by = 2n }: Options): bigint { return low + size * by; }
/** @ensures result === a * 10n + b */
export function whole({ a = 1n, b = 2n }: { a?: bigint; b?: bigint } = { b: 3n }): bigint { return a * 10n + b; }
/** @requires 0 <= x && x < 100
 * @ensures result === x + pos.y */
export function nested({ pos, inner: { x } }: { pos: { x: int; y: uint8 }; inner: { x: int; on(): void } }): int {
  return x + pos.y;
}
/** @ensures result === a + 1n */
export function bump({ a }: { a: bigint }): bigint { a += 1n; return a; }
/** @ensures result === 2n * twice */
export const twice = ({ twice }: { twice: bigint }): bigint => 2n * twice;
/** @ensures result === 18n */
export function a(): bigint { return last({ low: 10n }); }
/** @ensures result === 13n */
export function b(): bigint { return last({ step: 1n, size: 3n, low: 10n }); }
/** @ensures result === 13n */
export function c(): bigint { return whole(); }
/** @ensures result === 12n */
export function d(): bigint { return whole({}); }
/** @ensures result === 52n */
export function e(): bigint { return whole({ a: 5n }); }
/** @ensures result === 9 */
export function f(): int { return nested({ inner: { x: 4 , on: g }, pos: { x: 0, y: 5 } }); }
function g(): void {}
/** @ensures result === s.a - s.b */
export function h(s: { a: bigint; b: bigint; c: string }): bigint { return diff({ b: s.a, a: s.b }); }
/** @ensures result === s.a + s.b */
export function i(s: { a: bigint; b: bigint; c: string }): bigint { return sum(s); }`;

test('object patterns agree with Node', async () => {
  const source = patterns.replace(' , on: g', '').replace('x: int; on(): void', 'x: int; on?(): void');
  const report = await verify([save(source)]);
  expect(messages(report)).toEqual([]);
  expect(report.verified).toHaveLength(16);
  const m = await load(source);
  const s = { a: 7n, b: 2n, c: '' };
  expect([m.a(), m.b(), m.c(), m.d(), m.e(), m.f(), m.h(s), m.i(s)]).toEqual([18n, 13n, 13n, 12n, 52n, 9, 5n, 9n]);
  expect([m.bump({ a: 1n }), m.twice({ twice: 4n }), m.last({ low: 1n, size: undefined })]).toEqual([2n, 8n, 9n]);
});

test.each([
  [
    'swapped fields',
    'result === b - a',
    '{ a, b: c }: { a: bigint; b: bigint }, b: bigint',
    'c - a',
    [{ a: 0n, b: 1n }, 5n],
  ],
  ['the default of a given field', 'result === 1n', '{ a = 1n }: { a?: bigint }', 'a', [{ a: 2n }]],
  ['an update as the entry value', 'result === a', '{ a }: { a: bigint }', '(() => a)()', undefined],
  ['a parameter with the name of the function', 'result === 1n', '{ f }: { f: bigint }', 'f', [{ f: 2n }]],
  [
    'two reads of one object',
    'result === 0n',
    '{ a }: S, { b }: S',
    'a - b',
    [
      { a: 1n, b: 0n },
      { a: 1n, b: 0n },
    ],
  ],
] as const)('refutes a wrong contract about %s', async (_, ensures, params, value, args) => {
  const source = `type S = { a: bigint; b: bigint };
/** @ensures ${ensures} */
export function f(${params}): bigint { return ${value}; }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual([]);
  if (!args) return;
  expect(messages(report)).toEqual(['Postcondition failed']);
  const { f } = await load(source);
  const result = f(...([...args] as unknown[]));
  // Each contract compares the result with a constant or with the second argument.
  expect(result).not.toBe(ensures.includes('b - a') ? 5n : ensures.endsWith('0n') ? 0n : 1n);
});

test('a wrong default at a call fails and Node agrees', async () => {
  const source = `function g({ a = 1n, b }: { a?: bigint; b: bigint } = { b: 5n }): bigint { return a + b; }
/** @ensures result === 2n */
export function omitted(): bigint { return g({ b: 0n }); }
/** @ensures result === 5n */
export function whole(): bigint { return g(); }`;
  const report = await verify([save(source)], { inlineCalls: true });
  expect(report.verified).toEqual(['g']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { $result: '1' } },
    { message: 'Postcondition failed', counterexample: { $result: '6' } },
  ]);
  const { omitted, whole } = await load(source);
  expect([omitted(), whole()]).toEqual([1n, 6n]);
});

const calls = `type P = { a?: bigint; b?: bigint; c?: bigint; [key: string]: unknown };
function g({ a = 1n }: P): bigint { return a; }
/** @ensures true */
function fails(x: bigint): bigint { if (x > 0n) throw new Error('no'); return x; }
/** @ensures true */
export function f(p: { a?: bigint; c: bigint }, q: { b: bigint }, x: bigint): bigint { return VALUE; }`;
test.each([
  ['an optional field of the caller', 'g(p)', 'needs a required field a'],
  // The object behind q can have a field `a` that its type does not mention.
  ['a type without the field', 'g(q)', 'needs a required field a'],
  ['undefined', 'g({ a: undefined })', 'Expected bigint, got undefined'],
  // The object would inherit the field from the value.
  ['a prototype', 'g({ __proto__: q })', 'Expected a named data field'],
  ['a spread', 'g({ ...p })', 'Expected a named data field'],
  ['the result of a call', 'g(((): P => ({}))())', 'Expected a record parameter or a fresh record literal'],
])('rejects an argument with %s', async (_, value, message) => {
  const report = await verify([save(calls.replace('VALUE', value))]);
  expect(report.verified).not.toContain('f');
  expect(messages(report).join('\n')).toContain(message);
});

test('a value that nothing reads can be a name or a literal', async () => {
  const report = await verify([save(calls.replace('VALUE', 'g({ b: x }) + g({ b: 1n }) + g({ b: q.b })'))]);
  expect(report).toMatchObject({ verified: ['g', 'fails', 'f'], diagnostics: [] });
});

test.each([
  ['a rest element', '{ ...r }: S', 'Rest elements are unsupported'],
  ['a computed key', "{ ['a']: x }: S", 'Computed and quoted keys are unsupported'],
  ['a quoted key', "{ 'a': x }: S", 'Computed and quoted keys are unsupported'],
  ['an array pattern', '[x]: bigint[]', 'Only object patterns'],
  ['a nested array pattern', '{ xs: [x] }: S', 'Array patterns are unsupported'],
  ['an array', '{ length }: bigint[]', 'needs an inline object type'],
  ['a generic type', '{ a }: Pick<S, "a">', 'needs an inline object type'],
  ['a default that calls', '{ a = k() }: { a?: bigint }', 'must be constant'],
  ['a default that reads another name', '{ a, o = a }: S', 'must be constant'],
  ['a default of a nested pattern', '{ n: { a } = { a: 1n } }: { n?: { a: bigint } }', 'nested pattern cannot have'],
  ['a default that reads a name', '{ a }: { a: bigint } = Z', 'must be constant'],
  ['a field that can be null', '{ o = 1n }: { o?: bigint | null }', 'Record fields cannot be null'],
  ['one field twice', '{ a, a: b }: S', 'reads a twice'],
  ['a field that every object has', '{ toString = 1n }: { toString?: bigint }', 'Every object has a member toString'],
])('rejects %s', async (_, params, message) => {
  const report = await verify([
    save(`type S = { a: bigint; o?: bigint; xs: bigint[] };
const Z = { a: 1n };
function k(): bigint { return 1n; }
/** @ensures true */
export function f(${params}): bigint { return 1n; }`),
  ]);
  expect(report.verified).not.toContain('f');
  expect(messages(report).join('\n')).toContain(message);
});

test.each([
  ['an optional field without a default', 'o === 1n ? a : 2n', 'Optional record fields are unsupported'],
  ['an array', 'xs[0] === 1n ? a : 2n', 'Record fields must be'],
  ['a function', 'on()', 'Only direct calls to verified functions'],
])('a binding of %s is an error only where it is used', async (_, value, message) => {
  const source = (result: string) => `/** @ensures true */
export function f({ a, o, xs, on }: { a: bigint; o?: bigint; xs: bigint[]; on(): bigint }): bigint { return ${result}; }`;
  expect(await verify([save(source('a'))])).toEqual({ verified: ['f'], diagnostics: [] });
  const report = await verify([save(source(value))]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join('\n')).toContain(message);
});

test('a default must satisfy the type of its field, also one that no caller uses', async () => {
  const source = (params: string) => `import type { uint8 } from '@rattlescript/core';
/** @ensures 0 <= a && a <= 255 */
export function f(${params}): boolean { return true; }`;
  for (const params of ['{ a = 300 }: { a?: uint8 }', '{ a = 3 }: { a?: uint8 } = { a: 300 }'])
    expect(messages(await verify([save(source(params))]))).toEqual(['Type invariant failed: uint8']);
  expect(messages(await verify([save(source('{ a = 3 }: { a?: uint8 } = { a: 30 }'))]))).toEqual([]);
});

test('only executable functions can destructure', async () => {
  const report = await verify([
    save(
      `spec function pos({ a }: { a: int }): boolean { return a > 0; }
export function f(a: int): int { return a; }`,
      'rts',
    ),
    save(
      'class K {\n/** @param {{ a: number }} p\n * @returns {number}\n * @ensures true */\nm({ a }) { return a; }\n}',
      'js',
    ),
  ]);
  expect(report.verified).toEqual(['f']);
  expect(messages(report).join('\n')).toContain('Object patterns are supported only on parameters of first-order');
});

test('compiled patterns run, and their contracts verify again', async () => {
  const source = `interface Options { a?: int; b: int }
export function add({ a = 2, b: c }: Options, k: int = 1): int
  requires -9 < a && a < 9 && -9 < c && c < 9 && 0 <= k && k < 9;
  ensures result === a + c + k;
{
  return a + c + k;
}
export function six(): int
  ensures result === 6;
{
  return add({ b: 3 });
}`;
  const file = save(source, 'rts');
  const result = await compile([file]);
  expect(result.diagnostics).toEqual([]);
  const { javascript } = result.outputs[0]!;
  const { add, six } = await run(javascript);
  expect([add({ b: 3 }), add({ a: 0, b: 1 }, 0), six()]).toEqual([6, 1, 6]);
  expect(await verify([save(javascript, 'js')])).toEqual({ verified: ['add', 'six'], diagnostics: [] });
  expect(messages(await compile([file], { checkedExports: true }))).toEqual([
    'Checked exports cannot destructure a parameter. Name it and read its fields',
  ]);
});

test('a recursive type can be compiled unless a contract comment has to spell it', async () => {
  const tree = 'interface Tree { v: int; next: Tree }\n';
  const good = await compile([save(tree + 'export function f(v: int): int { return v; }', 'rts')]);
  expect(good.diagnostics).toEqual([]);
  const bad = await compile([save(tree + 'export function f(t: Tree): int { return t.v; }', 'rts')]);
  expect(messages(bad)).toEqual(['A recursive type has no JSDoc form']);
});

test('a default replaces undefined only, so a value that can be missing is not passed for a field', async () => {
  const source = (call: string, param = 'n: bigint | undefined') => `
/** @ensures result === scale */
function scaled({ scale = 1n }: { scale?: bigint }): bigint { return scale; }
/** @ensures n !== undefined || result === 1n */
export function f(${param}): bigint { ${call} }`;
  const good = 'if (n === undefined) return scaled({}); return scaled({ scale: n });';
  const report = await verify([save(source(good))]);
  expect(report).toEqual({ verified: ['scaled', 'f'], diagnostics: [] });
  const wrong = good.replace('return scaled({})', 'return scaled({ scale: 2n })');
  const code = source(wrong);
  expect(messages(await verify([save(code)]))).toEqual(['Postcondition failed']);
  expect((await load(code)).f(undefined)).toBe(2n);
  for (const [call, message] of [
    ['return scaled({ scale: n });', 'Expected bigint, got bigint|undefined'],
    ['return scaled({ scale: undefined });', 'Expected bigint, got undefined'],
  ] as const) {
    const { verified, diagnostics } = await verify([save(source(call))]);
    expect(verified).toEqual(['scaled']);
    expect(diagnostics[0]!.message).toContain(message);
  }
});

test.each([
  ['{ s = 1n }: { s?: bigint | null }', 's ?? 0n', 'Record fields cannot be null'],
  ['{ s = 1n }: { s: bigint | undefined }', 's', 'Record fields cannot be undefined'],
  ['{ s = undefined }: { s?: bigint }', 's ?? 0n', 'must be constant'],
  ['{ s }: { s?: bigint }', 's ?? 0n', 'Optional record fields'],
  ['p: { s: bigint | null }', 'p.s ?? 0n', 'Record fields cannot be null'],
  ['p: { s?: bigint; t: bigint }', 'p.s ?? 0n', 'Optional record fields'],
  ['p?: { t: bigint }', 'p === undefined ? 0n : p.t', 'can be optional'],
])('rejects %s with a value that can be missing', async (param, value, message) => {
  const report = await verify([save(`/** @ensures true */\nexport function f(${param}): bigint { return ${value}; }`)]);
  expect(report.verified).toEqual([]);
  expect(messages(report).join()).toContain(message);
});

test('a field that is not read can be missing', async () => {
  const report = await verify([
    save(`/** @ensures result === t */
function last({ s, t }: { s?: bigint; t: bigint; u: bigint | null }): bigint { return t; }
/** @ensures result === n */
export function f(n: bigint, u: bigint | null): bigint { return last({ u, t: n }); }`),
  ]);
  expect(report).toEqual({ verified: ['last', 'f'], diagnostics: [] });
});

test.each(['x: Row["b"]', 'x: typeof limit', 'x: Byte'])('the range of a field %s is not lost', async (field) => {
  const report = await verify([
    save(`import type { uint8 } from '@rattlescript/core';
interface Row { b: uint8 }
type Byte = uint8;
const limit = 5 as uint8;
/** @ensures result <= 255 */
export function f(p: { ${field}; y: number }): number { return p.x; }`),
  ]);
  expect(report.verified).toEqual([]);
});

const unread = `/** @ensures result === a */
function f({ a }: { a: bigint; b?: unknown; c?: unknown }): bigint { return a; }
/** @requires n > 0n
 * @ensures result === n */
function positive(n: bigint): bigint { return n; }
/** @ensures n > 0n */
function guard(n: bigint): bigint { if (n <= 0n) throw new Error('not positive'); return n; }
/** @ensures result === n */
export function g(n: bigint, xs: readonly number[], s: { v: bigint; on(): void }): bigint { return f(ARGUMENT); }`;
test.each([
  '{ a: n, b: { c: 2n, d: { e: "x" } } }',
  '{ a: n, b: [1, { c: s.v }], c: xs }',
  '{ a: n, b: () => { throw new Error("never called"); } }',
  '{ a: n, b: guard(n) }',
  '{ b: { c: guard(n) }, a: positive(n) }',
  '{ a: n, b: n === 0n ? 0n : 1n / n }',
])('accepts %s, which gives a value to a field that is not read', async (argument) => {
  const report = await verify([save(unread.replace('ARGUMENT', argument))]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('g');
  expect(report.mayThrow ?? []).toEqual(argument.includes('guard') ? ['guard', 'g'] : ['guard']);
});
test.each([
  ['{ a: n, b: 1n / n }', 'Division by zero'],
  ['{ a: n, b: { c: [positive(n)] } }', 'Precondition failed calling positive'],
  // JavaScript calls `positive` before the guard.
  ['{ a: positive(n), b: guard(n) }', 'Precondition failed calling positive'],
  ['{ a: n, b: s.on() }', 'is a function of an object parameter'],
  ['{ a: n, b: { __proto__: xs } }', 'Expected a named data field'],
  ['{ a: n, b: [...xs] }', 'Unsupported expression'],
])('rejects %s, whose value does something', async (argument, message) => {
  const report = await verify([save(unread.replace('ARGUMENT', argument))]);
  expect(report.verified).not.toContain('g');
  expect(messages(report).join()).toContain(message);
});

// Reading a parameter or a field that its type declares as data does nothing else.
const copies = `interface Meta { tags: string[] }
interface Order {
  total: bigint; tags: string[]; meta: Meta; log(): void; names: Map<string, string>;
  maybe?: Meta; readonly index: { [key: string]: string }; get live(): string[];
}
/** @ensures result === o.total */
export function total(o: { total: bigint; tags: unknown }): bigint { return o.total; }
`;
test('accepts an unread field that is copied from a parameter', async () => {
  const source = `${copies}/** @ensures result === o.total + 1n */
export function withFee(o: Order): bigint { return total({ total: o.total + 1n, tags: o.tags }); }
/** @ensures result === o.total */
export function nested(o: Order): bigint { return total({ total: o.total, tags: { a: o.meta.tags, b: [o.maybe, o.log] } }); }
/** @ensures result === n */
export function plain(n: bigint, tags: string[]): bigint { return total({ total: n, tags }); }
/** @ensures result === n */
export function pattern({ total: n, meta: { tags } }: Order): bigint { return total({ total: n, tags }); }`;
  expect(await verify([save(source)])).toEqual({
    verified: ['total', 'withFee', 'nested', 'plain', 'pattern'],
    diagnostics: [],
  });
  const { withFee, nested, plain, pattern } = await load(source);
  const order = { total: 4n, tags: ['a'], meta: { tags: [] }, log() {} };
  expect([withFee(order), nested(order), plain(3n, []), pattern(order)]).toEqual([5n, 4n, 3n, 4n]);
});
test('a copied field proves nothing', async () => {
  const source = `${copies}/** @ensures result === o.total + 1n */
export function wrong(o: Order): bigint { return total({ total: o.total, tags: o.tags }); }`;
  const report = await verify([save(source)]);
  expect(report.verified).toEqual(['total']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect((await load(source)).wrong({ total: 4n, tags: [] })).not.toBe(5n);
});
test.each([
  ['o.live', 'Expected a data field'],
  ['o.log()', 'is a function of an object parameter'],
  ['o.names.size', 'Record fields must be'],
  ['o.tags[0]', 'Record fields must be'],
  ['o.maybe?.tags', 'Optional record fields'],
  ['o.index.a', 'Index signatures are unsupported'],
  ['total', "Unknown or unsupported variable 'total'"],
  ['new Map()', 'Unsupported expression'],
  ['(o.tags = [])', 'Unsupported binary operator ='],
])('rejects %s for an unread field', async (value, message) => {
  const report = await verify([
    save(`${copies}/** @ensures true */
export function f(o: Order): bigint { return total({ total: o.total, tags: ${value} }); }`),
  ]);
  expect(report.verified).toEqual(['total']);
  expect(messages(report).join()).toContain(message);
});
test.each(['const p = { total: 1n, tags }; return total(p);', '({ tags }).tags.push("a"); return 1n;'])(
  'a mutable array cannot be kept in an object: %s',
  async (body) => {
    const report = await verify([
      save(`${copies}/** @ensures true */\nexport function f(tags: string[]): bigint { ${body} }`),
    ]);
    expect(report.verified).toEqual(['total']);
    expect(messages(report).join()).toContain('Array parameter tags can only be read here');
  },
);
test.each(['g', '[g]', '{ g }'])('a ghost value cannot be the value %s of an unread field', async (value) => {
  const source = `function total(o: { total: bigint; tags: unknown }): bigint
  ensures result === o.total;
{ return o.total; }
export function f(n: bigint): bigint
  ensures result === n;
{ ghost const g = n; return total({ total: n, tags: ${value} }); }`;
  const report = await verify([save(source, 'rts')]);
  expect(report.verified).toEqual(['total']);
  expect(messages(report)).toEqual(['Ghost values cannot affect executable code']);
});

test('a pattern can leave out a field with a range, because the function cannot read it', async () => {
  const source = `import type { uint8 } from '@rattlescript/core';
/** @ensures result === a */
export function f({ a }: { a: bigint; b: uint8 }): bigint { return a; }
/** @ensures result === 1n */
export function g(): bigint { return f({ a: 1n, b: 300 }); }
/** @ensures result <= 255 */
export function h({ a }: { a: number; b: uint8 }): number { return a; }
/** @ensures result <= 255 */
export function i({ a }: { a: number; b: uint8 }): number { return b; }`;
  const report = await verify([save(source.slice(0, source.lastIndexOf('/**')))]);
  expect(report.verified).toEqual(['f', 'g']);
  expect(messages(report)).toEqual(['Postcondition failed']);
  expect((await verify([save(source)])).verified).toEqual([]);
});
