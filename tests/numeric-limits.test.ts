import { contractEdits } from '../packages/core/src/contract-expression.js';
import { expect, test } from 'vitest';
import { expandLimits, limitEdits, rangePair } from '../packages/core/src/numeric-limits.js';

test('expanded constants map back to the original contract for diagnostics', () => {
  const source = 'x-Int8.MIN_VALUE < Uint64.MAX_VALUE + 1n';
  const offsets: number[] = [];
  const result = expandLimits(source, offsets);
  expect(result).toBe('x-(-128) < 18446744073709551615n + 1n');
  expect(offsets).toEqual([0, 1, ...Array(6).fill(2), 16, 17, 18, ...Array(21).fill(19), 35, 36, 37, 38, 39]);
  expect(limitEdits('Int8.MIN_VALUE', 7)).toEqual([{ start: 7, end: 21, text: '(-128)' }]);
});

test.each(['obj.Int8.MIN_VALUE', 'Uint8?.MAX_VALUE', 'Other.MIN_VALUE', 'Int8.MIN_VALUE +', '"Int8.MIN_VALUE"'])(
  'only expands complete direct reads, preserving %s',
  (source) => expect(expandLimits(source)).toBe(source),
);

test('range pairs only accept two integer bounds', () => {
  expect(rangePair(' Number.MIN_SAFE_INTEGER\tUint16.MAX_VALUE ')).toEqual({
    min: Number.MIN_SAFE_INTEGER,
    max: 65535,
  });
  for (const text of ['1', '1 2 3', '0 Float32.MIN_VALUE', '0 Uint64.MAX_VALUE'])
    expect(rangePair(text)).toBeUndefined();
});

test('malformed implications are left for parser diagnostics', () => {
  expect(contractEdits('implies(x, ) +')).toEqual([]);
});
