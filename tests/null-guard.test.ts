import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-null-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let number = 0;
async function check(s: string) {
  const path = join(dir, ++number + '.js');
  writeFileSync(path, s);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
const timer = `class Timer {
 /** @param {number} [time]
  * @requires this.listener === null
  * @ensures Object.is(this.value,time)
  */
 tick(time){
   if(this.listener!==null && this.listener.hidden){this.value=0;}
   else {this.value=time!==undefined?time:clock.now();}
   return this;
 }
}`;
test('specializes a supplied timestamp and a null short-circuit guard', async () => {
  expect(await check(timer)).toEqual({ verified: ['Timer.tick'], diagnostics: [] });
  expect(
    (await check(timer.replace('this.value=time!==undefined?time:clock.now()', 'this.value=1+time'))).diagnostics[0]
      ?.message,
  ).toBe('Postcondition failed');
});
test.each([
  ['@requires this.listener === null', ''],
  ['!==null &&', '!==null ||'],
  ['!==null &&', '===null &&'],
  ['this.value=0;', 'var time=0;'],
  ['time!==undefined', 'time===undefined'],
  ['return this;', 'this.listener = 1; return this;'],
  ['if(this.listener', 'let x=0; if(this.listener'],
  ['this.listener!==null', 'this.another!==null'],
  ['this.value=time', 'this.value=this.listener+time'],
  ['this.value=time', 'this.value=unknown+time'],
])('rejects unavailable information %s %s', async (a, b) => {
  expect((await check(timer.replace(a, b))).diagnostics).toHaveLength(1);
});
const nested = `class Action {
 /** @requires this.interpolant === null
  * @ensures Object.is(this.time,old(this.time))
  */
 stop(){
   const x=this.interpolant;
   if(x!==null){this.release(x);}
   this.interpolant=null;
   return this;
 }
 /** @requires this.interpolant === null
  * @ensures Object.is(this.time,old(this.time))
  */
 sync(){return this.stop();}
}`;
test('propagates a null-field assumption through calls on the same receiver', async () => {
  expect((await check(nested)).verified).toEqual(['Action.stop', 'Action.sync']);
  const bad = nested.replace(/\/\*\* @requires this.interpolant === null(?=[^/]*\*\/\s*sync)/, '/**');
  expect((await check(bad)).diagnostics[0]?.message).toContain('Missing null precondition');
  expect((await check(nested.replace('this.interpolant=null;', 'this.time=x;'))).diagnostics.length).toBeGreaterThan(0);
});
