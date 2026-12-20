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
