import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { canRunFirst } from '../packages/core/src/evaluation-order.js';
import type { Expr } from '../packages/core/src/ir.js';

/** Move the part `P` of a statement, which reads `#part`, before the statement. `L` marks a part to its left. */
function movable(text: string, value: (loc: Expr['loc']) => Expr, tree: (at: Tools) => Expr): boolean {
  const source = ts.createSourceFile('a.ts', text, ts.ScriptTarget.Latest, true);
  const statement = source.statements[0]!;
  let part: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === 'P') part = node;
    ts.forEachChild(node, visit);
  };
  visit(statement);
  const place = (mark: string) => ({ file: 'a.ts', line: 1, column: text.indexOf(mark) + 1 });
  const start = place(text[0]!);
  const read: Expr = { kind: 'length', name: '#part', loc: place('P') };
  const result = tree({ read, start, left: place('L'), right: place('R') });
  return canRunFirst(part!, statement, { values: [value(place('P'))], name: '#part', result: [result] });
}
interface Tools {
  read: Expr;
  start: Expr['loc'];
  left: Expr['loc'];
  right: Expr['loc'];
}
const call = (loc: Expr['loc']): Expr => ({ kind: 'call', name: 'g', args: [], loc });
const n = (loc: Expr['loc']): Expr => ({ kind: 'var', name: 'n', loc });
const sum =
  (left: (loc: Expr['loc']) => Expr) =>
  (at: Tools): Expr => ({ kind: 'binary', op: '+', left: left(at.left), right: at.read, loc: at.start });

describe('a part that runs before its statement', () => {
  const checks: [string, (loc: Expr['loc']) => Expr][] = [
    ['a call', call],
    ['an index', (loc) => ({ kind: 'index', name: 'xs', index: n(loc), loc })],
    ['a division', (loc) => ({ kind: 'binary', op: '/', left: n(loc), right: n(loc), loc })],
    ['a sum', (loc) => ({ kind: 'binary', op: '+', left: n(loc), right: n(loc), loc })],
    ['repeat', (loc) => ({ kind: 'string', method: 'repeat', args: [n(loc), n(loc)], loc })],
    ['BigInt', (loc) => ({ kind: 'math', method: 'BigInt', args: [n(loc)], loc })],
    ['a conversion', (loc) => ({ kind: 'convert', target: 'number', operand: n(loc), loc })],
    ['a value behind a guard', (loc) => ({ kind: 'var', name: 'p.x', guard: ['p'], loc })],
  ];
  test.each(checks)('stays behind %s', (_, left) => {
    expect(movable('L + P;', call, sum(left))).toBe(false);
    // Without a call in it, the part leaves no fact behind.
    expect(movable('L + P;', n, sum(left))).toBe(true);
  });
  test('passes a name, a comparison and what is to its right', () => {
    expect(movable('L + P;', call, sum(n))).toBe(true);
    const less = (loc: Expr['loc']): Expr => ({ kind: 'binary', op: '<', left: n(loc), right: n(loc), loc });
    expect(movable('L + P;', call, sum(less))).toBe(true);
    const right = ({ read, right: loc, start }: Tools): Expr => ({
      kind: 'binary',
      op: '+',
      left: read,
      right: call(loc),
      loc: start,
    });
    expect(movable('P + R;', call, right)).toBe(true);
  });
  test('stays behind the index of a store', () => {
    const store =
      (index: (loc: Expr['loc']) => Expr) =>
      ({ read, left, start }: Tools): Expr => ({
        kind: 'store',
        name: 'o',
        index: index(left),
        value: read,
        loc: start,
      });
    expect(movable('o[L] = P;', call, store(call))).toBe(false);
    expect(movable('o[L] = P;', call, store(n))).toBe(true);
  });
  test('stays in an arm that JavaScript may not reach', () => {
    const arm = ({ read, left, right, start }: Tools): Expr => ({
      kind: 'conditional',
      test: n(left),
      yes: read,
      else: call(right),
      loc: start,
    });
    expect(movable('L ? P : R;', call, arm)).toBe(false);
    const and = ({ read, left, start }: Tools): Expr => ({
      kind: 'binary',
      op: '&&',
      left: n(left),
      right: read,
      loc: start,
    });
    expect(movable('L && P;', call, and)).toBe(false);
    expect(movable('L && P;', n, and)).toBe(true);
  });
});
