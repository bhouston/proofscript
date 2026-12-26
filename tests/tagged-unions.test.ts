import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-tagged-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `case${count++}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string) {
  const { verified, diagnostics } = await verify([fixture(types + text)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const types = `import type { uint8 } from '@rattlescript/core';
type Shape = { readonly kind: 'square'; readonly side: bigint } | { readonly kind: 'none' };
interface Circle { type: 'circle'; r: uint8 }
interface Rect { type: 'rect'; w: uint8; h: uint8; name?: string }
type Dot = { type: 'dot' | 'point'; name?: string };
type Figure = (Circle | Rect) | Dot;
type Answer = { ok: true; value: bigint; note: string } | { ok: false; note: string };
type Coded = { code: 0; zero: bigint } | { code: 1; one: 0 | 1 } | { code: 2; list: readonly bigint[] };
type Clash = { kind: 'a'; v: bigint } | { kind: 'b'; v: string };
`;

test.each([
  [
    's: Shape',
    "switch (s.kind) { case 'square': return s.side; default: return 7n; }",
    "s.kind === 'square' ? s.side : 7n",
  ],
  ['s: Shape', "if (s.kind === 'none') return 7n; return s.side;", "s.kind === 'square' ? s.side : 7n"],
  [
    's: Shape',
    "const kind = s.kind; if (kind === 'square') return s.side; return 7n;",
    "s.kind === 'square' ? s.side : 7n",
  ],
  ['s: Shape', "const square = s.kind !== 'none'; return square ? s.side : 7n;", "s.kind === 'none' ? 7n : s.side"],
  // Every member is covered, so nothing can follow the switch.
  [
    'f: Figure',
    "switch (f.type) { case 'circle': return BigInt(f.r); case 'rect': return 1n; case 'dot': case 'point': return 2n; }",
    "f.type === 'circle' ? BigInt(f.r) : f.type === 'rect' ? 1n : 2n",
  ],
  // An optional field that two members have.
  [
    'f: Figure',
    "return f.type !== 'circle' && f.name === undefined ? 1n : 2n;",
    "f.type !== 'circle' && f.name === undefined ? 1n : 2n",
  ],
  // The tag can be a boolean or a number, and a field of every member needs no test.
  ['a: Answer', "return a.ok ? a.value : a.note === '' ? 1n : 2n;", "a.ok ? a.value : a.note === '' ? 1n : 2n"],
  ['c: Coded', 'return c.code === 0 ? c.zero : 7n;', 'c.code !== 0 ? 7n : c.zero'],
  // Callers.
  ['n: bigint', "return side({ kind: 'square', side: n });", 'n'],
  ['n: bigint', "return side({ kind: 'none' });", '-1n'],
  ['s: Shape', 'return side(s);', "s.kind === 'square' ? s.side : -1n"],
  ['q: { kind: "square"; side: bigint }', 'return side(q);', 'q.side'],
  ['q: { kind: "none" }', 'return side(q);', '-1n'],
  ['s: Shape', "return s.kind === 'square' ? only(s) : 0n;", "s.kind === 'square' ? s.side : 0n"],
  ["k: 'square' | 'none'", 'return side({ kind: k, side: 3n });', "k === 'square' ? 3n : -1n"],
  ['f: Circle | Dot', 'return width(f);', "f.type === 'circle' ? BigInt(f.r) : 0n"],
  // The object can have the field with another type, if the tag says that the called function does not read it.
  ['c: Clash', "return c.kind === 'b' ? noB(c) : 0n;", '0n'],
])('f(%s) { %s }', async (parameter, body, value) => {
  const text = (given: string) => `
/** @ensures result === (s.kind === 'square' ? s.side : -1n) */
function side(s: Shape): bigint { return s.kind === 'square' ? s.side : -1n; }
/** @ensures result === q.side */
function only(q: { kind: 'square'; side: bigint }): bigint { return q.side; }
/** @ensures result === (f.type === 'circle' ? BigInt(f.r) : 0n) */
function width(f: Figure): bigint { return f.type === 'circle' ? BigInt(f.r) : 0n; }
/** @ensures c.kind === 'a' || result === 0n */
function noB(c: { kind: 'a'; v: bigint } | { kind: 'b' }): bigint { return c.kind === 'a' ? c.v : 0n; }
/** @ensures ${given} */
export function f(${parameter}): bigint { ${body} }`;
  const helpers = ['side', 'only', 'width', 'noB'];
  expect(await check(text(`result === (${value})`))).toEqual({ verified: [...helpers, 'f'], messages: [] });
  expect(await check(text(`result !== (${value})`))).toEqual({ verified: helpers, messages: ['Postcondition failed'] });
});

test('a range or a list of values holds only in the members that have the field', async () => {
  const text = (body: string) => `
/** @ensures result <= 255 */
function r(f: { type: 'circle'; r: uint8 } | { type: 'line'; length: number }): number { return f.type === 'circle' ? f.r : 0; }
/** @ensures c.code !== 1 || result <= 1 */
export function one(c: Coded): number { return c.code === 1 ? c.one : 9; }
/** @requires Number.isSafeInteger(n) */
export function f(n: number): number { ${body} }`;
  expect(await check(text("return r({ type: 'line', length: n });"))).toMatchObject({ messages: [] });
  expect(await check(text("return r({ type: 'circle', r: 255 });"))).toMatchObject({ messages: [] });
  expect(await check(text("return r({ type: 'circle', r: n });"))).toEqual({
    verified: ['r', 'one'],
    messages: ['Precondition failed calling r'],
  });
});

// TypeScript accepts each of these, so only the proof can reject it.
test.each([
  [
    "(s: { kind: 'a'; v: bigint } | { kind: 'b'; v: bigint[] }): bigint { const v = s.v; return typeof v === 'bigint' ? v : 0n; }",
    's.v exists only if s.kind is "a"',
  ],
  // The field of the other member holds undefined, not any bigint or undefined.
  [
    "(s: { kind: 'a'; v: bigint } | { kind: 'b'; v: undefined }): bigint { return wide(s); }",
    's.v exists only if s.kind is "a"',
  ],
  [
    '(c: Clash): bigint { return noB(c); }',
    'The argument needs the field v, with the type of the parameter, if kind is "a"',
  ],
])('needs a proof of the tag in f%s', async (text, message) => {
  const { verified, messages } = await check(`
function noB(c: { kind: 'a'; v: bigint } | { kind: 'b' }): bigint { return c.kind === 'a' ? c.v : 0n; }
function wide(s: { kind: 'a' | 'b'; v?: bigint }): bigint { return s.v ?? 0n; }
export function f${text}`);
  expect(verified).toEqual(['noB', 'wide']);
  expect(messages).toEqual([message]);
});

const whole = 'A union of object types is supported only as the whole type of a named parameter';
const tag = 'A union of object types needs a tag';
const same = 'In a union, give this field the same scalar type in each member that has it';
const reads = 'a checked function can only read it';
test.each([
  ['(s: { a: bigint } | { b: bigint }): bigint { return 0n; }', tag],
  ["(s: { kind: 'a'; x: bigint } | { kind: 'a' | 'b'; y: bigint }): bigint { return 0n; }", tag],
  ["(s: { kind?: 'a'; x: bigint } | { kind: 'b' }): bigint { return 0n; }", tag],
  ['(s: { kind: string; x: bigint } | { kind: "b" }): bigint { return 0n; }', tag],
  ['(s: Shape | null): bigint { return 0n; }', whole],
  ['({ kind }: Shape): bigint { return 0n; }', whole],
  ['(xs: readonly Shape[]): number { return xs.length; }', whole],
  ['(p: { s: Shape }): bigint { return 0n; }', whole],
  ["(): Shape { return { kind: 'none' }; }", whole],
  ["(c: { kind: 'a'; v: uint8 } | { kind: 'b'; v: string }): number { return c.kind === 'a' ? c.v : 0; }", same],
  ["(s: { kind: 'a'; v: { x: bigint } } | { kind: 'b' }): bigint { return s.kind === 'a' ? s.v.x : 0n; }", same],
  ['(c: Coded): number { return c.code === 2 ? c.list.length : 0; }', 'Record fields must be'],
  ["(s: Shape): bigint { return 'side' in s ? s.side : 0n; }", 'The operator in is supported only for a lookup table'],
  // The tag cannot change after a test.
  ["(s: { kind: 'a' | 'b' } | { kind: 'c' }): bigint { s.kind = 'c'; return 0n; }", reads],
  ["(s: Shape): bigint { s = { kind: 'none' }; return 0n; }", reads],
])('rejects f%s', async (text, message) => {
  const { verified, messages } = await check(`export function f${text}`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test.each([
  ["'é' | 'e'", "'é'", '"\\u00e9"'],
  ["'a|b'", "'a|b'", '"a|b"'],
  ['-3n', '-3n', '-3'],
])('a counterexample has the field that the tag %s selects', async (tag, value, shown) => {
  const report = await verify([
    fixture(`/** @ensures result */
export function f(s: { c: ${tag}; v: bigint } | { c: ${tag.endsWith('n') ? '4n' : "'z'"} }): boolean { return s.c === ${value} ? s.v === 0n : true; }`),
  ]);
  expect(report.diagnostics[0]!.counterexample).toMatchObject({ 's.c': shown, 's.v': expect.any(String) });
});

test('a counterexample leaves out the fields that the object does not have', async () => {
  const report = await verify([
    fixture(
      `${types}/** @ensures result > 0n */\nexport function f(s: Shape): bigint { return s.kind === 'none' ? 0n : 1n; }`,
    ),
  ]);
  expect(report.diagnostics[0]!.counterexample).toEqual({ 's.kind': '"none"', $result: '0' });
});

test('JSDoc types, isolated functions and .rts files', async () => {
  const js = fixture(
    `/** @typedef {{ kind: 'square', side: bigint } | { kind: 'none' }} Shape */
/**
 * @param {Shape} s
 * @returns {bigint}
 * @ensures result >= 0n
 */
export function area(s) { return s.kind === 'square' ? s.side * s.side : 0n; }`,
    'js',
  );
  expect(await verify([js])).toEqual({ verified: ['area'], diagnostics: [] });
  const rts = fixture(
    `type Shape = { readonly kind: 'square'; readonly side: int } | { readonly kind: 'none' };
spec function side(s: Shape): int { return s.kind === 'square' ? s.side : 0; }
function f(s: Shape): int
  ensures result === side(s);
{ return s.kind === 'none' ? 0 : s.side; }`,
    'rts',
  );
  expect(await verify([rts])).toEqual({ verified: ['side', 'f'], diagnostics: [] });
});

test('checked exports test the fields of the member that the tag selects', async () => {
  const { diagnostics, outputs } = await compile(
    [
      fixture(`${types}
/** @ensures f.type !== 'circle' || result === f.r */
export function size(f: Figure): number { return f.type === 'circle' ? f.r : f.type === 'rect' ? f.w : 0; }
function first(p: { a: bigint; b?: unknown }): bigint { return p.a; }
export function copy(s: Shape): bigint { return s.kind === 'square' ? first({ a: 1n, b: s.side }) : 0n; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { size, copy } = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<string, (value: unknown) => unknown>;
  expect(size!({ type: 'circle', r: 3 })).toBe(3);
  expect(size!({ type: 'rect', w: 4, h: 1 })).toBe(4);
  // A field of another member can hold anything.
  const getter = {
    type: 'dot',
    get r() {
      throw new Error('read');
    },
  };
  expect(size!(getter)).toBe(0);
  expect(size!({ type: 'dot', r: 'x' })).toBe(0);
  expect(copy!({ kind: 'none' })).toBe(0n);
  expect(copy!({ kind: 'square', side: 1n })).toBe(1n);
  expect(() => size!({ type: 'circle' })).toThrow('invalid argument f.r');
  expect(() => size!({ type: 'circle', r: 256 })).toThrow('precondition failed');
  expect(() => size!({ type: 'line' })).toThrow('precondition failed');
  expect(() => size!({ r: 3 })).toThrow('invalid argument f.type');
  expect(() => size!(null)).toThrow('invalid argument f');
});
