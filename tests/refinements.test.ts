import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { compile } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-refined-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const types = `
 spec function valid(n: bigint): boolean { return n>=0n && n<=7n; }
 type Small = bigint where valid;
`;
function check(source: string) {
  const file = join(dir, 'input.rts');
  writeFileSync(file, types + source);
  return compile([file]);
}

test('refinements are proved at boundaries and erased in the emitted program', async () => {
  const report = await compile(['examples/native/byte.rts']);
  expect(report.diagnostics).toEqual([]);
  const { javascript, declarations } = report.outputs[0];
  expect(declarations).toContain('export type Byte = number');
  expect(javascript + declarations).not.toMatch(/isByte|where/);
  const mod = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  for (let x = 0; x < 256; x++) expect(mod.brighten(x)).toBe(Math.min(x + 16, 255));
});

test('the Byte refinement excludes fractional callers under binary64 defaults', async () => {
  const source = readFileSync('examples/native/byte.rts', 'utf8');
  const report = await check(source + '\nfunction fractional(): number { return brighten(0.5); }');
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ message: 'Conversion to int requires a safe integer' }]);
});

test.each([
  ['function f(): Small {return -1n;}', /Return type invariant failed/],
  ['function f(): bigint {const bad:Small=8n;return 0n;}', /Type invariant failed/],
  ['function f(): bigint {let x: Small=2n; x=-1n; return 0n;}', /Type invariant failed/],
  ['function f(x:Small):bigint{return x;} function g():bigint{return f(8n);}', /Precondition failed calling f/],
  ['function f(x:Small):Small {return x+1n;}', /Return type invariant failed/],
  ['spec function f(x: Small):boolean {return true;}', /unrefined/],
  ['type Bogus = number where valid;', /unary boolean/],
  ['type Bogus = number where missing;', /unary boolean/],
  ['function f(x:Small | bigint):bigint{return 1n;}', /refinement directly/],
] as const)('rejects invalid use in %s', async (source, message) => {
  const report = await check(source);
  expect(report.outputs).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(message);
});

test('checks refinements after assignment in both branches', async () => {
  const result = await check('function f(x: Small): Small { let y:Small=0n; if(x<7n) y=x+1n; else y=x; return y; }');
  expect(result.diagnostics).toEqual([]);
});
