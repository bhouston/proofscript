import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'proofscript-matrix-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(body: string, contract: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Pair {
    /** @param {Pair} m
     * @param {number} i
     * @return {Pair}
     * ${contract}
     */
    change(m, i) { ${body} return this; }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const widths = `@requires this.elements.length === 2
     * @requires m.elements.length === 2`;

test('captures swap temporaries and entry snapshots through local references', async () => {
  const report = await check(
    'let t; const a = this.elements; t = a[1]; a[1] = a[0]; a[0] = t;',
    `${widths}
     * @ensures Object.is(this.elements[1], old(this.elements[0]))
     * @ensures Object.is(this.elements[0], old(this.elements[1]))
     * @ensures this.elements.length === 2`,
  );
  expect(report).toEqual({ verified: ['Pair.change'], diagnostics: [] });
});

test('distinguishes owner and storage aliases for a destructive copy', async () => {
  const report = await check(
    'const a = this.elements, b = m.elements; a[0] = 3; a[1] = b[0];',
    `${widths}
     * @requires this !== m
     * @requires m.elements[0] === 1
     * @ensures this.elements[1] === 1`,
  );
  expect(report.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'alias.m.elements.this.elements': 'true' },
  });
});

test('identical owners imply identical storage and writes are visible to aliases', async () => {
  const report = await check(
    'this.elements[0] = 3; this.elements[1] = m.elements[0];',
    `${widths}
     * @requires m === this
     * @ensures m.elements[1] === 3`,
  );
  expect(report).toEqual({ verified: ['Pair.change'], diagnostics: [] });
});

test('different lengths exclude shared storage', async () => {
  const report = await check(
    'this.elements[0] = 3;',
    `@requires this.elements.length === 2
     * @requires m.elements.length === 4
     * @ensures Object.is(m.elements[0], old(m.elements[0]))`,
  );
  expect(report).toEqual({ verified: ['Pair.change'], diagnostics: [] });
});

test.each([
  'this.elements[2] = 0;',
  'this.elements[0] = m.elements[2];',
  'this.elements[i] = 0;',
  'this.elements[0.5] = 0;',
  'this.elements = m.elements;',
  'this.elements.length = 1;',
  'const b = m.elements; b[0] = 0;',
  'let t; this.elements[1] = t;',
  'this.elements.push(2);',
  'this.elements[0] = m.elements?.[0];',
])('rejects unsupported storage operations: %s', async (body) => {
  const report = await check(body, widths + '\n     * @ensures result === this');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('rejects a missing width instead of assuming a cell exists', async () => {
  const report = await check('this.elements[0] = 1;', '@ensures result === this');
  expect(report.diagnostics[0]?.message).toContain('@requires this.elements.length');
});
