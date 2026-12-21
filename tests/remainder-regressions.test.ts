import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-remainder-regressions-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let id = 0;
function source(text: string) {
  const file = join(directory, `input${++id}.js`);
  writeFileSync(file, text);
  return file;
}
const literal = (x: number) => (Object.is(x, -0) ? '-0' : String(x));

test('integer remainder agrees with JavaScript at sign and safe-integer boundaries', async () => {
  const pairs = [
    [0, 3],
    [-0, 3],
    [-0, -3],
    [6, -3],
    [-6, -3],
    [7, -3],
    [-7, 3],
    [Number.MAX_SAFE_INTEGER, 2],
    [-Number.MAX_SAFE_INTEGER, 2],
    [Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER],
  ];
  const file = source(
    pairs
      .map(([a, b], i) => {
        const result = a! % b!;
        return `/** @param {int} a
 * @param {int} b
 * @requires Object.is(a, ${literal(a!)}) && Object.is(b, ${literal(b!)})
 * @ensures Object.is(result, ${literal(result)})
 */
export function case${i}(a, b) { return a % b; }`;
      })
      .join('\n'),
  );
  const report = await verify([file], { numericMode: 'mixed' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(pairs.length);
}, 30000);

test('checks the divisor only on paths that evaluate the remainder', async () => {
  const file = source(`
/** @param {int} a
 * @param {int} b
 */
export function guarded(a, b) { return b === 0 ? 0 : a % b; }
/** @param {int} a
 * @param {int} b
 */
export function unguarded(a, b) { return a % b; }
`);
  const report = await verify([file], { numericMode: 'mixed' });
  expect(report.verified).toEqual(['guarded']);
  expect(report.diagnostics).toContainEqual(expect.objectContaining({ message: 'Division by zero' }));
});

test('checks variable remainder obligations in pack preconditions and postconditions', async () => {
  const pack = join(directory, 'meter.d.ts');
  writeFileSync(
    pack,
    `interface Meter {
  /** @requires b !== 0 && a % b === 0
   * @ensures result % b === 0
   */
  sample(a: int, b: int): int;
  /** @requires a % b === 0 */
  unsafe(a: int, b: int): int;
}`,
  );
  const file = source(`
/** @param {Meter} m
 * @returns {int}
 * @ensures result % 3 === 0
 */
export function good(m) { return m.sample(6, 3); }
/** @param {Meter} m
 * @returns {int}
 */
export function bad(m) { return m.sample(7, 3); }
/** @param {Meter} m
 * @param {int} a
 * @returns {int}
 */
export function zero(m, a) { return m.unsafe(a, 0); }
`);
  const report = await verify([file], { contracts: [pack], numericMode: 'mixed' });
  expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['good']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Meter.sample',
    'Division by zero',
  ]);
}, 30000);
