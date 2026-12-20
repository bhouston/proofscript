import ts from 'typescript';
import { expect, test } from 'vitest';
import { emit } from '../packages/core/src/emit.js';
import { lower } from '../packages/core/src/frontend.js';

// Use a real checker but invoke each phase independently. TypeScript rejects
// some of these inputs before the verifier gets to apply its own restrictions.
function checked(text: string, lib = false) {
  const source = ts.createSourceFile('input.ts', text, ts.ScriptTarget.ES2022, true);
  const options: ts.CompilerOptions = {
    types: [],
    lib: lib ? ['lib.es2015.d.ts'] : [],
    noResolve: !lib,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile;
  host.getSourceFile = (file, ...args) => (file === source.fileName ? source : read(file, ...args));
  const program = ts.createProgram([source.fileName], options, host);
  return [source, program.getTypeChecker()] as const;
}

test.each([
  ["import main from './m';", 'Only named contract imports can be erased'],
  ["import { run } from './m';", 'Unrecognized contract import'],
  ["import { run } from '@rattlescript/core';", 'Unrecognized contract import'],
  ['export function f(x:number){return x+1;}', 'explicit return type'],
])('emission rejects unsupported module %s', (input, message) => {
  expect(() => emit(...checked(input))).toThrow(message);
});

test('erasure respects shadowing of an imported alias', () => {
  const out = emit(
    ...checked(
      "import { assert as check } from '@rattlescript/core'; check(true); export function run(check: () => void):void{ check(); }",
    ),
  );
  expect(out.javascript).toContain('check();');
  expect(out.javascript).not.toContain('check(true)');
  expect(out.declarations).toContain('check: () => void');
});

test.each([
  ["import {x} from 'other';", 'Only @rattlescript/core and relative imports'],
  ["import * as core from '@rattlescript/core';", 'Only named value imports'],
  ["import type {assert} from '@rattlescript/core';", 'Type imports are unsupported'],
  ['function f(a:number,a:number):void{}', 'Duplicate parameter'],
  ['function f():void{} function f():void{}', 'Duplicate function'],
  ['function f(this:number):void{}', 'Only simple required parameters'],
  ['function f():number{return;}', 'Return value does not match'],
  ['function f():void{return 0;}', 'Return value does not match'],
  ['function f():void{let x:number;}', 'Expected local with initializer'],
  ['function f():void{var x=1;}', 'Only let and const'],
  ['function f(a:number):void{a=0;}', 'Assignment only supported'],
  ['function f(a:readonly number[]):void{a[0]=0;}', 'Assignment only supported'],
  ['function f(a:readonly number[]):void{a=a;}', 'Assignment only supported'],
  ['function f(a:readonly number[]):number{return a.size;}', 'Unsupported array property'],
  ['function f(a:readonly number[]):number{return a;}', 'Arrays support only'],
  ['function f(a:number):number{return a.length;}', 'Expected a readonly array parameter'],
  ['function f():number{return missing;}', 'Unknown or unsupported variable'],
  ['function f():void{let x=0;x+=x;}', 'Expected an integer literal increment'],
  ['function f():void{while(true) return;}', 'Unsupported while without a block'],
  ['function f():void{while(true){invariant();}}', 'Expected one loop annotation argument'],
  ['function f():void{while(true){decreases(1); invariant(true);}}', 'Put invariants before decreases'],
  ['function f():void{requires();}', 'Expected one contract argument'],
  ['function f():void{decreases(true);}', 'Expected numeric decreases measure'],
  ['function f():void{decreases(1); decreases(2);}', 'Only one decreases measure'],
  ['function f():void{ensures((r:number)=>true);}', 'Void functions have no result'],
  ['function f():number{ensures((r:boolean)=>r);return 0;}', 'Result type does not match'],
  ['function f(x:number):number{ensures((x:number)=>true);return x;}', 'Result cannot shadow'],
  ['function g():void{} function f():number{return g();}', 'Void functions cannot be used'],
  ['function g(x:number):number{return x;} function f():number{return g();}', 'Wrong argument count'],
])('lowering rejects %s', (text, message) => {
  const prelude = "import { invariant, decreases, ensures, requires } from '@rattlescript/core';\n";
  const report = lower(...checked(prelude + text));
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ file: 'input.ts', line: 2, message: expect.stringContaining(message) }),
  ]);
});

test('checks intrinsic arity and rejects bindings that shadow builtins in mixed mode', () => {
  const report = lower(
    ...checked(
      `
 import {requires} from '@rattlescript/core';
 function a():boolean{return Object.is(1);}
 function b():boolean{return Number.isFinite();}
 function c():number{return Math.abs(1,2);}
 function d():number{return Math.min();}
 function e():void{requires(Math.sqrt() > 0);}
 function f(Math:number):void{requires(Math.sqrt(1)>0);}
 function g(Object:number):boolean{return Object.is(1,2);}
 function h(Number:number):boolean{return Number.isInteger(1);}
 function i(Math:number):number{return Math.abs(1);}
 function j(Number:number):number{return Number.MAX_VALUE;}
 function k(Number:number):number{return Number.MIN_SAFE_INTEGER;}
 `,
      true,
    ),
    undefined,
    false,
    true,
  );
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Expected two operands for Object.is',
    'Expected one argument to Number.isFinite',
    'Invalid argument count for Math.abs',
    'Invalid argument count for Math.min',
    'Incorrect arity for Math.sqrt',
    'Expected the global Math object',
    'Expected the global Object object',
    'Expected the global Number object',
    'Expected the global Math object',
    'Expected the global Number object',
    'Expected the global Number object',
  ]);
});
