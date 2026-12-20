import ts from 'typescript';
import { expect, test } from 'vitest';
import { Aliases } from '../packages/core/src/alias.js';
import { MatrixStorage, unrollLoop } from '../packages/core/src/matrix.js';

function statement(source: string) {
  return ts.createSourceFile('matrix.js', source, ts.ScriptTarget.Latest, true).statements[0]!;
}
function expression(source: string) {
  const stmt = statement(source);
  if (!ts.isExpressionStatement(stmt)) throw Error('Expected an expression');
  return stmt.expression;
}

test('unequal widths imply disequality only for roots present in the model', () => {
  const storage = new MatrixStorage(ts.factory.createNodeArray([]));
  const owners = new Set(['a', 'b']);
  storage.declare(expression('a.elements.length === 1'), owners);
  storage.declare(expression('b.elements.length === 2'), owners);
  storage.declare(expression('c.elements.length === 2'), owners);
  expect(() => storage.storage('c')).toThrow(/requires c.elements/);
  const arrays = new Set(['a$elements', 'b$elements']);
  expect(storage.constraints(owners, new Aliases(owners))).toEqual(['!alias$a$b']);
  expect(storage.constraints(arrays, new Aliases(arrays))).toEqual(['!alias$a$elements$b$elements']);
});

test.each(['a[i]', 'a[1 * 1]'])('rejects symbolic or non-additive indices: %s', (text) => {
  const storage = new MatrixStorage(ts.factory.createNodeArray([]));
  const access = expression(text);
  if (!ts.isElementAccessExpression(access)) throw Error('Expected an index');
  expect(() => storage.index(access, 3, new Map([['i', 1]]))).toThrow(/fixed numeric index/);
});

test('variable search bounds cannot be used for writes', () => {
  const loop = statement('for (let i=0;i<n;i++){ a[i]=b[i]; }');
  if (!ts.isForStatement(loop)) throw Error('Expected a loop');
  expect(() => unrollLoop(loop, () => ({ count: 4, limit: 'n' }))).toThrow(/read-only search/);
});

test('a constant loop may invoke a helper once per iteration', () => {
  const loop = statement('for (let i=0;i<4;i++){ this.visit(i); }');
  if (!ts.isForStatement(loop)) throw Error('Expected a loop');
  const result = unrollLoop(loop, () => {
    throw Error('Expected a literal bound');
  });
  expect(result).toMatchObject({ index: 'i', count: 4 });
  expect(result.call?.getText()).toBe('this.visit(i)');
});
