import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { type Options, verifyWithAssumptions, verifyWithTests } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-routing-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
let count = 0;

async function check(files: Record<string, string>, options?: Options) {
  const root = join(directory, String(count++));
  const paths = Object.entries(files).map(([name, text]) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  });
  const { verified, diagnostics, assumptions } = await verifyWithAssumptions(paths, options);
  // Only a method that is lowered from its source has a parameter for the receiver itself.
  const direct = assumptions
    .filter(({ parameters }) => parameters.some((p) => p.name === 'this' && p.sort === 'object'))
    .map(({ name }) => name);
  return { verified, messages: diagnostics.map((d) => d.message), direct, assumptions };
}

const cls = (...members: string[]) => ({ 'c.ts': `export class C {\nn: number = 1;\n${members.join('\n')}\n}\n` });

test('lowers each supported method from its source and leaves the others to the rewriters', async () => {
  const result = await check(
    cls(
      '/** @returns {void}\n * @ensures this.n === 2 */\nset(): void { this.n = 2; }',
      '/** @requires this.n >= 0\n * @ensures result >= 0 */\nroot(): number { return Math.sqrt(this.n); }',
    ),
  );
  expect(result).toMatchObject({ verified: ['C.set', 'C.root'], messages: [], direct: ['C.set'] });
  // The pack states the precondition of an executable call.
  expect((await check(cls('/** @ensures true */\nroot(): number { return Math.sqrt(this.n); }'))).verified).toEqual([]);
});

test('does not try the rewriters after a failed proof', async () => {
  const { verified, messages } = await check(cls('/** @ensures this.n === 3 */\nset(): void { this.n = 2; }'));
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Postcondition failed']);
});

test('records the declarations that a method trusts through a callee', async () => {
  const floor = 'low(): number { return Math.floor(this.n); }';
  const get = '/** @ensures Object.is(result, Math.floor(this.n)) */\nget(): number { return this.low(); }';
  const { direct, assumptions } = await check(cls(floor, get));
  expect(direct).toEqual(['C.get']);
  expect(assumptions[0]!.callees).toEqual([]);
  expect(assumptions[0]!.trusted.map((t) => t.name)).toEqual(['Math.floor']);
});

test('keeps callees apart in two files with a class of one name', async () => {
  const get = '/** @ensures result === 5 */\nget(): number { return this.five(); }';
  const { verified, messages } = await check({
    'a/c.ts': cls('five(): number { return 5; }', get)['c.ts'],
    'b/c.ts': cls('five(): number { return 6; }', get)['c.ts'],
  });
  expect(verified).toEqual(['C.get (a/c.ts)']);
  expect(messages).toEqual(['Postcondition failed']);
});

test('multiplication and division by one keep NaN and the sign of zero', async () => {
  const get = (value: string) => `/** @ensures Object.is(result, this.n) */\nget(): number { return ${value}; }`;
  for (const value of ['this.n * 1', '1 * this.n', 'this.n / 1'])
    expect((await check(cls(get(value)))).verified).toEqual(['C.get']);
  expect((await check(cls(get('1 / this.n')))).verified).toEqual([]);
});

test('does not mistake a type of the file for a numeric type', async () => {
  const { verified, messages } = await check({
    'c.js': `/** @typedef {string} float64 */
export class C {
  /** @param {float64} x
   * @returns {float64}
   * @ensures Object.is(result, x) */
  same(x) { return x; }
}
`,
  });
  expect(verified).toEqual([]);
  expect(messages).toEqual(['Shadowed numeric type float64 is unsupported in isolated mode']);
});

test('writes a regression test for a failure that leaves out the values that do not matter', async () => {
  const source = join(directory, 'replay.mjs');
  const output = join(directory, 'replay.test.mjs');
  const code = `export class P {
  constructor() { this.x = 0; this.y = 0; }
  /** @param {P} a
   * @returns {P}
   * @ensures this.y === 2 || this !== a */
  set(a) { this.x = 1; this.y = 3; return this; }
}
`;
  writeFileSync(source, code);
  const { diagnostics, tests } = await verifyWithTests([source], output, { isolated: true, numericMode: 'float64' });
  expect(diagnostics[0]!.counterexample).toEqual({ 'alias.this.a': 'true' });
  writeFileSync(output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', output]).status;
  expect(run()).toBe(1);
  writeFileSync(source, code.replace('this.y = 3', 'this.y = 2'));
  expect(run()).toBe(0);
});
