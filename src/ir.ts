import type { Range, ReadMethod } from './library.js';
export type Sort = 'bigint' | 'number' | 'boolean';
export interface Location {
  file: string;
  line: number;
  column: number;
}
export interface Diagnostic extends Location {
  message: string;
  abstract?: boolean;
  counterexample?: Record<string, string>;
}
export interface Param {
  range?: Range;
  name: string;
  sort: Sort | 'bigint[]' | 'number[]';
}
export type Expr = { loc: Location } & (
  | { kind: 'literal'; value: bigint | boolean | number }
  | { kind: 'var'; name: string }
  | { kind: 'binary'; op: string; left: Expr; right: Expr }
  | { kind: 'unary'; op: string; operand: Expr }
  | { kind: 'conditional'; test: Expr; yes: Expr; else: Expr }
  | { kind: 'length'; name: string }
  | { kind: 'index'; name: string; index: Expr }
  | { kind: 'read'; name: string; method: string; offset: Expr; littleEndian?: Expr; spec: ReadMethod }
  | { kind: 'math'; method: string; args: Expr[] }
  | { kind: 'quantifier'; op: 'forall' | 'exists'; name: string; lower: Expr; upper: Expr; body: Expr }
  | { kind: 'call'; name: string; args: Expr[] }
);
export type Stmt = { loc: Location } & (
  | { kind: 'const' | 'let' | 'assign'; name: string; expr: Expr }
  | { kind: 'return' | 'assert'; expr: Expr; refinement?: string }
  | { kind: 'while'; test: Expr; invariants: Expr[]; decreases: Expr; body: Stmt[] }
  | { kind: 'if'; test: Expr; yes: Stmt[]; else: Stmt[] }
);
export interface Fn {
  spec?: boolean;
  loc: Location;
  name: string;
  params: Param[];
  sort: Sort;
  requires: Expr[];
  decreases?: Expr;
  ensures: { result: string; expr: Expr; refinement?: string }[];
  body: Stmt[];
}
export interface Report {
  verified: string[];
  diagnostics: Diagnostic[];
}
