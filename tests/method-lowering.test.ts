// The prototype in packages/core/src/method-lowering.ts, which no user can reach yet.
import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { solve } from '../packages/core/src/engine.js';
import type { Encoding } from '../packages/core/src/ir.js';
import { lowerMethod } from '../packages/core/src/method-lowering.js';

async function check(source: string, name: string, encoding: Encoding = 'scalars') {
  const file = ts.createSourceFile('model.js', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const { verified, diagnostics } = await solve(lowerMethod(file, name, encoding), { isolated: true });
  expect(verified).toEqual(diagnostics.length ? [] : [name]);
  return diagnostics[0];
}
const encodings: Encoding[] = ['scalars', 'arrays'];

const point = (contract: string, body: string, returns = 'Point') => `class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  /**
   * @param {Point} p
   * @return {Point}
   * @requires p !== this
   */
  copyFrom(p) {
    this.x = p.x;
    this.y = p.y;
    return this;
  }
  /**
   * @param {Point} a
   * @param {Point} b
   * @return {${returns}}
   * ${contract.split('\n').join('\n   * ')}
   */
  change(a, b) {
    ${body}
  }
}`;

describe.each(encodings)('two parameters that can be aliases, with %s', (encoding) => {
  const sum = '@ensures result === this\n@ensures Object.is(this.x, old(a.x) + old(b.x))';
  const swap = '@ensures Object.is(this.x, old(a.y))\n@ensures Object.is(this.y, old(a.x))';
  const larger = '@requires a !== b\n@ensures Object.is(a.x, old(b.x))\n@ensures Object.is(b.x, old(b.x))';

  test.each([
    ['a single write', sum, 'this.x = a.x + b.x; return this;'],
    ['a swap with a local', swap, 'const x = a.x; this.x = a.y; this.y = x; return this;'],
    ['a write to a parameter', larger, 'a.x = b.x; return this;'],
    ['a write in a branch', sum, 'if (a.x > 0) { this.x = a.x + b.x; return this; } this.x = a.x + b.x; return this;'],
    [
      'a merge of two branches',
      '@requires a !== this\n@ensures Object.is(a.x, old(a.x))',
      'if (a.y > 0) this.x = 1; else this.x = 2; return this;',
    ],
    ['a called method', '@requires a !== this\n@ensures Object.is(this.y, old(a.y))', 'return this.copyFrom(a);'],
  ])('verifies %s', async (_, contract, body) => {
    expect(await check(point(contract, body), 'Point.change', encoding)).toBeUndefined();
  });

  test.each([
    ['a read after the write', sum, 'this.x = a.x; this.x += b.x; return this;', { 'alias.this.b': 'true' }],
    ['a swap through the receiver', swap, 'this.x = a.y; this.y = a.x; return this;', { 'alias.this.a': 'true' }],
    ['the wrong result', sum, 'this.x = a.x + b.x; return a;', {}],
    [
      'a value without old',
      '@ensures Object.is(this.x, a.x + 1)',
      'this.x = a.x + 1; return this;',
      { 'alias.this.a': 'true' },
    ],
    [
      'a write in one branch',
      '@ensures Object.is(a.x, old(a.x))',
      'if (a.y > 0) this.x = 1; return this;',
      { 'alias.this.a': 'true' },
    ],
    [
      'the write of a called method',
      '@requires a !== this\n@ensures Object.is(b.y, old(b.y))',
      'return this.copyFrom(a);',
      { 'alias.this.b': 'true' },
    ],
  ])('rejects %s', async (_, contract, body, aliases) => {
    const failure = await check(point(contract, body), 'Point.change', encoding);
    expect(failure).toMatchObject({ file: 'model.js', message: 'Postcondition failed' });
    expect(failure!.counterexample).toMatchObject(aliases);
  });

  test('a call must meet the precondition of the method', async () => {
    const failure = await check(
      point('@ensures result === this', 'return this.copyFrom(a);'),
      'Point.change',
      encoding,
    );
    expect(failure).toMatchObject({ line: 23, message: 'Precondition failed calling Point.copyFrom' });
  });
});

const holder = (contract: string, body = 'this.n = 1; return this;', type = 'Attr') => `
class Leaf {
  constructor() {
    this.v = 0;
  }
}
class Attr {
  constructor() {
    /** @type {Leaf} */
    this.g = new Leaf();
  }
}
class Holder {
  constructor() {
    /** @type {${type}} */
    this.f = new Attr();
    this.n = 0;
  }
  /**
   * @param {Holder} third
   * @param {Attr} a
   * @returns {Holder}
   * @ensures ${contract}
   */
  touch(third, a) {
    ${body}
  }
}`;

describe.each(encodings)('a reference field, with %s', (encoding) => {
  test.each([
    // Nothing compares third.f. See issue 410.
    ['equal owners', 'this !== third || this.f !== a || third.f.g === a.g', undefined],
    ['the stored object', 'this.f === a && old(this.f) !== this.f || old(this.f) === a', 'this.f = a; return this;'],
    ['the field through an alias', 'this !== third || third.f.g === a.g', 'this.f = a; return this;'],
    ['the old object', 'Object.is(old(this.f).g.v, old(this.f.g.v))', 'this.f = a; return this;'],
    [
      'a write to a nested object',
      'Object.is(third.f.g.v, this.f.g === third.f.g ? 7 : old(third.f.g.v))',
      'this.f.g.v = 7; return this;',
    ],
  ])('verifies %s', async (_, contract, body) => {
    expect(await check(holder(contract, body), 'Holder.touch', encoding)).toBeUndefined();
  });

  test.each([
    ['unrelated owners', 'this !== third || third.f.g === a.g', undefined],
    ['a possible alias', 'third.f === old(third.f)', 'this.f = a; return this;'],
    ['a nested alias', 'Object.is(third.f.g.v, old(third.f.g.v))', 'this.f.g.v = 7; return this;'],
  ])('rejects %s', async (_, contract, body) => {
    expect(await check(holder(contract, body), 'Holder.touch', encoding)).toMatchObject({
      message: 'Postcondition failed',
    });
  });

  test('a field that can be null needs a check', async () => {
    const contract = 'this.f === null || Object.is(this.f.g.v, 1)';
    const guarded = 'if (this.f !== null) this.f.g.v = 1; return this;';
    expect(await check(holder(contract, guarded, 'Attr|null'), 'Holder.touch', encoding)).toBeUndefined();
    const plain = holder(contract, 'this.f.g.v = 1; return this;', 'Attr|null');
    expect(await check(plain, 'Holder.touch', encoding)).toMatchObject({ message: 'The object can be null' });
    const cleared = holder('this !== third || third.f === null', 'this.f = null; return this;', 'Attr|null');
    expect(await check(cleared, 'Holder.touch', encoding)).toBeUndefined();
  });
});

test('a numeric field type holds at entry and for each write', async () => {
  const source = (value: string) => `class Pixel {
  constructor() {
    /** @type {uint8} */
    this.r = 0;
  }
  /**
   * @param {Pixel} p
   * @return {Pixel}
   * @ensures this.r <= 255
   */
  set(p) {
    this.r = ${value};
    return this;
  }
}`;
  expect(await check(source('p.r'), 'Pixel.set')).toBeUndefined();
  expect(await check(source('p.r + 1'), 'Pixel.set')).toMatchObject({
    line: 12,
    message: 'Type invariant failed: uint8',
  });
});

// Every value is copied and never computed, so few objects suffice to refute a
// wrong contract, and running each program on all small heaps decides it.
describe('agreement with execution on every heap of four objects', () => {
  type Item = { x: number; next: Item };
  let seed = 422;
  const pick = <T>(items: readonly T[]) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return items[(seed >>> 8) % items.length]!;
  };
  const roots = ['this', 'a', 'b'];
  const object = () => pick(roots) + pick(['', '', '.next', '.next.next']);
  const programs = Array.from({ length: 40 }, () => {
    const statement = () =>
      pick([true, false]) ? `${object()}.x = ${object()}.x;` : `${object()}.next = ${object()};`;
    const body = [
      statement(),
      pick([true, false])
        ? `if (${object()} ${pick(['===', '!=='])} ${object()}) { ${statement()} ${pick(['', 'return;'])} } else { ${statement()} }`
        : statement(),
      pick(['', statement()]),
    ].join(' ');
    const guard = pick(['', `${object()} === ${object()} || `, `${object()} !== ${object()} || `]);
    const field = pick(['.x', '.next']);
    const different = `${object()} !== ${object()} && ${object()} !== ${object()}`;
    const requires = pick([
      'true',
      different,
      different + ` && ${object()} !== ${object()}`,
      `${object()} === ${object()}`,
    ]);
    const owner = object();
    const [left, right] = [owner + field, `old(${pick([owner, owner, object()])}${field})`];
    const goal = field === '.x' ? `Object.is(${left}, ${right})` : `${left} === ${right}`;
    return { requires, ensures: guard + goal, body };
  });

  function holds({ requires, ensures, body }: (typeof programs)[number]) {
    // The method and its contract with entry values read before the body runs.
    const old = /old\(([^)]*)\)/.exec(ensures)![1];
    const run = new Function(
      'a',
      'b',
      `if (!(${requires})) return true; const entry = ${old}; (() => { ${body} })(); return ${ensures.replace(/old\([^)]*\)/, 'entry')};`,
    );
    const count = 4;
    for (let code = 0; code < count ** (count + 3); code++) {
      const digit = (i: number) => Math.floor(code / count ** i) % count;
      const items = Array.from({ length: count }, (_, x) => ({ x }) as Item);
      for (const [i, item] of items.entries()) item.next = items[digit(i)]!;
      if (!run.call(items[digit(count)], items[digit(count + 1)], items[digit(count + 2)])) return false;
    }
    return true;
  }

  test('programs verify exactly when they hold', async () => {
    const outcomes = new Set<boolean>();
    for (const program of programs) {
      const source = `class Item {
  constructor() {
    this.x = 0;
    /** @type {Item} */
    this.next = this;
  }
  /**
   * @param {Item} a
   * @param {Item} b
   * @return {void}
   * @requires ${program.requires}
   * @ensures ${program.ensures}
   */
  run(a, b) {
    ${program.body}
  }
}`;
      const expected = holds(program);
      outcomes.add(expected);
      for (const encoding of encodings) {
        const failure = await check(source, 'Item.run', encoding);
        // No input meets some of the preconditions.
        const vacuous = failure?.message === 'Unsatisfiable preconditions';
        expect({ source, encoding, verified: !failure || vacuous }).toEqual({ source, encoding, verified: expected });
      }
    }
    expect(outcomes.size).toBe(2);
  });
});

test('a parameter that is there does not take its default', async () => {
  const body = 'if (a === undefined) return b; else this.x = 1; return this;';
  expect(await check(point('@ensures result === this\n@ensures this.x === 1', body), 'Point.change')).toBeUndefined();
  expect(await check(point('@ensures result === b', body), 'Point.change')).toMatchObject({
    message: 'Postcondition failed',
  });
});

test.each([
  ['an invariant', 'return this;', '@invariant this.x >= 0', 'Class invariants are not in the prototype'],
  ['a loop', 'for (let i = 0; i < 3; i++) this.x = 1; return this;', '', 'Unsupported statement: ForStatement'],
  ['a conditional call', 'return a.x > 0 ? this.copyFrom(a) : this;', '', 'Conditional method calls'],
  ['a new object', 'return new Point(1, 2);', '', 'Unsupported expression: NewExpression'],
])('%s stays unsupported', async (_, body, tag, message) => {
  const source = (tag ? `/** ${tag} */\n` : '') + point('@ensures result === this', body);
  await expect(check(source, 'Point.change')).rejects.toThrow(message);
});
