import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-references-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let index = 0;
async function check(source: string) {
  const file = join(dir, 'references' + ++index + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'float64' });
}
const loader = (members: string, fields = '') => `class Header {
  /** @param {number} size */
  constructor(size) { this.size = size; }
}
class Loader {
  constructor() {
    /** @type {Object<string, any>} */
    this.requestHeader = {};
    /** @type {Object} */
    this.options = {};
    /** @type {Header} */
    this.header = new Header(0);
    this.untyped = {};
    ${fields}
  }
  ${members}
}`;
const message = async (members: string, fields?: string) =>
  (await check(loader(members, fields))).diagnostics.map((d) => d.message);

test('a chainable setter retains the supplied reference and a getter returns it', async () => {
  const report = await check(
    loader(`/** @param {Object} requestHeader
   * @ensures result === this
   * @ensures this.requestHeader === requestHeader
   * @ensures this.options === old(this.options) */
  setRequestHeader( requestHeader ) { this.requestHeader = requestHeader; return this; }
  /** @ensures result === this.requestHeader */
  getRequestHeader() { return this.requestHeader; }
  /** @param {Object} a
   * @param {Object} b
   * @ensures this.requestHeader === b
   * @ensures result === this */
  replace(a, b) { this.setRequestHeader(a); return this.setRequestHeader(b); }
  /** @param {Object} a
   * @ensures this.requestHeader === this.options
   * @ensures this.options === a */
  shared(a) { this.requestHeader = a; this.options = a; return this; }
  /** @param {Object} a
   * @param {Object} b
   * @ensures (this.requestHeader === this.options) === (a === b) */
  pair(a, b) { this.requestHeader = a; this.options = b; return this; }
  /** @param {Header} header
   * @ensures Object.is(result, header.size)
   * @ensures this.header === header */
  adopt(header) { this.header = header; return this.header.size; }
  /** @param {Header} header
   * @ensures this.header !== header
   * @ensures Object.is(this.header.size, header.size) */
  clone(header) { this.header = new Header(header.size); return this; }
  /** @param {Object} a
   * @param {Loader} other
   * @requires this !== other
   * @ensures this.options === a
   * @ensures other.options === old(other.options) */
  apart(a, other) { this.options = a; return this; }`),
  );
  expect(report).toEqual({
    verified: ['setRequestHeader', 'getRequestHeader', 'replace', 'shared', 'pair', 'adopt', 'clone', 'apart'].map(
      (name) => 'Loader.' + name,
    ),
    diagnostics: [],
  });
});

test.each([
  [
    'the wrong field',
    `/** @param {Object} a
   * @ensures this.requestHeader === a */
  set(a) { this.options = a; return this; }`,
  ],
  [
    'a copy instead of the supplied reference',
    `/** @param {Header} header
   * @ensures this.header === header */
  set(header) { this.header = new Header(header.size); return this; }`,
  ],
  [
    'two parameters that need not be the same object',
    `/** @param {Object} a
   * @param {Object} b
   * @ensures this.requestHeader === this.options */
  set(a, b) { this.requestHeader = a; this.options = b; return this; }`,
  ],
  [
    'an untouched field claimed to hold the argument',
    `/** @param {Object} a
   * @ensures this.options === a */
  set(a) { this.requestHeader = a; return this; }`,
  ],
  [
    'the replaced reference',
    `/** @param {Object} a
   * @param {Object} b
   * @ensures this.options === a */
  set(a, b) { this.options = a; this.options = b; return this; }`,
  ],
  [
    'a getter that returns another field',
    `/** @ensures result === this.requestHeader */
  get() { return this.options; }`,
  ],
])('reports a counterexample for %s', async (_, members) => {
  expect(await message(members)).toEqual(['Postcondition failed']);
});

test.each([
  [
    'an undeclared field type',
    `/** @param {Object} a
   * @ensures this.untyped === a */
  set(a) { this.untyped = a; return this; }`,
    'Expected a field declared with an object @type to store a reference: untyped',
  ],
  [
    'a nullable field',
    `/** @param {Object} a
   * @ensures this.maybe === a */
  set(a) { this.maybe = a; return this; }`,
    'Expected null or undefined for the nullable object field this.maybe',
  ],
  [
    'a nullable parameter',
    `/** @param {?Object} a
   * @ensures this.options === a */
  set(a) { this.options = a; return this; }`,
    'Unsupported isolated method parameter type',
  ],
  [
    'a reference of another type',
    `/** @param {Object} a
   * @ensures this.header === a */
  set(a) { this.header = a; return this; }`,
    'Expected a reference of the declared type Header for header',
  ],
  [
    'a field that is an accessor',
    `set options(value) { this.header = value; }
  /** @param {Object} a
   * @ensures this.options === a */
  set(a) { this.options = a; return this; }`,
    'Expected a data field, but Loader.options is an accessor without a single getter',
  ],
  [
    'a conditional store',
    `/** @param {Object} a
   * @param {number} s
   * @ensures result === this */
  set(a, s) { if (s > 0) { this.options = a; } return this; }`,
    'Conditional reference writes are unsupported',
  ],
  [
    'a read through a possible alias of the receiver',
    `/** @param {Object} a
   * @param {Loader} other
   * @ensures other.options === a */
  set(a, other) { this.options = a; return this; }`,
    'Ambiguous reference field options through a possible alias',
  ],
])('rejects %s', async (_, members, expected) => {
  expect(await message(members, '/** @type {?Object} */\n    this.maybe = null;')).toEqual([expected]);
});

test('a getter that returns a reference field is expanded', async () => {
  const getter = 'get options2() { return this.requestHeader; }\n';
  expect(
    (
      await check(
        loader(`${getter}/** @ensures result === this.options2
   * @ensures result === this.requestHeader */
  get() { return this.options2; }`),
      )
    ).verified,
  ).toEqual(['Loader.get']);
  expect(
    await message(`${getter}/** @ensures result === this.options */
  get() { return this.options2; }`),
  ).toEqual(['Postcondition failed']);
});

const derived = (base: string) => `${base}
class Loader extends Base {
  constructor() {
    super();
    /** @type {Object} */
    this.options = {};
  }
  /** @param {Object} options
   * @ensures this.options === options */
  setOptions(options) { this.options = options; return this; }
}`;

test('a base class must be known not to intercept the field', async () => {
  expect(await check(derived('class Base { constructor() { this.size = 0; } }'))).toEqual({
    verified: ['Loader.setOptions'],
    diagnostics: [],
  });
  expect((await check(derived('class Base { set options(value) {} }'))).diagnostics[0]?.message).toBe(
    'Expected a data field, but Loader.options is an accessor without a single getter',
  );
  expect((await check(derived(''))).diagnostics[0]?.message).toBe(
    'Cannot resolve Base, the base class of Loader, which may redefine its members',
  );
});
