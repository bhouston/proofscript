import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-accessors-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string) {
  const path = join(dir, 'accessors' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const source = `class Light {
  /** @ensures Object.is(result,this.intensity * Math.PI) */
  get power() { return this.intensity * Math.PI; }
  /** @param {number} p
   * @ensures Object.is(this.intensity,p / Math.PI)
   * @ensures Object.is(this.width,old(this.width))
   */
  set power(p) { this.intensity = p / Math.PI; }
}`;
test('getter and setter of the same name have independent contracts', async () => {
  expect(await check(source)).toEqual({ verified: ['Light.get.power', 'Light.set.power'], diagnostics: [] });
  const bad = await check(source.replace('this.intensity = p', 'this.width = p'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('guards overflow using a numeric local and retains entry values', async () => {
  const text = `class Lamp {
 /** @requires Object.is(this.x,1e308)
  * @ensures Object.is(result,5e307)
  */
 get power(){ const a = this.x*2; return Number.isFinite(a) || !Number.isFinite(this.x) ? a*0.25 : this.x*(2*0.25); }
 /** @param {number} p
  * @ensures Object.is(this.x,old(this.x)+p)
  */
 set power(p){this.x=this.x+p;}
 }`;
  expect((await check(text)).diagnostics).toEqual([]);
  expect((await check(text.replace('this.x*(2*0.25)', 'a*0.25'))).diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each([
  ['get power()', 'static get power()'],
  ['get power()', 'get [name]()'],
  ['this.intensity * Math.PI', 'this.power * Math.PI'],
  ['return this.intensity', 'return this.power'],
  ['return this.intensity', 'return this.call()'],
  ['return this.intensity', 'return this.intensity++'],
  ['return this.intensity', 'const x = x; return this.intensity'],
  ['return this.intensity', 'return this.intensity; return this.intensity'],
  ['this.intensity = p', 'this.power = p'],
  ['this.intensity = p', 'this.intensity += p'],
  ['this.intensity = p', 'this.intensity = external()'],
  ['this.intensity = p', 'this.intensity = 1;this.intensity = p'],
  ['@param {number}', '@param {string}'],
  ['set power(p)', 'set power(p=1)'],
  ['Object.is(this.width,old(this.width))', 'result === this'],
  ['get power()', 'get power(){return 0;} get power()'],
])('rejects invalid accessor replacement %s with %s', async (from, to) => {
  expect((await check(source.replace(from, to))).diagnostics.length).toBeGreaterThan(0);
});

test('a well-known iterator symbol cannot replace a string accessor', async () => {
  const iterable = source.replace('class Light {', 'class Light { *[Symbol.iterator](){ yield this.intensity; }');
  expect((await check(iterable)).verified).toEqual(['Light.get.power', 'Light.set.power']);
  for (const replacement of ['Symbol[key]', 'key', '"power"'])
    expect((await check(iterable.replace('Symbol.iterator', replacement))).diagnostics[0]?.message).toMatch(
      /shadow an accessor/,
    );
  expect((await check('const Symbol = { iterator: "power" };\n' + iterable)).diagnostics[0]?.message).toMatch(
    /Shadowed intrinsics/,
  );
});

test('accessors support numeric negation but reject boolean negation as arithmetic', async () => {
  const negative = source.replaceAll('this.intensity * Math.PI', '-this.intensity');
  expect((await check(negative)).diagnostics).toEqual([]);
  expect((await check(negative.replace('return -', 'return !'))).diagnostics).not.toEqual([]);
});
