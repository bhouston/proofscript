import { Aliases } from '../packages/core/src/alias.js';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { checkPermissions, FieldUsage, type MethodFields } from '../packages/core/src/field-access.js';
import { ObjectArrays } from '../packages/core/src/object-arrays.js';

function declare(arrays: ObjectArrays, condition: string) {
  const file = ts.createSourceFile('shape.ts', condition, ts.ScriptTarget.Latest, true);
  const statement = file.statements[0];
  if (!ts.isExpressionStatement(statement)) throw new Error('Expected a shape predicate');
  arrays.declare(statement.expression, new Set(['this']));
}

test('nested object arrays keep independent widths for each constant path', () => {
  const arrays = new ObjectArrays();
  declare(arrays, '(this.views[0].planes.length === 2)');
  declare(arrays, 'this.views[1].planes.length === 3');
  declare(arrays, 'this.views[0].planes.length === 2');
  expect(arrays.width('this$views$0$planes')).toBe(2);
  expect(arrays.width('this$views$1$planes')).toBe(3);
  expect(() => declare(arrays, 'this.views[1].planes.length === 2')).toThrow('Conflicting');
});

test.each(['this.views[i]', 'this.views?.[0]', 'this?.views[0]', 'other.views[0]', 'other[0]'])(
  'ignores unstable or unknown object paths through %s',
  (path) => {
    const arrays = new ObjectArrays();
    declare(arrays, path + '.planes.length === 2');
    expect(() => arrays.width('this$views$0$planes')).toThrow('Expected @requires this.views.0.planes.length');
  },
);

test.each(['0.5', '4294967296'])('rejects impossible array length %s', (width) => {
  expect(() => declare(new ObjectArrays(), 'this.views.length === ' + width)).toThrow('Invalid object array length');
});

test('only complete summaries can authorize field permissions, even empty allowlists', () => {
  const methods: MethodFields = new Map();
  const usage = new FieldUsage();
  usage.add('this$views$0', 'x', 'read');
  usage.unsupported();
  usage.save(methods, 'move');
  expect(methods.has('move')).toBe(false);
  for (const permissions of [{ reads: [] }, { writes: [] }, { preserves: [] }])
    expect(() => checkPermissions(methods, 'move', permissions)).toThrow('complete effect summary');
  expect(methods.permissions).toBeUndefined();
  checkPermissions(methods, 'move', { notification: 'changed' });
  expect(methods.permissions?.get('move')).toEqual({ notification: 'changed' });
});

test('object array reads require canonical indices and a declared width', () => {
  const arrays = new ObjectArrays();
  const type = { file: ts.createSourceFile('view.ts', 'class View {}', ts.ScriptTarget.Latest), name: 'View' };
  expect(() => arrays.read('this$views', type, '0', false)).toThrow('Expected @requires');
  declare(arrays, 'this.views.length === 1');
  expect(arrays.read('this$views', type, '0', false)).toEqual({ root: 'this$views$0', type });
  expect(() => arrays.read('this$views', type, '0', true)).toThrow('constant object array index');
  for (const index of ['00', '-1', 'i'])
    expect(() => arrays.read('this$views', type, index, false)).toThrow('constant object array index');
  expect(() => arrays.read('this$views', type, '1', false)).toThrow('out of bounds');
});

test('alias identity is symmetric and rejects roots outside the declared scope', () => {
  const aliases = new Aliases(new Set(['this', 'arg']));
  expect(aliases.identity('arg', 'this')).toBe(aliases.identity('this', 'arg'));
  expect(() => aliases.identity('missing', 'this')).toThrow('Unknown object');
  expect(() => aliases.identity('this', 'missing')).toThrow('Unknown object');
});
