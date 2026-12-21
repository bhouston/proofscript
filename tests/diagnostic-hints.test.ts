import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-hints-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string, ext = '.js') {
  const path = join(dir, 'case' + ++id + ext);
  writeFileSync(path, code);
  return path;
}
const fn = (param: string, ret: string, ensures: string, body: string) =>
  `/**\n * @param {${param}} x\n * @returns {${ret}}\n * @ensures ${ensures}\n */\nexport function f(x) { ${body} }\n`;

test.each([
  [
    fn('number[]', 'number', 'result >= 0', 'return 0;'),
    'Expected bigint, number, boolean or string, found a mutable array. Use readonly number[] or readonly bigint[]',
  ],
  [
    fn('readonly string[]', 'number', 'result >= 0', 'return 0;'),
    'Expected bigint, number, boolean or string, found an array. Array parameters need bigint or number elements',
  ],
  [fn('string', 'string', 'result.length >= 0', 'return x.toUpperCase();'), 'String method toUpperCase is unsupported'],
  [
    fn('number', 'number[]', 'result.length === 1', 'return [x];'),
    'Expected bigint, number, boolean or string, found an array. Declare array results as readonly number[]',
  ],
  [
    fn('Map<string, number>', 'number', 'result >= 0', 'return 0;'),
    'Declare Map and Set parameters as ReadonlyMap or ReadonlySet. The caller may hold another reference',
  ],
  [
    fn('number', 'number', 'result >= 0', 'return Math.max(x, 0);'),
    'Unsupported library method Math.max. Try --contracts es',
  ],
  [
    fn('number', 'number', 'result >= 0', 'return x << 1;'),
    'Unsupported binary operator <<. Bitwise operators require --isolated',
  ],
  [
    fn('number', 'boolean', 'result === (x < Number.MAX_SAFE_INTEGER)', 'return x < Number.MAX_SAFE_INTEGER;'),
    'Number.MAX_SAFE_INTEGER is unsupported in this mode. Try --contracts es',
  ],
  [
    fn('number', 'number', 'result === old(x)', 'return x;'),
    'old() is available only in @ensures of --isolated class methods',
  ],
  [
    'export class Box {\n  /**\n   * @param {number} x\n   * @returns {number}\n   * @ensures result === x\n   */\n  id(x) { return x; }\n}\n',
    'Class contracts require --isolated',
  ],
])('explains unsupported input %#', async (code, message) => {
  const report = await verify([fixture(code)], { numericMode: 'safe-integer' });
  expect(report.diagnostics.map((d) => d.message)).toEqual([message]);
});

test('suggests --isolated for a class in a .rts file', async () => {
  const path = fixture(
    'class Box { id(x: number) { return x; } }\nfunction f(x: bigint): bigint\n  ensures result === x;\n{ return x; }\n',
    '.rts',
  );
  expect((await verify([path], { numericMode: 'safe-integer' })).diagnostics.map((d) => d.message)).toEqual([
    'Unsupported top-level class. Use --isolated on a .js file',
  ]);
});

test('the suggested flags accept the same input', async () => {
  const math = fixture(fn('number', 'number', 'result >= 0', 'return Math.max(x, 0);'));
  const safe = fixture(
    fn('number', 'boolean', 'result === (x < Number.MAX_SAFE_INTEGER)', 'return x < Number.MAX_SAFE_INTEGER;'),
  );
  expect((await verify([math, safe], { numericMode: 'safe-integer', contracts: ['es'] })).diagnostics).toEqual([]);
});
