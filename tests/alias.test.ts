import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-alias-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

let index = 0;
function check(contract: string, body: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Point {
    /**
     * @param {Point} a
     * @param {Point} b
     * @return {Point}
     * ${contract}
     */
    change(a, b) {
      ${body}
      return this;
    }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('reads aliases after each write and retains the entry state for old()', async () => {
  const report = await check(
    `@ensures Object.is(this.y, this === b ? old(a.y) : old(b.x))
     * @ensures Object.is(a.x, a === this ? old(a.y) : old(a.x))
     * @ensures Object.is(b.y, b === this ? this.y : old(b.y))`,
    'this.x = a.y; this.y = b.x;',
  );
  expect(report).toEqual({ verified: ['Point.change'], diagnostics: [] });
});

test('reports a bad in-place copy even when all arguments have identical fields', async () => {
  const report = await check(
    `@requires this.x === 1 && a.x === 1 && b.x === 1
     * @ensures this.y === 1`,
    'this.x = 2; this.y = a.x;',
  );
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.this.a': 'true' },
  });
});

test('distinct objects with equal coordinates permit a non-aliasing precondition', async () => {
  const report = await check(
    `@requires a !== this && this.x === 1 && a.x === 1
     * @ensures this.y === 1`,
    'this.x = 2; this.y = a.x;',
  );
  expect(report).toEqual({ verified: ['Point.change'], diagnostics: [] });
});

test.each([
  'this === a && a === b && this !== b',
  'this === a && this === b && a !== b',
  'a === b && this === b && this !== a',
  'a === b && Object.is(a.x, -0) && Object.is(b.x, 0)',
])('rules out inconsistent identities or entry values: %s', async (condition) => {
  const report = await check(
    `@requires ${condition}
     * @ensures result === this`,
    'this.x = a.x;',
  );
  expect(report.diagnostics[0]?.message).toBe('Unsatisfiable preconditions');
});

test.each([
  'this !== a && this !== b && a !== b',
  'this === a && this !== b',
  'this === b && this !== a',
  'this !== a && a === b',
  'this === a && a === b',
])('keeps the alias partition satisfiable even with NaN fields: %s', async (condition) => {
  const report = await check(
    `@requires ${condition}
     * @requires Number.isNaN(this.x) && Number.isNaN(a.x) && Number.isNaN(b.x)
     * @ensures Number.isNaN(this.y)`,
    'this.y = a.x;',
  );
  expect(report).toEqual({ verified: ['Point.change'], diagnostics: [] });
});
