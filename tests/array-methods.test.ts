import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// includes, indexOf, slice and spread on readonly arrays.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-array-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(body: string) {
  const file = join(dir, `input${++id}.ts`);
  writeFileSync(file, `import { assert, type int } from '@rattlescript/core';\n${body}`);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('proves contracts of each method for every array', async () => {
  const names = [
    'has',
    'append',
    'both',
    'around',
    'findsNaN',
    'missesNaN',
    'first',
    'top',
    'tail',
    'last',
    'init',
    'copy',
    'setAt',
    'removeAt',
    'scan',
    'without',
    'mapped',
    'local',
  ];
  const report = await check(`
/** @ensures result === xs.some((x) => x === k) */
export function has(xs: readonly bigint[], k: bigint): boolean { return xs.includes(k); }
/** @ensures result.length === xs.length + 1
 * @ensures result[xs.length] === x
 * @ensures forall(0, xs.length, (i) => result[i] === xs[i]) */
export function append(xs: readonly bigint[], x: bigint): readonly bigint[] { return [...xs, x]; }
/** @ensures result.length === xs.length + ys.length
 * @ensures forall(0, xs.length, (i) => result[i] === xs[i])
 * @ensures forall(0, ys.length, (i) => result[xs.length + i] === ys[i]) */
export function both(xs: readonly string[], ys: readonly string[]): readonly string[] { return [...xs, ...ys]; }
/** @ensures result.length === xs.length + 3 && result[0] && !result[1] && result[xs.length + 2]
 * @ensures forall(0, xs.length, (i) => result[i + 2] === xs[i]) */
export function around(xs: readonly boolean[]): readonly boolean[] { return [true, false, ...xs, true]; }
/** @ensures !Number.isNaN(n) || result === xs.some((x) => Number.isNaN(x)) */
export function findsNaN(xs: readonly number[], n: number): boolean { return xs.includes(n); }
/** @ensures !Number.isNaN(n) || result === -1 */
export function missesNaN(xs: readonly number[], n: number): int { return xs.indexOf(n); }
/** @ensures -1 <= result && result < xs.length
 * @ensures result === -1 || xs[result] === n
 * @ensures forall(0, result === -1 ? xs.length : result, (i) => xs[i] !== n) */
export function first(xs: readonly int[], n: int): int { return xs.indexOf(n); }
/** @ensures result.length === Math.min(xs.length, 3)
 * @ensures forall(0, result.length, (i) => result[i] === xs[i]) */
export function top(xs: readonly int[]): readonly int[] { return xs.slice(0, 3); }
/** @requires xs.length > 0
 * @ensures result.length === xs.length - 1
 * @ensures forall(0, result.length, (i) => result[i] === xs[i + 1]) */
export function tail(xs: readonly string[]): readonly string[] { return xs.slice(1); }
/** @requires xs.length > 0
 * @ensures result === xs[xs.length - 1] */
export function last(xs: readonly bigint[]): bigint { const end = xs.slice(-1); return end[0]; }
/** @ensures result.length === Math.max(xs.length - 1, 0) */
export function init(xs: readonly boolean[]): readonly boolean[] { return xs.slice(0, -1); }
/** @ensures result.length === xs.length && forall(0, xs.length, (i) => Object.is(result[i], xs[i])) */
export function copy(xs: number[]): readonly number[] { if (xs.length > 5) return [...xs]; return xs.slice(); }
/** @requires 0 <= i && i < xs.length
 * @ensures result.length === xs.length && result[i] === x
 * @ensures forall(0, xs.length, (j) => j === i || result[j] === xs[j]) */
export function setAt(xs: readonly int[], i: int, x: int): readonly int[] {
  return [...xs.slice(0, i), x, ...xs.slice(i + 1)];
}
/** @requires 0 <= i && i < xs.length
 * @ensures result.length === xs.length - 1
 * @ensures forall(0, i, (j) => Object.is(result[j], xs[j]))
 * @ensures forall(i, result.length, (j) => Object.is(result[j], xs[j + 1])) */
export function removeAt(xs: readonly number[], i: int): readonly number[] {
  return [...xs.slice(0, i), ...xs.slice(i + 1)];
}
/** @ensures result === xs.includes(k) */
export function scan(xs: readonly bigint[], k: bigint): boolean { for (const x of xs) if (x === k) return true; return false; }
/** @ensures result.every((x) => !drop.includes(x)) */
export function without(xs: readonly bigint[], drop: readonly bigint[]): readonly bigint[] {
  return xs.filter((x) => !drop.includes(x));
}
/** @ensures result.every((x) => x > 0n) */
export function mapped(xs: readonly bigint[]): readonly bigint[] { return [1n, ...xs.map((x) => x * x + 1n), 5n]; }
/** @ensures result === 12 */
export function local(): int {
  const r: int[] = [1];
  r.push(2);
  const before = [...r];
  const end = r.slice(1);
  r[0] = 7;
  r.push(3);
  assert(before.length === 2 && before[0] === 1 && end.length === 1 && end[0] === 2 && !r.includes(1));
  return r.indexOf(3) + before[0] + 9;
}`);
  expect(report.messages).toEqual([]);
  expect(report.verified).toEqual(names);
}, 60_000);

test.each([
  [
    'includes as strict equality',
    'xs: readonly number[], n: number',
    'boolean',
    'xs.includes(n)',
    'result === xs.some((x) => x === n)',
  ],
  [
    'indexOf as includes',
    'xs: readonly number[], n: number',
    'boolean',
    'xs.indexOf(n) >= 0',
    'result === xs.includes(n)',
  ],
  [
    'indexOf as the last match',
    'xs: readonly int[], n: int',
    'int',
    'xs.indexOf(n)',
    'result === -1 || forall(result + 1, xs.length, (i) => xs[i] !== n)',
  ],
  ['indexOf that always finds', 'xs: readonly string[], n: string', 'int', 'xs.indexOf(n)', 'result >= 0'],
  ['slice without clamping', 'xs: readonly int[]', 'readonly int[]', 'xs.slice(0, 3)', 'result.length === 3'],
  [
    'slice from the end of a short array',
    'xs: readonly int[]',
    'readonly int[]',
    'xs.slice(-2)',
    'result.length === 2',
  ],
  [
    'slice with reversed positions',
    'xs: readonly int[], a: int, b: int',
    'readonly int[]',
    'xs.slice(a, b)',
    'a < 0 || b < 0 || a > 9 || b > 9 || xs.length < 9 || result.length === b - a',
  ],
  [
    'slice from zero',
    'xs: readonly int[]',
    'readonly int[]',
    'xs.slice(1)',
    'result.length === 0 || result[0] === xs[0]',
  ],
  ['spread in the other order', 'xs: readonly int[], x: int', 'readonly int[]', '[...xs, x]', 'result[0] === x'],
  [
    'spread of the wrong length',
    'xs: readonly int[], ys: readonly int[]',
    'readonly int[]',
    '[...xs, ...ys]',
    'result.length > xs.length',
  ],
  [
    'spread that mixes its parts',
    'xs: readonly int[], ys: readonly int[]',
    'readonly int[]',
    '[...xs, ...ys]',
    'ys.length === 0 || result[0] === ys[0]',
  ],
])('rejects %s', async (_, params, sort, body, wrong) => {
  const report = await check(`/** @ensures ${wrong} */\nexport function f(${params}): ${sort} { return ${body}; }`);
  expect(report).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ['xs.includes(1, 1)', 'boolean', 'Expected includes(value) on an array with one argument'],
  ['xs.indexOf(1, 1)', 'int', 'Expected indexOf(value) on an array with one argument'],
  ['xs.lastIndexOf(1)', 'int', 'Unsupported array method lastIndexOf'],
  ['xs.slice(0.5)', 'readonly number[]', 'Conversion to int requires a safe integer'],
  ['xs.slice(1)[0]', 'number', 'Unsupported expression'],
  ['xs.slice(1).length', 'int', 'Unsupported expression'],
  ['xs.concat(xs)', 'readonly number[]', 'Expected an array binding'],
  ['[...s]', 'readonly string[]', 'Expected to spread an array'],
  ['[...xs, , 1]', 'readonly number[]', 'TS2322'],
  ['[...xs, ...is]', 'readonly number[]', 'Expected readonly float64[]'],
  ['[...set]', 'readonly number[]', 'Expected to spread an array'],
  ['Math.max(...xs)', 'number', ''],
  ['xs.find((x) => x > 1) === 1', 'boolean', 'Array find is unsupported'],
])('leaves %s unsupported', async (body, sort, message) => {
  const params = 'xs: readonly number[], is: readonly int[], s: string, set: ReadonlySet<number>';
  const report = await check(`export function f(${params}): ${sort} { return ${body}; }`);
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('rejects a hole and arrays of two types in a local', async () => {
  const local = async (value: string) =>
    (
      await check(
        `export function f(xs: readonly number[], is: readonly int[]): int { const r = ${value}; return r.length; }`,
      )
    ).messages;
  expect(await local('[...xs, , 1]')).toEqual(['Expected an array literal without holes']);
  expect(await local('[1, ...is, 2]')).toEqual([]);
  expect(await local('[...is, ...xs]')).toEqual(['Expected readonly number[]']);
  // 0.5 is no integer, and the first spread fixes the type of the elements.
  expect(await local('[...is, 0.5]')).toEqual(['Conversion to int requires a safe integer']);
});

test('names a value to use for an array result in an expression', async () => {
  const { messages } = await check(
    'export function f(xs: readonly bigint[]): boolean { return xs.slice(1) === xs.slice(1); }',
  );
  expect(messages).toEqual(['Bind a slice result directly to a const or return it']);
});

test('checks the preconditions of the value even for an empty array', async () => {
  const { messages } = await check(
    'export function f(xs: readonly bigint[], a: bigint, b: bigint): boolean { return xs.includes(a / b); }',
  );
  expect(messages).toEqual(['Division by zero']);
});

test('assumes only the length limit of JavaScript for a spread', async () => {
  const report = await check(`
/** @ensures result.length <= 4294967295 */
export function limit(xs: readonly int[], ys: readonly int[]): readonly int[] { return [...xs, ...ys]; }
/** @ensures result.length < 4294967295 */
export function below(xs: readonly int[], ys: readonly int[]): readonly int[] { return [...xs, ...ys]; }`);
  expect(report).toEqual({ verified: ['limit'], messages: ['Postcondition failed'] });
});

test('guards a precondition that searches an array', async () => {
  const file = join(dir, 'guard.rts');
  writeFileSync(
    file,
    `export function at(xs: readonly number[], x: number): number
  requires xs.includes(x) && xs.includes(x + 1) && xs.indexOf(0) === -1;
  ensures xs.length > 0;
{ return x; }`,
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { at } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  expect(at([1, 2], 1)).toBe(1);
  expect(at([NaN], NaN)).toBe(NaN);
  expect(() => at([1], 1)).toThrow('precondition failed');
  expect(() => at([0, 1, 2], 1)).toThrow('precondition failed');
});

// The real method gives the value. The solver must prove it, and must reject another one, so that a
// contradictory model cannot pass.
test('the model agrees with Node on every small case', async () => {
  const print = (x: unknown): string =>
    Array.isArray(x)
      ? `[${x.map(print).join(', ')}]`
      : typeof x === 'bigint'
        ? `${x}n`
        : typeof x === 'string'
          ? JSON.stringify(x)
          : Object.is(x, -0)
            ? '-0'
            : String(x);
  const lines: string[] = [];
  const expected: string[] = [];
  let count = 0;
  // Preconditions bind the inputs, so the solver must evaluate the operation.
  const add = (type: string, xs: unknown[], returns: string, call: string, right: string, wrong: string) => {
    const inputs = ['xs', 'ys'].map(
      (name) =>
        `${name}.length === ${xs.length}` +
        xs
          .map(
            (x, i) =>
              ` && ${typeof x === 'number' ? `Object.is(${name}[${i}], ${print(x)})` : `${name}[${i}] === ${print(x)}`}`,
          )
          .join(''),
    );
    for (const [prefix, post] of [
      ['good', right],
      ['bad', wrong],
    ])
      lines.push(`/** @requires ${inputs.join(' && ')}\n * @ensures ${post} */
export function ${prefix}${count}(xs: readonly ${type}[], ys: readonly ${type}[]): ${returns} { return ${call}; }`);
    expected.push('good' + count++);
  };
  const scalar = (type: string, xs: unknown[], returns: string, call: string, value: unknown) =>
    add(type, xs, returns, call, `result === ${print(value)}`, `result !== ${print(value)}`);
  const array = (type: string, xs: unknown[], call: string, value: unknown[]) => {
    const same = [
      `result.length === ${value.length}`,
      ...value.map((x, i) =>
        typeof x === 'number' ? `Object.is(result[${i}], ${print(x)})` : `result[${i}] === ${print(x)}`,
      ),
    ].join(' && ');
    add(type, xs, `readonly ${type}[]`, call, same, `!(${same})`);
  };
  const floats = [NaN, -0, 1.5, 0, NaN, Infinity];
  for (const xs of [[], floats, [0], [-0]])
    for (const x of [NaN, 0, -0, 1.5, Infinity, -Infinity]) {
      scalar('number', xs, 'boolean', `xs.includes(${print(x)})`, xs.includes(x));
      scalar('number', xs, 'int', `xs.indexOf(${print(x)})`, xs.indexOf(x));
    }
  const strings = ['a', '', '\ud83d', '😀', 'a'];
  for (const x of ['a', '', '\ude00', '😀', '\ud83d']) {
    scalar('string', strings, 'boolean', `xs.includes(${print(x)})`, strings.includes(x));
    scalar('string', strings, 'int', `xs.indexOf(${print(x)})`, strings.indexOf(x));
  }
  for (const x of [true, false]) {
    scalar('boolean', [true, true], 'boolean', `xs.includes(${x})`, [true, true].includes(x));
    scalar('boolean', [true, false], 'int', `xs.indexOf(${x})`, [true, false].indexOf(x));
  }
  const bigints = [3n, -1n, 4n, -1n];
  for (const x of [-1n, 4n, 5n]) scalar('bigint', bigints, 'int', `xs.indexOf(${x}n)`, bigints.indexOf(x));
  for (const a of [undefined, 0, 1, 3, 4, 9, -1, -4, -9])
    for (const b of a === undefined ? [undefined] : [undefined, 0, 2, 4, 9, -1, -4, -9]) {
      const args = [a, b].filter((x) => x !== undefined);
      array('bigint', bigints, `xs.slice(${args.join(', ')})`, bigints.slice(...args));
    }
  array('bigint', [], 'xs.slice(-1)', []);
  array('number', floats, 'xs.slice(-0, -1)', floats.slice(-0, -1));
  array('number', floats, '[...xs, -0]', [...floats, -0]);
  array('number', [], '[-0, ...xs, ...ys]', [-0]);
  array('string', strings, '["b", ...xs, "", ...ys.slice(3), "c"]', ['b', ...strings, '', ...strings.slice(3), 'c']);
  array('boolean', [true, false], '[...xs, ...[true], ...ys]', [true, false, true, true, false]);
  const report = await check(lines.join('\n'));
  expect(report.verified).toEqual(expected);
  expect(new Set(report.messages)).toEqual(new Set(['Postcondition failed']));
}, 240_000);
