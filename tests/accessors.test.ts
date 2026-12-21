import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-accessors-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string) {
  const path = join(dir, 'accessors' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
async function failure(text: string) {
  return (await check(text)).diagnostics[0];
}

const source = `class Light {
  /** @ensures Object.is(result,this.intensity * Math.PI) */
  get power() { return this.intensity * Math.PI; }
  /** @param {number} p
   * @ensures Object.is(this.intensity,p / Math.PI)
   * @ensures Object.is(this.width,old(this.width))
   */
  set power(p) { this.intensity = p / Math.PI; }
}`;
test('getter and setter of the same name have independent contracts', async () => {
  expect(await check(source)).toEqual({ verified: ['Light.get.power', 'Light.set.power'], diagnostics: [] });
  const bad = await check(source.replace('this.intensity = p', 'this.width = p'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
});
test('guards overflow using a numeric local and retains entry values', async () => {
  const text = `class Lamp {
 /** @requires Object.is(this.x,1e308)
  * @ensures Object.is(result,5e307)
  */
 get power(){ const a = this.x*2; return Number.isFinite(a) || !Number.isFinite(this.x) ? a*0.25 : this.x*(2*0.25); }
 /** @param {number} p
  * @ensures Object.is(this.x,old(this.x)+p)
  */
 set power(p){this.x=this.x+p;}
 }`;
  expect((await check(text)).diagnostics).toEqual([]);
  expect((await check(text.replace('this.x*(2*0.25)', 'a*0.25'))).diagnostics[0]?.message).toBe('Postcondition failed');
});
test.each([
  ['get power()', 'static get power()'],
  ['get power()', 'get [name]()'],
  ['this.intensity * Math.PI', 'this.power * Math.PI'],
  ['return this.intensity', 'return this.power'],
  ['return this.intensity', 'return this.call()'],
  ['return this.intensity', 'return this.intensity++'],
  ['return this.intensity', 'const x = x; return this.intensity'],
  ['return this.intensity', 'return this.intensity; return this.intensity'],
  ['this.intensity = p', 'this.power = p'],
  ['this.intensity = p', 'this.intensity += p'],
  ['this.intensity = p', 'this.intensity = external()'],
  ['this.intensity = p', 'this.intensity = 1;this.intensity = p'],
  ['@param {number}', '@param {string}'],
  ['set power(p)', 'set power(p=1)'],
  ['Object.is(this.width,old(this.width))', 'result === this'],
  ['get power()', 'get power(){return 0;} get power()'],
])('rejects invalid accessor replacement %s with %s', async (from, to) => {
  expect((await check(source.replace(from, to))).diagnostics.length).toBeGreaterThan(0);
});

test('a well-known iterator symbol cannot replace a string accessor', async () => {
  const iterable = source.replace('class Light {', 'class Light { *[Symbol.iterator](){ yield this.intensity; }');
  expect((await check(iterable)).verified).toEqual(['Light.get.power', 'Light.set.power']);
  for (const replacement of ['Symbol[key]', 'key', '"power"'])
    expect((await check(iterable.replace('Symbol.iterator', replacement))).diagnostics[0]?.message).toMatch(
      /shadow an accessor/,
    );
  expect((await check('const Symbol = { iterator: "power" };\n' + iterable)).diagnostics[0]?.message).toMatch(
    /Shadowed intrinsics/,
  );
});

test('accessors support numeric negation but reject boolean negation as arithmetic', async () => {
  const negative = source.replaceAll('this.intensity * Math.PI', '-this.intensity');
  expect((await check(negative)).diagnostics).toEqual([]);
  expect((await check(negative.replace('return -', 'return !'))).diagnostics).not.toEqual([]);
});

// Reduced from Camera.reversedDepth and BufferAttribute.needsUpdate in Three.js.
const flags = `class Camera {
  constructor() {
    /** @type {boolean} */
    this._reversedDepth = false;
    this.version = 0;
  }
  /** @type {boolean}
   * @ensures result === this._reversedDepth
   */
  get reversedDepth() { return this._reversedDepth; }
  /** @param {boolean} value
   * @ensures this._reversedDepth === value
   * @ensures Object.is(this.version, old(this.version))
   */
  set reversedDepth(value) { this._reversedDepth = value; }
  /** @returns {boolean}
   * @ensures result === true
   */
  get isCamera() { return true; }
  /** @param {boolean} value
   * @ensures Object.is(this.version, value === true ? old(this.version) + 1 : old(this.version))
   * @ensures this._reversedDepth === old(this._reversedDepth)
   */
  set needsUpdate(value) { if (value === true) this.version++; }
}`;
const names = ['Camera.get.reversedDepth', 'Camera.set.reversedDepth', 'Camera.get.isCamera', 'Camera.set.needsUpdate'];

test('boolean fields, getter results and setter arguments keep their declared type', async () => {
  const path = join(dir, 'flags.js');
  writeFileSync(path, flags);
  const report = await verifyWithAssumptions([path], { isolated: true, numericMode: 'float64' });
  expect(report).toMatchObject({ verified: names, diagnostics: [] });
  // The field declaration is an assumption about every instance, so it is reported.
  expect(Object.fromEntries(report.assumptions.map((item) => [item.name, item.parameters]))).toEqual({
    'Camera.get.reversedDepth': [{ name: 'this$_reversedDepth', sort: 'boolean' }],
    'Camera.set.reversedDepth': [
      { name: 'value', sort: 'boolean' },
      { name: 'this$_reversedDepth', sort: 'boolean' },
      { name: 'this$version', sort: 'float64' },
    ],
    'Camera.get.isCamera': [],
    'Camera.set.needsUpdate': [
      { name: 'value', sort: 'boolean' },
      { name: 'this$version', sort: 'float64' },
      { name: 'this$_reversedDepth', sort: 'boolean' },
    ],
  });
  const constant = flags.replace('return true', 'return false');
  expect((await failure(constant))?.message).toMatch(/^TS2367 .*'false' and 'true'/);
  expect(await check(constant.replace('result === true', 'result === false'))).toMatchObject({ verified: names });
});

test.each([
  ['return this._reversedDepth', 'return !this._reversedDepth', { 'this._reversedDepth': 'false' }],
  ['this._reversedDepth = value', 'this._reversedDepth = !value', { value: 'false' }],
  ['this._reversedDepth = value', 'this._reversedDepth = true', { value: 'false' }],
  ['this._reversedDepth = value', 'this._reversedDepth = this._reversedDepth', {}],
  ['this._reversedDepth = value', 'if (value) this._reversedDepth = value', { value: 'false' }],
  ['if (value === true) this.version++', 'this.version++', { value: 'false' }],
  ['if (value === true)', 'if (value === false)', {}],
  ['if (value === true)', 'if (value !== true)', {}],
  ['if (value === true)', 'if ((value || this._reversedDepth) && !value)', {}],
  ['if (value === true) this.version++', 'if (value === true) this.version--', { value: 'true' }],
  ['if (value === true) this.version++;', 'if (value) { this._reversedDepth = !value; }', { value: 'true' }],
])('finds a counterexample for the boolean accessor %s replaced by %s', async (from, to, inputs) => {
  expect(await failure(flags.replace(from, to))).toMatchObject({
    message: 'Postcondition failed',
    counterexample: inputs,
  });
});

test('an undeclared field stays a number, with NaN unequal to itself', async () => {
  const untyped = flags.replace('/** @type {boolean} */', '');
  // A documented boolean getter is no evidence about the field it reads.
  expect((await failure(untyped))?.message).toBe(
    'Expected a single boolean getter return. Undeclared fields are numbers: declare a boolean field with @type {boolean}',
  );
  expect((await failure(flags.replace('this._reversedDepth = value', 'this.version = value')))?.message).toBe(
    'Expected a numeric value for this.version. Undeclared fields are numbers: declare a boolean field with @type {boolean}',
  );
  expect((await failure(flags.replace('this._reversedDepth = value', 'this._reversedDepth = 1')))?.message).toBe(
    'Expected a boolean value for this._reversedDepth',
  );
  const getter =
    'class Camera {\n/** @ensures result === this._reversedDepth */\nget reversedDepth() { return this._reversedDepth; } }';
  expect(await failure(getter)).toMatchObject({
    message: 'Postcondition failed',
    counterexample: { 'this._reversedDepth': 'NaN' },
  });
});

test.each([
  ['/** @type {boolean}\n   * @ensures result === this', '/** @type {number}\n   * @ensures result === this'],
  ['return this._reversedDepth', 'return this.version'],
  ['return this._reversedDepth', 'return -this._reversedDepth'],
  ['return this._reversedDepth', 'return this._reversedDepth === 1'],
  ['return this._reversedDepth', 'return this._reversedDepth ? 1 : 0'],
  ['return true', 'return 1'],
  ['this._reversedDepth = value', 'this._reversedDepth = this.version'],
  ['this._reversedDepth = value', 'this._reversedDepth++'],
  ['this._reversedDepth = value', 'const next = value; this._reversedDepth = next + 1'],
  [
    '@param {boolean} value\n   * @ensures this._reversedDepth',
    '@param {boolean|number} value\n   * @ensures this._reversedDepth',
  ],
  ['if (value === true) this.version++', 'if (value === 1) this.version++'],
  ['if (value === true) this.version++', 'if (this.version) this.version++'],
  ['if (value === true) this.version++', 'if (value === true) this.version++; else this.version--'],
  ['if (value === true) this.version++;', 'if (value === true) { this.version++; this.version++; }'],
  ['if (value === true) this.version++', 'if (value === true) this.version += 1'],
  ['if (value === true) this.version++', 'if (value === true) this.reversedDepth = value'],
])('rejects mixed or unsupported boolean accessor %s replaced by %s', async (from, to) => {
  const changed = flags.replace(from, to);
  expect(changed).not.toBe(flags);
  const result = await check(changed);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(/^Expected |^Nested accessor /);
});

test('methods read and write declared boolean fields', async () => {
  const text = `class Renderer {
  constructor() {
    /** @type {boolean} */
    this.reversedDepthBuffer = false;
    this.version = 0;
  }
  /** @ensures result === (this.reversedDepthBuffer ? 0 : 1) */
  getClearDepth() { return this.reversedDepthBuffer === true ? 0 : 1; }
  /** @param {Renderer} other
   * @ensures result === this
   * @ensures this.reversedDepthBuffer === old(other.reversedDepthBuffer)
   * @ensures Object.is(this.version, old(this.version))
   */
  copy(other) { this.reversedDepthBuffer = other.reversedDepthBuffer; return this; }
}`;
  expect(await check(text)).toEqual({ verified: ['Renderer.getClearDepth', 'Renderer.copy'], diagnostics: [] });
  expect(await failure(text.replace('=== true ? 0 : 1', '=== true ? 1 : 0'))).toMatchObject({
    message: 'Postcondition failed',
  });
  expect(await failure(text.replace('= other.reversedDepthBuffer', '= !other.reversedDepthBuffer'))).toMatchObject({
    message: 'Postcondition failed',
  });
  expect((await failure(text.replace('= other.reversedDepthBuffer', '= other.version')))?.message).toMatch(/^TS2322/);
});
