import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-integer-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(source: string, float64 = true) {
  const file = join(dir, 'size' + ++id + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: float64 ? 'float64' : 'safe-integer' });
}
const fixture = `import {CHUNK} from './size.js';
/** @param {number} n
 * @requires uintRange(n, 100)
 * @ensures result >= n
 * @ensures result % 4 === 0
 * @ensures result < n + 4
 */
function align(n){return n + (4 - n % CHUNK) % CHUNK;}
/** @param {number} [x=1]
 * @requires uintRange(x, 10)
 * @ensures result >= x * x
 */
function square(x=1){const size=x*x;return align(size);}
`;
writeFileSync(join(dir, 'size.js'), 'export const CHUNK=4; throw new Error();');
test('bounded integers prove minimal alignment and expand the real callee', async () => {
  expect(await check(fixture)).toEqual({ verified: ['align', 'square'], diagnostics: [] });
  const bad = await check(fixture.replace('(4 - n % CHUNK) % CHUNK', '(4 - n % CHUNK)'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
  expect((await check(fixture, false)).diagnostics[0]?.message).toContain('float64');
});
test('negative dividend remainder truncates toward zero', async () => {
  const f = `/** @param {number} n
  * @requires uintRange(n,100)
  * @ensures result <= 0
  */
 function neg(n){ return (0 - n) % 4; }`;
  expect((await check(f)).verified).toEqual(['neg']);
});
test.each([
  ['x, 10', 'x, 11'],
  ['x*x', '9007199254740991+x-9007199254740991'],
  ['n + 4', 'n + 9007199254740991'],
  ['n % CHUNK', 'n % 0'],
  ['n % CHUNK', 'n / 4'],
  ['n % CHUNK', 'n % n'],
  ['n, 100', 'n, 1.5'],
  ['x*x', 'Math.random()'],
  ['x*x', 'align(x);const align=4'],
  ['x*x', 'x; size=3'],
  ['n, 100', 'n, 9007199254740992'],
  ['@ensures result >= n', '@requires n >= 0'],
  ['@ensures result >= n', '@ensures Object.is(result,0)'],
  ['x*x', 'square(x)'],
  ['n % CHUNK', 'n % MISSING'],
  ['x*x', 'align()'],
  ['x*x', 'x;return x'],
  ['n % CHUNK', '(n % CHUNK) + (CHUNK - CHUNK) / 2'],
])('rejects unproved integer computation %s -> %s', async (from, to) => {
  expect((await check(fixture.replace(from, to))).diagnostics.length).toBeGreaterThan(0);
});

test('named uintRange includes its exact upper endpoint', async () => {
  const source = `/** @param {number} n
 * @requires uintRange(n, Uint32.MAX_VALUE)
 * @ensures result <= Uint32.MAX_VALUE
 */
function identity(n){return n;}`;
  expect(await check(source)).toEqual({ verified: ['identity'], diagnostics: [] });
  const bad = await check(source.replace('<=', '<'));
  expect(bad.diagnostics[0]?.counterexample).toBeDefined();
  expect((await check(source.replace('Uint32', 'Uint64'))).verified).toEqual([]);
});

test('checks typed integer projections at every boundary, including helper calls', async () => {
  const typed = fixture
    .replaceAll('{number}', '{uint32}')
    .replace('@requires uintRange(n', '@returns {NonNegativeInteger}\n * @requires uintRange(n');
  expect(await check(typed)).toEqual({ verified: ['align', 'square'], diagnostics: [] });
  for (const [annotation, max] of [
    ['uint8', 255],
    ['uint32', 4294967295],
    ['NormalizedFloat', 1],
    ['float32', 16777216],
  ] as const) {
    const source = `/** @param {int} x
      * @returns {${annotation}}
      * @requires uintRange(x, ${max})
      * @ensures result >= x
      */
      function id(x){ return x; }`;
    expect((await check(source)).verified).toEqual(['id']);
    expect((await check(source.replace('return x;', 'return x+1;'))).diagnostics[0]?.message).toContain(
      'interval exceeds',
    );
    expect(
      (await check(source.replace('{int}', '{' + annotation + '}').replace(String(max) + ')', String(max + 1) + ')')))
        .diagnostics[0]?.message,
    ).toContain('interval exceeds');
  }
  const bad = typed.replace('uint32} n', 'uint8} n').replace('n, 100', 'n, 300').replace('x, 10', 'x, 17');
  expect((await check(bad)).verified).toEqual([]);
  expect(
    (await check(typed.replace('const size=x*x;', '\n/** @type {uint8} */\nconst size=x*x;'))).diagnostics[0]?.message,
  ).toContain('specialized projection');
});

test.each([
  ['@ensures result >= n', '@requires uintRange(n, 5)', 'Duplicate uintRange'],
  ['n, 100', 'other, 100', 'Missing uintRange for n'],
  ['align(n)', 'align(n, extra)', 'Missing integer bounds'],
  ['align(n)', 'align(n=unknown)', 'Expected numeric parameters'],
  ['return n +', 'const result=0; return n +', 'fresh integer variable'],
  ['return n +', 'const n=0; return n +', 'fresh integer variable'],
  ['return n + (4 - n % CHUNK) % CHUNK;', 'return;', 'final integer return'],
  ['result >= n', 'result >= n; return true', 'single integer contract'],
  ['result >= n', 'result >=', 'Invalid integer postcondition'],
  ['result >= n', 'result + n', 'integer comparison'],
])('diagnoses invalid integer projection %s → %s', async (from, to, message) => {
  const report = await check(fixture.replace(from, to));
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test.each([
  ['function align', 'async function align', 'synchronous numeric function'],
  ['n % CHUNK', 'n % 1.5', 'nonnegative integer literal'],
  ['@ensures result >= n', '@returns {NonNegativeInteger}\n * @ensures result >= n', 'NonNegativeInteger domain'],
  ['@param {number} n', '@param {string} n', 'numeric parameters and result'],
])('rejects unsupported integer domain or modifier %s → %s', async (before, after, message) => {
  let source = fixture.replace(before, after);
  if (message === 'NonNegativeInteger domain') source = source.replace('return n +', 'return 0 - n +');
  expect((await check(source)).diagnostics[0]?.message).toContain(message);
});

test('rejects a trailing semicolon in an integer contract', async () => {
  for (const [from, to] of [
    ['result >= n', 'result >= n;'],
    ['n, 100)', 'n, 100);'],
  ] as const)
    expect((await check(fixture.replace(from, to))).diagnostics[0]?.message).toContain('single integer contract');
});
