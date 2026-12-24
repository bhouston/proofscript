import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithTests } from '../packages/core/src/verify.js';

// Only the rewriters check a class in the mixed numeric mode.
const options = { isolated: true, numericMode: 'mixed' } as const;
const directory = mkdtempSync(join(tmpdir(), 'rattlescript-mixed-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
writeFileSync(join(directory, 'limits.js'), 'export const LIMIT = 7;\n');
const path = join(directory, 'point.js');

const point = (contract: string, body: string) =>
  `import { LIMIT } from './limits.js';
class Temporary {
  /** @param {number} n */
  set(n) { this.x = n; return this; }
}
class Pair {
  /** @param {number} x */
  constructor(x) { this.x = x; }
}
export class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
    /** @type {('low'|'high')} */
    this.level = 'low';
    /** @type {string} */
    this.name = '';
  }
  /** @param {number} n */
  set(n) { this.x = n; return this; }
  /** @param {Point} p */
  copy(p) { this.x = p.x; return this; }
  /** @param {number} i */
  at(i) { switch (i) { case 0: return this.x; case 1: return this.y; default: throw new Error('index'); } }
  /** @param {number} i @param {number} v */
  put(i, v) { switch (i) { case 0: this.x = v; break; case 1: this.y = v; break; default: throw new Error('index'); } return this; }
  notify() {}
  /** @param {number} n
   * @requires writesOnly(this.notify, this.y)
   * @ensures Object.is(this.x, n)
   */
  tell(n) { this.x = n; this.notify(); return this; }
  /** ${contract.split('; ').join('\n   * ')}
   */
  run(${[...contract.matchAll(/@param \{[^}]*\} (\w+)/g)].map((m) => m[1]).join(', ')}) { ${body} }
}
/** @scratch */
const one = new Temporary();
/** @scratch */
const two = new Temporary();
`.replaceAll(/^( *)\/\*\* (@param .*) (@param .*) \*\//gm, '$1/** $2\n$1 * $3 */');

const p = '@param {Point} p; ';
const n = '@param {number} n; ';
test.each([
  ['a constant of a module', '@ensures Object.is(result, ', '7)', '8)', 'return LIMIT;'],
  [
    'a component that is read',
    n + '@requires n === 1 && this.y === 4; @ensures result === ',
    '4',
    '5',
    'return this.at(n);',
  ],
  ['a component that is written', n + '@requires n === 1; @ensures this.y === ', '5', '4', 'return this.put(n, 5);'],
  [
    'temporaries that differ',
    '@ensures result === ',
    '2',
    '1',
    'one.set(1); two.set(2); if (one === two) return 1; return two.x;',
  ],
  [
    'implies',
    '@requires implies(this.x > 0, this.y === 3) && this.x === 1; @ensures result === ',
    '3',
    '4',
    'return this.y;',
  ],
  [
    'a loop of calls',
    '@ensures Object.is(this.x, ',
    '2)',
    '1)',
    'for (let i = 0; i < 3; i++) { this.set(i); } return this;',
  ],
  [
    'a branch on identity',
    p + '@requires this.x === 1 && p.x === 2; @ensures this.x === ',
    '(this === p ? 1 : 2)',
    '1',
    'if (this !== p) this.copy(p); return this;',
  ],
  [
    'a result of two branches',
    n + '@ensures result === ',
    '(n > 0 ? 1 : 2)',
    '1',
    'let r = 0; if (n > 0) { r = 1; } else { r = 2; } return r;',
  ],
  ['a listed string', '@ensures this.level === ', "'high'", "'low'", "this.level = 'high'; return this;"],
  [
    'a string at entry',
    '@snapshot before = this.name; @ensures result === ',
    '(before === this.name)',
    'false',
    'return this.name === this.name;',
  ],
  ['infinity', '@requires this.x === 1; @ensures result === ', '1', '0', 'return Math.min(this.x, +Infinity);'],
  [
    'a search that succeeds',
    n + '@ensures result === ',
    '(n === 0 || n === 1)',
    '(n === 0)',
    'for (let i = 0; i < 2; i++) { if (n === i) return true; } return false;',
  ],
  [
    'a search that fails',
    n + '@ensures result === ',
    '(n !== 0 && n !== 1)',
    '(n !== 0)',
    'for (let i = 0; i < 2; i++) { if (n === i) return false; } return true;',
  ],
  [
    'a notification',
    n + '@requires writesOnly(this.notify, this.y); @ensures Object.is(this.',
    'x, n)',
    'y, old(this.y))',
    'return this.tell(n);',
  ],
  ['a new object', n + '@ensures Object.is(result, ', 'n)', 'this.x)', 'const p = new Pair(n); return p.x;'],
])('%s', async (_, contract, right, wrong, body) => {
  writeFileSync(path, point(contract + right, body));
  expect(await verify([path], options)).toEqual({ verified: ['Point.tell', 'Point.run'], diagnostics: [] });
  writeFileSync(path, point(contract + wrong, body));
  expect((await verify([path], options)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test('a counterexample becomes a test of the original method', async () => {
  writeFileSync(
    path,
    `export class Point {
  /** @param {Point} p
   * @ensures Object.is(this.x, old(this.x))
   */
  copy(p) { this.x = p.x; return this; }
}`,
  );
  const report = await verifyWithTests([path], join(directory, 'point.test.mjs'), options);
  expect(report.generation).toMatchObject({ generated: 1, reasons: [] });
});

test.each([
  ['a write after a rejected value', 'if (this.y > 0) return false; this.x = 1; return true;'],
  ['a temporary without a value', 'return one.x;'],
])('rejects %s', async (_, body) => {
  writeFileSync(path, point('@ensures true', body));
  expect((await verify([path], options)).verified).not.toContain('Point.run');
});

test('a setter with a guard in parentheses and a block', async () => {
  const setter = (claim: string) => `class Flag {
  /** @param {number} v
   * @ensures Object.is(this.version, ${claim})
   */
  set value(v) { if ((v > 0)) { this.version++; } }
}`;
  writeFileSync(path, setter('v > 0 ? old(this.version) + 1 : old(this.version)'));
  expect(await verify([path], options)).toEqual({ verified: ['Flag.set.value'], diagnostics: [] });
  writeFileSync(path, setter('old(this.version)'));
  expect((await verify([path], options)).diagnostics[0]?.message).toBe('Postcondition failed');
});
