import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '@rattlescript/core';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-generic-records-'));
let count = 0;
/** Writes a folder and checks its first file. */
async function check(source: string, files: Record<string, string> = {}) {
  const folder = join(dir, `${++count}`);
  for (const [name, text] of Object.entries({ 'a.ts': source, ...files })) {
    mkdirSync(join(folder, name, '..'), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
  const { verified, diagnostics } = await verify([join(folder, 'a.ts')]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const hidden = 'A numeric type such as uint8 or int is unsupported as a type argument here';

test('an interface with a generic base, and generic types of objects', async () => {
  expect(
    await check(`interface Context<D extends Date = Date> { in?: (date: D) => D }
interface Options extends Context<Date> { start?: bigint }
interface Box<T> { v: T }
interface Two extends Box<bigint>, Context { w: bigint }
type Pair<T, U = string> = { readonly v: T; readonly next: Box<U> };
/** @ensures result === (o?.start ?? 0n) */
export function start<D extends Date>(o?: Options, c?: Context<D>): bigint { return o?.start ?? 0n; }
/** @ensures result === t.v + t.w */
export function two(t: Two): bigint { return t.v + t.w; }
/** @ensures result === (b.v ?? 0n) */
export function maybe(b: Box<bigint | null>): bigint { return b.v ?? 0n; }
/** @ensures result === 1 || result === 2 */
export function literal(b: Box<1 | 2>): number { return b.v; }
/** @ensures result === p.v + p.next.v.n */
export function nested(p: Pair<bigint, { n: bigint }>): bigint { return p.v + p.next.v.n; }
/** @ensures result === (n === next) */
export function pattern({ v: n, next: { v: next } }: Pair<string>): boolean { return n === next; }
/** @ensures result === v + 1n */
export function call(v: bigint): bigint { return two({ v, w: 1n }); }
/** @ensures result === (p.v ?? 1n) */
export function part(p: Partial<Box<bigint>>): bigint { return p.v ?? 1n; }
/** @requires xs.length > 0
 * @ensures result === xs[0].v */
export function first(xs: readonly Box<bigint>[]): bigint { return xs[0]!.v; }`),
  ).toEqual({
    verified: ['start', 'two', 'maybe', 'literal', 'nested', 'pattern', 'call', 'part', 'first'],
    messages: [],
  });
});

test.each([
  ['(b: Box<bigint | null>): bigint', 'b.v!', 'b.v can be null'],
  ['(b: Box<bigint>): bigint', 'b.v + 1n', 'Postcondition failed'],
  ['(b: Box<1 | 2>): number', 'b.v + 1', 'Postcondition failed'],
  ['<T extends bigint>(b: Box<T>): bigint', 'b.v', 'Record fields must be'],
  ['(b: Box<Date>): number', 'b.v.getTime()', 'Date is supported only in parameters'],
  ['(b: Partial<Box<bigint>>): bigint', 'b.v!', 'b.v can be undefined'],
  ['(b: Child): bigint', 'b.f === undefined ? 0n : 1n', 'Record fields must be'],
  ['(b: Child): number', 'b.length', 'length belongs to a built-in object'],
])('rejects %s { %s }', async (signature, value, message) => {
  const { verified, messages } = await check(
    `interface Box<T> { v: T; f?: () => void }
interface Child extends Box<string>, ReadonlyArray<string> {}
/** @ensures result === (typeof result === 'number' ? 1 : 0n) */
export function f${signature} { return ${value} as never; }`.replace(' as never', ''),
  );
  expect(verified).toEqual([]);
  expect(messages.join()).toContain(message);
});

test('members of a tagged union can have a base or type arguments', async () => {
  const { verified, messages } = await check(`interface Base { r: bigint }
interface Circle extends Base { kind: 'circle' }
interface Box<T> { kind: 'box'; v: T }
type Shape = Circle | { kind: 'none' } | Box<bigint>;
/** @ensures result === (s.kind === 'circle' ? s.r : s.kind === 'box' ? s.v : 0n) */
export function size(s: Shape): bigint { return s.kind === 'circle' ? s.r : s.kind === 'box' ? s.v : 0n; }
/** @ensures result === 0n */
export function wrong(s: Shape): bigint { return size(s); }`);
  expect(verified).toEqual(['size']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('a numeric type has to be in the declaration of the field', async () => {
  const { verified, messages } = await check(`import type { int, uint8 } from '@rattlescript/core';
interface Box<T> { v: T; n: uint8 }
interface Child extends Box<uint8> { w: bigint }
interface Default<T = uint8> { v: T }
interface Part<T extends { a: number }> { v: T['a'] }
interface Shadow<uint8> { v: uint8 }
type Alias = Box<uint8>;
type Union<T> = { v: T | string };
/** @ensures 0 <= result && result <= 255 */
export function own(b: Box<number>): number { return b.n; }
/** @ensures result === b.v.a && result <= 255 */
export function inside(b: Box<{ a: uint8 }>): number { return b.v.a; }
/** @ensures result === b.w */
export function other(b: Child): bigint { return b.w; }
export function argument(b: Box<uint8>): number { return b.v; }
export function base(b: Child): number { return b.v; }
export function standard(b: Default): number { return b.v; }
export function part(b: Part<{ a: uint8 }>): number { return b.v; }
export function alias(b: Alias): number { return b.v; }
export function union(b: Union<int>): string { return typeof b.v === 'string' ? b.v : ''; }
/** @ensures 0 <= result */
export function shadow(b: Shadow<number>): number { return b.v; }`);
  expect(verified).toEqual(['own', 'inside', 'other']);
  expect(messages).toEqual([...Array(6).fill(expect.stringContaining(hidden)), 'Postcondition failed']);
});

test('a default of a type parameter does not hide a numeric type', async () => {
  const { verified, messages } = await check(`import type { uint8 } from '@rattlescript/core';
type Same<T = uint8> = T;
/** @ensures true */
export function f(): Same { return 300; }
/** @ensures true */
export function g(): Same<string> { return 'a'; }`);
  expect(verified).toEqual(['g']);
  expect(messages).toEqual(['Use a numeric annotation directly, without aliases or unions']);
});

test('a child interface, merged declarations and mapped types say what a field is', async () => {
  const { verified, messages } = await check(`import type { uint8 } from '@rattlescript/core';
interface Base { k: bigint | string; o?: bigint; n: bigint | null; r: number }
interface Child extends Base { k: bigint; o: bigint; n: bigint; r: uint8 }
interface Wide extends Omit<Child, 'k'> { k: bigint | null }
interface Merged { a: bigint }
interface Merged { b: bigint; twice: number }
interface Merged { twice: uint8 }
type OrNull<T> = { [K in keyof T]: T[K] | null };
interface Nulls extends OrNull<{ v: bigint }> {}
interface All extends Required<Base> {}
/** @ensures result === c.k + c.o + c.n */
export function child(c: Child): bigint { return c.k + c.o + c.n; }
/** @ensures 0 <= result */
export function range(c: Child): number { return c.r; }
/** @ensures result === (w.k ?? w.o) */
export function wide(w: Wide): bigint { return w.k ?? w.o; }
/** @ensures result === m.a + m.b */
export function merged(m: Merged): bigint { return m.a + m.b; }
/** @ensures result === a.o */
export function all(a: All): bigint { return a.o; }
/** @ensures 0 <= result */
export function parent(b: Base): number { return b.r; }
/** @ensures 0 <= result */
export function twice(m: Merged): number { return m.twice; }
/** @ensures result === n.v */
export function nulls(n: Nulls): bigint { return n.v!; }
/** @ensures result === b.o */
export function optional(b: Base): bigint { return b.o!; }`);
  expect(verified).toEqual(['child', 'range', 'wide', 'merged', 'all']);
  expect(messages).toEqual([
    'twice has several declarations. Declare it once',
    'Postcondition failed',
    'n.v can be null',
    'b.o can be undefined',
  ]);
});

test('an interface that shares its name with a class or a built-in object is rejected', async () => {
  const { verified, messages } = await check(`interface P { y: bigint }
class P { x = 1n; }
interface Q extends Error { z: bigint }
declare global { interface Error { own: bigint } }
interface R extends Error { z: bigint }
/** @ensures result === p.y */
export function merged(p: P): bigint { return p.y; }
/** @ensures result === q.z */
export function own(q: Q): bigint { return q.z; }
/** @ensures true */
export function builtIn(q: Q): string { return q.message; }
/** @ensures true */
export function added(r: R): bigint { return r.own; }`);
  expect(verified).toEqual(['own']);
  expect(messages.join()).toContain('P is a class and an interface');
  expect(messages.join()).toContain('message belongs to a built-in object');
  expect(messages.join()).toContain('own belongs to a built-in object');
});

test('an interface can extend a class', async () => {
  const { verified, messages } = await check(`export class P { x = 1n; get y(): bigint { return 1n; } late!: bigint; }
interface Q extends P { z: bigint }
/** @ensures result === q.x + q.z */
export function f(q: Q): bigint { return q.x + q.z; }
export function getter(q: Q): bigint { return q.y; }
export function late(q: Q): bigint { return q.late; }`);
  expect(verified).toEqual(['f']);
  expect(messages.join()).toContain('y is a getter or setter');
  expect(messages.join()).toContain('Nothing checks that P sets late');
});

test('cycles and types without end in a package', async () => {
  const { verified, messages } = await check(
    `import type { A, B, Grow, Deep } from 'pk';
/** @ensures result === x.x */
export function a(x: A): bigint { return x.x; }
/** @ensures result === x.y */
export function b(x: B<bigint>): bigint { return x.y; }
/** @ensures result === x.v */
export function grow(x: Grow<bigint>): bigint { return x.v; }
/** @ensures true */
export function inner(x: Grow<bigint>): number { return x.next.v.length; }
/** @ensures true */
export function deep(x: Deep<{ a: { a: bigint } }>): boolean { return x.a!.a === 1n; }`,
    {
      'node_modules/pk/package.json': '{ "name": "pk", "types": "index.d.ts" }',
      'node_modules/pk/index.d.ts': `export interface A extends C { readonly x: bigint }
interface C extends A {}
export interface B<T> extends B<T> { readonly y: T }
export interface Grow<T> { readonly v: T; readonly next: Grow<T[]> }
export type Deep<T> = { [K in keyof T]?: Deep<T[K]> };`,
    },
  );
  expect(verified).toEqual(['a', 'b', 'grow']);
  expect(messages).toHaveLength(2);
});

test('types from a file that is not checked', async () => {
  const { verified, messages } = await check(
    `import type { DateArg, Opt, Options, Callback, Wrong, Child } from './types.js';
/** @ensures result === (typeof date === 'number') */
export function date(date: DateArg<Date>): boolean { return typeof date === 'number'; }
/** @ensures result === (x ?? 0n) */
export function opt(x: Opt<bigint>): bigint { return x ?? 0n; }
/** @ensures result === o.size */
export function options(o: Options<string>): bigint { return o.size; }
export function callback(f: Callback): bigint { return 1n; }
export function wrong(w: Wrong<bigint>): number { return w; }
export function child(c: Child): bigint { return c.v; }`,
    {
      'types.ts': `import type { Broken } from './more.js';
export type DateArg<D extends Date> = D | number | string;
export type Opt<T> = T | null;
export type Callback = (x: bigint) => bigint;
export interface Options<T> { size: bigint; call?: Callback; value: T }
export type Wrong<T> = T extends Missing ? 1 : 2;
export interface Child extends Broken<bigint> {}`,
      'more.ts': 'export interface Broken<T> { v: T; w: Missing }',
    },
  );
  expect(verified).toEqual(['date', 'opt', 'options']);
  expect(messages).toEqual([
    'Expected bigint, number, boolean or string, found Callback',
    "TS2304 Cannot find name 'Missing'.",
    "TS2304 Cannot find name 'Missing'.",
  ]);
});

test('a parameter without a field that can be read stops only a function that uses one', async () => {
  const { verified, messages } = await check(`interface Hooks { done: () => void; list: string[] }
/** @ensures result === n */
export function unused(n: bigint, h?: Hooks): bigint { return n; }
/** @ensures result === n */
export function passed(n: bigint, h: Hooks, o: { h: Hooks }): bigint { return unused(n, h) + unused(0n, o.h); }
/** @ensures result === n */
export function given(n: bigint, h?: Hooks): bigint {
  return h === undefined ? unused(n) : unused(n, { done: () => {}, list: [] });
}
/** @ensures result === 1n */
export function wrong(n: bigint, h?: Hooks): bigint { return unused(n, h); }
export function read(h: Hooks): number { return h.list.length; }
export function called(h: Hooks): bigint { h.done(); return 1n; }
export function missing(h?: Hooks): bigint { return passed(1n, h!, { h: h! }); }
export function compared(g: Hooks, h: Hooks): boolean { return g === h; }`);
  expect(verified).toEqual(['unused', 'passed', 'given']);
  expect(messages).toEqual([
    expect.stringContaining('Record fields must be'),
    expect.stringContaining('h.done is a function of an object parameter'),
    expect.stringContaining('Pass a record directly'),
    'Postcondition failed',
    'h can be undefined',
  ]);
});

test('an element can have an alias of a scalar type', async () => {
  const source = `import type { uint8 } from '@rattlescript/core';
type Num = number;
type Again = Num;
type Name = string;
type Big = bigint;
type Byte = uint8;
/** @requires xs.length > 0
 * @ensures Object.is(result, xs[0]) */
export function num(xs: readonly Num[]): number { return xs[0]!; }
/** @requires xs.length > 0
 * @ensures Object.is(result, xs[0] ?? 0) */
export function maybe(xs: ReadonlyArray<Again | null>): number { return xs[0] ?? 0; }
/** @requires xs.length > 0
 * @ensures result === xs[0] */
export function name(xs: Name[]): string { return xs[0]!; }
/** @ensures result.length === 1 && result[0] === 1n */
export function made(): readonly Big[] { const xs: Big[] = []; xs.push(1n); return xs; }
/** @requires xs.length > 0
 * @ensures result >= 0 */
export function wrong(xs: readonly Num[]): number { return xs[0]!; }
export function byte(xs: readonly Byte[]): number { return xs.length; }`;
  expect(await check(source)).toEqual({
    verified: ['num', 'maybe', 'name', 'made'],
    messages: ['Use a numeric annotation directly, without aliases or unions', 'Postcondition failed'],
  });
});
