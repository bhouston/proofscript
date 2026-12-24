import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  type ContractSummary,
  verify,
  verifyWithAssumptions,
  verifyWithEvidence,
  verifyWithTests,
} from '../packages/core/src/verify.js';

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
    'Counter.constructor (counter.js)',
    'Counter.constructor (counter.ts)',
    'Counter.copyFrom',
    'Counter.increment (counter.js)',
    'Counter.increment (counter.ts)',
    'Counter.incrementTwice',
  ]);
}, 60_000);

test.each([
  ['JavaScript', js, 'js', 15],
  ['TypeScript', typescript, 'ts', 13],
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
  ['a parameter property', 'count: int = 0;', 'count: int = 0;\n  constructor(private seed: int) {}'],
  ['a static block', 'count: int = 0;', 'count: int = 0;\n  static {}'],
  ['an untyped parameter', 'increment(step: int)', 'increment(step)'],
  ['a contract on a field', 'count: int = 0;', '/** @requires true */\n  count: int = 0;'],
])(
  'TypeScript classes with %s are rejected',
  async (_, before, after) => {
    const report = await verify([save(typescript.replace(before, after), 'ts')]);
    expect(report.verified).not.toContain('Counter.increment');
    expect(report.diagnostics.length).toBeGreaterThan(0);
  },
  60_000,
);

const bag = `import type { int } from '@rattlescript/core';
/** @invariant 0 <= this.n */
export class Bag {
  /** Number of items. */
  public n: int = 0;
  label!: string;
  spare = 0;
  /** @ensures result === this.n */
  size(): int {
    return this.n;
  }
  /**
   * @requires this.n < 1000
   * @ensures this.n === old(this.n) + 1
   */
  bump(): int {
    this.n += 1;
    return this.n;
  }
}
/** @invariant 0 <= this.v && this.v <= 10 */
export class Cell {
  v: int = 0;
  /**
   * @requires 0 <= k && k <= 10 - this.v
   * @ensures this.v === old(this.v) + k
   */
  add(k: int): int {
    this.v += k;
    return this.v;
  }
}
`;

test('TypeScript rewriting keeps JSDoc, drops TypeScript-only syntax and reports through every API', async () => {
  const file = save(bag, 'ts');
  const names = ['Bag.bump', 'Bag.constructor', 'Bag.size', 'Cell.add', 'Cell.constructor'];
  const summaries: ContractSummary[] = [];
  const report = await verify([file], { numericMode: 'safe-integer', onSummary: (s) => summaries.push(s) });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(names);
  expect(summaries.find((s) => s.name === 'Cell.constructor')).toMatchObject({ postconditions: 1 });
  const { assumptions } = await verifyWithAssumptions([file]);
  expect(assumptions.length).toBeGreaterThan(0);
  expect(assumptions.every((a) => a.file === file)).toBe(true);
  const { evidence } = await verifyWithEvidence([file]);
  expect(evidence.map((e) => e.name).toSorted()).toEqual(names);
  expect(evidence.every((e) => e.file === file && e.goals.every((g) => g.file === file))).toBe(true);
  const broken = save(bag.replace('k <= 10 - this.v', 'k <= 10'), 'ts');
  const generated = await verifyWithTests([broken], join(dir, 'bag.test.js'));
  expect(generated.diagnostics).toMatchObject([{ file: broken, line: 26 }]);
  expect(generated.generation.reasons.map((r) => r.diagnostic)).toEqual(generated.generation.reasons.length ? [0] : []);
}, 120_000);

const scores = (contract: string, body: string) => `export class Scores {
  scores = new Map<string, number>();
  names: Set<string> = new Set</* > */ string>();
  list = Array.of<number>;
  count = 0;
  /** @ensures ${contract} */
  size(): number {
    return ${body};
  }
}
`;

test.each([
  ['Object.is(result, this.count)', 'this.count', []],
  ['Object.is(result, this.count)', 'this.count + 1', ['Postcondition failed']],
  ['Object.is(result, this.scores.size)', 'this.scores.size', []],
  ['Object.is(result, this.scores.size)', 'this.names.size', ['Postcondition failed']],
])(
  'fields with type arguments: %s for %s',
  async (contract, body, messages) => {
    const file = save(scores(contract, body), 'ts');
    const report = await verify([file]);
    expect(report.verified).toEqual(messages.length ? [] : ['Scores.size']);
    expect(report.diagnostics).toMatchObject(messages.map((message) => ({ file, line: 6, message })));
  },
  60_000,
);

test.each([
  ['an untyped field', 'n = 0;', []],
  ['a reserved $ in the invariant', 'n = 0;', ['Reserved $ or escape in class invariant']],
])(
  'JavaScript class with %s',
  async (name, field, messages) => {
    const invariant = name.includes('$') ? "0 <= this.n && '$' === '$'" : '0 <= this.n';
    const report = await verify([
      save(`/** @invariant ${invariant} */
export class Tally {
  ${field}
  /**
   * @requires 0 <= this.n && this.n < 100
   * @ensures this.n === old(this.n) + 1
   * @returns {number}
   */
  add() {
    this.n += 1;
    return this.n;
  }
}
`),
    ]);
    expect(report.diagnostics.map((d) => d.message)).toEqual(messages);
  },
  60_000,
);
