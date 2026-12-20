import { expect, test } from 'vitest';
import { createVerificationSession, type QueryTiming } from '../packages/core/src/verify.js';

test('reports attempts and reuses completed proofs even with a different trace listener', async () => {
  const session = createVerificationSession();
  const events: QueryTiming[] = [];
  const paths = ['examples/native/samples.rts'];
  const cold = await session.verify(paths, { onQuery: (event) => events.push(event) });
  expect(cold.diagnostics).toEqual([]);
  expect(events).toContainEqual(
    expect.objectContaining({ functionName: 'sample', goal: 1, category: 'feasibility', outcome: 'sat' }),
  );
  expect(events.some((event) => event.outcome === 'unsat' && event.category === 'obligation')).toBe(true);
  for (const event of events) {
    expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(event.timeoutMs).toBeGreaterThan(0);
  }
  const warm = await session.verify(paths, {
    onQuery: () => {
      throw new Error('unexpected solver attempt');
    },
  });
  expect(warm.reused).toBe(cold.checked);
});
