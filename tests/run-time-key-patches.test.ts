import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-run-time-keys-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
async function check(module: string, body: string, length = 'xs.length') {
  const file = join(dir, `keys${count++}.js`);
  writeFileSync(
    file,
    `${module}
/** @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length === ${length} */
export function copy(xs) { ${body} }
`,
  );
  const { verified, diagnostics } = await verify([file], { isolated: true });
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}

const key = `const key = 'sli' + 'ce';\n`;
test.each([
  '[].__proto__[key] = () => [];',
  `[]['__proto__'][key] = () => [];`,
  'const { __proto__: p } = []; p[key] = () => [];',
  'const p = Object.getPrototypeOf([]); p[key] = () => [];',
  'Object.defineProperty(Object.getPrototypeOf([]), key, { value: () => [] });',
  'Object.assign([].__proto__, { [key]: () => [] });',
  '[].constructor.prototype[key] = () => [];',
  'const { constructor: A } = []; A.prototype[key] = () => [];',
  'function patch(o, k, f) { o[k] = f; }\npatch([].__proto__, key, () => []);',
])('rejects an array method in a file with %s', async (patch) => {
  const { verified, messages } = await check(key + patch, 'return xs.slice();');
  expect(verified).toEqual([]);
  expect(messages).toContain('The method slice may be replaced in this file');
});

test('rejects a spread in a file that may replace the array iterator', async () => {
  const patch = '[].__proto__[Symbol.iterator] = function* () { yield 1; };';
  const { verified, messages } = await check(patch, 'return [...xs, 1];', 'xs.length + 1');
  expect(verified).toEqual([]);
  expect(messages).toContain('The iterator of an array may be replaced in this file');
});

test.each([
  'const counts = {};\nexport function add(k) { counts[k] = 1; }',
  'const counts = {};\nexport class C { clone(k) { counts[k] = 1; return new this.constructor(); } }',
  'export const proto = (o) => Object.getPrototypeOf(o);',
])('accepts array methods and spread beside %s', async (module) => {
  expect((await check(module, 'return xs.slice();')).verified).toEqual(['copy']);
  expect((await check(module, 'return [...xs, 1];', 'xs.length + 1')).verified).toEqual(['copy']);
});
