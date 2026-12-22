import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-reductions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, numericMode: 'float64' | 'safe-integer' = 'float64') {
  const path = join(dir, 'reduce' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode });
}
const scan = `/** @param {Array<number>} data
 * @ensures result === someAtLeast(data, 65535)
 */
function large(data){
 for(let j=data.length-1;j>=0;--j){
  if(data[j]>=65535)return true;
 }
 return false;
}`;
const min = `/** @param {Array<number>} items
 * @requires noNaN(items)
 * @ensures Object.is(result,firstMinimum(items))
 */
function least(items){
 if(items.length===0)return Infinity;
 let v=items[0];
 for(let j=1,n=items.length;j<n;++j){
  if(items[j]<v)v=items[j];
 }
 return v;
}`;
test('checks arbitrary array lengths with separate extremum and threshold obligations', async () => {
  const max = min
    .replace('least', 'greatest')
    .replace('firstMinimum', 'firstMaximum')
    .replace('return Infinity', 'return -Infinity')
    .replace('[j]<v', '[j]>v');
  expect(await check([scan, min, max].join('\n'))).toEqual({
    verified: ['large', 'least', 'greatest'],
    diagnostics: [],
  });
  expect((await check(scan, 'safe-integer')).diagnostics).toHaveLength(1);
});
test('strict threshold comparison misses the primitive restart value', async () => {
  const result = await check(
    scan
      .replace('@ensures ', '@ensures threshold: ')
      .replace('data, 65535', 'data, Uint16.MAX_VALUE')
      .replace('>=65535', '>65535'),
  );
  expect(result.diagnostics[0]).toMatchObject({ clause: 'threshold', line: 2 });
  expect(result.diagnostics[0]?.counterexample?.x).toBe('65535');
});
test('replacing strict order can lose the sign of the first zero', async () => {
  const result = await check(min.replace('[j]<v', '[j]<=v'));
  const model = result.diagnostics[0]?.counterexample;
  expect(new Set([model?.x, model?.best])).toEqual(new Set(['0', '-0']));
});
test.each([
  [scan, '--j', '++j'],
  [scan, 'data.length-1', 'data.length'],
  [scan, 'j>=0', 'j>0'],
  [scan, 'return true', 'return\ntrue'],
  [scan, 'return false', 'return true'],
  [scan, 'data[j]', 'data[j-1]'],
  [scan, 'let j', 'let data'],
  [scan, 'function large', 'async function large'],
  [scan, 'data){', 'data=[]){'],
  [scan, 'Array<number>', 'Array<string>'],
  [scan, 'someAtLeast(data', 'someAtLeast(other'],
  [scan, '@ensures', '@requires true\n * @ensures'],
  [min, '@requires noNaN(items)', ''],
  [min, 'j<n', 'j<=n'],
  [min, 'v=items[j]', 'v=items[0]'],
  [min, 'return Infinity', 'return -Infinity'],
  [min, 'items[0]', 'items[1]'],
  [min, 'return v', 'return 0'],
])('rejects malformed reduction %#', async (source, before, after) => {
  const report = await check(source.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test('array reductions accept explicit binary64 values and preserve result kinds', async () => {
  const typed = min.replace('Array<number>', 'Array<float64>').replace('@requires', '@return {float64}\n * @requires');
  expect(await check(typed)).toEqual({ verified: ['least'], diagnostics: [] });
  expect((await check(typed.replace('{float64}', '{FiniteNumber}'))).verified).toEqual([]);
  expect((await check(scan.replace('@ensures', '@return {float64}\n * @ensures'))).verified).toEqual([]);
});

test('reduction postconditions must provide a predicate', async () => {
  const report = await check(scan.replace('result === someAtLeast(data, 65535)', ''));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('one expression on one line after @ensures');
});
