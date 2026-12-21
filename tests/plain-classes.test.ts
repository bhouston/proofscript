import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-classes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext: 'js' | 'ts' = 'js') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const js = readFileSync('examples/classes/counter.js', 'utf8');
const typescript = readFileSync('examples/classes/counter.ts', 'utf8');
const overflow = '0 <= step && step <= this.limit - this.count';

test('class methods verify without --isolated in JavaScript and TypeScript', async () => {
  const report = await verify(['examples/classes/counter.js', 'examples/classes/counter.ts']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual([
    'Counter.constructor',
    'Counter.constructor',
    'Counter.copyFrom',
    'Counter.increment',
    'Counter.increment',
    'Counter.incrementTwice',
  ]);
}, 60_000);

test.each([
  ['JavaScript', js, 'js', 16],
  ['TypeScript', typescript, 'ts', 14],
] as const)(
  '%s counter overflows without its precondition',
  async (_, source, ext, line) => {
    expect(source).toContain(overflow);
    const file = save(source.replace(overflow, '0 <= step').replace(/^\/\*\* @invariant.*\n/m, ''), ext);
    const report = await verify([file]);
    const failure = report.diagnostics.find((d) => d.message === 'Unsafe integer arithmetic');
    expect(failure).toMatchObject({ file, line });
    const model = failure!.counterexample!;
    expect(Number(model.step) + Number(model['this.count'])).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
  },
  60_000,
);

const pair = (body: string) => `
export class Pair {
  /** @type {int} */
  a = 0;
  /** @type {int} */
  b = 0;
  /**
   * @param {Pair} other
   * @returns {Pair}
   * @ensures result === this
   * @ensures this.a === old(other.b) && this.b === old(other.a)
   */
  swapFrom(other) {
    ${body}
    return this;
  }
}
`;

test('aliasing between the receiver and a parameter is modeled', async () => {
  const wrong = await verify([save(pair('this.a = other.b;\n    this.b = other.a;'))]);
  expect(wrong.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'alias.this.other': 'true' } },
  ]);
  const right = await verify([save(pair('const a = other.a;\n    this.a = other.b;\n    this.b = a;'))]);
  expect(right).toEqual({ verified: ['Pair.swapFrom'], diagnostics: [] });
}, 60_000);

test('field initializers must establish the class invariant', async () => {
  const report = await verify([save(js.replace('count = 0;', 'count = -1;'))]);
  expect(report.diagnostics).toMatchObject([
    { message: 'Field initializers do not establish the class invariant', line: 1 },
  ]);
  const missing = await verify([save(js.replace('count = 0;', 'count;'))]);
  expect(missing.diagnostics.map((d) => d.message)).toContain(
    'Expected numeric field initializers that establish the class invariant',
  );
}, 60_000);

test('calls between methods of one instance are expanded', async () => {
  const report = await verify([
    save(typescript.replace('result === old(this.count) + 2 * step', 'result === old(this.count) + step'), 'ts'),
  ]);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', line: 20 }]);
}, 60_000);

test('ordinary functions and classes in one module are checked by their own rules', async () => {
  const report = await verify([
    save(
      js +
        `
/**
 * @param {int} n
 * @returns {int}
 * @ensures result > n
 */
export function next(n) {
  return n + 1;
}
`,
    ),
  ]);
  expect(report.verified).toContain('Counter.increment');
  expect(report.diagnostics).toMatchObject([{ message: 'Unsafe integer arithmetic' }]);
}, 60_000);

test.each([
  ['a cast', 'return this.count;', 'return this.count as int;'],
  ['an optional field', 'count: int = 0;', 'count?: int = 0;'],
  ['an optional parameter', 'increment(step: int)', 'increment(step?: int)'],
])(
  'TypeScript classes with %s are rejected',
  async (_, before, after) => {
    const report = await verify([save(typescript.replace(before, after), 'ts')]);
    expect(report.verified).not.toContain('Counter.increment');
    expect(report.diagnostics.length).toBeGreaterThan(0);
  },
  60_000,
);
