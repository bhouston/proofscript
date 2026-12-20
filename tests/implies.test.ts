import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-implies-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function fixture(code: string, suffix = '.rts') {
  const path = join(dir, ++index + suffix);
  writeFileSync(path, code);
  return path;
}

test('guards nested reads and erases implication from executable code', async () => {
  const file = fixture(`export function head(xs: readonly bigint[]): bigint
    ensures implies(xs.length > 0, implies(xs[0] !== 0n, result === xs[0]));
    ensures implies(xs.length === 0, result === 0n);
    { return xs.length > 0 ? xs[0] : 0n; }`);
  const { diagnostics, outputs } = await compile([file]);
  expect(diagnostics).toEqual([]);
  expect(outputs[0].javascript).not.toContain('implies');
  const { head } = await import('data:text/javascript,' + encodeURIComponent(outputs[0].javascript));
  expect(head([])).toBe(0n);
  expect(head([3n])).toBe(3n);
});

test('checks the consequent on the true path and maps JSDoc diagnostics', async () => {
  const line = ' * @ensures implies(xs.length >= 0, result === xs[0])';
  const file = fixture(
    `/** @param {readonly number[]} xs
${line}
 */
export function head(xs) { return xs.length > 0 ? xs[0] : 0; }`,
    '.js',
  );
  expect((await verify([file])).diagnostics[0]).toMatchObject({
    file,
    line: 2,
    column: line.indexOf('xs[0]') + 1,
    counterexample: { 'xs.length': '0' },
  });
});

test('keeps logical negation on unordered floating-point comparisons', async () => {
  const file = fixture(`function f(x: number): number
    requires Number.isNaN(x);
    ensures implies(x < 0, result === 1);
    { return 0; }`);
  expect((await verify([file], { numericMode: 'float64' })).diagnostics).toEqual([]);
});

const check = (value: string) =>
  verify(
    [
      fixture(
        `class Point {
    /** @param {number} x
     * @ensures implies(x === 0, Object.is(this.x, old(this.x)))
     * @ensures implies(x !== 0, Object.is(this.x, x))
     */
    update(x) { this.x = x === 0 ? ${value} : x; return this; }
  }`,
        '.js',
      ),
    ],
    { isolated: true, numericMode: 'float64' },
  );
test('checks isolated writes against the original value under a guard', async () => {
  expect((await check('this.x')).verified).toEqual(['Point.update']);
  expect((await check('1')).diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('rejects bad arguments and executable implication', async () => {
  for (const expr of ['implies(true)', 'implies(1, false)', 'implies(true, 1)', 'implies(true,false,true)']) {
    expect(
      (await verify([fixture(`function f(): boolean ensures ${expr}; {return true;}`)])).diagnostics.length,
    ).toBeGreaterThan(0);
  }
  expect(
    (await verify([fixture('function f(): boolean {return implies(true, true);}')])).diagnostics[0].message,
  ).toContain('implies');
});

test('preserves an existing user-defined specification named implies', async () => {
  const file = fixture(`spec function implies(a: boolean, b: boolean): boolean {return b;}
    function f(): boolean ensures implies(false,false); {return true;}`);
  expect((await verify([file])).diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test('preserves the clause name through implication rewrites', async () => {
  const native = fixture('function f(x: number): number ensures positive: implies(x > 0, result > 0); { return 0; }');
  const js = fixture(
    `/** @param {number} x
   * @ensures positive: implies(x > 0, result > 0)
   */
  function f(x) { return 0; }`,
    '.js',
  );
  for (const file of [native, js]) {
    expect((await verify([file])).diagnostics[0]).toMatchObject({
      message: 'Postcondition failed',
      clause: 'positive',
      file,
    });
  }
});

test('interleaves numeric limit and implication edits in source order', async () => {
  const clause = 'small: implies(x <= Uint8.MAX_VALUE, implies(x > 0, result <= Uint8.MAX_VALUE))';
  const native = fixture('function f(x: number): number ensures ' + clause + '; { return 256; }');
  const js = fixture(
    `/** @param {number} x
   * @ensures ${clause}
   */
  function f(x) { return 256; }`,
    '.js',
  );
  for (const file of [native, js]) {
    expect((await verify([file])).diagnostics[0]).toMatchObject({ message: 'Postcondition failed', clause: 'small' });
  }
});
