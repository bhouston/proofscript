import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'proofscript-jsdoc-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string) {
  const path = join(dir, 'case' + ++id + '.js');
  writeFileSync(path, code);
  return path;
}

test('comment-only contracts verify and execute as ordinary JavaScript', async () => {
  const file = 'examples/discount.js';
  expect(await verify([file])).toEqual({ verified: ['discount'], diagnostics: [] });
  const { discount } = await import('../' + file);
  expect(discount(120n, 150n)).toBe(0n);
  expect(discount(120n, 90n)).toBe(30n);
});

test('remaps an incorrect postcondition to its precise comment location', async () => {
  const path = fixture(`/**
 * @param {bigint} x
 * @returns {bigint}
 * @requires x >= 0n
 * @ensures result > x
 */
export function identity(x) { return x; }`);
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]).toMatchObject({ file: path, line: 5, column: 13, message: 'Postcondition failed' });
});

test('remaps executable expressions on the same line after injected contracts', async () => {
  const path = fixture(`/** @param {number} x
 * @ensures result > x
 */
export function next(x) { return x + 1; }`);
  const { diagnostics } = await verify([path]);
  expect(diagnostics[0]).toMatchObject({ file: path, line: 4, column: 34, message: 'Unsafe integer arithmetic' });
});

test('checks the contract of an imported JavaScript dependency', async () => {
  const lib = fixture(`/**
 * @param {bigint} x
 * @requires x > 0n
 */
export function positive(x) { return x; }`);
  const path = fixture(`import { positive } from './${basename(lib)}';
export function broken() { return positive(0n); }`);
  const report = await verify([path]);
  expect(report.verified).toEqual(['positive']);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2, message: 'Precondition failed calling positive' });
  writeFileSync(lib, '/** @param {bigint} x @requires */ export function positive(x) { return x; }');
  const invalid = await verify([path]);
  expect(invalid.verified).toEqual([]);
  expect(invalid.diagnostics[0]?.file).toBe(lib);
});

test('combines comments, helper imports and a recursive termination measure', async () => {
  const path = fixture(`import { requires as assume } from 'proofscript';
/**
 * @param {bigint} x
 * @returns {bigint}
 * @ensures result === 0n;
 * @decreases x
 */
export function countdown(x) {
  assume(x >= 0n);
  return x === 0n ? 0n : countdown(x - 1n);
}`);
  expect(await verify([path])).toEqual({ verified: ['countdown'], diagnostics: [] });
});

test.each([
  '@requires',
  '@ensures result === 1n); return 1n; (true',
  '@ensures false; return 0n',
  '@requires true //',
  '@requires\n * true',
  '@decreases x\n * + 1n',
  '@ensures result === 0n ||\n * true',
  '@requires (true',
])('rejects malformed or unsafe tag %s', async (tag) => {
  const path = fixture(`/**\n * ${tag}\n */\nexport function sample(){ return 0n; }`);
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2 });
});

test('does not silently drop a detached contract', async () => {
  const path = fixture('export function sample(){ return 0n; }\n/** @ensures false */');
  const report = await verify([path]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({ file: path, line: 2 });
});
