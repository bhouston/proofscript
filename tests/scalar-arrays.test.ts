import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-scalar-arrays-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function source(code: string) {
  const path = join(dir, `input${++id}.js`);
  writeFileSync(path, code);
  return path;
}

test('reads and quantifies over string and boolean arrays', async () => {
  const path = source(`
/** @param {readonly string[]} xs
 * @requires xs.length > 0 && xs.every(x => x.length > 0)
 * @ensures result.length > 0
 * @returns {string}
 */
export function first(xs) { return xs[0]; }
/** @param {readonly boolean[]} xs
 * @requires xs.length > 0 && xs.every(x => x)
 * @ensures result
 * @returns {boolean}
 */
export function all(xs) { return xs[0]; }
/** @param {readonly boolean[]} xs
 * @requires xs.length > 0
 * @ensures result
 * @returns {boolean}
 */
export function bad(xs) { return xs[0]; }
`);
  const report = await verify([path]);
  expect(report.verified.toSorted(), JSON.stringify(report.diagnostics)).toEqual(['all', 'first']);
  expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
});

test('checked exports validate every scalar array element and reject holes', async () => {
  const path = join(dir, 'guard.rts');
  writeFileSync(path, `export function first(xs: readonly string[]): string requires xs.length > 0; { return xs[0]; }`);
  const result = await compile([path], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { first } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  expect(first(['a'])).toBe('a');
  expect(() => first([1])).toThrow();
  expect(() => first(Array(1))).toThrow();
  const accessor = Object.defineProperty([], '0', { get: () => 'a', configurable: true });
  expect(() => first(accessor)).toThrow();
});

test('supports for-of iteration and preserves index bounds obligations', async () => {
  const path = source(`
/** @param {readonly string[]} xs
 * @returns {boolean}
 */
export function strings(xs) { for (const x of xs) { if (x.length < 0) return false; } return true; }
/** @param {readonly boolean[]} xs
 * @returns {boolean}
 */
export function flags(xs) { for (const x of xs) { if (x) return true; } return false; }
/** @param {readonly string[]} xs
 * @returns {string}
 */
export function outOfBounds(xs) { return xs[0]; }
`);
  const report = await verify([path]);
  expect(report.verified.toSorted(), JSON.stringify(report.diagnostics)).toEqual(['flags', 'strings']);
  expect(report.diagnostics.map((d) => d.message)).toContain('Array index out of bounds');
});

test('bounded quantifiers preserve element semantics', async () => {
  const path = join(dir, 'quantified.rts');
  writeFileSync(
    path,
    `export function first(xs: readonly string[]): string
    requires xs.length > 0 && forall(0, xs.length, i => xs[i] !== '');
    ensures result !== '';
    { return xs[0]; }
  export function bad(xs: readonly boolean[]): boolean
    requires xs.length > 0;
    ensures result;
    { return xs[0]; }`,
  );
  const report = await verify([path]);
  expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['first']);
  expect(report.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
});

test('checked exports reject non-boolean elements', async () => {
  const path = join(dir, 'guard-flags.rts');
  writeFileSync(
    path,
    `export function first(xs: readonly boolean[]): boolean requires xs.length > 0; { return xs[0]; }`,
  );
  const result = await compile([path], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { first } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  expect(first([true])).toBe(true);
  expect(() => first([1])).toThrow();
  expect(() => first(Array(1))).toThrow();
});

test('preserves string array values through filtering and checks record arrays remain unsupported', async () => {
  const path = join(dir, 'filter.rts');
  writeFileSync(
    path,
    `export function nonempty(xs: readonly string[]): readonly string[]
    ensures result.every(x => x.length > 0);
    { return xs.filter(x => x.length > 0); }`,
  );
  const report = await verify([path]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['nonempty']);
  const unsupported = join(dir, 'records.rts');
  writeFileSync(
    unsupported,
    `export function count(xs: readonly { readonly value: int }[]): int { return xs.length; }`,
  );
  expect((await verify([unsupported])).diagnostics[0]?.message).toContain(
    'Array parameters need numeric, boolean or string elements',
  );
});
