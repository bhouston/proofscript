import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

// A `var` is accepted where it behaves like `let`, or like a constant at the top level (#547).
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-var-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
/** The files share a folder, so each check gives them names of their own. Only the first is passed to the checker. */
async function check(text: string | Record<string, string>, options = {}) {
  const run = 'r' + ++count + '-';
  const files = typeof text === 'string' ? { 'a.js': text } : text;
  for (const [name, code] of Object.entries(files))
    writeFileSync(join(dir, run + name), code.replaceAll("'./", "'./" + run));
  const path = join(dir, run + Object.keys(files)[0]!);
  const report = await verify([path], options);
  return { path, verified: report.verified.toSorted(), diagnostics: report.diagnostics };
}

const contract = (ensures: string, params = '') =>
  `/**\n${params ? ` * ${params}\n` : ''} * @returns {int}\n * @ensures ${ensures}\n */\n`;
const scan = (declaration: string) => `
/**
 * @param {readonly int[]} array
 * @returns {boolean}
 * @ensures result === array.some((x) => x < 0)
 */
export function negative(array) {
  var index = 0,
      length = array.length;
  /**
   * @invariant 0 <= index && index <= length && length === array.length && forall(0, index, (i) => array[i] >= 0)
   * @decreases length - index
   */
  while (index < length) {
    var value = ${declaration};
    if (value < 0) return true;
    index++;
  }
  return false;
}`;

test.each([
  [
    'the example of issue 547',
    contract('result === n + 1', '@param {uint8} n'),
    'n',
    'var one = 1; return n + one;',
    1,
  ],
  ['an assignment', contract('result === n + 2', '@param {uint8} n'), 'n', 'var m = n; m++; m += 1; return m;', 1],
  [
    'a counted loop',
    contract('0 <= result && result <= xs.length', '@param {readonly int[]} xs'),
    'xs',
    'for (var i = 0, n = xs.length; i < n; i++) if (xs[i] === 3) return i; return xs.length;',
    [3],
  ],
  ['a shadowing let', contract('result === 6'), '', 'var x = 6; { let x = 7; x = 8; } return x;', undefined],
  ['a block', contract('result === n', '@param {uint8} n'), 'n', 'if (n > 3) { var x = n; return x; } return n;', 5],
])('%s verifies, and a wrong contract has a counterexample', async (_, tags, params, body, input) => {
  const code = `${tags}export function f(${params}) { ${body} }`;
  const right = await check(code);
  expect(right).toMatchObject({ verified: ['f'], diagnostics: [] });
  const { f } = (await import(pathToFileURL(right.path).href)) as { f: (input: unknown) => number };
  const n = input as number;
  const xs = input as number[];
  expect(f(input)).toBe(
    { 'n + 1': n + 1, 'n + 2': n + 2, 6: 6, n }[/result === (.*)/.exec(tags)?.[1] ?? ''] ?? xs.indexOf(3),
  );
  const wrong = await check(code.replace(/@ensures .*/, '@ensures result === 250'));
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics[0]!.message).toMatch(/^Postcondition failed/);
  expect(wrong.diagnostics[0]!.counterexample).toBeDefined();
});

test('a var in a loop body has a new value in each iteration, also in a callback', async () => {
  expect(await check(scan('array[index]'))).toMatchObject({ verified: ['negative'], diagnostics: [] });
  expect((await check(scan('array[0]'))).verified).toEqual([]);
  const callback = (method: string) => `
/**
 * @param {readonly int[]} xs
 * @returns {boolean}
 * @ensures result
 */
export function f(xs) {
  for (var i = 0; i < xs.length; i++) {
    var x = xs[i];
    if (!xs.${method}((y) => y === x)) return false;
  }
  return true;
}`;
  expect(await check(callback('some'))).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect(await check(callback('every'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
});

test.each([
  ['before its declaration', 'x = 3; var x = 1; return x;', 'used before its declaration'],
  ['before its declaration in a callback', 'var b = xs.some((y) => y === x); var x = 1; return x;', 'used before its'],
  ['in its own initializer', 'var x = xs.some((y) => y === x) ? 1 : 2; return x;', 'x'],
  ['in an earlier iteration', 'var s = 0; for (var i = 0; i < 3; i++) { if (i > 0) s = x; var x = 1; } return s;', 'x'],
  ['after its block', 'if (xs.length > 0) { var x = 1; } return x;', 'x'],
  [
    'written after its block',
    'if (xs.length > 0) { var x = 1; } x = 2; return x;',
    'outside the block that declares it',
  ],
  ['without a block', 'if (xs.length > 0) var x = 1; return 1;', 'might not run'],
  ['after its loop', 'for (var x = 0; x < 3; x++) {} return x;', 'outside the block that declares it'],
  [
    'without a value',
    'for (var i = 0; i < 3; i++) { var x; if (i === 0) x = 1; } return 1;',
    'Expected local with init',
  ],
  ['declared twice', 'var x = 1; var x = 2; return x;', 'The var x is declared again'],
  ['in two loops', 'for (var x = 0; x < 3; x++) {} for (var x = 0; x < 3; x++) {} return 1;', 'is declared again'],
  ['named like a parameter', 'var xs = xs; return 1;', 'The var xs is declared again'],
  ['named arguments', 'var arguments = 1; return 1;', "Invalid use of 'arguments'"],
  ['with a nested function', 'var x = 1; function g() { return x; } return 1;', 'Unsupported statement'],
  ['named like a nested function', 'var x = 1; function x() {} return 1;', "Duplicate identifier 'x'"],
  ['in a closure', 'var x = 1; const g = () => x; return g();', 'Unsupported expression: ArrowFunction'],
  ['in for...of', 'for (var x of xs) {} return 1;', 'Expected for (const x of xs)'],
  [
    'in a callback',
    'return xs.some((y) => { var z = y; return z === 1; }) ? 1 : 2;',
    'Array callbacks support only const',
  ],
])('rejects a var %s', async (_, body, message) => {
  const { verified, diagnostics } = await check(
    `${contract('true', '@param {readonly int[]} xs')}export function f(xs) { ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(diagnostics[0]!.message).toContain(message);
});

test('a contract cannot mean a var of the body', async () => {
  const code = `const MAX = 5;\n${contract('result === MAX')}export function f() { var MAX = 6; return MAX; }`;
  expect(await check(code)).toMatchObject({
    verified: [],
    diagnostics: [{ message: expect.stringContaining('The var MAX is used outside') }],
  });
});

const five = contract('result === 5') + 'export function f() { return MAX; }\n';
test.each([
  ['before the function', 'var MAX = 5;\n' + five],
  ['after the function', five + 'var MAX = 5;'],
  ['exported', 'export var MAX = 5;\n' + five],
  ['with other declarators', 'var A = 2, B = A + 1, MAX = A + B;\n' + five],
  ['typed', '/** @type {number} */\nvar MAX = 5;\n' + five],
  ['with other uses', 'var MAX = 5;\n' + five + 'export function g() { let MAX = 1; MAX = 2; return -MAX; }'],
])('a top-level var %s is a constant', async (_, code) => {
  const right = await check(code);
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('f');
  expect(((await import(pathToFileURL(right.path).href)) as { f(): number }).f()).toBe(5);
  const wrong = await check(code.replace('result === 5', 'result === 6'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test.each([
  'MAX = 6',
  'MAX++',
  '--MAX',
  'MAX += 1',
  'MAX ??= 6',
  '(MAX) = 6',
  '[MAX] = [6]',
  '[[MAX]] = [[6]]',
  '({ MAX } = { MAX: 6 })',
  '({ MAX = 6 } = {})',
  '({ a: [MAX = 1] } = { a: [6] })',
  'for (MAX of [6]) {}',
  'for ([MAX] of [[6]]) {}',
])('a top-level var that an unchecked function writes with %s is no constant', async (write) => {
  for (const declaration of ['var MAX = 5;\n', 'export var MAX = 5;\n']) {
    const { verified, diagnostics } = await check(`${declaration}${five}export function g() { ${write}; }`);
    expect(verified).toEqual([]);
    expect(diagnostics[0]!.message).toBe('The top-level var MAX is assigned again, so it is no constant');
  }
});

test.each<[string, string | Record<string, string>, string]>([
  ['that eval can write', `var MAX = 5;\n${five}export function g() { eval('MAX = 6'); }`, 'eval could assign'],
  ['declared twice', 'var MAX = 5;\nvar MAX = 5;\n' + five, 'The var MAX is declared again'],
  ['declared again in a block', `var MAX = 5;\n${five}if (true) { var MAX = 6; }`, 'The var MAX is declared again'],
  ['declared again by a loop', `var MAX = 5;\n${five}for (var MAX of [6]) {}`, 'The var MAX is declared again'],
  ['in a pattern', 'var { MAX } = { MAX: 5 };\n' + five, 'MAX is a module constant whose value is unknown here'],
  ['of a script', ('var MAX = 5;\n' + five).replace('export ', ''), 'can run as a script'],
  [
    'behind a default export that runs',
    'export default f();\nvar MAX = 5;\n' + five,
    'Code before the top-level var MAX',
  ],
  [
    'behind a class that runs a function',
    'export class A { static y = Object.values({ f }).map((g) => g()); }\nvar MAX = 5;\n' + five,
    'Code before the top-level var MAX',
  ],
  [
    'of a module that needs itself',
    {
      'a.js': "import { g } from './b.js';\nvar MAX = 5;\n" + five,
      'b.js': "export { f as g } from './c.js';",
      'c.js': "export * from './a.js';",
    },
    'or a module that imports it back',
  ],
  [
    'of another file that writes it',
    {
      'a.js': "import { MAX } from './b.js';\n" + five,
      'b.js': 'export var MAX = 5;\nexport function set() { MAX = 6; }',
    },
    'The top-level var MAX is assigned again',
  ],
  [
    'with a cast in the write',
    {
      'a.ts':
        'var MAX = 5;\n/** @ensures result === 5 */\nexport function f(): number { return MAX; }\nexport function g(): void { (MAX as number) = 6; }',
    },
    'is assigned again',
  ],
  [
    'of a native module',
    { 'a.rts': 'var MAX = 5;\nexport function f(a: int): int\n  ensures(result === a);\n{ return a; }' },
    'Only top-level const',
  ],
])('rejects a top-level var %s', async (_, files, message) => {
  const { verified, diagnostics } = await check(files);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
});

test('an import cycle reads a top-level var before it has a value', async () => {
  const { path } = await check({
    'a.js': "import { early } from './b.js';\nconsole.log(early);\nvar MAX = 5;\nexport function f() { return MAX; }",
    'b.js': "import { f } from './a.js';\nexport const early = f();",
  });
  expect(execFileSync(process.execPath, [path], { encoding: 'utf8' })).toBe('undefined\n');
});

// Node runs this package while it loads a.mjs, which the declaration file does not show.
test('a package can import the file that imports it', async () => {
  const dep = join(dir, 'node_modules/dep');
  mkdirSync(dep, { recursive: true });
  writeFileSync(
    join(dep, 'package.json'),
    '{ "name": "dep", "type": "module", "main": "index.js", "types": "index.d.ts" }',
  );
  writeFileSync(join(dep, 'index.d.ts'), 'export declare const early: number;');
  const main = `import { early } from 'dep';\nexport const seen = early;\nvar MAX = 5;\n${five}`;
  const direct = await check({ 'a.mjs': main });
  writeFileSync(
    join(dep, 'index.js'),
    `import { f } from '${pathToFileURL(direct.path).href}';\nexport const early = f();`,
  );
  const run = `import { seen } from '${pathToFileURL(direct.path).href}'; console.log(seen);`;
  expect(execFileSync(process.execPath, ['--input-type=module', '-e', run], { encoding: 'utf8' })).toBe('undefined\n');
  const indirect = await check({
    'a.js': "import { g } from './b.js';\nvar MAX = 5;\n" + five,
    'b.js': "import { early } from 'dep';\nexport const g = early;",
  });
  for (const { verified, diagnostics } of [direct, indirect]) {
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('This file imports a package'));
  }
});

test.each<[string, string, Record<string, string>]>([
  ['nothing', '', {}],
  ['a relative file', "import { g } from './b.js';\n", { 'b.js': 'export const g = 1;' }],
  ['a node: module', "import { sep } from 'node:path';\n", {}],
  ['nothing, below a comment with the word require,', '// Callers require (at least) one item.\n', {}],
])('a module that imports %s can have a top-level var', async (_, imports, others) => {
  const files = { 'a.js': `${imports}var MAX = 5;\n${five}`, ...others };
  expect(await check(files, { compilerOptions: { types: ['node'] } })).toMatchObject({
    verified: ['f'],
    diagnostics: [],
  });
});

test('require under another name can load the file again', async () => {
  const files = {
    'a.js': `import { g } from './b.js';\nvar MAX = 5;\n${five}`,
    'b.js': 'const load = require;\nexport const g = 1;',
  };
  const { verified, diagnostics } = await check(files, { compilerOptions: { types: ['node'] } });
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('This file imports a package'));
});

test('a write with a Unicode escape in either name is a write', async () => {
  for (const [name, written] of [
    ['\\u0061bc', 'abc'],
    ['abc', '\\u0061bc'],
  ]) {
    const file = (body: string) => `export var ${name} = 5;
${contract('result === 5')}export function f() { return abc; }
export class A {
  /** @ensures this.x === 5 */
  set() { this.x = abc; return this; }
}
export function bump() { ${body} }`;
    expect(await check(file(`return ${written};`))).toMatchObject({
      verified: ['A.set', 'bump', 'f'],
      diagnostics: [],
    });
    expect((await check(file(`${written} = 2;`))).verified).toEqual([]);
    const method = (body: string) => file(body).replace(/\/\*\*\n[^]*(?=export class)/, '');
    expect((await check(method(`return ${written};`), { isolated: true })).verified).toContain('A.set');
    expect((await check(method(`${written} = 2;`), { isolated: true })).verified).not.toContain('A.set');
    const local = (last: string) => `${contract('true', '@param {boolean} c')}export function f(c) {
  if (c) { var ${name} = 5; return ${written}; }
  return ${last};
}`;
    expect(await check(local('1'))).toMatchObject({ verified: ['f'], diagnostics: [] });
    expect((await check(local(written))).verified).toEqual([]);
  }
});

const typed = '/** @ensures result === 5 */\nfunction f(): number { return MAX; }\n';
test.each([
  ["import type { T } from './b.js';", false],
  ["import { type T } from './b.js';", false],
  ["import { T } from './b.js';", false],
  ["export type { T } from './b.js';", false],
  ['export interface T { x: number }', false],
  ['export type T = number;', false],
  ['export declare const T: number;', false],
  ['interface T { x: number }\nexport { T };', false],
  ['export {};', false],
  ['export const T = 1;', true],
  ['export { f };', true],
  ['export default f;', true],
])('a TypeScript file with %s stays a module: %s', async (line, stays) => {
  const files = { 'a.ts': `${line}\nvar MAX = 5;\n${typed}`, 'b.ts': 'export interface T { x: number }' };
  const { verified, diagnostics } = await check(files);
  if (stays) expect({ verified, diagnostics }).toEqual({ verified: ['f'], diagnostics: [] });
  else {
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('can run as a script'));
  }
});

test('an imported var is a constant of a module without a cycle', async () => {
  const files = { 'a.js': "import { MAX } from './b.js';\n" + five, 'b.js': 'export var MAX = 5;' };
  expect(await check(files)).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await check({ ...files, 'b.js': 'export var MAX = 6;' })).verified).toEqual([]);
});

test('isolated functions accept a local var, but no top-level one', async () => {
  const local = contract('result === 6') + 'export function f() { var x = 6; return x; }';
  expect(await check(local, { isolated: true })).toMatchObject({ verified: ['f'], diagnostics: [] });
  const top = await check('var MAX = 5;\n' + five, { isolated: true });
  expect(top).toMatchObject({ verified: [], diagnostics: [{ message: "TS2304 Cannot find name 'MAX'." }] });
});

test('methods follow the same rules', async () => {
  const method = (body: string, more = '') => `var MAX = 5;
export class A {
  /**
   * @param {boolean} c
   * @ensures this.x === 5
   */
  set(c) { ${body} return this; }
  ${more}
}`;
  const ok = 'var v = MAX; for (var i = 0; i < 3; i++) { this.x = v; } this.x = v;';
  expect(await check(method(ok))).toMatchObject({ verified: ['A.set'], diagnostics: [] });
  expect(await check(method(ok + ' v = 6; this.x = v;'))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
  // The checker of a class does not follow imports, so it cannot rule out a cycle.
  const importing = { 'a.js': "import { g } from './b.js';\n" + method(ok), 'b.js': 'export const g = 1;' };
  expect((await check(importing)).diagnostics[0]!.message).toBe("Unknown or unsupported variable 'MAX'");
  expect((await check("import { sep } from 'node:path';\n" + method(ok))).verified).toEqual(['A.set']);
  const reassigned = await check(method(ok, 'other() { MAX = 6; }'));
  expect(reassigned.verified).toEqual([]);
  // `i` is undefined if the loop did not run.
  for (const isolated of [false, true]) {
    const after = await check(method('if (c) { for (var i = 0; i < 5; i++) {} } this.x = i;'), { isolated });
    expect(after.verified).toEqual([]);
    expect(after.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('outside the block'));
  }
});
