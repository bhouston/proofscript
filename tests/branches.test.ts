import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-branches-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(body: string, ensures: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Pair {
    /** @param {number} value */
    set(value) { this.x = value; return this; }
    /** @param {number} value
     * @requires value > 0
     * @ensures this.x === value
     */
    positive(value) { this.x = value; return this; }
    /** @param {Pair} p
     * @param {number} s
     * @ensures result === this
     * @ensures ${ensures}
     */
    change(p, s) { ${body} return this; }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('early receiver returns bypass subsequent writes and preconditions', async () => {
  const result = await check('if (!(s > 0)) return this.set(0); this.positive(s);', 'Object.is(this.x, s > 0 ? s : 0)');
  expect(result).toEqual({ verified: ['Pair.positive', 'Pair.change'], diagnostics: [] });
});

test('conditional writes use the last value through either alias', async () => {
  const result = await check(
    'this.x = 0; if (s > 0) { this.x = 1; p.set(2); } else { p.set(3); this.x = 4; } this.y = p.x;',
    `this.x === (s > 0 ? (p === this ? 2 : 1) : 4)
     * @ensures this.y === (s > 0 ? 2 : (p === this ? 4 : 3))`,
  );
  expect(result.diagnostics).toEqual([]);
});

test('nested conditions retain the input on paths without a write', async () => {
  const result = await check(
    'if (s > 0) { if (this.x > 0) this.set(1); }',
    'Object.is(this.x, s > 0 && old(this.x) > 0 ? 1 : old(this.x))',
  );
  expect(result.diagnostics).toEqual([]);
});

test('merges scalar local assignments across branches', async () => {
  const result = await check('let temp = s; if (s < 0) temp = -s; this.x = temp;', 'Object.is(this.x, s < 0 ? -s : s)');
  expect(result.diagnostics).toEqual([]);
});

test('reports wrong results on an early return path', async () => {
  const result = await check('if (s === 0) return this.set(1); this.x = 0;', 'this.x === 0');
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('checks the identity of the result on every return path', async () => {
  const result = await check('if (s === 0) return p.set(1); this.x = 0;', 'true');
  expect(result.verified).toEqual(['Pair.positive']);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('snapshots use entry values, allow earlier definitions and cannot hide an overwrite', async () => {
  const post = `Object.is(this.x, twice)
     * @snapshot input = this.x
     * @snapshot twice = input + input`;
  expect((await check('this.x += this.x;', post)).diagnostics).toEqual([]);
  expect((await check('this.x = 0;', post)).diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  's = 1',
  'result = 1',
  'x = this.set(1)',
  'x = missing',
  'x = y\n     * @snapshot y = 1',
  'x = 1\n     * @snapshot x = 2',
])('rejects invalid entry definitions %s', async (definition) => {
  const report = await check('this.x = s;', 'true\n     * @snapshot ' + definition);
  expect(report.verified).not.toContain('Pair.change');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
