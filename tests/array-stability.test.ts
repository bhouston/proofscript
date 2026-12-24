import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect, afterAll } from 'vitest';
import { verify, createVerificationSession } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'guarded-read-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const options = { isolated: true };
function write(source: string) {
  const file = join(dir, 'scan.js');
  writeFileSync(file, source);
  return [file];
}
const check = async (text: string) => (await verify(write(text), options)).diagnostics;
const scan = `class List {
  /** @requires denseArray(this.a)
   * @ensures validArrayReads()
   */
  scan(){
    const alias=this.a;
    if(this.a.length>0){
      this.wrapper(alias);
      return this.a[0];
    }
    return 0;
  }
  wrapper(arg){ this.effect(arg); }
  effect(x){ x.length=0; }
}`;
test('shrink via a wrapper invalidates the original guard, a fresh guard restores it', async () => {
  expect((await check(scan))[0]).toMatchObject({ message: 'Postcondition failed', abstract: true });
  expect(await check(scan.replace('return this.a[0];', 'if(alias.length>0){return this.a[0];}return 0;'))).toEqual([]);
  expect(await check(scan.replace('x.length=0;', 'x[0]=42;'))).toEqual([]);
});

test('unknown callbacks invalidate captured lengths even with no arguments', async () => {
  const unknown = scan
    .replace('@ensures', '@requires unknownEffects(this.callback)\n * @ensures')
    .replace('this.wrapper(alias);', 'this.callback();');
  expect((await check(unknown))[0]?.message).toContain('Postcondition failed');
  expect(await check(unknown.replace('return this.a[0];', 'if(this.a.length>0){return this.a[0];}return 0;'))).toEqual(
    [],
  );
});

test('separate roots may alias unless declared disjoint, slices have independent storage', async () => {
  const other = scan
    .replace('@ensures', '@requires denseArray(this.b)\n * @ensures')
    .replace('alias=this.a;', 'alias=this.b;');
  expect((await check(other))[0]?.message).toContain('Postcondition failed');
  expect(await check(other.replace('@ensures', '@requires disjointStorage(this.a,this.b)\n * @ensures'))).toEqual([]);
  expect(await check(scan.replace('alias=this.a;', 'alias=this.a.slice();'))).toEqual([]);
});

test('element facts depend on shared backing storage, independently of bounds', async () => {
  const typed = scan
    .replace('denseArray', 'typedView')
    .replace('validArrayReads()', 'result === 7')
    .replace('alias=this.a;', 'alias=this.a.subarray();')
    .replace('this.wrapper(alias);', 'if(this.a[0]===7){this.wrapper(alias);')
    .replace('return this.a[0];', 'return this.a[0];}return 7;')
    .replace('return 0;', 'return 7;')
    .replace('x.length=0;', 'x[0]=9;');
  expect((await check(typed))[0]?.message).toContain('Postcondition failed');
  expect(await check(typed.replace('subarray', 'slice'))).toEqual([]);
  expect(await check(typed.replace('x[0]=9;', ''))).toEqual([]);
  expect(await check(typed.replace('result === 7', 'validArrayReads()'))).toEqual([]);
});

test('cached scan is checked again when a wrapped preserving helper changes', async () => {
  const session = createVerificationSession();
  const original = write(scan.replace('x.length=0;', ''));
  expect((await session.verify(original, options)).checked).toBe(1);
  expect((await session.verify(original, options)).reused).toBe(1);
  const changed = await session.verify(write(scan), options);
  expect(changed.checked).toBe(1);
  expect(changed.diagnostics[0]?.message).toContain('Postcondition failed');
});

test('actual BufferAttribute.clearUpdateRanges invalidates a captured list guard', async () => {
  const file = resolve('submodules/three.js/src/core/BufferAttribute.js');
  const source = readFileSync(file, 'utf8');
  const start = source.indexOf('clearUpdateRanges() {');
  const clear = source.slice(start, source.indexOf('}', start) + 1);
  const fixture = scan
    .replaceAll('this.a', 'this.updateRanges')
    .replace('this.effect(arg);', 'this.clearUpdateRanges();')
    .replace('effect(x){ x.length=0; }', clear);
  expect((await check(fixture))[0]?.message).toContain('Postcondition failed');
  const { BufferAttribute } = await import(pathToFileURL(file).href);
  const attribute = new BufferAttribute(new Float32Array(4), 1);
  attribute.addUpdateRange(0, 1);
  const alias = attribute.updateRanges;
  expect(alias.length).toBe(1);
  attribute.clearUpdateRanges();
  expect(alias[0]).toBeUndefined();
});

test.each([
  ['scan()', 'scan(arg)', 'no-argument guarded scan'],
  ['validArrayReads()', 'result === 9007199254740992', 'safe integer result'],
  ['validArrayReads()', 'result > 0', 'Unsupported guarded scan clause'],
  ['@ensures validArrayReads()', '', 'guarded scan postcondition'],
  ['@ensures', '@requires disjointStorage(this.a,this.a)\n * @ensures', 'disjoint storage clause'],
  ['this.a[0]', 'this.a[4294967295]', 'array index literal'],
  ['this.a[0]', 'this.a?.[0]', 'Optional array access'],
  ['this.a[0]', '0', 'at least one indexed read'],
  ['this.a.length>0', 'this.a.length', 'Expected an array guard'],
  ['this.a.length>0', 'this.a.length!==0', 'Unsupported array guard'],
  ['alias=this.a', 'alias=this.b', 'known array reference'],
  ['alias=this.a', 'alias=this.a.subarray()', 'Unsupported array view operation'],
  ['alias=this.a', 'alias=this.a, alias=this.a', 'fresh array alias'],
  ['denseArray', 'typedView', 'Cannot assign typed view length'],
  ['denseArray(this.a)', 'denseArray(other)', 'Expected an array identity'],
  ['this.wrapper(alias)', 'this.a()', 'Cannot call array storage'],
  ['this.wrapper(alias)', 'this.wrapper()', 'unconditional array helper'],
  ['wrapper(arg)', 'wrapper(arg=this.a)', 'array helper parameters'],
  ['this.effect(arg)', 'this.wrapper(arg)', 'excessive array helper expansion'],
  ['x.length=0', 'x.length=1', 'Unsupported array effect'],
  ['x.length=0', 'while(true){}', 'Unsupported guarded scan statement'],
  ['return 0;', '', 'Each scan path must return'],
  [
    'wrapper(arg)',
    'constructor() {\n/** @type {float64} */\nthis.z = 0; }\nwrapper(arg)',
    'Numeric annotations are unsupported',
  ],
])('rejects unsupported scan change %s → %s', async (before, after, message) => {
  const issues = await check(scan.replace(before, after));
  expect(issues[0]?.message).toContain(message);
});

test('guarded scans cannot inline a helper with unproved preconditions', async () => {
  const guarded = scan.replace('wrapper(arg)', '/** @requires arg.length > 0 */\n  wrapper(arg)');
  expect((await check(guarded))[0]?.message).toContain('Expected unconditional array helper');
});
