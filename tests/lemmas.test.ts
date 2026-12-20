import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, reviewContracts } from '../src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'proofscript-lemma-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function build(text: string) {
  const file = join(dir, 'test.pts');
  writeFileSync(file, text);
  return compile([file]);
}

test('erases a stride lemma and runs the emitted JavaScript', async () => {
  const source = readFileSync('examples/native/stride.pts', 'utf8');
  const withProof = await build(source);
  const without = await build(
    source.slice(source.indexOf('export function')).replace('fits(stride, offset, width);', ''),
  );
  expect(withProof.verified).toEqual(['fits', 'lastComponent']);
  expect(withProof.diagnostics).toEqual([]);
  expect(withProof.outputs).toEqual(without.outputs);
  const { javascript, declarations } = withProof.outputs[0];
  expect(javascript + declarations).not.toContain('fits');
  const { lastComponent } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
  expect(lastComponent(8n, 5n, 3n)).toBe(7n);
});

const growth = `
  lemma function growth(x: bigint): void
    requires x >= 0n;
    ensures x + x >= x;
  { assert x + x >= 0n; }
`;

test('composes private lemmas and checks calls under their branch conditions', async () => {
  const r = await build(
    growth +
      `
    lemma function twice(x: bigint): void
      requires x >= 0n;
      ensures x + x + x + x >= x;
    { growth(x); growth(x + x); }
    export function check(x:bigint): bigint {
      ghost const saved = x;
      if (x >= 0n) twice(saved);
      else growth(-x);
      return x;
    }
  `,
  );
  expect(r.diagnostics).toEqual([]);
  expect(r.outputs[0].javascript).not.toMatch(/saved|twice|growth/);
});

test('checks a caller obligation before exposing the conclusion', async () => {
  const r = await build(growth + 'function bad():void { growth(-1n); }');
  expect(r.diagnostics[0].message).toBe('Precondition failed calling growth');
  expect(r.outputs).toEqual([]);
});

test('a broken lemma blocks the proof of every dependent caller', async () => {
  const r = await build(growth.replace('>= x;', '> x;') + 'function caller():void { growth(0n); }');
  expect(r.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { x: '0' } },
    { message: 'Unverified callee growth' },
  ]);
  expect(r.outputs).toEqual([]);
});

test.each([
  'export ' + growth,
  'export default ' + growth,
  'lemma function zero():bigint ensures result === 0n; { return 0n; }',
  'lemma function nothing():void {}',
  'lemma function bad():void ensures true; { assert false; }',
  'lemma function rec():void ensures true; { rec(); }',
  'lemma function rec():void ensures true; decreases 0; {}',
  'lemma function f():void ensures true; {g();} lemma function g():void ensures true; {f();}',
  'function g():boolean {return true;} lemma function f():void ensures true; {assert g();}',
  growth + 'function f():boolean { return growth(0n) === undefined; }',
  growth + 'function f():void {const x = growth(0n);}',
  growth + 'function f():void {growth(1n / 0n);}',
])('rejects unsupported proof code %s', async (body) => {
  const r = await build(body);
  expect(r.diagnostics.length).toBeGreaterThan(0);
  expect(r.outputs).toEqual([]);
});

test('reviews only executable return values when a module contains lemmas', async () => {
  const report = await reviewContracts(['examples/native/stride.pts']);
  expect(report.diagnostics).toEqual([]);
  expect([...new Set(report.review.map((item) => item.name))]).toEqual(['lastComponent']);
});
