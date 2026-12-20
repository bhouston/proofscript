import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-inferred-loops-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(source: string, name = 'scan.rts') {
  const file = join(dir, name);
  writeFileSync(file, source);
  return file;
}

test('inferred bounds and progress leave the emitted search unchanged', async () => {
  const path = 'examples/native/scan.rts';
  const source = readFileSync(path, 'utf8');
  const explicit = await compile([path]);
  expect(explicit.diagnostics).toEqual([]);
  for (const omit of [/    invariant .*;/, /    decreases .*;/, /    (invariant|decreases) .*;/g]) {
    const result = await compile([fixture(source.replace(omit, ''))]);
    expect(result.diagnostics).toEqual([]);
    expect(result.outputs).toEqual(explicit.outputs);
  }
  const js = explicit.outputs[0]!.javascript;
  const { findNonzero } = await import('data:text/javascript,' + encodeURIComponent(js));
  expect(findNonzero([])).toBe(0);
  expect(findNonzero([0n, 0n])).toBe(2);
  expect(findNonzero([0n, 3n])).toBe(1);
});

test('checks the arrayMin traversal from Three.js utils with integer elements and an explicit nonempty guard', async () => {
  const report = await verify([
    fixture(
      `
    import { requires } from '@rattlescript/core';
    export function arrayMin(array: readonly number[]): number {
      requires(array.length > 0);
      let min = array[0];
      let i = 1;
      const l = array.length;
      while (i < l) {
        if (array[i] < min) min = array[i];
        i = i + 1;
      }
      return min;
    }`,
      'arrayMin.ts',
    ),
  ]);
  expect(report.verified).toEqual(['arrayMin']);
});

test.each([
  ['1', 'i + 1', 'Loop invariant failed on entry (inferred 0 <= i && i <= xs.length)'],
  ['0', 'i + 2', 'Loop invariant not preserved (inferred 0 <= i && i <= xs.length)'],
  ['0', 'i', 'Loop measure did not strictly decrease (inferred xs.length - i)'],
])('checks %s then %s against inferred clauses', async (start, update, message) => {
  const report = await verify([
    fixture(`function f(xs: readonly number[]): number {
    let i = ${start};
    while (i < xs.length) { i = ${update}; }
    return i;
  }`),
  ]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({ line: 3, message, counterexample: expect.any(Object) }),
  );
});

test('checks explicit clauses in preference to inference', async () => {
  const report = await verify([
    fixture(`
    function f(): bigint {
      let i = -1n;
      while (i < 3n) invariant i >= -1n; { i = i + 1n; }
      return i;
    }
    function g(): bigint {
      let i = 0n;
      while (i < 3n) decreases i; { i = i + 1n; }
      return i;
    }`),
  ]);
  expect(report.verified).toEqual(['f']);
  expect(report.diagnostics[0]?.message).toBe('Loop measure did not strictly decrease');
});

test.each(['i < 5 || i === 6', 'i <= 5', 'i < 1 + 2'])('requests explicit clauses for %s', async (guard) => {
  const report = await verify([
    fixture(`function f(): number {
    let i = 0;
    while (${guard}) { i = i + 1; }
    return i;
  }`),
  ]);
  expect(report.diagnostics[0]?.message).toMatch(/Unsupported loop/);
});
