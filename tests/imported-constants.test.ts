import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

const root = mkdtempSync(join(tmpdir(), 'rattlescript-constants-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
writeFileSync(join(root, 'package.json'), '{"type":"module"}');
let count = 0;
type Files = Record<string, string>;
/** The files share a folder, so each check gives them names of their own. */
async function check(files: Files, options = {}) {
  const run = 'r' + ++count + '-';
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(root, run + name), text.replaceAll("'./", "'./" + run));
  const path = join(root, run + Object.keys(files)[0]!);
  const report = await verify([path], options);
  return { path, verified: report.verified.toSorted(), messages: report.diagnostics.map((d) => d.message) };
}

const example = `import { minutesInHour } from './b.js';

/** @ensures Number.isNaN(hours) || result === hours * 60 */
export function toMinutes(hours: number): number {
  return hours * minutesInHour;
}`;
test('the example of issue 386', async () => {
  const files = { 'a.ts': example, 'b.ts': 'export const minutesInHour = 60;' };
  expect(await check(files)).toMatchObject({ verified: ['toMinutes'], messages: [] });
  const wrong = await check({ ...files, 'b.ts': 'export const minutesInHour = 61;' });
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

// Each expression has the value 2 in Node.js. `one` differs, so a name matched to the wrong constant is a false proof.
const lib = 'export const one = 1;\nexport const two = 2;\n';
test.each<[string, string, string, Files]>([
  ['a renamed import', "import { two as one } from './lib.js';", 'one', {}],
  ['a namespace', "import * as m from './lib.js';", 'm.two', {}],
  ['a namespace called Math', "import * as Math from './a.js';", 'Math.PI', { 'a.js': 'export const PI = 2;' }],
  [
    'a namespace called Number',
    "import * as Number from './a.js';",
    'Number.MAX_SAFE_INTEGER',
    { 'a.js': 'export const MAX_SAFE_INTEGER = 2;' },
  ],
  ['a constant called NaN', "import { NaN } from './a.js';", 'NaN', { 'a.js': 'export const NaN = 2;' }],
  ['a default export', "import g from './a.js';", 'g', { 'a.js': lib + 'export default two;' }],
  ['a renamed export', "import { one } from './a.js';", 'one', { 'a.js': 'const x = 2;\nexport { x as one };' }],
  [
    'swapped re-exports',
    "import { one } from './a.js';",
    'one',
    { 'a.js': "export { two as one, one as two } from './lib.js';" },
  ],
  ['export *', "import { two } from './a.js';", 'two', { 'a.js': "export * from './lib.js';" }],
  [
    'a local export that hides one of export *',
    "import { one } from './a.js';",
    'one',
    { 'a.js': "export * from './lib.js';\nexport const one = 2;" },
  ],
  [
    'a namespace in a namespace',
    "import * as m from './a.js';",
    'm.ns.two',
    { 'a.js': "export * as ns from './lib.js';" },
  ],
  [
    'a constant of constants',
    "import { x } from './a.js';",
    'x',
    { 'a.js': 'const y = 0.5;\nexport const x = y * 4;' },
  ],
  ['a string', "import { s } from './a.js';", 's.length', { 'a.js': "export const s = 'ab';" }],
  ['a string of a namespace', "import * as m from './a.js';", 'm.s.length', { 'a.js': "export const s = 'ab';" }],
  ['a boolean', "import { on } from './a.js';", 'on ? 2 : 1', { 'a.js': 'export const on = !false;' }],
  ['a bigint', "import { b } from './a.js';", 'b === 3n ? 2 : 1', { 'a.js': 'export const b = 3n;' }],
  [
    'rounding',
    "import { x } from './a.js';",
    'x === 0.30000000000000004 ? 2 : 1',
    { 'a.js': 'export const x = 0.1 + 0.2;' },
  ],
  ['negative zero', "import { z } from './a.js';", 'Object.is(z, 0) ? 1 : 2', { 'a.js': 'export const z = -0;' }],
  // The modules import each other, but no function runs before both are ready.
  [
    'modules that import each other',
    "import { x } from './a.js';",
    'x',
    { 'a.js': "import { f } from './main.js';\nexport const x = 2;\nexport const g = () => f();" },
  ],
])('%s has the value of the constant', async (_, imports, value, files) => {
  const run = (result: number) =>
    check({
      'main.js': `${imports}\n/** @returns {number} @ensures result === ${result} */\nexport function f() { return ${value}; }`,
      'lib.js': lib,
      ...files,
    });
  const right = await run(2);
  expect(right.messages).toEqual([]);
  expect(right.verified).toContain('f');
  expect((await import(pathToFileURL(right.path).href)).f()).toBe(2);
  const wrong = await run(1);
  expect(wrong.messages).toContain('Postcondition failed');
  expect(wrong.verified).not.toContain('f');
});

test('contracts, defaults and records can use an imported constant', async () => {
  const main = `import { LIMIT } from './b.js';
import * as m from './b.js';
/** @requires 0 <= x && x <= LIMIT\n * @ensures result <= m.LIMIT + 1 */
export function next(x: number): number { return x + 1; }
/** @ensures Object.is(result, x) */
export function pick(x: number = LIMIT): number { return x; }
/** @ensures result === 10 */
export function call(): number { return pick(m.LIMIT); }
/** @ensures result.LIMIT === 10 */
export function box(): { readonly LIMIT: number } { return { LIMIT }; }
export function member(x: number = m.LIMIT): number { return x; }`;
  const b = { 'b.ts': 'export const LIMIT = 10;' };
  const right = await check({ 'a.ts': main, ...b });
  expect(right).toMatchObject({ verified: ['box', 'call', 'member', 'next', 'pick'], messages: [] });
  const wrong = main.replace('result <= m.LIMIT + 1', 'result <= m.LIMIT').replace('LIMIT === 10', 'LIMIT === 9');
  expect((await check({ 'a.ts': wrong, ...b })).verified).toEqual(['call', 'member', 'pick']);
});

test('a parameter or local hides an imported constant', async () => {
  const main = (ensures: string) => `import { LIMIT } from './b.js';
/** @ensures ${ensures} */
export function f(LIMIT: number): boolean { return LIMIT === 10; }
/** @ensures result === 3 */
export function g(): number { const LIMIT = 3; return LIMIT; }
export const use = (): number => LIMIT;`;
  const b = { 'b.ts': 'export const LIMIT = 10;' };
  expect(await check({ 'a.ts': main('true'), ...b })).toMatchObject({ verified: ['f', 'g', 'use'], messages: [] });
  expect(await check({ 'a.ts': main('result'), ...b })).toMatchObject({
    verified: ['g', 'use'],
    messages: ['Postcondition failed'],
  });
});

test('safe-integer mode checks the value of a constant', async () => {
  const main = "import { x } from './b.js';\nexport function f(): number { return x; }";
  const run = async (value: string) =>
    (await check({ 'a.ts': main, 'b.ts': `export const x = ${value};` }, { numericMode: 'safe-integer' })).verified;
  expect(await run('60')).toEqual(['f']);
  expect(await run('0.5')).toEqual([]);
});

const unknown = 'x is an imported constant whose value is unknown here. Initialize it with literals';
test.each([
  ['a let', 'export let x = 2;', 'x is an imported variable that can change. Declare it with const'],
  [
    'a let that changes',
    'export let x = 2;\nexport function set(): void { x = 3; }',
    'x is an imported variable that can change',
  ],
  ['a default export of a let', 'let x = 2;\nexport default x;\nexport { x };', 'x is an imported variable that can'],
  ['a call', 'export const x = Date.now();', unknown],
  ['a random number', 'export const x = Math.random();', unknown],
  ['an approximate function', 'export const x = Math.pow(10, 8);', unknown],
  ['a destructured value', 'export const [x] = [2];', unknown],
  ['a conversion', "export const x = parseInt('2');", unknown],
  ['an enum', 'export enum x { A = 2 }', 'Import must resolve to a supplied function declaration or constant'],
])('%s is rejected', async (_, declaration, message) => {
  const main = (value: string) =>
    `import { x } from './b.js';\nimport * as m from './b.js';\nexport function f(): number { return Number(${value}); }`;
  for (const value of ['x', 'm.x']) {
    const report = await check({ 'a.ts': main(value), 'b.ts': declaration });
    expect(report.verified).not.toContain('f');
    expect(report.messages.join('\n')).toContain(message.replace(/^x/, value));
  }
});

// With a cycle, `late` would be read before it is ready.
test('a constant cannot be initialized with an imported one', async () => {
  const main = "import { late } from './b.js';\nexport const early = 1;\nexport function f(): number { return late; }";
  for (const value of ['early', 'm.early', '-early']) {
    const b = `import { early } from './a.js';\nimport * as m from './a.js';\nexport const late = ${value};`;
    const report = await check({ 'a.ts': main, 'b.ts': b });
    expect(report.verified).toEqual([]);
    expect(report.messages.join('\n')).toContain('earlier constants of the same file');
  }
});

test('a value with the type of a module is not the module', async () => {
  const main = `import * as m from './b.js';
/** @ensures result === 2 */
export function f(x: typeof m): number { return x.two; }`;
  expect((await check({ 'a.ts': main, 'b.ts': 'export const two = 2;' })).verified).toEqual([]);
});
