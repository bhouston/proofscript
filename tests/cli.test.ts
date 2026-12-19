import { execFileSync, spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

const cli = ['--import', 'tsx', 'src/cli.ts'];

test('CLI returns structured output on success', () => {
  const output = execFileSync(process.execPath, [...cli, 'check', '--json', 'examples/refund.js'], {
    encoding: 'utf8',
  });
  expect(JSON.parse(output)).toEqual({ verified: ['refund'], diagnostics: [] });
}, 15000);

test('CLI separates verification failures from usage errors', () => {
  const error = spawnSync(process.execPath, [...cli, 'check', 'examples/failing/caller.ts'], {
    encoding: 'utf8',
  });
  expect(error.status).toBe(1);
  expect(error.stderr).toContain('Precondition failed calling withdraw');
  expect(error.stderr).toContain('balance = 0');
  const empty = spawnSync(process.execPath, [...cli, 'check'], { encoding: 'utf8' });
  expect(empty.status).toBe(2);
  expect(empty.stderr).toContain('Usage');
}, 15000);
