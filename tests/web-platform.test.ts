import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'proofscript-web-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string, pack: string) {
  const file = join(dir, 'test.pts');
  writeFileSync(file, source);
  return verify([file], { contracts: [pack] });
}

async function load(example: string, pack: string) {
  const report = await compile([`examples/platform/${example}.pts`], { contracts: [pack] });
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs).toHaveLength(1);
  return import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript));
}

test('PCM decoding agrees with Node for both signed limits and nonzero offsets', async () => {
  const { pcm24 } = await load('audio', 'node');
  const bytes = Buffer.alloc(8);
  for (const value of [-8388608, -65537, -1, 0, 1, 65536, 8388607]) {
    for (let i = 0; i <= bytes.length - 3; i++) {
      bytes.writeIntLE(value, i, 3);
      expect(pcm24(bytes, i)).toBe(bytes.readIntLE(i, 3));
    }
  }
});

test('checks drawing buffer arithmetic with structural dimension fixtures', async () => {
  const { pixelCount } = await load('viewport', 'dom');
  for (const [width, height] of [
    [0, 0],
    [1280, 720],
    [16384, 16384],
  ]) {
    expect(pixelCount({ drawingBufferWidth: width, drawingBufferHeight: height })).toBe(width * height);
  }
});

test('crop uses intrinsic video dimensions even when layout dimensions differ', async () => {
  const { squareCrop } = await load('video', 'dom');
  for (const [videoWidth, videoHeight] of [
    [0, 0],
    [1080, 1920],
    [1920, 1080],
    [4294967295, 4294967295],
  ]) {
    expect(squareCrop({ width: 100, height: 100, videoWidth, videoHeight })).toBe(Math.min(videoWidth, videoHeight));
  }
});

test.each([
  ['readInt8', 1, 128],
  ['readInt16LE', 2, 32768],
  ['readInt16BE', 2, 32768],
  ['readInt32LE', 4, 2147483648],
  ['readInt32BE', 4, 2147483648],
] as const)('tracks the range and width of %s', async (method, width, bound) => {
  const report = await check(
    `
    function valid(b: Buffer): number
      requires b.length === ${width};
      ensures -${bound} <= result && result < ${bound};
    { return b.${method}(0); }
    function short(b: Buffer): number
      requires b.length === ${width - 1};
    { return b.${method}(0); }
  `,
    'node',
  );
  expect(report.verified).toEqual(['valid']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Read out of bounds: ' + method]);
});

test('indexed byte reads also require a valid offset', async () => {
  const report = await check('function bad(b: Buffer): number { return b[b.length]; }', 'node');
  expect(report.diagnostics[0]?.message).toMatch(/Read out of bounds/);
});

test('checks dimensions, collection lengths and status ranges against DOM declarations', async () => {
  const report = await check(
    `
    function bounds(image: HTMLImageElement, bitmap: ImageBitmap, nodes: NodeList, elements: HTMLCollection, gl: WebGLRenderingContext, xhr: XMLHttpRequest, response: Response): boolean
      ensures result;
    {
      return image.naturalWidth <= 4294967295 && bitmap.height >= 0 &&
        nodes.length >= 0 && elements.length <= 4294967295 &&
        gl.drawingBufferWidth <= 2147483647 && xhr.readyState <= 4 &&
        xhr.status <= 65535 && response.status >= 0;
    }
  `,
    'dom',
  );
  expect(report).toEqual({ verified: ['bounds'], diagnostics: [] });
});
