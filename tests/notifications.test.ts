import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-notification-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
const effect = '@requires preservesState( this.notify )';
let index = 0;
async function check(methods: string, callback = 'notify() {}') {
  const path = join(dir, 'vector' + ++index + '.js');
  writeFileSync(
    path,
    `class Vector {
    ${callback}
    ${methods}
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

const update = `
  /** @param {number} n
   * ${effect}
   * @ensures result === this
   * @ensures Object.is(this.x,n)
   */
  set(n) { this.x = n; this.notify(); return this; }
`;
const reset = `
  /** ${effect}
   * @ensures Object.is(this.x,0)
   */
  reset() { return this.set(0); }
`;

test('the caller explicitly assumes the same notification preserves state', async () => {
  const report = await check(update + reset);
  expect(report).toEqual({ verified: ['Vector.set', 'Vector.reset'], diagnostics: [] });
  const wrong = await check(update + reset.replace('set(0)', 'set(1)'));
  expect(wrong.diagnostics[0]).toMatchObject({ message: 'Postcondition failed' });
});

test.each([
  update.replace(effect, ''),
  update + reset.replace(effect, ''),
  update.replace('this.notify();', 'this.notify(1);'),
  update.replace('this.notify();', 'this.notify(); this.x = n;'),
  update.replace('this.notify();', 'this.notify = n; this.notify();'),
  update.replace('this.notify();', 'this.notify?.();'),
  update.replace('this.notify();', 'this.other();'),
  update.replace('this.notify )', 'unknown.notify )'),
  update +
    reset.replace('reset()', 'reset(v)').replace('this.set(0)', 'v.set(0)').replace('/**', '/** @param {Vector} v\n *'),
])('rejects undeclared, unsupported or unpropagated notifications: %s', async (methods) => {
  expect((await check(methods)).diagnostics.length).toBeGreaterThan(0);
});

test.each(['notify(){ this.x = 9; }', 'notify(x){}', 'async notify(){}', 'static notify(){}', ''])(
  'requires an empty synchronous placeholder: %s',
  async (callback) => {
    expect((await check(update, callback)).diagnostics[0].message).toMatch(/placeholder/);
  },
);
