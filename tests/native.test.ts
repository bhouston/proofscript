import { basename } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../src/verify.js';

test('verifies native contracts, assertions, loop annotations and recursive induction', async () => {
  const report = await verify([
    'examples/native/clamp.pts',
    'examples/native/scan.pts',
    'examples/native/triangular.pts',
  ]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['clamp', 'findNonzero', 'triangular']);
}, 30_000);

test('maps a failing postcondition back to the original .pts file', async () => {
  const report = await verify(['examples/failing/broken.pts']);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toHaveLength(1);
  const failure = report.diagnostics[0];
  expect(basename(failure.file)).toBe('broken.pts');
  expect(failure).toMatchObject({ message: 'Postcondition failed', line: 3 });
  const { x, $result } = failure.counterexample!;
  expect(x).toBe('-1');
  expect($result).toBe(x);
});

test('checks a mixed set of native, TypeScript and JavaScript files', async () => {
  const report = await verify(['examples/native/clamp.pts', 'examples/blend.ts', 'examples/refund.js']);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['clamp', 'multiplyChannels', 'refund']);
});
