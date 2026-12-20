import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-recursion-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'recursion.ts');
  writeFileSync(file, "import { requires, ensures, decreases, assert } from '@rattlescript/core';\n" + source);
  return verify([file]);
}

test('uses the inductive contract for arbitrarily large arguments', async () => {
  const report = await check(`
    function twice(n:bigint):bigint{
      requires(n>=0n);
      ensures((r:bigint)=>r===2n*n);
      decreases(n);
      return n===0n?0n:twice(n-1n)+2n;
    }
    function run():bigint{
      const value=twice(10000000000000000000n);
      assert(value===20000000000000000000n);
      return value;
    }`);
  expect(report).toEqual({ verified: ['twice', 'run'], diagnostics: [] });
}, 30_000);

test.each([
  ['n', 'n', 'Recursive call did not strictly decrease'],
  ['n', 'n+1n', 'Recursive call did not strictly decrease'],
  ['-n', 'n-1n', 'Function measure may be negative'],
  ['n', 'n-2n', 'Precondition failed calling f'],
])('checks measure %s and recursive argument %s', async (rank, arg, message) => {
  const report = await check(`
    function f(n:bigint):bigint{
      requires(n>=0n);
      decreases(${rank});
      return n===0n?0n:f(${arg});
    }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe(message);
});

test('prevents failed inductive contracts from proving claims at call sites', async () => {
  const report = await check(`
    function caller():bigint{return step(3n);}
    function step(n:bigint):bigint{
      requires(n>=0n);
      decreases(n);
      ensures((r:bigint)=>r===n);
      return n===0n?1n:step(n-1n)+1n;
    }`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Unverified callee step']);
  expect(report.diagnostics[0]?.counterexample).toEqual({ n: '0', $result: '1' });
});

test('rejects mutual recursion even when both measures are present', async () => {
  const report = await check(`
    function first(n:bigint):bigint{decreases(0n);return second(n);}
    function second(n:bigint):bigint{decreases(0n);return first(n);}
  `);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/Mutual recursion/);
});

test('guards recursive hypotheses by the call path', async () => {
  const report = await check(`
    function impossible(n:bigint):boolean {
      requires(n>=0n);
      decreases(n);
      ensures((r:boolean)=>!r && r);
      return n===0n?true:impossible(n-1n);
    }`);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(report.diagnostics[0]?.counterexample?.n).toBe('0');
});
