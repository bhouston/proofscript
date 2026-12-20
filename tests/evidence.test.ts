import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verifyWithEvidence } from '../src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'proofscript-evidence-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = ['--import', 'tsx', 'src/cli.ts'];
const clamp = 'examples/native/clamp.pts';

test('distinguishes precondition witnesses from certified goals at original source positions', () => {
  const json = execFileSync(process.execPath, [...cli, 'check', '--evidence', '--require-certificates', clamp], {
    encoding: 'utf8',
  });
  const { evidence, diagnostics } = JSON.parse(json);
  expect(diagnostics).toEqual([]);
  const [entry] = evidence;
  expect(entry.name).toBe('clamp');
  expect(entry.goals[0]).toMatchObject({ result: 'sat', method: 'solver' });
  expect(entry.goals.slice(1)).toHaveLength(6);
  for (const goal of entry.goals.slice(1))
    expect(goal).toMatchObject({ result: 'unsat', method: 'checked-linear-certificate' });
  expect(entry.goals[3]).toMatchObject({ line: 4, violation: 'Postcondition failed' });
});

test('records external caller obligations alongside trusted declarations and drops failed proofs', async () => {
  const pack = join(dir, 'sensor.d.ts');
  const file = join(dir, 'read.pts');
  writeFileSync(
    pack,
    `interface Sensor {
    /**
     * @requires x >= 0
     * @ensures result === x
     */
    sample(x: number): number;
  }`,
  );
  writeFileSync(
    file,
    `
    function read(s: Sensor): number ensures result === 1; { return s.sample(1); }
    function broken(s: Sensor): number { return s.sample(-1); }
  `,
  );
  const report = await verifyWithEvidence([file], { contracts: [pack], approvedContracts: [pack] });
  expect(report.diagnostics).toHaveLength(1);
  expect(report.evidence).toMatchObject([{ name: 'read', trusted: [{ name: 'Sensor.sample', file: pack }] }]);
  expect(report.evidence[0].goals).toContainEqual(
    expect.objectContaining({
      method: 'solver',
      result: 'unsat',
      violation: 'Precondition failed calling Sensor.sample',
    }),
  );
  expect(await compile([clamp], { contracts: [pack], approvedContracts: ['es'] })).toMatchObject({
    verified: [],
    diagnostics: [{ file: pack, message: 'Unapproved contract pack' }],
    outputs: [],
  });
});

test('checks implicit packs even when reusing a session and blocks CLI emission', async () => {
  const session = createVerificationSession();
  const numericMode = 'float64';
  const accepted = await session.verify([clamp], { numericMode, approvedContracts: ['es'] });
  expect(accepted.verified).toEqual(['clamp']);
  const rejected = await session.verify([clamp], { numericMode, approvedContracts: [] });
  expect(rejected).toMatchObject({ verified: [], reused: 0, diagnostics: [{ message: 'Unapproved contract pack' }] });
  const out = join(dir, 'out');
  const run = spawnSync(
    process.execPath,
    [...cli, 'build', '--outDir', out, '--float64', '--approved-contracts', 'none', clamp],
    { encoding: 'utf8' },
  );
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Unapproved contract pack');
  expect(existsSync(out)).toBe(false);
});
