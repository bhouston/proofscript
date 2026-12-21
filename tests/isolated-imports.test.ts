import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-isolated-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
// Each case gets its own directory so that module names can repeat.
function check(files: Record<string, string>) {
  const base = join(dir, String(id++));
  mkdirSync(base);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, name), text);
  return verify([join(base, 'main.js')], { isolated: true, numericMode: 'float64' });
}

const constants = `export const RGFormat = 1030;
export const RG11_EAC_Format = 37490;
export const RED_GREEN_RGTC2_Format = 36285;
export const WebGLCoordinateSystem = 2000;
export const WebGPUCoordinateSystem = 2001;`;

const packed = `import { RGFormat, RG11_EAC_Format, RED_GREEN_RGTC2_Format } from './constants.js';
/** @param {number} format
 * @return {boolean}
 * @ensures result === ( format === 1030 || format === 37490 || format === 36285 )
 */
function isPackedRGFormat( format ) {
  return format === RGFormat || format === RG11_EAC_Format || format === RED_GREEN_RGTC2_Format;
}`;

const backends = `import { WebGLCoordinateSystem, WebGPUCoordinateSystem } from './constants.js';
class WebGLBackend {
  /** @ensures result === 2000 */
  get coordinateSystem() { return WebGLCoordinateSystem; }
}
class WebGPUBackend {
  /** @ensures result === 2001 */
  get coordinateSystem() { return WebGPUCoordinateSystem; }
}`;

test('a function compares against imported numeric constants', async () => {
  expect(await check({ 'constants.js': constants, 'main.js': packed })).toEqual({
    verified: ['isPackedRGFormat'],
    diagnostics: [],
  });
});

test.each([
  ['an omitted format', packed.replace(' || format === RED_GREEN_RGTC2_Format', ''), constants],
  ['a changed constant', packed, constants.replace('37490', '37491')],
])('a function with %s fails its contract', async (_, main, values) => {
  const { verified, diagnostics } = await check({ 'constants.js': values, 'main.js': main });
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toBe('Postcondition failed');
});

test('getters return imported numeric constants', async () => {
  expect(await check({ 'constants.js': constants, 'main.js': backends })).toEqual({
    verified: ['WebGLBackend.get.coordinateSystem', 'WebGPUBackend.get.coordinateSystem'],
    diagnostics: [],
  });
});

// TypeScript rejects a literal mismatch under ===. Object.is reaches the solver.
test.each([
  ['result === $1', 'TS2367'],
  ['Object.is(result, $1)', 'Postcondition failed'],
])('swapped coordinate systems fail both getters under %s', async (contract, message) => {
  const swapped = backends
    .replace('return WebGLCoordinateSystem', 'return WebGPU')
    .replace('return WebGPUCoordinateSystem', 'return WebGLCoordinateSystem')
    .replace('return WebGPU;', 'return WebGPUCoordinateSystem;')
    .replace(/result === (\d+)/g, contract);
  const { verified, diagnostics } = await check({ 'constants.js': constants, 'main.js': swapped });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([
    expect.stringContaining(message),
    expect.stringContaining(message),
  ]);
});

test('follows aliases, renamed imports and named re-exports', async () => {
  const files = {
    'values.js': 'const gl = 2000; const base = gl; export { base as WebGL }; export const GPU = 2001;',
    'constants.js':
      "export { WebGL as WebGLCoordinateSystem } from './values.js';\n" +
      "import { GPU } from './values.js'; export const WebGPUCoordinateSystem = GPU;",
    'main.js': backends.replace(/result === (\d+)/g, 'Object.is(result, $1)'),
  };
  expect(await check(files)).toMatchObject({ diagnostics: [], verified: { length: 2 } });
  files['values.js'] = files['values.js'].replace('2001', '2000');
  expect((await check(files)).diagnostics[0]?.message).toBe('Postcondition failed');
});

const first = "import { WebGLCoordinateSystem as System } from './constants.js';\n";
const getter = `class Backend {
  /** @ensures result === 2000 */
  get coordinateSystem() { return System; }
}`;
const fn = `/** @return {number}
 * @ensures result === 2000 */
function coordinateSystem() { return System; }`;
test.each([
  ['Circular numeric import', "import { A } from './other.js'; export const WebGLCoordinateSystem = A;"],
  ['Circular numeric import', 'const a = b; const b = a; export { a as WebGLCoordinateSystem };'],
  ['Circular numeric import', "export { System as WebGLCoordinateSystem } from './main.js';"],
  ['Mutable numeric import', 'export let WebGLCoordinateSystem = 2000;'],
  ['Mutable numeric import', 'var system = 2000; export { system as WebGLCoordinateSystem };'],
  ['Mutable numeric import', 'let system = 2000; export const WebGLCoordinateSystem = system;'],
  ['Expected a closed numeric import', 'export const WebGLCoordinateSystem = Number("2000");'],
  ['Expected a closed numeric import', 'export const WebGLCoordinateSystem = globalThis.system;'],
  ['Expected a closed numeric import', 'export const WebGLCoordinateSystem = missing;'],
])('rejects %s: %s', async (message, values) => {
  const other = "import { WebGLCoordinateSystem } from './constants.js'; export const A = WebGLCoordinateSystem;";
  for (const body of [getter, fn]) {
    const result = await check({ 'constants.js': values, 'other.js': other, 'main.js': first + body });
    expect(result.verified).toEqual([]);
    expect(result.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
  }
});
