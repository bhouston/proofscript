import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'proofscript-mutation-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let index = 0;
function check(contract: string, body: string) {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `class Vector {
    /** @param {Vector|Point} p
     * @param {number} s
     * @return {Vector}
     * ${contract}
     */
    update(p, s) { ${body} return this; }
  }`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('checks entry snapshots, sequential arithmetic and fluent return identity', async () => {
  const report = await check(
    `@ensures result === this
     * @ensures Object.is( this.x, ( old( this.x ) + old( p.x ) ) * s )
     * @ensures Object.is(this.y, (old(this.y) - this.x) / s)
     * @ensures Object.is(this.z, old(this.z))`,
    'this.x += p.x; this.x *= s; this.y -= this.x; this.y /= s;',
  );
  expect(report).toEqual({ verified: ['Vector.update'], diagnostics: [] });
});

test('keeps values captured by const before receiver writes', async () => {
  const report = await check(
    `@ensures Object.is(this.x, old(p.y))
     * @ensures Object.is(this.y, old(p.x))`,
    'const x = p.x, y = p.y; this.x = y; this.y = x;',
  );
  expect(report).toEqual({ verified: ['Vector.update'], diagnostics: [] });
});

test('maps failures to the specific postcondition and shows entry values', async () => {
  const report = await check(
    `@requires this.x === 1
     * @ensures result === this
     * @ensures this.x === old(this.x)`,
    'this.x = 2;',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({
    line: 7,
    message: 'Postcondition failed',
    counterexample: { 'this.x': '1' },
  });
});

test.each([
  ['@ensures true', 'p.x = s;'],
  ['@ensures true', 'this.x = s; this.child.x = 1;'],
  ['@ensures true', 'this.x = this.child.x;'],
  ['@ensures true', 'this.x = s; if (s) return p;'],
  ['@ensures true', 'this.x = s; this.mutate();'],
  ['@ensures true', 'this.x = s; const p = 2;'],
  ['@ensures true', 'this.x = s; const s = 2;'],
  ['@ensures true', 'this.x = s; const Math = 2;'],
  ['@ensures true', 'this.x = s; this.x %= 2;'],
  ['@ensures true', 'this.x = s; this.y = ;'],
  ['@ensures old(s) === s', 'this.x = s;'],
  ['@ensures old(this.x, p.x) === s', 'this.x = s;'],
  ['@ensures true, true', 'this.x = s;'],
  ['@ensures true) || (true', 'this.x = s;'],
  ['@ensures true; return true', 'this.x = s;'],
  ['@ensures this.x ===\n     * s', 'this.x = s;'],
  ['@ensures true || (', 'this.x = s;'],
  ['@ensures this.x === x', 'const x = s; this.x = s;'],
])('rejects invalid mutation contracts or bodies %s %s', async (contract, body) => {
  const report = await check(contract, body);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
