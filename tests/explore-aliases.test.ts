import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { exploreAliases, aliasTests } from '../packages/cli/src/explore-aliases.js';

test('pairwise exploration respects disjointness and a configuration budget', () => {
  class Point {
    x = 8;
  }
  const fixture = {
    create: () => ({ receiver: new Point(), a: new Point(), b: new Point() }),
    requires: ({ receiver, a }: Record<string, unknown>) => receiver !== a,
    snapshot: () => null,
    invoke: () => null,
    check: () => true,
  };
  const report = exploreAliases(fixture, 3);
  expect(report.attempts).toBe(3);
  expect(report.cases.map((c) => c.alias)).toEqual([null, { target: ['b'], source: ['receiver'] }]);
  expect(report.skipped.map((s) => s.reason)).toEqual(['precondition', 'budget']);
  expect(aliasTests(report, './fixture.mjs')).toBeUndefined();
  expect(() => exploreAliases(fixture, 0)).toThrow(/budget/);
});

test('generated Node regressions fail on the pinned Box3 and pass after reading size before writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alias test-'));
  try {
    const fixture = join(dir, 'example #1.mjs');
    const tests = join(dir, 'test.mjs');
    const source = 'export * from ' + JSON.stringify(pathToFileURL(resolve('scripts/box3-aliases.mjs')).href) + ';\n';
    writeFileSync(fixture, source);
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', 'explore-aliases', fixture, ...args], {
        encoding: 'utf8',
      });
    const failure = cli('--gen-tests', tests);
    expect(failure.status, failure.stderr).toBe(1);
    const report = JSON.parse(failure.stdout);
    expect(report.cases).toMatchObject([
      { alias: null, passed: true },
      ...['min', 'max'].map((key) => ({
        alias: { target: ['target', 'center'], source: ['box', key] },
        passed: false,
        edits: [
          { path: ['box', 'max', 'x'], value: 1 },
          { path: ['target', 'radius'], value: 0 },
        ],
      })),
    ]);
    const replay = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', tests], { encoding: 'utf8' });
    const failed = replay();
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('# fail 2');
    writeFileSync(
      fixture,
      source +
        `
      export function invoke({box,target}) {
        const radius = box.getSize(target.center.clone()).length() * 0.5;
        box.getCenter(target.center);
        target.radius = radius;
        return target;
      }`,
    );
    const fixed = replay();
    expect(fixed.status, fixed.stdout).toBe(0);
    expect(fixed.stdout).toContain('# pass 2');
    expect(cli().status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
