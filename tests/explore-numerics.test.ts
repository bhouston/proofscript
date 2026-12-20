import { test, expect } from 'vitest';
import { exploreNumerics, numericTests, literal } from '../packages/cli/src/explore-numerics.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
test('replays concrete witnesses and enforces the domain even while shrinking', async () => {
  const p = {
    name: 'negative zero',
    accepts: (x: number) => Object.is(x, -0),
    holds: (x: number) => {
      expect(Object.is(x, -0)).toBe(true);
      return false;
    },
    symbolic: {
      source: `/**
 * @param {number} x
 * @requires Object.is(x,-0)
 * @ensures result === 1
 */
function f(x){return x;}`,
      parameter: 'x',
    },
  };
  const r = await exploreNumerics([p], 42, 64);
  expect(r.results[0]).toMatchObject({ minimized: '-0', symbolic: { status: 'replayed' } });
  expect(numericTests(r, './test.mjs')).toContain('const x=-0');
});
test('exercises the pinned fork and distinct extreme families reproducibly', async () => {
  const { properties } = await import(pathToFileURL(resolve('scripts/three-numerics.mjs')).href);
  const runtime = properties.map((p: object) => ({ ...p, symbolic: undefined }));
  const run = () => exploreNumerics(runtime, 114, 64);
  const r = await run();
  expect(r).toEqual(await run());
  expect(r.results.slice(0, 6).map((p) => p.examples)).toMatchObject(
    r.results.slice(0, 6).map((_, i) => expect.arrayContaining([i === 0 ? '1e+200' : '1e+308'])),
  );
  expect(r.results[6].failures).toBe(0);
});
test('special inputs require opt-in and keep their JS spellings', async () => {
  const p = { name: 'finite', accepts: () => true, holds: Number.isFinite };
  const r = await exploreNumerics([p, { ...p, name: 'all', nonfinite: true }], 0, 64);
  expect(r.results.map((x) => x.failures)).toEqual([0, 3]);
  expect(r.results[1].examples).toEqual([NaN, Infinity, -Infinity].map(literal));
});
