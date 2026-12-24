import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-nullable-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let number = 0;
async function check(text: string) {
  const path = join(dir, ++number + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
async function failure(text: string) {
  return (await check(text)).diagnostics[0]?.message;
}

// Reduced from Curve.copy in three.js.
const curve = `class Curve {
  constructor() {
    /** @type {number} */
    this.arcLengthDivisions = 200;
    /** @type {?Array<number>} */
    this.cacheArcLengths = null;
  }
  /** @param {Curve} source
   * @return {Curve}
   * @ensures this.cacheArcLengths === null
   * @ensures this.cacheArcLengths !== undefined
   * @ensures Object.is(this.arcLengthDivisions, source.arcLengthDivisions)
   */
  copy(source) {
    this.arcLengthDivisions = source.arcLengthDivisions;
    this.cacheArcLengths = null;
    return this;
  }
}`;
test('a copy clears a cache declared nullable', async () => {
  expect(await check(curve)).toEqual({ verified: ['Curve.copy'], diagnostics: [] });
});
test.each([
  ['this.cacheArcLengths === null', 'this.cacheArcLengths === undefined'],
  ['this.cacheArcLengths === null', 'this.cacheArcLengths !== null'],
  ['this.cacheArcLengths !== undefined', 'null === undefined || this.cacheArcLengths !== null'],
  ['Divisions;\n    this.cacheArcLengths = null;', 'Divisions;'],
])('a cleared cache is exactly null: %s -> %s', async (from, to) => {
  expect(await failure(curve.replace(from, to))).toBe('Postcondition failed');
});

// Reduced from GPUTexelCopyBufferLayout in three.js.
const layout = (methods: string) => `class Layout {
  constructor() {
    this.offset = 0;
    /** @type {number|undefined} */
    this.bytesPerRow = undefined;
    /** @type {number|null} */
    this.rows = null;
  }
${methods}
}`;
const reset = layout(`/** @return {void}
   * @ensures this.offset === 0
   * @ensures this.bytesPerRow === undefined
   * @ensures this.bytesPerRow !== null && this.bytesPerRow !== 0 && !Object.is(this.bytesPerRow, NaN)
   * @ensures Object.is(this.rows, old(this.rows))
   */
  reset() {
    this.offset = 0;
    this.bytesPerRow = undefined;
  }`);
test('a reset stores undefined and preserves the other fields', async () => {
  expect(await check(reset)).toEqual({ verified: ['Layout.reset'], diagnostics: [] });
});
test.each([
  // null and undefined swapped.
  ['this.bytesPerRow === undefined', 'this.bytesPerRow === null'],
  ['this.bytesPerRow === undefined', 'Object.is(this.bytesPerRow, null)'],
  // The field no longer has its entry value, which may have been a number.
  ['this.bytesPerRow === undefined', 'Object.is(this.bytesPerRow, old(this.bytesPerRow))'],
  // undefined equals no number.
  ['this.bytesPerRow === undefined', 'this.bytesPerRow === 0'],
  ['this.bytesPerRow === undefined', 'Object.is(this.bytesPerRow, NaN)'],
  // The untouched field is not known to be null.
  ['Object.is(this.rows, old(this.rows))', 'this.rows === null'],
  ['Object.is(this.rows, old(this.rows))', 'this.rows !== null'],
])('a reset counterexample: %s -> %s', async (from, to) => {
  expect(await failure(reset.replace(from, to))).toBe('Postcondition failed');
});

test('a number stored in a nullable field is present and keeps its value', async () => {
  const set = layout(`/** @param {number} n
   * @return {void}
   * @ensures Object.is(this.rows, n)
   * @ensures this.rows !== null && this.rows !== undefined
   */
  set(n) { this.rows = n; }`);
  expect(await check(set)).toEqual({ verified: ['Layout.set'], diagnostics: [] });
  expect(await failure(set.replace('this.rows !== null &&', 'this.rows === 0 &&'))).toBe('Postcondition failed');
  // NaN is present but never strictly equal to itself.
  expect(await failure(set.replace('Object.is(this.rows, n)', 'this.rows === n'))).toBe('Postcondition failed');
});

test('a later method observes the null written by a callee', async () => {
  const text = layout(`/** @return {Layout}
   * @ensures this.rows === null
   */
  clear() { this.rows = null; return this; }
  /** @param {number} n
   * @return {Layout}
   * @ensures this.rows === null && Object.is(this.bytesPerRow, n)
   */
  restart(n) { this.rows = 1; this.bytesPerRow = n > 0 ? n : 0; this.clear(); this.bytesPerRow = n; return this; }
  /** @return {boolean}
   * @ensures result === (this.rows === null)
   */
  isClear() { return this.rows === null; }
  /** @requires this.rows === null && this.bytesPerRow === undefined
   * @return {boolean}
   * @ensures result === false
   */
  same() { return this.rows === this.bytesPerRow || this.rows === undefined; }`);
  expect(await check(text)).toEqual({
    verified: ['Layout.clear', 'Layout.restart', 'Layout.isClear', 'Layout.same'],
    diagnostics: [],
  });
  expect(
    await failure(text.replace('this.clear(); this.bytesPerRow = n;', 'this.bytesPerRow = n; this.rows = 2;')),
  ).toBe('Postcondition failed');
  expect(await failure(text.replace('result === (this.rows === null)', 'result === (this.rows === undefined)'))).toBe(
    'Postcondition failed',
  );
});

test('a conditional write and an aliased write keep both outcomes', async () => {
  const text = layout(`/** @param {number} n
   * @return {Layout}
   * @ensures n > 0 ? this.rows === null : Object.is(this.rows, old(this.rows))
   */
  maybe(n) { if (n > 0) { this.rows = null; } return this; }
  /** @param {Layout} other
   * @return {void}
   * @writes this.rows, other.rows
   * @ensures other.rows === null && (this === other || this.rows === 3)
   */
  pair(other) { this.rows = 3; other.rows = null; }`);
  expect(await check(text)).toEqual({ verified: ['Layout.maybe', 'Layout.pair'], diagnostics: [] });
  expect(await failure(text.replace('n > 0 ? this.rows === null :', 'this.rows === null &&'))).toBe(
    'Postcondition failed',
  );
  // The two receivers may be the same object.
  expect(await failure(text.replace('(this === other || this.rows === 3)', 'this.rows === 3'))).toBe(
    'Postcondition failed',
  );
});

test.each([
  [
    'an undeclared field',
    '/** @return {void}\n * @ensures true */\n reset() { this.offset = null; }',
    'Cannot assign null to this.offset: undeclared fields are numbers. Declare a nullable field with a type such as @type {number|null}',
  ],
  [
    'undefined in an undeclared field',
    '/** @return {void}\n * @ensures true */\n reset() { this.offset = undefined; }',
    'Cannot assign undefined to this.offset: undeclared fields are numbers. Declare a nullable field with a type such as @type {number|null}',
  ],
  [
    'a value outside the declared domain',
    '/** @return {void}\n * @ensures true */\n reset() { this.rows = undefined; }',
    'this.rows is not declared to hold undefined: add it to the @type',
  ],
  [
    'arithmetic on a possibly null field',
    '/** @return {number}\n * @ensures true */\n next() { return this.rows + 1; }',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
  [
    'a compound update of a possibly null field',
    '/** @return {Layout}\n * @ensures true */\n next() { this.rows += 1; return this; }',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
  [
    'truthiness of a nullable field',
    '/** @return {number}\n * @ensures true */\n next() { return this.rows ? 1 : 0; }',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
  [
    'an ordering comparison with null',
    '/** @return {boolean}\n * @ensures true */\n next() { return this.rows > 0; }',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
  [
    'a nullable local',
    '/** @return {boolean}\n * @ensures true */\n next() { const rows = this.rows; return rows === null; }',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
  [
    'null compared with an undeclared field',
    '/** @return {Layout}\n * @ensures this.offset !== null */\n next() { this.offset = 1; return this; }',
    'Expected a field declared nullable, such as @type {number|null}, in this.offset !== null',
  ],
])('rejects %s', async (_, method, message) => {
  expect(await failure(layout(method))).toBe(message);
});

const text = (method: string) =>
  curve.replace(/\/\*\* @param[^]*return this;\n {2}\}/, () => '/** @return {void}\n * @ensures true */\n ' + method);
test('a nullable object field holds only a known null or undefined', async () => {
  expect(await failure(text('set() { this.cacheArcLengths = this.arcLengthDivisions; }'))).toBe(
    'Field cacheArcLengths is declared as ?Array<number> but holds this.arcLengthDivisions, which has another type. Declare one type',
  );
  expect(
    await failure(
      text('set() { this.cacheArcLengths = null; }').replace('@ensures true', '@ensures this.cacheArcLengths !== 0'),
    ),
  ).toBe('Expected null or undefined in a comparison with the nullable object field in this.cacheArcLengths !== 0');
});

test('a null precondition still specializes a declared nullable collaborator', async () => {
  const timer = `class Timer {
  constructor() {
    /** @type {?Object} */
    this.listener = null;
    this.value = 0;
  }
  /** @param {number} time
   * @requires this.listener === null
   * @ensures Object.is(this.value, time)
   */
  tick(time) {
    if (this.listener !== null && this.listener.hidden) { this.value = 0; }
    else { this.value = time; }
    this.listener = null;
    return this;
  }
}`;
  expect(await check(timer)).toEqual({ verified: ['Timer.tick'], diagnostics: [] });
  expect(await failure(timer.replace('this.value = time;', 'this.value = 1;'))).toBe('Postcondition failed');
});

const values = (doc: string, method: string) => `class Cell {
  constructor() {
    /** @type {number|null} */
    this.value = null;
    /** @type {int|null} */
    this.index = null;
    this.size = 0;
  }
  get current() { return this.value; }
  /** @param {Cell} other
   * @param {int} i
   * @ensures ${doc} */
  run(other, i) { ${method} }
}`;
test.each([
  [
    'a getter of a nullable field',
    'result === (this.value === null)',
    'result === (this.value !== null)',
    'return this.current === null;',
  ],
  ['a nullable integer', 'this.index === i', 'this.index !== i', 'this.index = i; return this;'],
  [
    'two nullable fields',
    'result === (this.value === other.value)',
    'result === (this.value === null)',
    'return this.value === other.value;',
  ],
])('%s', async (_, right, wrong, body) => {
  expect(await check(values(right, body))).toEqual({ verified: ['Cell.run'], diagnostics: [] });
  expect(await failure(values(wrong, body))).toBe('Postcondition failed');
});
test.each([
  [
    'in a quantifier',
    'forall(0, 2, (k) => this.value === null)',
    'this.value = null; return this;',
    'Fields are unsupported in a quantifier or a callback',
  ],
  [
    'copied from another nullable field',
    'true',
    'this.value = other.value; return this;',
    'A nullable field is not a number: compare it with === null or === undefined',
  ],
])('rejects a nullable field %s', async (_, claim, body, message) => {
  expect(await failure(values(claim, body))).toBe(message);
});

test('a class field starts as null', async () => {
  const cell = (claim: string) =>
    `class Cell {\n  /** @type {number|null} */\n  value = null;\n  /** @ensures this.value === ${claim} */\n  constructor() {}\n}`;
  expect(await check(cell('null'))).toEqual({ verified: ['Cell.constructor'], diagnostics: [] });
  expect(await failure(cell('undefined'))).toBe('Postcondition failed');
});
