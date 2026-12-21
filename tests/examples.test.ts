import { basename } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('verifies the TypeScript and JSDoc examples together', async () => {
  const report = await verify([
    'examples/clamp.ts',
    'examples/refund.js',
    'examples/blend.ts',
    'examples/count.js',
    'examples/truncate.js',
  ]);

  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual([
    'clamp',
    'countPositive',
    'firstZero',
    'limitOffset',
    'multiplyChannels',
    'refund',
    'truncate',
  ]);
}, 30_000);

test('finds reproducible counterexamples for all three buggy programs', async () => {
  const { diagnostics } = await verify([
    'examples/failing/clamp.ts',
    'examples/failing/caller.ts',
    'examples/failing/overflow.ts',
  ]);

  expect(diagnostics).toHaveLength(3);
  const byFile = Object.fromEntries(diagnostics.map((d) => [basename(d.file), d]));

  // Z3 can pick any input that takes the buggy branch.
  const clamp = byFile['clamp.ts'];
  expect(clamp).toMatchObject({ message: 'Postcondition failed', line: 5 });
  const { x, low, high, $result } = clamp.counterexample!;
  expect(BigInt(low) <= BigInt(high)).toBe(true);
  expect(BigInt(x) > BigInt(high)).toBe(true);
  expect($result).toBe(x);

  expect(byFile['caller.ts']).toMatchObject({
    message: 'Precondition failed calling withdraw',
    counterexample: { balance: '0' },
  });
  expect(byFile['overflow.ts']).toMatchObject({
    message: 'Unsafe integer arithmetic',
    counterexample: { count: String(Number.MAX_SAFE_INTEGER) },
  });
}, 30_000);
