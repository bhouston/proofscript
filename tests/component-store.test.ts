import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from 'vitest';
import { verifyComponentStore, TypedStore } from '../packages/core/src/verify.js';

const owner = 'InterleavedBufferAttribute';
const core = resolve('submodules/three.js/src/core');
const load = (name: string) => import(pathToFileURL(join(core, name + '.js')).href);
const file = join(core, owner + '.js');
const layouts = [
  { length: 1, stride: 1, width: 1, offset: 0 },
  { length: 12, stride: 6, width: 3, offset: 1 },
  { length: 35, stride: 7, width: 2, offset: 5 },
];

test('all complete rows and arbitrary untouched backing cells', async () => {
  for (const name of [owner, 'BufferAttribute']) {
    expect(await verifyComponentStore(join(core, name + '.js'), name)).toEqual({
      verified: [name + '.setComponent'],
      diagnostics: [],
    });
  }
  for (const layout of layouts) expect((await verifyComponentStore(file, owner, layout)).diagnostics).toEqual([]);
  for (const offset of [-1, 1, 0.5])
    expect((await verifyComponentStore(file, owner, { ...layouts[0], offset })).diagnostics).toHaveLength(1);
});

test('reject neighboring writes and arithmetic overflow even if canceled later', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'component-store-'));
  try {
    const mutant = join(dir, 'mutant.js');
    const original = readFileSync(file, 'utf8');
    const store = 'this.data.array[ index * this.data.stride + this.offset + component ] = value;';
    for (const extra of [' + 1', ' + 9007199254740991 - 9007199254740991']) {
      writeFileSync(mutant, original.replace(store, store.replace('component ]', 'component' + extra + ' ]')));
      const report = await verifyComponentStore(mutant, owner, layouts[1]);
      expect(report.diagnostics[0].counterexample).toHaveProperty('index');
    }
    writeFileSync(mutant, original.replace(store, store + ' this.data.array[0]=0;'));
    expect((await verifyComponentStore(mutant, owner)).diagnostics[0].message).toContain('Unsupported');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bulk copies snapshot the source for identical, overlapping and disjoint views', () => {
  for (const [start, dest] of [
    [1, 1],
    [1, 2],
    [2, 1],
    [0, 4],
  ]) {
    const actual = Float32Array.from([0, 1, 2, 3, 4, 5, 6, 7]);
    const view = new TypedStore('Float32', actual.byteLength).view();
    actual.forEach((v, i) => view.put(i, v));
    const source = view.subarray(start, start + 4);
    expect(source.buffer).toBe(view.buffer);
    expect(source.byteOffset).toBe(start * 4);
    const copy = source.slice();
    expect(copy.buffer).not.toBe(view.buffer);
    actual.set(actual.subarray(start, start + 4), dest);
    view.set(source, dest);
    expect(Array.from(actual, (_, i) => view.get(i))).toEqual([...actual]);
    source.put(0, -42);
    expect(copy.get(0)).toBe(start);
  }
});

test('reject invalid byte offsets, bounds and mixed formats', () => {
  const store = new TypedStore('Int16', 8);
  expect(() => store.view(1, 1)).toThrow();
  expect(() => store.view(2, 4)).toThrow();
  expect(() => store.view().set(new TypedStore('Uint16', 4).view())).toThrow();
  expect(() => store.view().set(store.view(), 1)).toThrow();
  expect(() => store.view().put(0, 2, true)).toThrow();
});

test('compare rounded values and all neighboring elements with actual fork setters', async () => {
  const { InterleavedBuffer } = await load('InterleavedBuffer');
  const { InterleavedBufferAttribute } = await load(owner);
  const types = {
    Float32: Float32Array,
    Float64: Float64Array,
    Int8: Int8Array,
    Uint8: Uint8Array,
    Int16: Int16Array,
    Uint16: Uint16Array,
    Int32: Int32Array,
    Uint32: Uint32Array,
  };
  for (const format of Object.keys(types) as (keyof typeof types)[]) {
    const normalized = !format.startsWith('Float');
    const values = format.startsWith('Uint') ? [0, 0.5, 1] : [-1, -0.5, -0, 1 / 3, 1];
    for (const { stride, offset, width, length } of layouts) {
      const backing = new types[format](length + 2).fill(17);
      const actual = backing.subarray(1, length + 1);
      const attribute = new InterleavedBufferAttribute(
        new InterleavedBuffer(actual, stride),
        width,
        offset,
        normalized,
      );
      const model = new TypedStore(format, backing.byteLength).view();
      backing.forEach((v, i) => model.put(i, v));
      for (const value of values) {
        const index = length / stride - 1,
          component = width - 1;
        attribute.setComponent(index, component, value);
        model.subarray(1, length + 1).put(index * stride + offset + component, value, normalized);
        expect(Array.from(backing, (_, i) => model.get(i))).toEqual([...backing]);
      }
    }
  }
});

test('layout validation distinguishes equivalent indexing from unsupported storage effects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'layout-'));
  try {
    const path = join(dir, 'layout.js');
    const declaration = `class BufferAttribute {
      setComponent(index,component,value) {
        if(this.normalized) value = this._normalize(value);
        this.array[(index * this.itemSize) + component - 0] = value;
        return this;
      }
    }`;
    const check = async (text: string) => {
      writeFileSync(path, text);
      return verifyComponentStore(path, 'BufferAttribute');
    };
    expect(await check(declaration)).toEqual({ verified: ['BufferAttribute.setComponent'], diagnostics: [] });
    for (const text of [
      'class BufferAttribute {}',
      declaration.replace('return this', 'return value'),
      declaration.replace('this.array', 'this.other'),
      declaration.replace('component - 0', 'component % 2'),
      declaration.replace('this.itemSize', 'this.unknown'),
    ])
      expect((await check(text)).diagnostics[0].message).toContain('Unsupported setComponent');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
