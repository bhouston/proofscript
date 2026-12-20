import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-scene-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(source: string) {
  const file = join(dir, 'case' + ++index + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'float64' });
}

const source = `class Position {
  constructor(x,y,z){this.x=x;this.y=y;this.z=z;}
  /** @param {Position} axis */
  shift(axis){this.x+=axis.x;this.y+=axis.y;this.z+=axis.z;return this;}
}
/** @fixedXYZ */
const X = new Position(1,0,0);
class Scene {
  constructor(){
    const pos = new Position(0,0,0);
    Object.defineProperties(this,{
      /** @type {Position} */
      position:{enumerable:true, value:pos}
    });
  }
  /** @ensures result === this
   * @ensures Object.is(this.position.x,old(this.position.x)+1)
   * @ensures Object.is(this.position.y,old(this.position.y)+0)
   * @ensures Object.is(this.position.z,old(this.position.z)+0)
   */
  translate(){this.position.shift(X);return this;}
}`;

test('checks a translation on a data descriptor against literal axis coordinates', async () => {
  expect(await check(source)).toEqual({ verified: ['Scene.translate'], diagnostics: [] });
  const bad = await check(source.replace('1,0,0', '0,1,0'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  ['value:pos', 'get:()=>pos'],
  ['value:pos', '...other,value:pos'],
  ['value:pos', 'value:pos,value:pos'],
  ['value:pos', 'value:pos,get:()=>pos'],
  ['value:pos', 'value:pos},position:{value:pos'],
  ['@type {Position}', 'missing type'],
  ['@fixedXYZ', '@scratch'],
  ['const X', 'export const X'],
  ['const X', 'let X'],
  ['1,0,0', '1,0'],
  ['1,0,0', '1,0,Math.random()'],
  ['this.position.shift(X)', 'X.shift(this.position);this.position.shift(X)'],
])('rejects unsafe descriptor or axis %s -> %s', async (from, to) => {
  const report = await check(source.replace(from, to));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
  expect(report.diagnostics[0]?.message).not.toBe('Postcondition failed');
});
