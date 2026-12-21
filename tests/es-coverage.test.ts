import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-es-coverage-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(source: string) {
  const file = join(dir, 'array.rts');
  writeFileSync(file, source);
  return file;
}

const arrays = [
  [Int8Array, -128, 127],
  [Uint8Array, 0, 255],
  [Uint8ClampedArray, 0, 255],
  [Int16Array, -32768, 32767],
  [Uint16Array, 0, 65535],
  [Int32Array, -2147483648, 2147483647],
  [Uint32Array, 0, 4294967295],
] as const;

test('checks relative reads and search ranges across integer typed arrays', async () => {
  const source = arrays
    .map(
      ([type, lo, hi]) => `
    export function read${type.name}(a: ${type.name}, i: number): number
      requires -a.length <= i && i < a.length;
      ensures ${lo} <= result && result <= ${hi};
    { return a.at(i); }

    export function search${type.name}(a: ${type.name}, x: number): number
      ensures -1 <= result && result < a.length;
      ensures result === -1 || (${lo} <= x && x <= ${hi});
    { return a.lastIndexOf(x); }

    function absent${type.name}(a: ${type.name}): boolean
      ensures result;
    { return !a.includes(${lo - 1}) && a.indexOf(${hi + 1}) === -1; }
  `,
    )
    .join('\n');
  const report = await compile([fixture(source)], { numericMode: 'safe-integer', contracts: ['es'] });
  expect(report.diagnostics).toEqual([]);
  const mod = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript)
  );
  for (const [type, lo, hi] of arrays) {
    const a = new type([lo, hi, lo]);
    const read = mod['read' + type.name];
    const search = mod['search' + type.name];
    expect(read(a, -a.length)).toBe(lo);
    expect(read(a, -2)).toBe(hi);
    expect(read(a, a.length - 1)).toBe(lo);
    expect(search(a, lo)).toBe(2);
    expect(search(a, hi + 1)).toBe(-1);
  }
});

test('rejects relative reads that could return undefined', async () => {
  const file = fixture(`
    function empty(a: Uint8Array): number { return a.at(-1); }
    function past(a: Uint8Array): number { return a.at(a.length); }
    function before(a: Uint8Array): number
      requires a.length === 3;
    { return a.at(-4); }
  `);
  const report = await verify([file], { numericMode: 'safe-integer', contracts: ['es'] });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(Array(3).fill('Precondition failed calling Uint8Array.at'));
});

test('empty arrays never match and in-range values can still be absent', async () => {
  const file = fixture(`
    function empty(a: Int32Array, x: number): boolean
      requires a.length === 0;
      ensures result;
    { return !a.includes(x) && a.lastIndexOf(x) === -1; }

    function present(a: Int32Array): boolean
      requires a.length > 0;
      ensures result;
    { return a.includes(0); }

    function found(a: Int32Array): number
      requires a.length > 0;
      ensures result >= 0;
    { return a.lastIndexOf(0); }
  `);
  const report = await verify([file], { numericMode: 'safe-integer', contracts: ['es'] });
  expect(report.verified).toEqual(['empty']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test('proves float64 Math ranges under their domain guards', async () => {
  const file = fixture(`
    function wave(x: number): number
      requires Number.isFinite(x);
      ensures -1 <= result && result <= 1;
    { return Math.sin(x); }
    function cosine(x: number): number
      requires Number.isFinite(x);
      ensures -1 <= result && result <= 1;
    { return Math.cos(x); }
    function arc(x: number): number
      requires -1 <= x && x <= 1;
      ensures -2 < result && result < 2;
    { return Math.asin(x); }
    function angle(x: number): number
      requires -1 <= x && x <= 1;
      ensures 0 <= result && result < 4;
    { return Math.acos(x); }
    function slope(x: number): number
      requires !Number.isNaN(x);
      ensures -2 < result && result < 2;
    { return Math.atan(x); }
    function direction(x: number, y: number): number
      requires !Number.isNaN(x) && !Number.isNaN(y);
      ensures -4 < result && result < 4;
    { return Math.atan2(y, x); }
    function distance(x: number, y: number): number
      requires !Number.isNaN(x) && !Number.isNaN(y);
      ensures result >= 0;
    { return Math.hypot(x, y); }
    function root(x: number): number
      requires x <= 0;
      ensures result <= 0;
    { return Math.cbrt(x); }
    function scale(x: number): number
      requires !Number.isNaN(x);
      ensures result >= 0;
    { return Math.exp(x); }
    function logarithms(x: number): boolean
      requires x >= 1;
      ensures result;
    { return Math.log(x) >= 0 && Math.log2(x) >= 0 && Math.log10(x) >= 0; }
  `);
  const report = await verify([file], { numericMode: 'float64' });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toHaveLength(10);
});

test('rejects invalid Math inputs and leaves overflow possible', async () => {
  const file = fixture(`
    function infinite(): number { return Math.sin(Infinity); }
    function angle(): number { return Math.acos(-1.01); }
    function distance(): number { return Math.hypot(1, NaN); }
    function logarithm(): number { return Math.log2(-1); }
    function overflow(): number
      ensures Number.isFinite(result);
    { return Math.exp(1000); }
  `);
  const report = await verify([file], { numericMode: 'float64' });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling Math.sin',
    'Precondition failed calling Math.acos',
    'Precondition failed calling Math.hypot',
    'Precondition failed calling Math.log2',
    'Postcondition failed',
  ]);
});
