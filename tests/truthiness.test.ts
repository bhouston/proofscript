import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-truth-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function file(source: string, ext = 'ts') {
  const path = join(dir, `truth${++id}.${ext}`);
  writeFileSync(path, (ext === 'ts' ? "import type { int } from '@rattlescript/core';\n" : '') + source);
  return path;
}
async function check(source: string, options: Options = {}, ext?: string) {
  const { verified, diagnostics } = await verify([file(source, ext)], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const fn = (name: string, params: string, returns: string, ensures: string, body: string) =>
  `/** @ensures ${ensures} */\nexport function ${name}(${params}): ${returns} { ${body} }\n`;

type Value = string | number | bigint | boolean | null | undefined;
const show = (x: Value) =>
  Object.is(x, -0) ? '-0' : typeof x === 'string' ? JSON.stringify(x) : `${x}${typeof x === 'bigint' ? 'n' : ''}`;
const same = (a: string, b: Value) => (typeof b === 'number' ? `Object.is(${a}, ${show(b)})` : `${a} === ${show(b)}`);
// The first value of each type is false, and the last is another true one.
const values: [type: string, values: Value[], other: Value][] = [
  ['string', ['', 'a', '0', 'false', ' '], 'z'],
  ['number', [0, -0, NaN, 1, -2.5, Infinity, 5e-324], 7],
  ['bigint', [0n, 1n, -1n], 7n],
  ['boolean', [false, true], true],
];

test.each(['mixed', 'float64'] as const)(
  'conditions, && and || match Node in %s mode, and another result fails',
  async (numericMode) => {
    const right: string[] = [];
    const wrong: string[] = [];
    for (const [base, own, other] of values)
      for (const x of [...own, null, undefined]) {
        const type = `${base} | null | undefined`;
        const add = (returns: string, body: string, result: Value, miss: Value) => {
          const source = (name: string, value: Value) =>
            fn(name, `x: ${type}`, returns, `!(${same('x', x)}) || ${same('result', value)}`, body);
          right.push(source('r' + right.length, result));
          wrong.push(source('w' + wrong.length, miss));
        };
        add('boolean', 'return !!x;', !!x, !x);
        add('int', 'if (x) return 1; else return 2;', x ? 1 : 2, x ? 2 : 1);
        const [falsy] = own;
        // oxlint-disable-next-line typescript/prefer-nullish-coalescing -- the operator is what the test is about
        add(base, `return x || ${show(other)};`, x || other, falsy);
        add(type, `return x && ${show(other)};`, x && other, x ? falsy : other);
      }
    const report = await check(right.join(''), { numericMode });
    expect(report.messages).toEqual([]);
    expect(report.verified).toHaveLength(right.length);
    expect(await check(wrong.join(''), { numericMode })).toEqual({
      verified: [],
      messages: wrong.map(() => 'Postcondition failed'),
    });
  },
  240_000,
);

test('a condition can join values of different types', async () => {
  const params = 's: string, n: number, b: bigint | undefined';
  const body = 'if (s && (n || !b)) return 1; return 2;';
  const exact = "result === (s !== '' && ((n !== 0 && !Number.isNaN(n)) || b === undefined || b === 0n) ? 1 : 2)";
  const near = "result === (s !== '' && (n !== 0 || b === undefined || b === 0n) ? 1 : 2)";
  expect(await check(fn('f', params, 'int', exact, body))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(fn('f', params, 'int', near, body))).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['(b || c) !== false', 'boolean', 'result === (b || c !== false)', 'result === (b || c === true)'],
  ['b || c', 'boolean | undefined', 'b ? result === true : result === c', 'result !== undefined'],
  ['b && c', 'boolean | undefined', 'b ? result === c : result === false', 'result === c'],
  ['(b || b) || (c || c)', 'boolean | undefined', 'b ? result === true : result === c', 'result === c'],
  ['b || null', 'boolean | null', 'b ? result === true : result === null', 'result === null'],
])('a boolean before an operand that can be missing: %s', async (value, returns, right, wrong) => {
  const source = (ensures: string) =>
    fn('f', 'b: boolean, c: boolean | undefined', returns, ensures, `return ${value};`);
  expect(await check(source(right))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source(wrong))).messages).toEqual(['Postcondition failed']);
});

test('the right operand is checked only where it runs', async () => {
  const f = (type: string, body: string) => check(fn('f', type, 'bigint', 'true', body));
  expect((await f('n: bigint', 'return n && 10n / n;')).messages).toEqual([]);
  expect((await f('n: bigint', 'return n || 10n / n;')).messages).toEqual(['Division by zero']);
  expect((await f('n: bigint', 'if (n && 10n / n) return 1n; return 0n;')).messages).toEqual([]);
  expect((await f('n: bigint', 'if (!n || 10n / n) return 1n; return 0n;')).messages).toEqual([]);
  expect((await f('n: bigint', 'if (n || 10n / n) return 1n; return 0n;')).messages).toEqual(['Division by zero']);
  expect((await f('n: bigint', 'return n ? 1n : 10n / n;')).messages).toEqual(['Division by zero']);
});

test('a condition narrows until the next assignment', async () => {
  const source = (after: string) =>
    fn(
      'f',
      's: string | undefined, t: string | undefined',
      'int',
      'result >= 0',
      `let u = s; if (u) { ${after} return u!.length; } return 0;`,
    );
  expect(await check(source(''))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source('u = t;'))).messages).toEqual(['u can be undefined']);
  const falsy = (ensures: string) =>
    fn('f', 's: string | undefined', 'boolean', ensures, 'if (s) return true; return s === undefined;');
  expect((await check(falsy("result === (s !== '')"))).verified).toEqual(['f']);
  expect((await check(falsy('result'))).messages).toEqual(['Postcondition failed']);
});

test('loops and callbacks take any scalar as a condition', async () => {
  const loop = (ensures: string, condition: string) => `/** @requires 0 <= n && n <= 20
 * @ensures ${ensures} */
export function f(n: int): int {
  let m = n; let k = 0;
  /** @invariant 0 <= m && m <= n && k === n - m
   * @decreases m */
  while (${condition}) { m = m - 1; k = k + 1; }
  return k;
}`;
  expect((await check(loop('result === n', 'm'))).messages).toEqual([]);
  expect((await check(loop('result === n', "m && 'x'"))).messages).toEqual([]);
  expect((await check(loop('result === n - 1', 'm'))).messages).toEqual(['Postcondition failed']);
  // The body runs for m === 0 too.
  expect((await check(loop('result === n', "m || 'x'"))).verified).toEqual([]);

  const callback = (ensures: string, body: string) =>
    check(fn('f', 'xs: readonly (int | null)[]', 'boolean', ensures, body));
  const every = 'return xs.every((x) => x);';
  expect((await callback('result === !xs.some((x) => x === null || x === 0)', every)).messages).toEqual([]);
  expect((await callback('result === !xs.some((x) => x === null)', every)).messages).toEqual(['Postcondition failed']);
  const block = 'return xs.some((x) => { if (!x) return x; return 1; });';
  expect((await callback('result === xs.some((x) => x !== null && x !== 0)', block)).messages).toEqual([]);
  expect((await callback('result === (xs.length > 0)', block)).messages).toEqual(['Postcondition failed']);
});

test('contracts, JavaScript, methods and isolated checks agree', async () => {
  const clauses = (wrong: string) => `/**
 * @param {string} s
 * @param {number} n
 * @returns {int}
 * @requires !!s
 * @ensures result === (s && n ? 1 : 2)${wrong}
 */
`;
  const body = '(s, n) { if (n && s) return 1; return 2; }';
  const method = (wrong: string) => `export class C {\n${clauses(wrong)}f${body}\n}`;
  for (const [source, options] of [
    [(wrong: string) => `${clauses(wrong)}export function f${body}`, {}],
    [method, {}],
    [method, { isolated: true }],
  ] as const) {
    const right = await check(source(''), options, 'js');
    expect(right.messages).toEqual([]);
    expect(right.verified).toHaveLength(1);
    expect((await check(source(' && n !== 0'), options, 'js')).messages).toEqual(['Postcondition failed']);
  }
});

test('checked exports and generated tests run the same conditions', async () => {
  const guarded = file(`/** @requires !(s && n)
 * @ensures result === (n || 5) */
export function f(s: string | undefined, n: number): number { return n || 5; }`);
  const { diagnostics, outputs } = await compile([guarded], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { f } = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as { f: (s: string | undefined, n: number) => number };
  expect([f('', 3), f(undefined, 2), f('a', NaN), f('a', -0)]).toEqual([3, 2, 5, 5]);
  expect(() => f('a', 1)).toThrow('precondition failed');

  const wrong = file(`/** @ensures result === (n && 5) */
export function f(n: number | null): number { return n ? 5 : 1; }`);
  const { tests } = await verifyWithTests([wrong], join(dir, 'truth.test.mjs'));
  expect(tests).toContain('&&');
});

const operands = '|| gives one of its operands, which are';
test.each([
  ['s: string, n: number', 'return (s || n) === n;', `${operands} string and float64 here`],
  [
    's: string, b: boolean',
    'return (b && s) === s;',
    '&& gives one of its operands, which are boolean and string here',
  ],
  ['x: readonly int[]', 'return x ? true : false;', 'Arrays support only'],
  ['x: { readonly a: int }', 'return !x;', 'Pass a record directly'],
])('rejects (%s) with %s', async (params, body, message) => {
  const { verified, messages } = await check(fn('f', params, 'boolean', 'true', body));
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain(message);
});

test('an object is no condition in a method', async () => {
  const { verified, messages } = await check(
    `export class C {
  /** @param {C} other\n * @returns {boolean}\n * @ensures result */
  f(other) { return other ? true : false; }
}`,
    {},
    'js',
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual(['An object is unsupported as a condition. Compare it with null or undefined']);
});
