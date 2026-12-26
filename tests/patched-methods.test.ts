import { execFileSync } from 'node:child_process';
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

const shadowed = expect.stringContaining('Shadowed intrinsics are unsupported');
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

test.each([
  ["const p = new Object(Q.prototype);\nfor (const k of ['a']) p[k] = () => 2;", replaced],
  ["let m = [];\n(m) = Q.prototype;\nfor (const k of ['a']) m[k] = () => 2;", replaced],
  ["let m = [];\n[(m)] = [Q.prototype];\nfor (const k of ['a']) m[k] = () => 2;", replaced],
  ["let k = 0;\n(k) = 'a';\nQ.prototype[k] = () => 2;", replaced],
  ['\\u004fbject.assign(Q.prototype, { a: () => 2 });', 'Q.a may be replaced: a.js writes a property a'],
  ["\\u0052eflect.set(Q.prototype, 'a', () => 2);", 'Q.a may be replaced: a.js writes a property a'],
])('sees the object, the key or the call behind another spelling: %s', async (code, message) => {
  expect(breaks(method + code)).toBe(true);
  expect(await check(method + code)).toEqual({ verified: [], message });
});

test.each([
  "const p = new Object();\nfor (const k of ['a']) p[k] = () => 2;",
  "let m = [];\n(m) = [1];\nfor (const k of ['a']) m[k] = () => 2;",
  'let k = 0;\n(k) = 1;\nQ.prototype[k] = () => 2;',
  '\\u004fbject.assign({}, { a: () => 2 });',
])('accepts the same spelling where it replaces no method: %s', async (code) => {
  expect(await check(method + code)).toEqual({ verified: ['Q.a'], message: undefined });
});

test.each([
  '/** @enum {Q} */\nexports.Array = { one: Q.prototype };',
  '/** @enum {Q} */\nmodule.exports.Array = { one: Q.prototype };',
  '/** @typedef {Q} */\nexports.Array;',
])('a comment can take the name of a type from the code below it: %s', async (code) => {
  const source = `const module = { exports: {} }, { exports } = module;\n${method + code}\n${write('Array')}`;
  const patch = "set(Q.prototype, 'a', () => 2);";
  expect(breaks(source + patch)).toBe(true);
  expect(await check(`${method + code}\n${write('Array')}${patch}`)).toEqual({ verified: [], message: shadowed });
  const kind = `${method + code.replace('.Array', '.Kind')}\n${write('Array')}`;
  expect(await check(kind)).toEqual({ verified: ['Q.a'], message: undefined });
});

test.each(['/** @enum {string} */\nexports.int = { a: "a" };', '/** @typedef {string} */\nfunction int() {}'])(
  'a comment can take the name of a numeric type from the code below it: %s',
  async (code) => {
    const m =
      '\n/** @param {int} n\n * @returns {boolean}\n * @ensures result === true */\nfunction m(n) { return Number.isInteger(n); }';
    expect(await check(code + m)).toEqual({
      verified: [],
      message: 'Shadowed numeric type int is unsupported in isolated mode',
    });
    expect(await check(code.replace('int', 'Kind') + m)).toEqual({ verified: ['m'], message: undefined });
  },
);

const key = (declared: string) =>
  `${method}function other() {\n${declared}\n/** @param {int} k */\nfunction set(q, k) { q[k] = () => 2; }\nset(Q.prototype, 'a');\n}\nother();`;

test('a key has a numeric type only if the file does not declare the name', async () => {
  expect(await check(key(''))).toEqual({ verified: ['Q.a'], message: undefined });
  for (const declared of ['/** @typedef {string} int */', "/** @enum {string} */ const int = { a: 'a' };"]) {
    expect(breaks(key(declared))).toBe(true);
    expect(await check(key(declared))).toEqual({
      verified: [],
      message: 'Shadowed numeric type int is unsupported in isolated mode',
    });
  }
});

test.each([
  'function patch(q, f) { with (q) { a = f; } }\npatch(Q.prototype, () => 2);',
  'function patch(q, a) { with (q) { var a = () => 2; } }\npatch(Q.prototype);',
])('rejects a file with a with statement: %s', async (code) => {
  expect(breaks(method + code)).toBe(true);
  expect(await check(method + code)).toEqual({
    verified: [],
    message:
      'with is unsupported, because any name in it may be a field of the object. Write the object before each field, as in p.x',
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
  ['this.items = [];', `Object . assign(new L(), { items: ${getter} });`],
  ['this.items = [];', `Reflect.set(new L(), 'items', ${getter});`],
  ['this.items = [];', `Reflect.set({}, 'items', ${getter}, new L());`],
  ['/** @type {Array<number>} */\nthis.items = [];', `Reflect.set(new L(), 'items', ${getter});`],
  ['this.items = [];', `new L().items = new (class { get length() { return Math.random(); } })();`],
  ['this.items = [];', `const W = class { get length() { return 1; } }; new L().items = new W();`],
  ['this.items = [];', `function make() { class W { get length() { return 1; } } new L().items = new W(); }`],
  // A local name of a built-in can be that of any class.
  ['this.items = [];', 'function make(Array) { new L().items = new Array(); }'],
  ['this.items = [];', 'function make(Map) { new L().items = new Map() || null; }'],
  ['this.items = [];', 'function make(Array) { new L().items = Array.of(1); }'],
])('rejects an object in place of an array (%s %s)', async (field, code) => {
  const { verified, message } = await check(list(field, code));
  expect(verified).toEqual([]);
  expect(message).toMatch(/^Field items is (?:an array|declared as Array<\w+>) but holds /);
});

test.each([
  `[l.items] = [${getter}];`,
  `[l.items = []] = [${getter}];`,
  `[(l.items)] = [${getter}];`,
  `({ items: l.items } = { items: ${getter} });`,
  `({ ...l.items } = ${getter});`,
  `for (l.items of [${getter}]);`,
])('rejects a pattern or a loop that gives an array field its value: %s', async (code) => {
  expect(await check(list('this.items = [];', `const l = new L();\n${code}`))).toEqual({
    verified: [],
    message: 'Field items is an array, but a pattern or a loop also gives it a value. Assign the value directly',
  });
  const other = code.replaceAll('l.items', 'l.other');
  expect(await check(list('this.items = [];', `const l = new L();\n${other}`))).toEqual({
    verified: ['L.n'],
    message: undefined,
  });
});

test('accepts an array that a call stores, and a built-in whose name another function uses', async () => {
  const code = `function other(Array) {}
const l = new L();
l.items = new Array();
Reflect.set(l, 'items', [1]);
Object . assign(l, { items: [2] });
l.other = new (class {})();
const copy = [l.items];
for (const x of l.items);`;
  expect(await check(list('this.items = [];', code))).toEqual({ verified: ['L.n'], message: undefined });
});

test('accepts an array, null and a value of unknown type in an array field', async () => {
  const code = 'function fill(data, value) { data.items = [1]; data.items = value; new L().items = null; }';
  expect(await check(list('this.items = [];', code))).toEqual({ verified: ['L.n'], message: undefined });
});

const text = `/** @param {int} n
 * @returns {string}
 * @requires n === 7
 * @ensures result === "7" */
function m(n) { return String(n); }
`;
const integer = `/** @param {number} n
 * @returns {boolean}
 * @ensures result === Number.isInteger(n) */
function m(n) { return Number.isInteger(n); }
`;
/** The result of the function after the program has run as a script. */
function run(source: string, call: string) {
  const names = 'var window = this, self = this, global = this, frames = this;';
  return runInNewContext(`${names}\n${source}\n${call}`) as unknown;
}
const renamed = 'A built-in may be replaced through another name of the global object';

test.each([
  ['this.String = () => "x";', shadowed],
  ['window.String = () => "x";', shadowed],
  ['self["String"] = () => "x";', shadowed],
  ['frames.String = () => "x";', shadowed],
  ['const w = window; w.String = () => "x";', shadowed],
  ['(function () { return this; })().String = () => "x";', shadowed],
  ['function patch(o) { o.String = () => "x"; }\npatch(this);', shadowed],
  ['Object.assign(frames, { String: () => "x" });', shadowed],
  ['Object.defineProperties(self, { String: { value: () => "x" } });', shadowed],
  ['Reflect.set(frames, "String", () => "x");', shadowed],
  ['frames.__defineGetter__("String", () => () => "x");', shadowed],
  ['for (const k of ["String"]) this[k] = () => "x";', renamed],
  ['function patch(o, k) { o[k] = () => "x"; }\npatch(window, "String");', renamed],
  // A property, or a name in another scope, says nothing about the global object.
  ['const options = { window: {} };\nwindow.String = () => "x";', shadowed],
  ['const options = { window: {} };\nObject.assign(window, { String: () => "x" });', shadowed],
  ['const options = { window: {} };\nfor (const k of ["String"]) window[k] = () => "x";', renamed],
  ['class Env { self = {}; }\nwindow.self.String = () => "x";', shadowed],
  ['function other() { const window = {}; }\nwindow.String = () => "x";', shadowed],
  ['function other(self) {}\nfunction patch(o, k) { o[k] = () => "x"; }\npatch(self, "String");', renamed],
  ['var window = window;\nwindow.String = () => "x";', shadowed],
  ['var window = window || {};\nfunction patch(o, k) { o[k] = () => "x"; }\npatch(window, "String");', renamed],
  ['const { window: w } = window.self;\nfor (const k of ["String"]) w[k] = () => "x";', renamed],
  ['class C { #m = window; set(f) { this.#m.String = f; } }\nnew C().set(() => "x");', shadowed],
  ['const w = new Object(window);\nw.String = () => "x";', shadowed],
  ['let w = {};\n(w) = window;\nw.String = () => "x";', shadowed],
  ['\\u004fbject.assign(window, { String: () => "x" });', shadowed],
  ['const get = () => this; const k = ["String"]; get()[k[0]] = () => "x";', renamed],
])('sees a built-in replaced through the global object: %s', async (code, message) => {
  expect(run(text + code, 'm(7)')).toBe('x');
  expect(await check(text + code)).toEqual({ verified: [], message });
});

test.each([
  ['frames.Number.isInteger = () => true;', shadowed],
  ['const options = { window: {} };\nwindow.Number.isInteger = () => true;', shadowed],
  ['const w = window; const N = w.Number; N.isInteger = () => true;', renamed],
])('sees a member of a built-in replaced through the global object: %s', async (code, message) => {
  expect(run(integer + code, 'm(NaN)')).toBe(true);
  expect(await check(integer + code)).toEqual({ verified: [], message });
});

test.each([
  'exports.Map = 1; module.exports.Set = 2;',
  'class Types { constructor() { this.String = 1; } }',
  'const names = {}; names.String = 1;',
  'const w = window; w.title = "x";',
  'function count(list, k) { list[k] = window.innerWidth; }',
  'const kind = Token.Number; if (typeof window !== "undefined") start();',
  'function Point(o) { for (const k in o) this[k] = o[k]; }',
  'var parent = 1; function put(o, k) { o[k] = parent; }',
  'const options = { window: {} }; options.window.String = 1;',
  'function other(k) { const window = {}; window.String = 1; window[k] = 2; }',
  'function other(node, cache, k) { const { parent: p, top: t } = node; cache[k] = p + t; }',
  'class C { #m = {}; #list = []; #n = 0; set(k, v) { this.#m.String = v; this.#m[k] = v; this.#list[this.#n] = v; } }',
  'const w = new Object(); w.String = 1;',
  'let w = {}; (w) = {}; w.String = 1;',
  '\\u004fbject.assign({}, { String: 1 });',
  'function wrap(f, list, k) { list[k] = 1; return f.apply(this, list); }',
])('accepts a file that does not replace a built-in: %s', async (code) => {
  expect(await check(text + code)).toEqual({ verified: ['m'], message: undefined });
});

test.each([
  'function other(context, f) { var Array = context.Array; String.prototype.at = f; }',
  'function other(context, f) { var Array = context.Array; String = f; }',
  'function other(f, Array = (String = f)) {}',
  'function other(f) { var undefined = (window.String = f); }',
])('a local name of one built-in does not hide a write to another: %s', async (code) => {
  expect(await check(text + code)).toEqual({ verified: [], message: shadowed });
});

test.each(['Q.prototype.a as any', 'Q.prototype.a satisfies any', '<any>Q.prototype.a'])(
  'sees a write to a method behind a type: %s',
  async (target) => {
    const file = join(dir, `${++index}.ts`);
    const source = 'export class Q {\n  /** @ensures result === 1 */\n  a(): number { return 1; }\n}\n';
    writeFileSync(file, `${source}(${target}) = () => 2;`);
    expect((await verify([file])).verified).toEqual([]);
    writeFileSync(file, source);
    expect((await verify([file])).verified).toEqual(['Q.a']);
  },
);

// In a script, `var` does not replace a property that the global object has already.
test.each([
  "if (typeof global === 'undefined') { var global = {}; }",
  'var global; if (!global) global = {};',
  'var global; global ||= {};',
])('sees a write to the global object that a var names: %s', async (declaration) => {
  const text = `/** @param {string} s
 * @returns {boolean}
 * @ensures result === true */
function same(s) { return String(s) === s; }
`;
  const source = `${text}${declaration}\nglobal.String = () => 'x';`;
  expect(execFileSync(process.execPath, ['-e', `${source}\nconsole.log(same('a'));`], { encoding: 'utf8' })).toBe(
    'false\n',
  );
  expect(await check(source)).toEqual({ verified: [], message: shadowed });
  // The var of a function is a new variable.
  const local = `${text}function other() { var global = {}; global.String = () => 'x'; }`;
  expect(await check(local)).toEqual({ verified: ['same'], message: undefined });
});

test.each([
  'function find(rows) { top: for (const row of rows) { for (const x of row) if (x) continue top; } }',
  'function other() {}\nexport { other as top };',
  "export { parent } from './tree.js';",
])('a label or the name of an export is no use of the global object: %s', async (code) => {
  const source = `${method}${code}\nconst list = {};\nfor (const k of ['a']) list[k] = 1;`;
  expect(await check(source)).toEqual({ verified: ['Q.a'], message: undefined });
});
