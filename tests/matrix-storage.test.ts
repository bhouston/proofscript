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
  storage.declare(expression('a.cells.length === 1'), owners, () => true);
  storage.declare(expression('b.cells.length === 2'), owners, () => true);
  storage.declare(expression('c.cells.length === 2'), owners, () => true);
  expect(() => storage.storage('c', 'cells')).toThrow(/requires c.cells/);
  const arrays = new Set(['a$cells', 'b$cells']);
  expect(storage.constraints(owners, new Aliases(owners))).toEqual(['!alias$a$b']);
  expect(storage.constraints(arrays, new Aliases(arrays))).toEqual(['!alias$a$cells$b$cells']);
});

const onlyM = (_: string, field: string) => field === 'm';
test('only fields the caller types as numeric storage are claimed, whatever their name', () => {
  const storage = new MatrixStorage(ts.factory.createNodeArray([]));
  const owners = new Set(['a']);
  expect(storage.declare(expression('a.elements.length === 16'), owners, onlyM)).toBe(false);
  expect(storage.declare(expression('a.m.length === 16'), owners, onlyM)).toBe(true);
  expect(storage.storage('a')).toEqual({ root: 'a$m', width: 16 });
  expect(() => storage.storage('a', 'elements')).toThrow(/requires a.elements/);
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

test('one owner cannot declare two different storage fields', () => {
  const storage = new MatrixStorage(ts.factory.createNodeArray([]));
  const owners = new Set(['a']);
  storage.declare(expression('a.cells.length === 2'), owners, () => true);
  expect(() => storage.declare(expression('a.data.length === 2'), owners, () => true)).toThrow(
    'Conflicting matrix storage fields',
  );
});

test('a numeric array parameter outside the modeled objects declares nothing', () => {
  const fn = statement('/** @param {Array<number>} xs */\nfunction f(xs) {}');
  if (!ts.isFunctionDeclaration(fn)) throw Error('Expected a function');
  const storage = new MatrixStorage(fn.parameters);
  expect(storage.isArray('xs')).toBe(true);
  expect(storage.declare(expression('xs.length === 2'), new Set(), () => true)).toBe(false);
});
