import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-dates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(files: Record<string, string>) {
  const folder = join(dir, String(count++));
  mkdirSync(folder);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  });
}
async function check(text: string, name = 'a.ts') {
  const { verified, diagnostics } = await verify(save({ [name]: text }));
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const helpers = `type DateArg<T extends Date> = T | number | string;
/** @requires !Number.isNaN(+d)
 * @ensures result === d.getTime() */
function valid(d: Date): number { return +d; }
/** @ensures d !== undefined || result === 0 */
function maybe(d?: Date): number { return d ? +d : 0; }
`;
const f = (params: string, body: string, ensures: string, result = 'number') =>
  `${helpers}/** @ensures ${ensures} */\nexport function f(${params}): ${result} { ${body} }`;
const quarter = 'return Math.trunc(d.getMonth() / 3) + 1;';
const before = 'return +new Date(d) < +new Date(e);';
const both = 'd: DateArg<Date> & {}, e: DateArg<Date> & {}';

// Each contract with a wrong one for the same code.
test.each([
  ['d: Date', 'return +d;', 'Object.is(result, d.getTime())', 'result === d.getTime()'],
  ['d: Date', 'return d.valueOf();', 'Object.is(result, +d) && !Object.is(result, -0)', 'result >= 0'],
  [
    'd: Date',
    'return d.getTime();',
    'Number.isNaN(result) || Number.isInteger(result) && Math.abs(result) <= 8.64e15',
    'Number.isNaN(result) || Math.abs(result) < 8.64e15',
  ],
  ['d: Date, e: Date', 'return +d - +e;', 'd !== e || Number.isNaN(+d) || result === 0', 'd !== e || result === 0'],
  ['d: Date | null', 'return d === null ? 0 : +d;', 'd !== null || result === 0', 'd === null || result !== 0'],
  ['d: Date | null', 'return d ? +d : 1;', 'd !== null || result === 1', 'result !== 1'],
  ['d?: Date', 'const e = d; return e instanceof Date ? e.getTime() : 7;', '!!d || result === 7', 'result === 7'],
  [
    'd: Date | number',
    'return d instanceof Date ? d.getTime() : d;',
    "typeof d !== 'number' || Object.is(result, d)",
    "typeof d === 'number' || result > 0",
  ],
  ['d: Date', 'const e: Date | string = d; return +e;', 'Object.is(result, +d)', 'result !== +d'],
  ['d: unknown', 'return d instanceof Date ? +d : 0;', '!!d || result === 0', 'result === 0'],
  ['d: Date', 'return Number.isNaN(+d) ? 0 : valid(d);', 'Number.isNaN(+d) || result === +d', 'result === +d'],
  ['d: Date', 'return maybe(d) + maybe();', 'd !== undefined', 'result === 0'],
  // The getters have ranges, and are NaN for the same dates.
  ['d: Date', quarter, 'Number.isNaN(result) || 1 <= result && result <= 4', '1 <= result && result <= 4'],
  ['d: Date', quarter, 'Number.isNaN(result) || Number.isInteger(result)', 'Number.isNaN(result) || result < 4'],
  ['d: Date', 'return d.getUTCDay();', 'Number.isNaN(result) === Number.isNaN(+d)', 'result === result'],
  ['d: Date', 'return d.getMinutes();', 'Number.isNaN(+d) || result <= 59', 'Number.isNaN(+d) || result <= 58'],
  ['d: Date', 'return d.getDay() * -1;', 'Number.isNaN(result) || result <= 0', 'Number.isNaN(result) || result < 0'],
  ['d: Date', 'return d.getDay() * -1;', '!Object.is(result, 0)', '!Object.is(result, -0)'],
  [
    'd: Date',
    'return -d.getMonth();',
    'Number.isNaN(result) || (result >= -11 && !Object.is(result, 0))',
    'result > -11',
  ],
  // A division by the negated getter is calculated for each month, which spares the solver the rounding.
  [
    't: number, d: Date',
    'const m = d.getUTCMonth(); return m === 8 ? 2 / -m : 77.25;',
    'result === -0.25 || result === 77.25',
    'result === 0.25 || result === 77.25',
  ],
  // new Date(x) clips a number and copies a Date.
  ['', 'return +new Date(-1.9);', 'result === -1', 'result === -2'],
  ['', 'return +new Date(-0.5);', 'Object.is(result, 0)', 'Object.is(result, -0)'],
  ['', 'return +new Date(8.64e15);', 'result === 8.64e15', 'Number.isNaN(result)'],
  ['', 'return +new Date(8640000000000001);', 'Number.isNaN(result)', 'result === 8640000000000001'],
  [
    'x: number',
    'return +new Date(x);',
    'Number.isNaN(result) || Math.abs(result) <= Math.abs(x)',
    'Object.is(result, x)',
  ],
  ['d: Date', 'return new Date(new Date(d)).getTime();', 'Object.is(result, +d)', 'result === +d'],
  ['x: string', 'return +new Date(x);', 'Number.isNaN(result) || Number.isInteger(result)', 'Number.isNaN(result)'],
])('f(%s) { %s } ensures %s, not %s', async (params, body, good, bad) => {
  expect(await check(f(params, body, good))).toEqual({ verified: ['valid', 'maybe', 'f'], messages: [] });
  expect(await check(f(params, body, bad))).toEqual({
    verified: ['valid', 'maybe'],
    messages: ['Postcondition failed'],
  });
});

test.each([
  ['d: Date, e: Date', 'return d < e;', 'result === (d.getTime() < +e)', '!result'],
  ['d: Date, e: Date', 'return d >= e;', 'result === (+d >= +e)', 'd !== e || result'],
  ['d: Date, e: Date', 'return d === e;', '!result || Object.is(+d, +e)', '!Object.is(+d, +e) || result'],
  // The function of date-fns. Two parses of one string are unrelated.
  [both, before, "typeof d === 'string' || d !== e || !result", 'd !== e || !result'],
])('f(%s): boolean { %s } ensures %s, not %s', async (params, body, good, bad) => {
  expect((await check(f(params, body, good, 'boolean'))).messages).toEqual([]);
  expect((await check(f(params, body, bad, 'boolean'))).messages).toEqual(['Postcondition failed']);
});

const only = 'new Date(x) is supported only where its time value is used at once';
const hint = 'Date is supported only in parameters of top-level functions';
test.each([
  ['d?: Date', 'return +d!;', 'd can be null or undefined'],
  ['d: Date', 'return valid(d);', 'Precondition failed calling valid'],
  ['d: Date | null', 'return +(d as Date);', 'd can be something other than a Date'],
  ['d: unknown', 'return maybe(d as Date);', 'Precondition failed calling maybe'],
  ['x: unknown', 'return +new Date(x as number);', 'x can be something other than'],
  [
    'd: Date',
    'd.setHours(0); return 1;',
    'Date.setHours is unsupported, because a checked function cannot change a Date',
  ],
  ['d: Date', 'return d.setTime(0);', 'Date.setTime is unsupported, because a checked function cannot change a Date'],
  ['d: Date', 'return d.toISOString().length;', 'Date.toISOString is unsupported. Use getTime'],
  ['d: Date', 'return `${d}`.length;', 'Conversion to string requires'],
  ['x: number', 'const d = new Date(x); return +d;', only],
  ['x: number', 'return maybe(new Date(x));', only],
  ['', 'return +new Date();', 'new Date is supported only with one argument'],
  ['', 'return +new Date(2020, 1);', 'new Date is supported only with one argument'],
  ['', 'return Date.now();', 'Unsupported library method DateConstructor.now'],
  ['x: string', 'return Date.parse(x);', 'Unsupported library method DateConstructor.parse'],
  ['d: Date = new Date(0)', 'return +d;', 'Parameter defaults must be closed constant expressions'],
  ['p: { readonly d: Date }', 'return +p.d;', hint],
  ['ds: readonly Date[]', 'return ds.length;', hint],
  ['d: Date & { x: 1 }', 'return +d;', 'Expected bigint, number, boolean or string'],
])('refuses f(%s) { %s }', async (params, body, message) => {
  const { verified, messages } = await check(f(params, body, 'true'));
  expect(verified).not.toContain('f');
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('a Date is not a result', async () => {
  expect((await check(f('d: Date', 'return d;', 'true', 'Date'))).messages).toEqual([expect.stringContaining(hint)]);
});

test('a value that is not the same each time is not in a contract or a callback', async () => {
  const unrelated = /^Date.getMonth is supported only in executable code/;
  const parsed = /^new Date\(x\) is supported here only for a number or a Date/;
  const every = (test: string) => f('xs: readonly string[], d: Date', 'return 1;', `xs.every((x) => ${test})`);
  expect((await check(f('d: Date', 'return 1;', 'd.getMonth() > 0'))).messages[0]).toMatch(unrelated);
  expect((await check(every('d.getMonth() > 0'))).messages[0]).toMatch(unrelated);
  expect((await check(every('+new Date(x) > 0'))).messages[0]).toMatch(parsed);
  expect((await check(every('+new Date(d) > 0'))).messages).toEqual(['Postcondition failed']);
  const map = (type: string) =>
    f(`xs: readonly ${type}[]`, 'return xs.map((x) => +new Date(x));', 'true', 'readonly number[]');
  expect((await check(map('string'))).messages[0]).toMatch(parsed);
  expect((await check(map('number'))).messages).toEqual([]);
  const spec = (type: string) => `spec function start(x: ${type}): boolean { return +new Date(x) === 0; }`;
  expect((await check(spec('string'), 'a.rts')).messages[0]).toMatch(parsed);
  expect((await check(spec('number'), 'a.rts')).messages).toEqual([]);
});

test('only the Date of the platform counts', async () => {
  const own = `class Date { getTime(): number { return 1; } }
export function f(d: Date): number { return d.getTime(); }
export {};`;
  expect((await check(own)).verified).toEqual([]);
  const derived = `class Day extends Date { getTime(): number { return 1; } }
export function f(d: Day): number { return d.getTime(); }
export function g(d: Day | number): number { return +new Date(d); }`;
  expect((await check(derived)).verified).toEqual([]);
  const local = `export function f(x: number): number { const Date = Number; return +new Date(x); }`;
  expect((await check(local)).verified).toEqual([]);
});

test.each([
  ['+d', 'x.other = () => 1;', undefined],
  ['+d', 'x.valueOf = () => 1;', 'valueOf of a Date may be replaced'],
  ['+d', 'Date.prototype.valueOf = () => 1;', 'valueOf of a Date may be replaced'],
  ['d.getTime()', 'x.getTime = () => 1;', 'getTime may be replaced'],
  ['d.getMonth()', 'Date.prototype.getMonth = () => 77;', 'getMonth may be replaced'],
])('%s and code with %s', async (body, patch, message) => {
  const { verified, diagnostics } = await verify(
    save({
      'a.ts': `export function f(d: Date): number { return ${body}; }`,
      'b.ts': `import { f } from './a.js';\nexport const patch = (x: any) => { ${patch} };`,
    }),
  );
  expect(verified).toEqual(message ? [] : ['f']);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message ?? '');
});

test('JSDoc types', async () => {
  const source = (value: number) => `/** @param {Date|number|string} d
 * @param {Date} [e]
 * @returns {number}
 * @ensures d !== 0 || !!e || result === ${value} */
export function f(d, e) { return e ? +e : +new Date(d); }`;
  expect(await check(source(0), 'a.js')).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source(1), 'a.js')).messages).toEqual(['Postcondition failed']);
});

test('shows a Date in a counterexample', async () => {
  const [file] = save({ 'a.ts': f('d: Date', 'return +d;', 'result !== 5') });
  const { diagnostics } = await verify([file!]);
  expect(diagnostics[0]!.counterexample).toMatchObject({ d: 'new Date(5)' });
});

test('a generated test makes a Date from a number, but not from a model of a Date', async () => {
  const text = (type: string) => `/** @param {${type}} d
 * @returns {number}
 * @ensures result === +new Date(d) */
export function f(d) { return 1; }`;
  const run = async (type: string) => {
    const [file] = save({ 'a.js': text(type) });
    return verifyWithTests([file!], file + '.test.mjs');
  };
  expect((await run('number')).tests).toMatch(/assert\.ok\(\(+result === new Date\(.+\)\.getTime\(\)\)+;/);
  expect((await run('Date')).generation.reasons.map(({ reason }) => reason)).toEqual(['unsupported-input']);
});

test('checked exports test each argument, and proofs agree with the host', async () => {
  const text = `type DateArg<T extends Date> = T | number | string;
/** @requires !Number.isNaN(+d) */
export function time(d: Date): number { return d.getTime(); }
/** @requires typeof d === 'string' || +new Date(d) >= 0 */
export function since(d: DateArg<Date>): number { return +new Date(d); }
export function maybe(d?: Date | null): number { return d ? d.getUTCMonth() : -1; }`;
  const { outputs, diagnostics } = await compile(save({ 'a.ts': text }), { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { time, since, maybe } = (await import(
    'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<string, (...args: unknown[]) => unknown>;
  class Day extends Date {}
  expect([time!(new Date(5)), time!(new Day(6)), since!(3.7), since!(new Date(4)), since!('1970')]).toEqual([
    5, 6, 3, 4, 0,
  ]);
  expect([maybe!(), maybe!(null), maybe!(new Date(0)), maybe!(new Date(NaN))]).toEqual([-1, -1, 0, NaN]);
  for (const x of [new Date(NaN), 5, '1970', null, undefined, {}, []])
    expect(() => time!(x)).toThrow('precondition failed');
  for (const x of [-1, NaN, new Date(-1), null, 1n, {}]) expect(() => since!(x)).toThrow('precondition failed');
  for (const x of [0, 'a', {}]) expect(() => maybe!(x)).toThrow('precondition failed');
});

test('new Date(x) gives what the host gives', async () => {
  const numbers = [
    0,
    -0,
    0.5,
    -0.5,
    1.9,
    -1.9,
    951782400000.7,
    2 ** 52 + 0.5,
    8.64e15,
    -8.64e15,
    8640000000000001,
    1e300,
  ];
  const values = [...numbers, NaN, Infinity, -Infinity, 5e-324];
  const show = (x: number) => (Object.is(x, -0) ? '-0' : String(x));
  const source = values.map(
    (x, i) => `/** @ensures Object.is(result, ${show(+new Date(x))}) */
export function f${i}(): number { return +new Date(${show(x)}); }`,
  );
  expect(await check(source.join('\n'))).toEqual({ verified: values.map((_, i) => 'f' + i), messages: [] });
});
