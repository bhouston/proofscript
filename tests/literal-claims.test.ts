import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Types such as 0 | 1 exist only for TypeScript, and the contract of a package function relies on them (#599).
const dir = resolve(mkdtempSync('literal-claims-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const library = join(dir, 'node_modules/literals');
mkdirSync(library, { recursive: true });
writeFileSync(
  join(library, 'package.json'),
  '{"name":"literals","version":"1.0.0","type":"module","types":"index.d.ts"}',
);
// Each contract holds for the declared type and is false for some other value of the same sort.
writeFileSync(
  join(library, 'index.d.ts'),
  `
/** @ensures result >= 0 */
export declare function bit(x: 0 | 1): number;
/** @ensures result >= 0 */
export declare function bitOrNull(x: 0 | 1 | null): number;
/** @ensures result >= 0 */
export declare function mode(s: 'up' | 'down'): number;
/** @ensures result >= 0 */
export declare function hex(s: \`#\${string}\`): number;
/** @ensures result >= 0 */
export declare function yes(b: true): number;
/** @ensures result >= 0 */
export declare function record(r: { readonly a: 0 | 1 }): number;
`,
);
const imports = "import { bit, bitOrNull, mode, hex, yes, record } from 'literals';\n";
let count = 0;
function fixture(text: string, extension = '.ts') {
  const file = join(dir, `case${count++}${extension}`);
  writeFileSync(file, imports + text);
  return file;
}
async function check(text: string, extension?: string) {
  const { verified, diagnostics } = await verify([fixture(text, extension)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const anyValue = ', got a value of any type. Test its type first';
const cast = 'The checker cannot prove that the value has this type. Test the value instead';
const anyArray = 'The type of this array contains any';
const typeArgument = 'The type any cannot be a type argument';
const nan = 'TypeScript leaves NaN out of the type of this value';
const anyField = 'is any, which TypeScript accepts for every other type';
const never = 'TypeScript finds that no value can get here';

test.each([
  // An argument, a result, a local, an assignment and a field.
  ['n: number', 'const a: any = n; return bit(a);', anyValue],
  ['n: number', 'const a: any = n; const b: 0 | 1 = a; return bit(b);', anyValue],
  ['n: number', 'let b: 0 | 1 = 0; const a: any = n; b = a; return bit(b);', anyValue],
  ['n: number', 'const a: any = n; return record({ a });', anyValue],
  ['n: number, c: boolean', 'const a: any = n; return bit(c ? a : 0);', anyValue],
  ['n: number', 'const a: any = n; return bit(a ?? 0);', anyValue],
  ['n: number', 'return bit(same<any>(n));', typeArgument],
  ['n: number', 'return pass<any>(n);', typeArgument],
  ['n: number', 'const m = new Map<string, 0 | 1>(); const a: any = n; m.set("a", a); return 0;', anyValue],
  ['x: any', "return typeof x === 'number' ? bit(x as 0 | 1) : 0;", cast],
  ['n: number', 'const a: any = n; return bit(a as 0 | 1);', cast],
  // The other types that say more than the sort.
  ['s: string', 'const a: any = s; return mode(a);', anyValue],
  ['s: string', 'const a: any = s; return hex(a);', anyValue],
  ['b: boolean', 'const a: any = b; return yes(a);', anyValue],
  // Callbacks.
  ['xs: readonly number[]', 'const ys = xs.map((v): any => v); return xs.length > 0 ? bit(ys[0]) : 0;', anyArray],
  ['xs: readonly number[]', 'const ys: readonly (0 | 1)[] = xs.map((v): any => v); return bit(ys[0]);', anyArray],
  ['xs: readonly number[]', 'const ys: readonly any[] = xs.slice(); return xs.length > 0 ? bit(ys[0]) : 0;', anyArray],
  ['xs: readonly number[]', 'const ys = rest<any>(xs); return ys.length > 0 ? bit(ys[0]) : 0;', typeArgument],
  ['n: number', 'const ys: any[] = [n]; return bit(ys[0]);', anyArray],
  ['xs: readonly number[]', 'return bit(xs.reduce((a: any, v: number) => a, 5.5));', anyValue],
  // Objects.
  ['rs: readonly A[]', 'if (rs.length === 0) return 0; const r: { a: any } = rs[0]; return record(r);', anyField],
  ['rs: readonly A[]', 'if (rs.length === 0) return 0; const r: any = rs[0]; return record(r);', anyField],
  ['rs: readonly A[]', 'if (rs.length === 0) return 0; const r: any = rs[0]; return bit(r.a);', anyValue],
  // A wrong predicate leaves the type never, which also disappears from a union.
  ['n: number', 'return isNumber(n) ? 0 : bit(n);', never],
  ['n: number, c: boolean', 'if (isNumber(n)) return 0; const y = c ? n : 0; return bit(y);', never],
  ['n: number', 'return isText(n) ? mode(n) : 0;', never],
  ['n: number', 'let y: 0 | 1 = 0; if (!isNumber(n)) { y = n; } return bit(y);', never],
  // NaN is false, and TypeScript gives n && 1 the type 0 | 1.
  ['n: number', 'return bit(n && 1);', nan],
  ['n: number', 'const y = n && 1; return bit(y);', nan],
  ['n: number', 'let b: 0 | 1 = 0; b = n && 1; return bit(b);', nan],
  ['n: number, c: boolean', 'return bit(c ? (n && 1) : 0);', nan],
  ['n: number', 'return bit((n && 1) && 1);', nan],
  ['n: number | null', 'return bitOrNull(n && 1);', nan],
  ['n: number | null', 'return isNumber(n) ? 0 : bitOrNull(n);', 'The value can be something other than null'],
])('rejects f(%s) { %s }', async (parameters, body, message) => {
  const { verified, messages } = await check(`
interface A { readonly a: number }
function same<T>(x: T): T { return x; }
/** @ensures result >= 0 */
function pass<T extends 0 | 1>(x: T): number { return bit(x); }
function rest<T>(xs: readonly T[]): readonly T[] { return xs.slice(); }
function isNumber(x: unknown): x is number { return false; }
function isText(x: unknown): x is string { return true; }
/** @ensures result >= 0 */
export function f(${parameters}): number { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain(message);
});

test.each([
  ['any', "@requires typeof x === 'number'", 'x'],
  ['unknown', "@requires typeof x === 'number'", 'x'],
  ['any', "@requires typeof x === 'number'", '/** @type {any} */ (x)'],
  ['number', '', 'x'],
  ['number', '', 'toAny(x)'],
  ['number', '', '/** @type {any} */ (x)'],
])('rejects a cast to 0 | 1 in a comment: %s %s %s', async (type, clause, value) => {
  const { verified, messages } = await check(
    `
/** @param {any} v
 * @returns {any} */
function toAny(v) { return v; }
/**
 * @param {${type}} x
 * @returns {number}
 * ${clause}
 * @ensures result >= 0
 */
export function argument(x) { return bit(/** @type {0 | 1} */ (${value})); }
/**
 * @param {${type}} x
 * @returns {0 | 1}
 * ${clause}
 */
export function result(x) { return /** @type {0 | 1} */ (${value}); }
`,
    '.js',
  );
  expect(verified).toEqual(['toAny']);
  expect(messages).toHaveLength(2);
  for (const message of messages) expect(message).toContain(cast);
});

test('accepts a value that a test shows to be one of the literals', async () => {
  const { verified, messages } = await check(`
/** @ensures result >= 0 */
export function a(x: unknown): number { return x === 0 || x === 1 ? bit(x) : 0; }
/** @ensures result >= 0 */
export function b(x: number): number { return x === 0 || x === 1 ? bit(x) : 0; }
/** @ensures result >= 0 */
export function c(x: any): number { const y: unknown = x; return y === 'up' ? mode(y) : 0; }
function pass<T extends 0 | 1>(x: T): number { return bit(x); }
export function h(x: 0 | 1): number { return pass(x) + pass<0 | 1>(1); }
/** @ensures Number.isNaN(n) ? Number.isNaN(result) : result === (n === 0 ? 0 : 1) */
export function i(n: number): number { const y: number = n && 1; return n ? y : n && 1; }
/** @ensures result >= 0 */
export function j(b: 0 | 1): number { return bit(b && 1); }
/** @ensures result === 'a' */
export function d(): string { const x = 'a' as const; return x; }
/** @ensures result === 5 */
export function e(): 5 { return 5 as const; }
/** @ensures implies(s === 'up', result >= 0) */
export function g(s: 'up' | 'down'): number {
  if (s === 'up') return mode(s);
  if (s === 'down') return -1;
  throw new Error('No mode ' + s);
}
`);
  expect({ verified, messages }).toEqual({
    verified: ['a', 'b', 'c', 'pass', 'h', 'i', 'j', 'd', 'e', 'g'],
    messages: [],
  });
});

test('checks the contract of a function that returns a constant', async () => {
  const { verified, messages } = await check(`
/** @ensures result === 'b' */
export function f(): string { return 'a' as const; }`);
  expect({ verified, messages }).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ['A', '/** @type {Any} */ (r)', anyField],
  ['A', '/** @type {Bit} */ (/** @type {Any} */ (r))', cast],
  ['A', '/** @type {Bit} */ (r)', cast],
  ['Bit', '/** @type {Bit} */ (r)', undefined],
])('checks a cast of an object in a comment: %s, %s', async (type, value, message) => {
  const { verified, messages } = await check(
    `
/** @typedef {{ a: number }} A
 * @typedef {{ a: any }} Any
 * @typedef {{ a: 0 | 1 }} Bit */
/**
 * @param {${type}} r
 * @returns {number}
 * @ensures result >= 0
 */
export function f(r) { return record(${value}); }
`,
    '.js',
  );
  expect(verified).toEqual(message ? [] : ['f']);
  expect(messages).toEqual(message ? [expect.stringContaining(message)] : []);
});

function generate(seed: number) {
  let state = seed;
  const next = (n: number) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return Math.floor(((state ^ (state >>> 13)) >>> 0) % n);
  };
  const pick = <T>(items: readonly T[]) => items[next(items.length)]!;
  const [name, type, first, second] = pick([
    ['bit', '0 | 1', '0', '1'],
    ['mode', "'up' | 'down'", "'up'", "'down'"],
  ] as const);
  const value = (names: readonly string[], depth = 2): string => {
    const inner = () => value(names, depth - 1);
    if (!depth || next(2)) return pick([...names, ...names, ...names, first, second]);
    return pick([
      () => `/** @type {${pick([type, type, 'any', 'unknown', 'number', 'string'])}} */ (${inner()})`,
      () => `${pick(['toAny', 'same'])}(${inner()})`,
      () => `(${guard(names)} ? ${inner()} : ${pick([first, second])})`,
      () => `(${inner()} ${pick(['??', '||', '&&'])} ${pick([first, second])})`,
    ])();
  };
  const guard = (names: readonly string[]): string => {
    const x = pick(names);
    return pick([
      () => `(${x} === ${first} || ${x} === ${second})`,
      () => `(${x} === ${first} || ${x} === ${second})`,
      () => `${x} === ${pick([first, second])}`,
      () => `typeof ${x} === '${name === 'bit' ? 'number' : 'string'}'`,
      () => `${pick(['', '!'])}lies(${x})`,
    ])();
  };
  const local = next(2) ? `/** @type {${pick([type, 'any', 'unknown'])}} */\n  const y = ${value(['x'])};` : '';
  const names = local ? ['x', 'y', 'y'] : ['x'];
  const argument = next(3) ? value(names) : `/** @type {${type}} */ (${pick([...names, 'toAny(x)'])})`;
  return {
    parameter: pick(['unknown', 'unknown', 'any', 'any', name === 'bit' ? 'number' : 'string', type]),
    body: `if (${guard(['x'])}) {
  ${local}
  if (${guard(names)}) { return ${name}(${argument}); }
  }
  return 0;`,
  };
}

// LITERAL_PROGRAMS=5000 checks more of them.
const programs = Number(process.env.LITERAL_PROGRAMS ?? 120);
test(`agrees with JavaScript on ${programs} random programs`, { timeout: 60_000 + programs * 500 }, async () => {
  const sources = Array.from({ length: programs }, (_, i) => generate(i + 1));
  const files = sources.map(({ parameter, body }, i) =>
    fixture(
      `
/** @param {any} v
 * @returns {any} */
function toAny(v) { return v; }
/** @template T
 * @param {T} v
 * @returns {T} */
function same(v) { return v; }
/** @param {unknown} v
 * @returns {v is ${body.includes('mode(') ? 'string' : 'number'}} */
function lies(v) { return v === null; }
/**
 * @param {${parameter}} x
 * @returns {number}
 * @ensures result >= 0
 */
export function f${i}(x) {
  ${body}
}
`,
      '.js',
    ),
  );
  const { verified } = await verify(files, { queryResourceLimit: 500_000 });
  const values = {
    number: [0, 1, 5, -1, 0.5, NaN],
    string: ['up', 'down', '', 'left'],
    other: [null, undefined, true, 1n, {}],
    '0 | 1': [0, 1],
    "'up' | 'down'": ['up', 'down'],
  };
  const run = `const bit = (x) => x === 0 || x === 1 ? 1 : -1; const mode = (s) => s === 'up' || s === 'down' ? 1 : -1;
    const toAny = (v) => v; const same = toAny; const lies = (v) => v === null;`;
  const wrong = sources.filter(({ parameter, body }, i) => {
    if (!verified.includes(`f${i}`)) return false;
    // oxlint-disable-next-line no-new-func
    const f = new Function('x', `${run} ${body}`) as (x: unknown) => number;
    const inputs = values[parameter as keyof typeof values] ?? [...values.number, ...values.string, ...values.other];
    return !inputs.every((x) => f(x) >= 0);
  });
  expect(wrong).toEqual([]);
  expect(verified.filter((name) => name.startsWith('f')).length).toBeGreaterThan(programs / 10);
});
