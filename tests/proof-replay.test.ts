import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { generateLinearProof, replayLinearProof, verify } from '@rattlescript/core';

const dir = mkdtempSync(join(tmpdir(), 'replay-linear-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function program(minimum: number) {
  const file = join(dir, 'bound.rts');
  writeFileSync(
    file,
    `export function bound(x:bigint):bigint
    requires x >= ${minimum}n;
    ensures result >= 1n;
    {return x + 1n;}`,
  );
  return [file];
}

test('replay serialized guarded proofs independently of solver obligation checks', async () => {
  const files = ['examples/native/clamp.rts'];
  const { proof, diagnostics } = await generateLinearProof(files);
  expect(diagnostics).toEqual([]);
  expect(proof?.steps.some((s) => s.rule === 'linear-combination' && s.weights.length > 1)).toBe(true);
  const categories: string[] = [];
  const report = await replayLinearProof(files, JSON.parse(JSON.stringify(proof)), {
    onQuery: (q) => categories.push(q.category),
  });
  expect(report).toEqual({ verified: ['clamp'], diagnostics: [] });
  expect(categories).toEqual(['feasibility']);
});

test('changing just one premise invalidates the recording even for a still valid theorem', async () => {
  const { proof } = await generateLinearProof(program(0));
  expect((await replayLinearProof(program(0), proof)).diagnostics).toEqual([]);
  expect((await verify(program(1))).diagnostics).toEqual([]);
  const stale = await replayLinearProof(program(1), proof);
  expect(stale.verified).toEqual([]);
  expect(stale.diagnostics[0].message).toContain('premises changed');
  expect((await replayLinearProof(program(-1), proof)).diagnostics[0].message).toContain('Stale proof');
});

test('reject stale, missing, extra and unsupported steps, malformed weights and unsupported formats', async () => {
  const files = program(0);
  const { proof } = await generateLinearProof(files);
  const step = proof!.steps.filter((s) => s.rule === 'linear-combination').find((s) => s.weights.length > 0)!;
  expect(step.weights.length).toBeGreaterThan(0);
  const error = async (input: unknown) => (await replayLinearProof(files, input)).diagnostics[0]?.message;
  expect(await error({})).toContain('Unsupported linear proof format');
  expect(await error({ ...proof, steps: [] })).toContain('Missing proof step');
  expect(await error({ ...proof, steps: [...proof!.steps, step] })).toContain('unused steps');
  expect(
    await error({ ...proof, steps: proof!.steps.map((s) => (s === step ? { ...s, rule: 'trust-me' } : s)) }),
  ).toContain('Unsupported');
  for (const value of ['0', '-1', '1.5', '1'.repeat(1250)]) {
    const weights = step.weights.map((row) => row.map(() => value));
    expect(await error({ ...proof, steps: proof!.steps.map((s) => (s === step ? { ...s, weights } : s)) })).toContain(
      'Invalid linear proof weights',
    );
  }
  step.formulas[0] = 'false';
  expect(await error(proof)).toContain('Stale proof');
});

test('unsupported nonlinear proof generation reports the gap and publishes no partial proof', async () => {
  const file = join(dir, 'square.rts');
  writeFileSync(file, 'export function square(x:bigint):bigint ensures result >= 0n; { return x*x; }');
  const report = await generateLinearProof([file]);
  expect(report.proof).toBeUndefined();
  expect(report.diagnostics[0].message).toContain('Unsupported linear proof step');
});
