import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from 'vitest';
import { verifyCleanup } from '../packages/core/src/verify.js';

const model = 'acquire(); try { if (early) return; use(); } finally { release(); }';
test('tracks early return, fallthrough, throw and catch policies', () => {
  const result = verifyCleanup(model);
  expect(result.diagnostics).toEqual([]);
  expect(result.exits.map((x) => x.completion)).toEqual(['return', 'normal', 'throw']);
  const caught = model.replace('finally', 'catch (error) {throw error;} finally');
  expect(verifyCleanup(caught).verified).toBe(true);
  const handled = caught.replace('throw error;', 'return;');
  expect(verifyCleanup(handled).verified).toBe(false);
  expect(verifyCleanup(handled, { propagate: false }).verified).toBe(true);
});
test.each([
  '',
  'release();release();',
  'release();use();',
  'release();return;',
  'release();throw "other";',
  'unknown();',
  'while(true){}',
  'release(;',
])('rejects unsafe or unsupported finalizer %s', (code) => {
  expect(verifyCleanup(model.replace('release();', code)).verified).toBe(false);
});
test('fork restores the borrowed renderer context once when render throws', async () => {
  const { default: Pipeline } = await import(
    /* @vite-ignore */ pathToFileURL(resolve('submodules/three.js/src/renderers/common/DirectRenderPipeline.js')).href
  );
  const original = {},
    borrowed = {},
    error = new Error('render');
  for (const fail of [true, false]) {
    const writes: object[] = [];
    let current = original;
    const renderer = {
      get contextNode() {
        return current;
      },
      set contextNode(value) {
        current = value;
        writes.push(value);
      },
      getOutputRenderTarget: () => null,
      xr: { enabled: false },
      toneMapping: 2,
      outputColorSpace: 'test',
      dithering: true,
      render() {
        expect(current).toBe(borrowed);
        if (fail) throw error;
      },
    };
    const run = () =>
      Pipeline.prototype.render.call(
        {
          renderer,
          _update() {},
          _getBackgroundNode: () => null,
          _contextNode: borrowed,
          _contextData: { onBeforePipelineCallbacks: [], onAfterPipelineCallbacks: [] },
        },
        {},
        {},
      );
    if (fail) expect(run).toThrow(error);
    else run();
    expect(writes).toHaveLength(2);
    expect(writes[0]).toBe(borrowed);
    expect(writes[1]).toBe(original);
    expect(renderer).toMatchObject({ toneMapping: 2, outputColorSpace: 'test', dithering: true });
  }
});

test('binding-free catches may handle use failures only with propagation disabled', () => {
  const source = 'acquire(); try { use(); } catch { release(); return; } release();';
  expect(verifyCleanup(source).diagnostics).toEqual(['Masked use exception']);
  expect(verifyCleanup(source, { propagate: false }).verified).toBe(true);
  expect(verifyCleanup('if (ready) acquire(); else acquire(); release();').exits).toHaveLength(2);
  expect(verifyCleanup('acquire(); acquire(); release();').diagnostics).toEqual(['Repeated acquisition']);
});

test.each(['throw error;', 'try { use(); } catch (other) {}', 'obj.acquire();', 'use?.();'])(
  'unsupported cleanup code reports the offending syntax for %s',
  (body) => {
    expect(verifyCleanup(body).diagnostics[0]).toContain('Unsupported cleanup syntax');
  },
);

test('exhausting the cleanup path budget cannot certify a partial exploration', () => {
  const body = 'acquire();' + 'if (flag) {}'.repeat(15) + 'release();';
  expect(verifyCleanup(body)).toEqual({
    verified: false,
    diagnostics: ['Error: Cleanup path budget exhausted'],
    exits: [],
  });
});
