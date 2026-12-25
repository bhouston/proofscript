import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Programs that replace a method or a built-in in a way that isolated checks once missed.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-patched-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(source: string) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  writeFileSync(join(folder, 'a.js'), source);
  const { verified, diagnostics } = await verify([join(folder, 'a.js')], { isolated: true });
  return { verified, message: diagnostics[0]?.message };
}

const shadowed = 'Shadowed intrinsics are unsupported in isolated mode';
const method = `class Q {
  /** @returns {number}
   * @ensures result === 1 */
  a() { return 1; }
}
`;
const replaced = 'Q.a may be replaced: a.js writes a property whose name is known only at run time';

/** Whether the program makes the method return something else, when it runs as a script. */
const breaks = (source: string) => runInNewContext(`${source}\nnew Q().a() !== 1`, { require: () => ({}) }) as boolean;

const write = (type: string) => `/** @param {${type}} m
 * @param {string} k
 * @param {any} f */
function set(m, k, f) { m[k] = f; }
`;

test.each([
  // The name only looks like that of an array, or a part of the type does.
  ['class QArray extends Q {}\n' + write('QArray'), replaced],
  [write('Array|Q'), replaced],
  [write('Q|number[]'), replaced],
  // A comment declares the name.
  ['/** @typedef {Q} Array */\n' + write('Array'), shadowed],
  [write('Array').replace('/**', '/** @template {Q} Array\n *'), shadowed],
  ["/** @import { Q as Array } from './b.js' */\n" + write('Array'), shadowed],
])('sees a write through a parameter that may be no array: %s', async (code, message) => {
  const source = `${method + code}set(Q.prototype, 'a', () => 2);`;
  expect(breaks(source)).toBe(true);
  expect(await check(source)).toEqual({ verified: [], message });
});

test.each([
  '/** @typedef {Q} Array */',
  '/** @enum {Q} */ const Array = { one: Q.prototype };',
  "const { Q: Array } = require('./b.js');",
  'const Array = Q;',
])('a local declaration may give the type of a parameter another meaning: %s', async (local) => {
  const code = `${method}function other() {\n${local}\n${write('Array')}set(Q.prototype, 'a', () => 2);\n}\nother();`;
  expect(breaks(code)).toBe(true);
  expect(await check(code)).toEqual({ verified: [], message: shadowed });
});

test.each(['Array', 'Array<number>', 'number[]', 'readonly number[]', '?Float32Array', '(Array|number[]|null)'])(
  'a write through a parameter of type %s replaces no method',
  async (type) => {
    expect(await check(method + write(type))).toEqual({ verified: ['Q.a'], message: undefined });
  },
);

const key = (declared: string) =>
  `${method}function other() {\n${declared}\n/** @param {int} k */\nfunction set(q, k) { q[k] = () => 2; }\nset(Q.prototype, 'a');\n}\nother();`;

test('a key has a numeric type only if the file does not declare the name', async () => {
  expect(await check(key(''))).toEqual({ verified: ['Q.a'], message: undefined });
  for (const [declared, message] of [
    ['/** @typedef {string} int */', 'Shadowed numeric type int is unsupported in isolated mode'],
    ["/** @enum {string} */ const int = { a: 'a' };", replaced],
  ] as const) {
    expect(breaks(key(declared))).toBe(true);
    expect(await check(key(declared))).toEqual({ verified: [], message });
  }
});

test.each([
  'function patch(q, f) { with (q) { a = f; } }\npatch(Q.prototype, () => 2);',
  'function patch(q, a) { with (q) { var a = () => 2; } }\npatch(Q.prototype);',
])('rejects a file with a with statement: %s', async (code) => {
  expect(breaks(method + code)).toBe(true);
  expect(await check(method + code)).toEqual({
    verified: [],
    message: 'A with statement may replace any declaration of the module',
  });
  const variable = 'function patch(q, f) { { let a; a = f; } }\npatch(Q.prototype, () => 2);';
  expect(await check(method + variable)).toEqual({ verified: ['Q.a'], message: undefined });
});

const entry = (code: string) => `${method}class Box {
  constructor(options) { this.x = 1; ${code} }
  put(q, f) { q[this.x] = f; }
}
`;

test.each([
  `${method}const shape = { x: 1 };\nconst cfg = JSON.parse('{"x":"a"}');\nQ.prototype[cfg.x] = () => 2;`,
  `${method}const shape = { x: 1 };\nfunction put(o, f) { const k = o.x; Q.prototype[k] = f; }\nput({ ...JSON.parse('{"x":"a"}') }, () => 2);`,
  `${entry('Object.assign(this, options);')}new Box({ x: 'a' }).put(Q.prototype, () => 2);`,
])('a property is no number because another one of its name is: %s', async (source) => {
  expect(breaks(source)).toBe(true);
  expect(await check(source)).toEqual({ verified: [], message: replaced });
});

test('a field that its class only sets to numbers is a numeric key', async () => {
  expect(await check(entry('this.x += options.length * 2;'))).toEqual({ verified: ['Q.a'], message: undefined });
});

const list = (field: string, code: string) => `class L {
  constructor() {
    ${field}
  }
  /** @returns {number}
   * @ensures Object.is(result, this.items.length) */
  n() { return this.items.length; }
}
${code}`;
const getter = '{ get length() { return Math.random(); } }';

test.each([
  ['this.items = [];', `const l = new L(); l.items = ${getter};`],
  ['this.items = [];', `function fill(data) { data.items = ${getter}; }\nfill(new L());`],
  ['this.items = [];', `class Weird { get length() { return Math.random(); } }\nnew L().items = new Weird();`],
  ['/** @type {Array<number>} */\nthis.items = [];', `new L().items = ${getter};`],
  ['/** @type {Array<L>} */\nthis.items = [];', `Object.assign(new L(), { items: ${getter} });`],
])('rejects an object in place of an array (%s %s)', async (field, code) => {
  const { verified, message } = await check(list(field, code));
  expect(verified).toEqual([]);
  expect(message).toMatch(/^Field items is (?:an array|declared as Array<\w+>) but holds /);
});

test('accepts an array, null and a value of unknown type in an array field', async () => {
  const code = 'function fill(data, value) { data.items = [1]; data.items = value; new L().items = null; }';
  expect(await check(list('this.items = [];', code))).toEqual({ verified: ['L.n'], message: undefined });
});
