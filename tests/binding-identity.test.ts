import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// A name in a proof must mean the binding that TypeScript resolves.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-binding-identity-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(code: string, ext = 'ts', contracts?: string[]) {
  const path = join(dir, ++index + '.' + ext);
  writeFileSync(path, code);
  return verify([path], { contracts });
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

test('describes only the global type with a contract pack', async () => {
  const ts = (declaration: string) => `import { ensures } from '@rattlescript/core';
${declaration}
export function f(v: Storage): number {
  ensures((result: number) => result >= 0);
  return v.length;
}
`;
  const js = (declaration: string) => `${declaration}
/** @param {Storage} v
 * @returns {number}
 * @ensures result >= 0 */
export function f(v) { return v.length; }
`;
  for (const [source, ext, local] of [
    [ts, 'ts', 'interface Storage { readonly length: number }'],
    [js, 'js', '/** @typedef {{ readonly length: number }} Storage */'],
  ] as const) {
    const report = await check(source(local), ext, ['dom']);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toBe('Postcondition failed');
    expect((await check(source(''), ext, ['dom'])).verified).toEqual(['f']);
  }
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
