import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verifyWithTests } from '../src/verify.js';

function fixture() {
  const dir = mkdtempSync('regression-');
  return {
    source: join(dir, 'price #50%.js'),
    output: join(dir, 'price.test.mjs'),
    [Symbol.dispose]() {
      rmSync(dir, { recursive: true });
    },
  };
}

const broken = `/**
 * @param {bigint} x
 * @param {boolean} flag
 * @param {number} count
 * @requires x === -2n && flag && count === -1
 * @ensures count !== -1 || result === (flag ? -x : x)
 */
export function price(x, flag, count) { return x; }
`;

test('generated tests exercise the original JS implementation before and after a fix', async () => {
  using files = fixture();
  writeFileSync(files.source, broken);
  const { tests, diagnostics } = await verifyWithTests([files.source], files.output);
  expect(diagnostics).toHaveLength(1);
  expect(tests).toContain('price(-2n, true, -1)');
  writeFileSync(files.output, tests!);
  const run = () => spawnSync(process.execPath, ['--test', files.output], { encoding: 'utf8' });
  const before = run();
  expect(before.status).toBe(1);
  expect(before.stdout).toContain('AssertionError');
  writeFileSync(files.source, broken.replace('return x;', 'return flag ? -x : x;'));
  expect(run().status).toBe(0);
});

test('skip non-exports, abstract inputs, native modules and unsupported predicates', async () => {
  using files = fixture();
  writeFileSync(
    files.source,
    broken.replace('export ', '') +
      `
/**
 * @param {readonly number[]} a
 * @ensures result > 0
 */
export function lengthOf(a) { return a.length; }
`,
  );
  const other = files.source + '.ts';
  writeFileSync(
    other,
    `import { ensures, forall } from 'proofscript';
export function bad(x: number): number {
  ensures((y: number) => forall(0, 2, i => y > i));
  return x;
}`,
  );
  const { tests, diagnostics } = await verifyWithTests(
    [files.source, other, 'examples/failing/broken.pts'],
    files.output,
  );
  expect(diagnostics.map((d) => d.message)).toEqual(Array(4).fill('Postcondition failed'));
  expect(tests).toBeUndefined();
});

test('CLI emits a TypeScript replay, keeps the JSON report and refuses to overwrite', () => {
  using files = fixture();
  const run = () =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/cli.ts', 'check', '--json', '--gen-tests', files.output, 'examples/failing/clamp.ts'],
      { encoding: 'utf8' },
    );
  const before = run();
  expect(before.status).toBe(1);
  expect(Object.keys(JSON.parse(before.stdout))).toEqual(['verified', 'diagnostics']);
  expect(readFileSync(files.output, 'utf8')).toContain('brokenClamp');
  writeFileSync(files.output, 'existing');
  expect(run().status).toBe(2);
  expect(readFileSync(files.output, 'utf8')).toBe('existing');
});
