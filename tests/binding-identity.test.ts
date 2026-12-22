import { dom } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// A name in a proof must mean the binding that TypeScript resolves.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-binding-identity-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(code: string, ext = 'ts', compilerOptions = {}) {
  const path = join(dir, ++index + '.' + ext);
  writeFileSync(path, code);
  // A relative type import must resolve to a supplied module.
  return verify(code.includes("'./range.js'") ? [path, join(dir, 'range.ts')] : [path], { compilerOptions });
}

// The arrow reads the inner x, which is not initialized yet, so Node throws.
// TypeScript reports early reads only outside nested functions.
const early = (declaration: string) => `import { ensures } from '@rattlescript/core';
export function f(xs: readonly bigint[], x: bigint): boolean {
  ensures((result: boolean) => result === xs.some((v) => v === x));
  let found = false;
  {
    ${declaration}
  }
  return found;
}
`;

test('does not read an outer binding in place of a later local', async () => {
  const read = 'found = xs.some((v) => v === x);';
  const report = await check(early(`${read}\n    const x = 2n;`));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toBe("Unknown or unsupported variable 'x'");
  expect((await check(early(`const y = 2n;\n    ${read}`))).verified).toEqual(['f']);
  expect((await check(early(`{ const x = 2n; }\n    ${read}`))).verified).toEqual(['f']);
});

// The DOM pack bounds startOffset. A plain object can hold -1.
const range = '{ readonly startOffset: number; readonly endOffset: number }';
const ts = (declaration: string) => `import { ensures } from '@rattlescript/core';
${declaration}
export function first(r: Range): number {
  ensures((result: number) => result >= 0);
  return r.startOffset;
}
`;
const js = (declaration: string) => `${declaration}
/** @param {Range} r
 * @returns {number}
 * @ensures result >= 0 */
export function first(r) { return r.startOffset; }
`;
writeFileSync(join(dir, 'range.ts'), `export interface Range ${range}\n`);
writeFileSync(join(dir, 'global.d.ts'), `interface Range ${range}\n`);
writeFileSync(join(dir, 'ambient.d.ts'), `export interface Range ${range}\n`);

test.each([
  ['interface', 'ts', ts(`export interface Range ${range}`)],
  ['type alias', 'ts', ts(`type Range = ${range};`)],
  ['import', 'ts', ts("import type { Range } from './range.js';")],
  ['typedef', 'js', js(`/** @typedef {${range}} Range */`)],
  ['JSDoc import', 'js', js("/** @import { Range } from './range' */")],
  ['JSDoc import of a declaration file', 'js', js("/** @import { Range } from './ambient' */")],
])('does not apply a contract pack to a module type of the same name: %s', async (_, ext, code) => {
  const report = await check(code, ext, dom);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('does not apply a contract pack to a type that a project declaration file also declares', async () => {
  const report = await check('/// <reference path="./global.d.ts" />\n' + ts(''), 'ts', dom);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Expected a record interface without extends or merged declarations',
  ]);
});

test('applies a contract pack to the global type', async () => {
  expect((await check(ts(''), 'ts', dom)).verified).toEqual(['first']);
  expect((await check(js(''), 'js', dom)).verified).toEqual(['first']);
});

test('does not let a module pose as the default library', async () => {
  const source = `import { ensures } from '@rattlescript/core';
export function f(Math: { readonly PI: number }): number {
  ensures((result: number) => result > 3);
  return Math.PI;
}
`;
  const report = await check('/// <reference no-default-lib="true"/>\n' + source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]!.message).toBe('The no-default-lib reference is unsupported');
  expect((await check(source)).diagnostics[0]!.message).toBe('Expected the global Math object');
});
