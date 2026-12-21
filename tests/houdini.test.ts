import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-houdini-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(body: string) {
  const file = join(dir, 'case' + ++id + '.ts');
  writeFileSync(file, "import { requires, ensures, forall, exists } from '@rattlescript/core';\n" + body);
  return file;
}

// No loop below has an invariant or decreases clause.
test.each([
  [
    'sum',
    `export function sum(xs: readonly number[]): number {
      requires(xs.length <= 1000);
      requires(forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100));
      ensures((r: number) => 0 <= r);
      let s = 0;
      for (let i = 0; i < xs.length; i++) {
        s += xs[i];
      }
      return s;
    }`,
  ],
  [
    'count',
    `export function count(xs: readonly number[], t: number): number {
      ensures((r: number) => 0 <= r && r <= xs.length);
      let c = 0;
      for (const x of xs) {
        if (x === t) c++;
      }
      return c;
    }`,
  ],
  [
    'max',
    `export function max(xs: readonly number[]): number {
      requires(xs.length > 0);
      ensures((r: number) => forall(0, xs.length, (j) => xs[j] <= r));
      ensures((r: number) => exists(0, xs.length, (j) => xs[j] === r));
      let m = xs[0];
      let i = 1;
      while (i < xs.length) {
        if (xs[i] > m) m = xs[i];
        i = i + 1;
      }
      return m;
    }`,
  ],
  [
    'allPositive',
    `export function allPositive(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] > 0));
      let ok = true;
      for (let i = 0; i < xs.length; i++) {
        if (!(xs[i] > 0)) {
          ok = false;
          break;
        }
      }
      return ok;
    }`,
  ],
  [
    'everyPositive',
    `export function everyPositive(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === xs.every((x) => x > 0));
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] <= 0) return false;
      }
      return true;
    }`,
  ],
  [
    'findFirst',
    `export function findFirst(xs: readonly number[], t: number): number {
      ensures((r: number) => r === -1 || (0 <= r && r < xs.length && xs[r] === t));
      ensures((r: number) => forall(0, r === -1 ? xs.length : r, (j) => xs[j] !== t));
      let found = -1;
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] === t) {
          found = i;
          break;
        }
      }
      return found;
    }`,
  ],
])('infers the invariants of %s', async (name, body) => {
  const report = await verify([fixture(body)], { numericMode: 'safe-integer' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual([name]);
});

// Each loop offers a tempting candidate that holds on entry but is not
// inductive. Trusting it would prove the false postcondition.
test.each([
  [
    `export function doubled(xs: readonly number[]): number { requires(xs.length <= 10);
      ensures((r: number) => r <= xs.length);
      let s = 0;
      for (let i = 0; i < xs.length; i++) {
        s += 2;
      }
      return s;
    }`,
    { 'xs.length': expect.any(String) },
  ],
  [
    `export function allPositive(xs: readonly number[]): boolean {
      ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] > 0));
      let ok = true;
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] < 0) {
          ok = false;
          break;
        }
      }
      return ok;
    }`,
    { 'xs.length': expect.any(String) },
  ],
])('rejects a postcondition that only an unchecked candidate would prove', async (body, counterexample) => {
  const report = await verify([fixture(body)], { numericMode: 'safe-integer' });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      line: 3,
      message: 'Postcondition failed. No inferred invariant proves it. Write invariant(...) for the loop at line 5',
      counterexample: expect.objectContaining(counterexample),
    }),
  ]);
});

test('keeps inference within budget on a loop with many accumulators', async () => {
  const names = Array.from({ length: 12 }, (_, k) => 'a' + k);
  const file = fixture(`export function many(xs: readonly number[]): number {
    requires(xs.length <= 1000);
    requires(forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 7));
    ensures((r: number) => 0 <= r && r <= 7 * xs.length);
    ${names.map((n) => `let ${n} = 0;`).join(' ')}
    for (let i = 0; i < xs.length; i++) {
      ${names.map((n) => `${n} += xs[i];`).join(' ')}
    }
    return a0;
  }`);
  let queries = 0;
  const start = performance.now();
  const report = await verify([file], { numericMode: 'safe-integer', onQuery: () => queries++ });
  // At most 24 candidates per loop, guessed one template at a time across
  // the locals, and at most 8 rounds per function.
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['many']);
  expect(queries).toBeLessThan(1000);
  expect(performance.now() - start).toBeLessThan(60_000);
});
