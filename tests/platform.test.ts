import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'proofscript-platform-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(name: string, code: string) {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}

test('proves both platform examples with explicit packs', async () => {
  const report = await verify(['examples/platform/canvas.pts', 'examples/platform/buffer.pts'], {
    contracts: ['dom', 'node'],
  });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['readUInt24LE', 'rightAlignedX']);
}, 30_000);

test('does not silently load the Node pack', async () => {
  const report = await verify(['examples/platform/buffer.pts']);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('rejects a read one byte beyond the last valid offset', async () => {
  const source = fixture(
    'past-end.pts',
    `
    export function pastEnd(bytes: Buffer): number {
      return bytes.readUInt8(bytes.length);
    }`,
  );
  const report = await verify([source], { contracts: ['node'] });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Read out of bounds: readUInt8');
});

test.each([
  ['readUInt8', 1, 255],
  ['readUInt16BE', 2, 65535],
  ['readUInt16LE', 2, 65535],
  ['readUInt32BE', 4, 4294967295],
  ['readUInt32LE', 4, 4294967295],
] as const)('checks the last legal %s read and its result range', async (method, width, max) => {
  const source = fixture(
    'boundary.pts',
    `
    export function last(bytes: Buffer): number
      requires bytes.length >= ${width};
      ensures 0 <= result && result <= ${max};
    {
      return bytes.${method}(bytes.length - ${width});
    }`,
  );
  expect(await verify([source], { contracts: ['node'] })).toEqual({ verified: ['last'], diagnostics: [] });
});

test('requires enough bytes for the entire read', async () => {
  const source = fixture(
    'short.pts',
    `
    export function truncated(bytes: Buffer): number
      requires bytes.length === 3;
    {
      return bytes.readUInt32LE(0);
    }`,
  );
  const report = await verify([source], { contracts: ['node'] });
  expect(report.diagnostics[0]?.message).toBe('Read out of bounds: readUInt32LE');
});

test('accepts an explicit local declaration file and uses both endpoints', async () => {
  const pack = fixture(
    'sensor.d.ts',
    `
    interface Sensor {
      /** @range 0 100 */
      readonly humidity: number;
    }`,
  );
  const source = fixture(
    'sensor.pts',
    `
    export function deficit(sensor: Sensor): number
      ensures 0 <= result && result <= 100;
    {
      return 100 - sensor.humidity;
    }`,
  );
  expect(await verify([source], { contracts: [pack] })).toEqual({ verified: ['deficit'], diagnostics: [] });
});
