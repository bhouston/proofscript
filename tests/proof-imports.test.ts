import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function save(name: string, source: string) {
  const path = join(dir, name + '.rts');
  writeFileSync(path, source);
  return path;
}

const step = `export spec function zeroPrefix(a:readonly bigint[],end:number): boolean {
  return end <= a.length && forall(0,end,i => a[i] === 0n);
}
export lemma function extend(a:readonly bigint[],i:number):void
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a,i) && a[i] === 0n;
  ensures zeroPrefix(a,i+1);
{}`;

test('an imported specification and prefix lemma are verified once and erased across both roots', async () => {
  const proofs = save('prefix', step);
  const caller = (name: string) =>
    save(
      name,
      `import {extend, zeroPrefix} from './prefix.rts';
    export function ${name}(a: readonly bigint[], i:number):number
    requires 0 <= i && i < a.length;
    requires zeroPrefix(a,i) && a[i] === 0n;
    ensures zeroPrefix(a,result);
    { extend(a,i); return i+1; }`,
    );
  const result = await compile([caller('advance'), caller('next')]);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified.toSorted()).toEqual(['advance', 'extend', 'next', 'zeroPrefix']);
  expect(result.outputs).toHaveLength(2);
  const library = await compile([proofs]);
  expect(library.outputs[0].javascript + library.outputs[0].declarations).not.toMatch(/extend|import|zeroPrefix/);
  for (const { name, javascript, declarations } of result.outputs) {
    expect(javascript + declarations).not.toMatch(/extend|import|zeroPrefix/);
    const module = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript));
    expect(module[name]([0n, 0n], 1)).toBe(2);
  }
});

test('weakened and false imported guarantees invalidate the dependent proof', async () => {
  const source = (post: string) =>
    save(
      'growth',
      `export lemma function positive(x:bigint):void
  requires x>=0n; ensures ${post}; {}`,
    );
  const client = save(
    'client',
    `import {positive} from './growth.rts';
  function use(x:bigint):void { positive(x*x); assert x*x>=0n; }`,
  );
  const session = createVerificationSession();
  source('x>=0n');
  expect(await session.verify([client])).toMatchObject({ checked: 2, diagnostics: [] });
  expect(await session.verify([client])).toMatchObject({ reused: 2 });
  source('true');
  expect(await session.verify([client])).toMatchObject({ checked: 2, reused: 0 });
  const bad = source('x>0n');
  expect(await compile([client])).toMatchObject({
    outputs: [],
    diagnostics: [{ file: bad, message: 'Postcondition failed' }, { message: 'Unverified callee positive' }],
  });
});

test('a weakened imported specification invalidates a transitive client', async () => {
  const edit = (op: string) => save('condition', `export spec function allowed(n:bigint):boolean{return n ${op} 0n;}`);
  edit('>');
  save(
    'bridge',
    `import {allowed} from './condition.rts';
  export spec function positiveInput(n:bigint):boolean {return allowed(n);}`,
  );
  const path = save(
    'transitive',
    `import {positiveInput} from './bridge.rts';
  export function use(n:bigint):bigint requires positiveInput(n); ensures result > 0n; {return n;}`,
  );
  const session = createVerificationSession();
  expect(await session.verify([path])).toMatchObject({ checked: 3, diagnostics: [] });
  edit('>=');
  const r = await session.verify([path]);
  expect(r).toMatchObject({
    checked: 3,
    reused: 0,
    diagnostics: [{ file: path, message: 'Postcondition failed', counterexample: { n: '0' } }],
  });
  expect(r.diagnostics).toEqual((await verify([path])).diagnostics);
});

test('proof imports cannot be circular', async () => {
  const path = save('one', `import {two} from './two.rts'; export lemma function one():void ensures true; {two();}`);
  save('two', `import {one} from './one.rts'; export lemma function two():void ensures true; {one();}`);
  const r = await compile([path]);
  expect(r.outputs).toEqual([]);
  expect(r.diagnostics[0].message).toContain('Circular proof import');
});

test.each([
  "import {run} from './lib.rts';",
  "import {p as q} from './lib.rts';",
  "import {p} from './lib.rts'; function leak():boolean{return p();}",
  "import {p} from './lib.js';",
  "import {p} from './missing.rts';",
])('rejects unsupported imports or use in executable code %s', async (source) => {
  save('lib', 'export function run():bigint{return 1n;} export spec function p():boolean{return true;}');
  const r = await verify([save('unsupported', source)]);
  expect(r.diagnostics.length).toBeGreaterThan(0);
});
