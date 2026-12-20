import { expect, test } from 'vitest';
import { fitsWindow, withinDomain, validReadWidth, validEncodingWidth } from '../packages/core/src/verified-ranges.js';
import { TypedStore } from '../packages/core/src/index.js';

test('windows agree with exact arithmetic even at the safe integer limit', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const values = [-max, -1, 0, 1, max - 1, max];
  for (const start of values)
    for (const count of values)
      for (const limit of [0, 1, max]) {
        expect(fitsWindow(start, count, limit)).toBe(
          start >= 0 && count >= 0 && BigInt(start) + BigInt(count) <= BigInt(limit),
        );
      }
  const store = new TypedStore('Uint8', max);
  expect(store.view(max, 0).length).toBe(0);
  for (const bad of [NaN, Infinity, 0.5, max]) expect(() => store.view(bad, 1)).toThrow(RangeError);
});
test('width and domain boundaries include a three-byte unencoded read', () => {
  for (const n of [-1, 0, 1, 2, 3, 4, 5]) {
    expect(validReadWidth(n)).toBe([1, 2, 3, 4].includes(n));
    if (validReadWidth(n)) expect(validEncodingWidth(n)).toBe([1, 2, 4].includes(n));
  }
  expect(withinDomain(0, 255, 0, 255)).toBe(true);
  expect(withinDomain(-1, 255, 0, 255)).toBe(false);
  expect(withinDomain(0, 256, 0, 255)).toBe(false);
});

test('typed stores reject misaligned or invalid operations before modifying the backing store', () => {
  expect(() => new TypedStore('toString' as never, 8)).toThrow('Unsupported typed view format');
  expect(() => new TypedStore('Int32', 5)).toThrow('Unaligned store');
  const store = new TypedStore('Int32', 8);
  expect(store.read(0)).toBe(0);
  store.write(0, 42);
  expect(() => store.read(1)).toThrow('Unaligned read');
  expect(() => store.write(1, 7)).toThrow('Unaligned write');
  expect(() => store.view(0, 0.5)).toThrow('Invalid typed view layout');
  for (const value of [NaN, -1.1, 1.1]) expect(() => store.write(0, value, true)).toThrow('Invalid normalized value');
  expect(store.read(0)).toBe(42);
});

test('integer writes match native truncation, wraparound and nonfinite conversion', () => {
  for (const format of ['Int8', 'Uint8'] as const) {
    const view = new TypedStore(format, 1).view();
    const native = format === 'Int8' ? new Int8Array(1) : new Uint8Array(1);
    for (const value of [-257.1, -128, -1, 128, 255, 256, Infinity, NaN]) {
      native[0] = value;
      view.put(0, value);
      expect(view.get(0)).toBe(native[0]);
    }
  }
});
