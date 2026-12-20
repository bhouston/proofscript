import { expect, test } from 'vitest';
import { assertDataFields } from '../packages/core/src/index.js';

test('an existing writable field can change on a nonextensible receiver', () => {
  const own = Object.preventExtensions({ x: 1 });
  const inherited = Object.preventExtensions(Object.create({ x: 1 }));
  const frozen = Object.freeze({ x: 1 });
  const other = { x: 5 };
  const copy = (target: { x: number }) => {
    target.x = other.x;
  };
  assertDataFields(own, { write: ['x'] });
  copy(own);
  expect(own.x).toBe(5);
  expect(() => assertDataFields(inherited, { write: ['x'] })).toThrow(/own data property for x/);
  expect(() => copy(inherited)).toThrow(TypeError);
  assertDataFields(frozen, { read: ['x'] });
  expect(() => assertDataFields(frozen, { write: ['x'] })).toThrow(/writable data property for x/);
  expect(() => copy(frozen)).toThrow(TypeError);
});

test('a shared argument must satisfy both read and write requirements', () => {
  const point = { x: 2, y: 7 };
  const source = point;
  assertDataFields(source, { read: ['x', 'y'] });
  assertDataFields(point, { write: ['x', 'y'] });
  Object.defineProperty(point, 'y', { writable: false });
  assertDataFields(source, { read: ['x', 'y'] });
  expect(() => assertDataFields(point, { read: ['y'], write: ['x', 'y'] })).toThrow(/writable data property for y/);
});

test('rejects accessors and absent fields without calling user code', () => {
  let calls = 0;
  const target = Object.create(null);
  Object.defineProperty(target, 'x', {
    get() {
      calls++;
      return 0;
    },
    set() {
      calls++;
    },
  });
  expect(() => assertDataFields(target, { read: ['x'] })).toThrow(/own data property for x/);
  expect(() => assertDataFields(target, { write: ['x'] })).toThrow(/own data property for x/);
  expect(() => assertDataFields(target, { read: ['missing'] })).toThrow(/missing/);
  expect(calls).toBe(0);
  const key = Symbol('test');
  target[key] = undefined;
  assertDataFields(target, { write: [key] });
});
