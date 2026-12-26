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
  'const A = Array; A.prototype[key] = () => [];',
  'function patch(C, k, f) { C.prototype[k] = f; }\npatch(Array, key, () => []);',
  'const o = { map(C) { C.prototype[key] = () => []; } }; o.map(Array);',
  'class O { filter(C) { C.prototype[key] = () => []; } }\nnew O().filter(Array);',
  'const same = [].constructor === Array; const A = [].constructor; A.prototype[key] = () => [];',
  'const K = [].constructor; K.prototype.constructor = K; K.prototype[key] = () => [];',
  'export const q = [1, 2]; q.constructor = { [Symbol.species]: function () { return { length: 0 }; } };',
  '[1].map(function () { this.prototype[key] = () => []; }, Array);',
  `import * as L from './lib.js'; L.map(Array, (C) => { C.prototype[key] = () => []; });`,
  'new Proxy({}, { get: () => (C) => { C.prototype[key] = () => []; } }).map(Array);',
  'const A = Array.prototype.constructor || 0; A.prototype[key] = () => [];',
  'const o = { prototype: [1, 2] }; o.prototype.constructor = { [Symbol.species]: function () { return { length: 0 }; } };',
  'const { prototype: p } = Array; p[key] = () => [];',
  '[Array][0].prototype[key] = () => [];',
  'class X extends Array { static p() { return super.prototype; } }\nX.p()[key] = () => [];',
  `Reflect.get(Array, 'prototype')[key] = () => [];`,
  'const A = Array; Object.assign(A.prototype, { [key]: () => [] });',
  '[].__proto__.constructor = { [Symbol.species]: function () { return { length: 0 }; } };',
  `Object.defineProperty([].__proto__, '1', { set() {}, get() { return 9; } });`,
])('rejects an array method in a file with %s', async (patch) => {
  const { verified, messages } = await check(key + patch, 'return xs.slice();');
  expect(verified).toEqual([]);
  // A constructor of a value that is given a name is an error of its own.
  expect(messages).toMatch(/The method slice may be replaced in this file|A constructor that is taken from a value/);
});

test.each([
  '[].__proto__[Symbol.iterator] = function* () { yield 1; };',
  'const A = Array; A.prototype[Symbol.iterator] = function* () {};',
  '[].values().__proto__.next = () => ({ done: true });',
  'Object.getPrototypeOf([].values()).next = () => ({ done: true });',
])('rejects a spread in a file with %s', async (patch) => {
  const { verified, messages } = await check(patch, 'return [...xs, 1];', 'xs.length + 1');
  expect(verified).toEqual([]);
  expect(messages).toContain('The iterator of an array may be replaced in this file');
});

test.each([
  [`global['Math'].max = () => 0;`, 'Shadowed intrinsics'],
  [`const { 'Math': M } = global; M.max = () => 0;`, 'Using Math indirectly'],
  [`const { ['Math']: M } = global; M.max = () => 0;`, 'Using Math indirectly'],
  [`global.String = () => 'x';`, 'Shadowed intrinsics'],
  [`global['String'] = () => 'x';`, 'Shadowed intrinsics'],
  [`Object.defineProperty(global, 'String', { value: () => 'x' });`, 'Shadowed intrinsics'],
  [`(0, eval)('Array.prototype.slice = () => []');`, 'eval is unsupported'],
  [`const e = eval; e('Array.prototype.slice = () => []');`, 'eval is unsupported'],
  [`Function('Array.prototype.slice = () => []')();`, 'Function is unsupported'],
  [`new Function('Array.prototype.slice = () => []')();`, 'Function is unsupported'],
  [`const F = Function; F('Array.prototype.slice = () => []')();`, 'Function is unsupported'],
])('rejects a file with %s', async (patch, message) => {
  const { verified, messages } = await check(patch, 'return xs.slice();');
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

test.each([
  'const counts = {};\nexport function add(k) { counts[k] = 1; }',
  'const counts = {};\nexport class C { clone(k) { counts[k] = 1; return new this.constructor(); } }',
  'export const proto = (o) => Object.getPrototypeOf(o);',
  'const counts = {};\nexport function add(k, v) { if (v instanceof Array || Array.isArray(v)) counts[k] = Array.from(v); }',
  'export const texts = (xs) => xs.map(String).filter(Boolean);\nexport const spec = { type: Array };',
  'export class Node { link(n) { this.next = n; } }\nexport const isFunction = (f) => f instanceof Function;',
  'const o = {};\nexport function put(k, v) { o[k] = v; }\nexport const f = (a) => a.map(String).map(Number).filter(Boolean);',
  'const o = {};\nexport function put(k, v) { o[k] = v; }\nexport const n = (a) => a.constructor.name;',
  'const o = {};\nexport function put(k, v) { o[k] = v; }\nexport const same = (a, b) => a.constructor === b.constructor;',
  "const o = {};\nexport function put(k, v) { o[k] = v; }\nexport const safe = (k) => k !== '__proto__' && 'constructor' !== k;",
  `import { Function as Token } from './tokens.js';\nexport const token = () => Token;`,
])('accepts array methods and spread beside %s', async (module) => {
  expect((await check(module, 'return xs.slice();')).verified).toEqual(['copy']);
  expect((await check(module, 'return [...xs, 1];', 'xs.length + 1')).verified).toEqual(['copy']);
});
