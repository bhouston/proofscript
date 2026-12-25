import { expect, test } from 'vitest';
import type { Bool, FP } from 'z3-solver';
import { getContext } from '../packages/core/src/engine.js';
import { booleanContradiction, classify, floating, withinError } from '../packages/core/src/float64.js';

test('propositional relaxation preserves shared atoms across both conditional branches', async () => {
  const ctx = await getContext();
  const x = ctx.Float.const('x', ctx.Float.sort64());
  const a = x.isNaN();
  const b = x.isInf();
  const choice = ctx.If(ctx.Bool.const('select'), a, b);
  expect(await booleanContradiction(choice.and(a.not()).and(b.not()))).toBe(true);
  expect(await booleanContradiction(choice.and(a.not()))).toBe(false);
  // Propositional relaxation alone cannot establish that NaN excludes infinity.
  expect(await booleanContradiction(a.and(b))).toBe(false);
});

test('propositional relaxation keeps comparisons of an integer with a literal', async () => {
  const ctx = await getContext();
  const n = ctx.Int.const('n');
  expect(await booleanContradiction(n.le(0).and(n.gt(1)))).toBe(true);
  expect(await booleanContradiction(n.ge(0).and(n.le(1)))).toBe(false);
  // Other integer predicates are independent atoms.
  expect(await booleanContradiction(n.mul(n).lt(0))).toBe(false);
});

test('compares equal branches arm by arm', async () => {
  const ctx = await getContext();
  const [x, y] = ['x', 'y'].map((name) => ctx.Float.const(name, ctx.Float.sort64())) as [FP, FP];
  const rounding = ctx.FloatRM.RNE();
  const half = ctx.Float.val(0.5, ctx.Float.sort64());
  const [p, q] = [x.gt(y), y.gt(half)];
  const root = (first: FP, second: FP) => ctx.If(p, first, ctx.If(q, second, half)).sqrt(rounding);
  const branches = ctx.If(p, x.sqrt(rounding), ctx.If(q, y.sqrt(rounding), half.sqrt(rounding)));
  const differs = (a: FP, b: FP) => ctx.Distinct(a, b) as Bool;
  expect(await booleanContradiction(differs(root(x, y), branches))).toBe(true);
  expect(await booleanContradiction(differs(root(y, x), branches))).toBe(false);
  // The factors of a product have no order.
  expect(await booleanContradiction(differs(x.mul(rounding, y), y.mul(rounding, x)))).toBe(true);
  expect(await booleanContradiction(differs(x.div(rounding, y), y.div(rounding, x)))).toBe(false);
});

test('rejects unknown numeric predicates instead of manufacturing bounds', async () => {
  const ctx = await getContext();
  const x = ctx.Float.const('x', ctx.Float.sort64());
  expect(() => classify('isPositive', floating(x))).toThrow('Unknown Number predicate');
  expect(() => withinError('unknown', [x, x, x], 0)).toThrow('Unexpected error predicate');
});
