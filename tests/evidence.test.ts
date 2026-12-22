import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verifyWithEvidence } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-evidence-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = ['--import', 'tsx', 'packages/cli/src/cli.ts'];
const clamp = 'examples/native/clamp.rts';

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
  const file = join(dir, 'read.rts');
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
  const report = await verifyWithEvidence([file, pack], { approvedContracts: [pack] });
  expect(report.diagnostics).toHaveLength(1);
  expect(report.evidence).toMatchObject([{ name: 'read', trusted: [{ name: 'Sensor.sample', file: pack }] }]);
  expect(report.evidence[0].goals).toContainEqual(
    expect.objectContaining({
      method: 'solver',
      result: 'unsat',
      violation: 'Precondition failed calling Sensor.sample',
    }),
  );
  expect(await compile([clamp, pack], { approvedContracts: ['es'] })).toMatchObject({
    verified: ['clamp'],
    diagnostics: [{ file: pack, message: 'Unapproved contract pack' }],
    outputs: [],
  });
});

test('checks implicit packs even when reusing a session and blocks CLI emission', async () => {
  const session = createVerificationSession();
  const root = join(dir, 'root.rts');
  writeFileSync(root, 'export function root(x: number): number requires x >= 0; { return Math.sqrt(x); }');
  for (const numericMode of ['float64', 'mixed'] as const) {
    const accepted = await session.verify([root], { numericMode, approvedContracts: ['es'] });
    expect(accepted.verified).toEqual(['root']);
    const rejected = await session.verify([root], { numericMode, approvedContracts: [] });
    expect(rejected).toMatchObject({ verified: [], reused: 0 });
    expect(rejected.diagnostics).toMatchObject([
      { message: 'Unsupported library method Math.sqrt' },
      { file: expect.stringMatching(/es.math\.d\.ts$/), message: 'Unapproved contract pack' },
    ]);
    // A pack that no function uses needs no approval.
    expect((await verifyWithEvidence([clamp], { numericMode, approvedContracts: [] })).evidence).toMatchObject([
      { name: 'clamp', trusted: [] },
    ]);
  }
  const out = join(dir, 'out');
  const run = spawnSync(
    process.execPath,
    [...cli, 'build', '--outDir', out, '--float64', '--approved-contracts', 'none', root],
    { encoding: 'utf8' },
  );
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Unapproved contract pack');
  expect(existsSync(out)).toBe(false);
});

test('audits the premises of each goal separately and never uses a later assumption', async () => {
  const pack = join(dir, 'meter.d.ts');
  const file = join(dir, 'meter.rts');
  writeFileSync(
    pack,
    `interface Meter {
    /** @range 1 100 */
    readonly capacity: number;
    /** @range 2 100 */
    readonly unused: number;
    /** @ensures result === 7 */
    sample(): number;
    /** @ensures result === 8 */
    spare(): number;
  }`,
  );
  const source = `function read(m: Meter): number
    ensures value: result === 7;
    ensures positive: m.capacity > 0;
    ensures independent: true;
  {
    const a = m.sample();
    const b = m.spare();
    return a;
  }`;
  writeFileSync(file, source);
  const options = { numericMode: 'safe-integer' as const };
  const report = await verifyWithEvidence([file, pack], options);
  expect(report.diagnostics).toEqual([]);
  const [read] = report.evidence;
  expect(read.trusted).toHaveLength(4);
  const facts = Object.fromEntries(read.goals.filter((g) => g.clause).map((g) => [g.clause, g.support]));
  expect(facts).toEqual({
    value: { minimal: true, used: [{ kind: 'external', name: 'Meter.sample' }] },
    positive: { minimal: true, used: [{ kind: 'field', name: 'm.capacity' }] },
    independent: { minimal: true, used: [] },
  });
  writeFileSync(file, source.replace('return a;', 'return b;'));
  expect((await verifyWithEvidence([file, pack], options)).diagnostics[0].clause).toBe('value');
});

test('proof support names only necessary callee summaries, including in certificate mode', async () => {
  const file = join(dir, 'calls.rts');
  writeFileSync(
    file,
    `
    function a(n:bigint):bigint ensures result > n; { return n+1n; }
    function b(n:bigint):bigint ensures result < n; { return n-1n; }
    function caller(n:bigint):bigint requires n > 0n; ensures result > n; {
      const unused = b(n);
      return a(n);
    }`,
  );
  const report = await verifyWithEvidence([file], { requireCertificates: true });
  expect(report.diagnostics).toEqual([]);
  const goals = report.evidence.at(-1)!.goals;
  expect(goals[0].support).toBeUndefined();
  expect(goals.at(-1)).toMatchObject({
    method: 'checked-linear-certificate',
    support: { minimal: true, used: [{ kind: 'callee', name: 'a' }] },
  });
});
