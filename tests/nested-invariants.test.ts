import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'rattlescript-nested-invariants-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(text: string, isolated = true) {
  const path = join(directory, `f${++count}.js`);
  writeFileSync(path, text);
  return verify([path], { isolated, numericMode: 'float64' });
}

type Method = { name?: string; params?: Record<string, string>; requires?: string; body: string };
const method = ({ name = 'm', params = {}, requires = 'true', body }: Method) => `
  /**${Object.entries(params)
    .map(([param, type]) => `\n   * @param {${type}} ${param}`)
    .join('')}
   * @returns {number}
   * @requires ${requires}
   * @ensures true */
  ${name}(${Object.keys(params).join()}) { ${body} return 1; }`;
const inner = (members = '') => `export class Inner {
  constructor() { this.n = 0; this.other = 0; }${members}
}
`;
type Outer = { invariant?: string; value?: string; param?: string; members?: string };
const outer = ({ invariant = 'this.k.n <= 5', value = 'new Inner()', param = '', members = '' }: Outer = {}) => `
/** @invariant ${invariant} */
export class Outer {
  constructor(${param}) {
    /** @type {Inner} */
    this.k = ${value};
    this.max = 5;
  }${members}
}
`;
const user = (m: Method, name = 'User', init = 'this.u = 0;') => `
export class ${name} {
  constructor() { ${init} }${method(m)}
}
`;
const [v, b] = [{ v: 'number' }, { b: 'Inner' }];
const broken = 'Precondition failed calling Outer invariant at exit';

describe('an invariant that reads a field of another object', () => {
  test.each<[string, string, string]>([
    ['a method of another class', inner() + outer() + user({ params: b, body: 'b.n = 100;' }), 'User.m'],
    ['a method of the inner class', inner(method({ params: v, body: 'this.n = v;' })) + outer(), 'Inner.m'],
    [
      'a called method',
      inner('\n  /** @param {number} v */\n  low(v) { this.n = v; }') +
        outer() +
        user({ params: b, body: 'b.low(100);' }),
      'User.m',
    ],
    [
      'an object of a subclass',
      inner() +
        'export class Sub extends Inner { constructor() { super(); this.s = 0; } }\n' +
        outer() +
        user({ params: { b: 'Sub' }, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'an invariant with a getter of its class',
      inner() +
        outer({ invariant: 'this.kn <= 5', members: '\n  get kn() { return this.k.n; }' }) +
        user({ params: b, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'an invariant with a getter of the inner class',
      inner('\n  get size() { return this.n; }') +
        outer({ invariant: 'this.k.size <= 5' }) +
        user({ params: b, body: 'b.n = 100;' }),
      'User.m',
    ],
    [
      'a method of the class with a parameter',
      inner() + outer({ members: method({ params: { ...v, ...b }, requires: 'v <= 9', body: 'b.n = v;' }) }),
      'Outer.m',
    ],
    [
      'an inner object that two objects can share',
      inner() +
        outer({
          invariant: 'this.k.n <= this.max',
          value: 'k',
          param: '/** @type {Inner} */ k',
          members: method({ params: v, requires: 'v <= this.max', body: 'this.k.n = v;' }),
        }),
      'Outer.m',
    ],
  ])('can be broken by %s', async (_, text, name) => {
    for (const isolated of [true, false]) {
      const { verified, diagnostics } = await check(text, isolated);
      expect(verified).not.toContain(name);
      expect(diagnostics.map(({ message }) => message)).toContain(broken);
    }
  });

  test.each<[string, string, string]>([
    [
      'a precondition says enough',
      inner(method({ params: v, requires: 'v <= 5', body: 'this.n = v;' })) + outer(),
      'Inner.m',
    ],
    [
      'each object makes its inner object',
      inner() +
        outer({
          invariant: 'this.k.n <= this.max',
          members: method({ params: v, requires: 'v <= this.max', body: 'this.k.n = v;' }),
        }),
      'Outer.m',
    ],
    ['the method writes another field', inner() + outer() + user({ params: b, body: 'b.other = 100;' }), 'User.m'],
    [
      'the field has its value again at the end',
      inner() + outer() + user({ params: b, body: 'const n = b.n; b.n = 100; b.n = n;' }),
      'User.m',
    ],
    ['the object is new', inner() + outer() + user({ body: 'const b = new Inner(); b.n = 100;' }), 'User.m'],
    [
      'the class of the object is unrelated',
      inner() + outer() + user({ body: 'this.n = 100;' }, 'Other', 'this.n = 0;'),
      'Other.m',
    ],
    [
      'another class makes the object for itself',
      inner() +
        outer() +
        user({ body: 'this.own.n = 100;' }, 'Other', '/** @type {Inner} */\n    this.own = new Inner();').replace(
          'constructor() { /**',
          'constructor() {\n    /**',
        ),
      'Other.m',
    ],
  ])('holds if %s', async (_, text, name) => {
    expect(await check(text)).toMatchObject({ verified: [name], diagnostics: [] });
  });
});
