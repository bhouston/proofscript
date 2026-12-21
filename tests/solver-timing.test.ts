import { expect, test, vi } from 'vitest';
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

test('explicit solver budgets apply to main queries and invalidate session reuse', async () => {
  const session = createVerificationSession();
  const paths = ['examples/native/samples.rts'];
  for (const queryTimeoutMs of [5000, 6000]) {
    const events: QueryTiming[] = [];
    const result = await session.verify(paths, { queryTimeoutMs, onQuery: (e) => events.push(e) });
    expect(result.diagnostics).toEqual([]);
    expect(events.some((e) => e.timeoutMs === queryTimeoutMs)).toBe(true);
  }
  for (const queryTimeoutMs of [0, -1, 1.5, NaN, Infinity, 2147483648])
    await expect(session.verify(paths, { queryTimeoutMs })).rejects.toThrow('queryTimeoutMs');
});

test('RATTLESCRIPT_QUERY_TIMEOUT_MS replaces only the default budget', async ({ onTestFinished }) => {
  onTestFinished(() => void vi.unstubAllEnvs());
  const paths = ['examples/native/samples.rts'];
  const budgets = async (queryTimeoutMs?: number) => {
    const events: QueryTiming[] = [];
    await createVerificationSession().verify(paths, { queryTimeoutMs, onQuery: (e) => events.push(e) });
    return events.filter((e) => e.strategy === 'solver').map((e) => e.timeoutMs);
  };
  vi.stubEnv('RATTLESCRIPT_QUERY_TIMEOUT_MS', '4321');
  expect(new Set(await budgets())).toEqual(new Set([4321]));
  expect(new Set(await budgets(5000))).toEqual(new Set([5000]));
  vi.stubEnv('RATTLESCRIPT_QUERY_TIMEOUT_MS', 'soon');
  await expect(createVerificationSession().verify(paths)).rejects.toThrow('RATTLESCRIPT_QUERY_TIMEOUT_MS');
});
