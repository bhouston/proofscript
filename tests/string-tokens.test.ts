import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import ts from 'typescript';
import { stringFields } from '../packages/core/src/string-tokens.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-strings-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let index = 0;
async function check(source: string) {
  const file = join(dir, 'tokens' + ++index + '.js');
  writeFileSync(file, source);
  return verify([file], { isolated: true, numericMode: 'float64' });
}
const declaration = `class Angle {
  constructor(order) {
    /** @type {string} */
    this.order = order;
  }
`;

test('compares opaque strings and reports an order mismatch even with equal angles', async () => {
  const report = await check(
    declaration +
      `
    /** @param {Angle} other
     * @requires this.x === other.x
     * @ensures result === (this.order === other.order)
     */
    bad(other) { return this.x === other.x; }
  }`,
  );
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  const inputs = report.diagnostics[0]!.counterexample!;
  expect(inputs['this.order']).toMatch(/^"token-?\d+"$/);
  expect(inputs['this.order']).not.toEqual(inputs['other.order']);
});

test('preserves the initial token and alias identity through a defaulted setter', async () => {
  const report = await check(
    declaration +
      `
    /** @param {string} [order]
     * @ensures this.order === order
     */
    set(order = this.order) { this.order = order; return this; }
    /** @param {Angle} other
     * @snapshot initial = this.order
     * @ensures this.order === old(other.order)
     * @ensures this !== other || initial === other.order
     */
    copy(other) { return this.set(other.order); }
  }`,
  );
  expect(report).toEqual({ verified: ['Angle.set', 'Angle.copy'], diagnostics: [] });
});

test.each([
  'this.order + s',
  'this.order * 2',
  's === 0n',
  's === this.x',
  'this.order === 1',
  's < this.order',
  'Math.abs(s)',
  's.length',
  's === "XYZ"',
])('rejects unsupported string expression %s', async (expression) => {
  const report = await check(
    declaration +
      `
    /** @param {string} s
     * @ensures true
     */
    bad(s) { return ${expression}; }
  }`,
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test.each(['this.order = 0n', 'this.order += s', 'this.x = s', 'this.order = other.order'])(
  'rejects incompatible assignments %s',
  async (assignment) => {
    const report = await check(
      declaration +
        `
    /** @param {string} s
     * @param {Numeric} other
     * @ensures true
     */
    bad(s,other) { ${assignment}; return this; }
  }
  class Numeric { /** @type {number} */ order; }`,
    );
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).toHaveLength(1);
  },
);

test('a foreign class must respect explicitly declared string fields in read-only methods', async () => {
  const report = await check(
    declaration +
      `}
  class Other {
    /** @param {Angle} e
     * @ensures true
     */
    bad(e) { return e.order + 1; }
  }`,
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
});

test.each(["'xyz'", 'string | number', "'xyz' | 'zyx'"])(
  'disallows narrowed or mixed string declarations %s',
  (type) => {
    expect(() => declaredFields('/** @type {' + type + '} */\n order;')).toThrow('Only plain string fields');
  },
);

function declaredFields(members: string) {
  const file = ts.createSourceFile('vector.js', 'class Vector {\n' + members + '\n}', ts.ScriptTarget.Latest, true);
  const cls = file.statements[0];
  if (!ts.isClassDeclaration(cls)) throw new Error('Expected a class');
  return stringFields(cls);
}

test('only receiver writes participate in string field consistency checks', () => {
  const field = '/** @type {string} */\n order;\n';
  const assignment = 'constructor(other){\n/** @type {number} */\nother.order = 0;\n}';
  expect(declaredFields(field + assignment)).toEqual(new Set(['order']));
  expect(() => declaredFields(field + assignment.replace('other.order', 'this.order'))).toThrow(
    'Conflicting field types for order',
  );
});
