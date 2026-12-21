import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify, verifyWithEvidence } from '../packages/core/src/index.js';
import { minimumProduct, maximumProduct } from '../packages/core/src/verified-arithmetic.js';

const file = 'packages/core/src/verified-arithmetic.js';
const options = { numericMode: 'safe-integer' as const, approvedContracts: [], requireCertificates: true };

test('the core arithmetic contracts have checked proofs, including both endpoints', async () => {
  const report = await verifyWithEvidence([file], options);
  expect(report.diagnostics).toEqual([]);
  const clauses = Object.fromEntries(
    report.evidence.map(({ name, goals }) => {
      const postconditions = goals.filter((goal) => goal.clause);
      for (const goal of postconditions) {
        expect(goal.result).toBe('unsat');
        expect(goal.method).toBe('checked-linear-certificate');
      }
      return [name, new Set(postconditions.map((goal) => goal.clause))];
    }),
  );
  expect(clauses).toEqual({
    safeInterval: new Set(['safe', 'complete']),
    minimumProduct: new Set(['lower', 'attained']),
    maximumProduct: new Set(['upper', 'attained']),
    remainderLower: new Set(['range', 'nonnegative', 'negative']),
    matchesEncodingRange: new Set(['width', 'origin', 'unsigned', 'signed']),
  });
});

test('dropping a corner product violates the lower bound', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rattlescript-core-'));
  try {
    const changed = join(dir, 'changed.js');
    writeFileSync(changed, readFileSync(file, 'utf8').replace('c < d ? c : d', 'c'));
    const report = await verify([changed], options);
    expect(report.diagnostics).toMatchObject([
      { message: 'Postcondition failed', clause: 'lower', counterexample: expect.any(Object) },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('interval products select either endpoint on both sides of zero', () => {
  const intervals = [
    [-5n, -2n],
    [-2n, 3n],
    [1n, 4n],
    [0n, 0n],
  ];
  for (const [a, b] of intervals)
    for (const [c, d] of intervals) {
      const corners: [bigint, bigint, bigint, bigint] = [a * c, a * d, b * c, b * d];
      const sorted = corners.toSorted((x, y) => Number(x - y));
      expect(minimumProduct(...corners)).toBe(sorted[0]);
      expect(maximumProduct(...corners)).toBe(sorted[3]);
    }
});
