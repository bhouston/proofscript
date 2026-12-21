import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-record-params-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'rts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
const points = readFileSync('examples/native/points.rts', 'utf8');

test('record parameters, nested records and record arguments verify', async () => {
  const report = await verify(['examples/native/points.rts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['small', 'width', 'dot', 'lengthSquared', 'span']);
});

test('a missing precondition on a nested field has a counterexample', async () => {
  const report = await verify([save(points.replace('  requires box.min.x <= box.max.x;\n', ''))]);
  const failure = report.diagnostics.find((d) => d.message === 'Postcondition failed');
  expect(failure).toBeDefined();
  const model = failure!.counterexample!;
  expect(Number(model['box.min.x'])).toBeGreaterThan(Number(model['box.max.x']));
});

test('a caller must establish the callee precondition on literal fields', async () => {
  const report = await verify([save(points.replace('requires 0 <= n && n <= 1000;', 'requires 0 <= n;'))]);
  expect(report.diagnostics).toMatchObject([{ message: 'Precondition failed calling width' }]);
});

const scalar = `
interface Point { readonly x: int; readonly y: float64; readonly name: string }
export function shift(p: Point, d: { readonly by: bigint; readonly on: boolean }): int
  requires p.x >= 0 && p.x <= 100 && p.y >= 0;
  requires !d.on || p.name.length > 0;
  ensures result >= p.x;
{
  return d.on ? p.x + 1 : p.x;
}`;

test('checked exports accept only own data properties of the declared type', async () => {
  const result = await compile([save(scalar)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { javascript, declarations } = result.outputs[0];
  expect(declarations).toContain('readonly x: number');
  const { shift } = await load(javascript);
  const d = { by: 1n, on: true };
  expect(shift({ x: 3, y: 0, name: 'a' }, d)).toBe(4);
  const invalid = [
    [null, d],
    [{ x: 3, y: 0 }, d],
    [{ x: 3.5, y: 0, name: 'a' }, d],
    [
      {
        get x() {
          return 3;
        },
        y: 0,
        name: 'a',
      },
      d,
    ],
    [Object.assign(Object.create({ x: 3 }), { y: 0, name: 'a' }), d],
    [
      { x: 3, y: 0, name: 'a' },
      { by: 1, on: true },
    ],
    [{ x: 3, y: 0, name: 'a' }, 7],
    [{ x: 3, y: 0n, name: 'a' }, d],
  ];
  for (const [p, q] of invalid) expect(() => shift(p, q)).toThrow(/invalid argument/);
  expect(() => shift({ x: 3, y: 0, name: '' }, d)).toThrow(/precondition failed/);
});

test('checked exports check nested records before their fields', async () => {
  const source = `
type Box = { readonly min: { readonly x: number }; readonly max: { readonly x: number } };
export function width(b: Box): number
  requires 0 <= b.min.x && b.min.x <= b.max.x && b.max.x <= 100;
{
  return b.max.x - b.min.x;
}`;
  const result = await compile([save(source)], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { width } = await load(result.outputs[0].javascript);
  expect(width({ min: { x: 1 }, max: { x: 4 } })).toBe(3);
  expect(() => width({ min: null, max: { x: 4 } })).toThrow(/invalid argument b.min/);
  expect(() =>
    width({
      min: { x: 1 },
      get max() {
        return { x: 4 };
      },
    }),
  ).toThrow(/invalid argument b.max/);
});

test('JSDoc typedefs and TypeScript interfaces work as record parameters', async () => {
  const js = save(
    `/** @typedef {{ readonly x: int, readonly y: int }} Point */
/**
 * @param {Point} p
 * @returns {int}
 * @requires 0 <= p.x && p.x <= 10 && 0 <= p.y && p.y <= 10
 * @ensures result <= 20
 */
export function sum(p) {
  return p.x + p.y;
}
/**
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 10
 * @ensures result <= 20
 */
export function twice(n) {
  return sum({ x: n, y: n });
}`,
    'js',
  );
  const ts = save(
    `import { ensures, requires } from '@rattlescript/core';
export interface Point { readonly x: number; readonly y: number }
export function sum(p: Point): number {
  requires(0 <= p.x && p.x <= 10 && 0 <= p.y && p.y <= 10);
  ensures((result: number) => result <= 19);
  return p.x + p.y;
}`,
    'ts',
  );
  expect(await verify([js])).toEqual({ verified: ['sum', 'twice'], diagnostics: [] });
  const report = await verify([ts]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const model = report.diagnostics[0].counterexample!;
  expect(Number(model['p.x']) + Number(model['p.y'])).toBeGreaterThan(19);
});

test.each([
  ['optional field', '{ readonly x?: number }', 'Optional record fields are unsupported'],
  ['index signature', '{ readonly [k: string]: number }', 'Index signatures are unsupported'],
  ['Record type', 'Record<string, number>', 'Expected bigint, number, boolean or string, found Record'],
  ['__proto__ key', '{ readonly __proto__: number }', 'other than __proto__'],
  ['writable field', '{ x: number }', 'Expected a required readonly data field'],
  ['method', '{ readonly x: number; f(): number }', 'Expected a data field'],
  ['array field', '{ readonly x: number; readonly xs: readonly number[] }', 'Record fields must be'],
  ['empty record', '{}', 'at least one field'],
])('rejects a record parameter with %s', async (_, type, message) => {
  const report = await verify([save(`export function f(p: ${type}): number { return 1; }`)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('rejects a range-refined record field', async () => {
  const file = save(
    '/** @typedef {{ readonly x: NonNegativeInteger }} P */\n/** @param {P} p\n * @returns {int}\n * @ensures result >= 0 */\nexport function f(p) { return p.x; }',
    'js',
  );
  const report = await verify([file]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain('Refined numeric types are unsupported');
});

test.each([
  ['interface Base { readonly x: number }\ninterface P extends Base { readonly y: number }', 'without extends'],
  ['interface P { readonly x: number; readonly next: P }', 'Recursive record types'],
])('rejects record interface %#', async (declarations, message) => {
  const report = await verify([save(`${declarations}\nexport function f(p: P): number { return 1; }`)]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test.each([
  ['whole record as a value', 'const q = p; return q.x;', 'Pass a record directly'],
  ['computed field access', "return p['x'];", 'Read record fields by name'],
  ['missing literal field', 'return g({ x: 1 });', 'TS2345'],
  ['extra literal field', 'return g({ x: 1, y: 2, z: 3 });', 'TS2353'],
  ['spread argument', 'return g({ ...p });', 'Expected a named data field'],
  ['record of another shape', 'return g(r);', 'TS2345'],
])('rejects %s', async (_, body, message) => {
  const source = `type P = { readonly x: number; readonly y: number };
function g(p: P): number requires -9 < p.x && p.x < 9; { return p.x; }
export function f(p: P, r: { readonly x: number }): number requires -9 < p.x && p.x < 9 && -9 < r.x && r.x < 9; { ${body} }`;
  const report = await verify([save(source)]);
  expect(report.verified).not.toContain('f');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});
