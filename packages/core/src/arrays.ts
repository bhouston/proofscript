import type { Arith, Bool, Context, FP, Seq, SMTArray } from 'z3-solver';
import * as fp from './float64.js';
import type { IntegerTerm } from './float64.js';
import { admitted } from './generics.js';
import { elementSort, isGeneric, sortParts } from './ir.js';
import type { ArraySort, Sort } from './ir.js';
import { bool, minusZero, safe, type Term } from './terms.js';

// The current state of an unaliased local array: its length, the cell values
// and, for safe-integer cells, the sign of zero. It lives in the environment,
// so branches merge it and loops forget it like any other local.
export type Cells = { sort: 'cells'; z: Arith; elem: ArraySort; values: SMTArray; signs?: SMTArray };

// A dense array value: its length and a pure read for any in-bounds index.
export type ArrayValue = { length: Arith; sort: Sort; read: (index: Arith) => Term };

export const maxLength = 0xffffffff;

// An unconstrained dense array of the given sort. Number cells are
// projected to safe integers pointwise, including under quantifiers.
export function freshArray(ctx: Context, sort: ArraySort, name: string, length: Arith): ArrayValue {
  return view(ctx, freshCells(ctx, sort, name, length));
}

export function freshCells(ctx: Context, elem: ArraySort, name: string, length: Arith): Cells {
  // Z3's sort() constructs a logical sort, unrelated to Array.prototype.sort.
  // oxlint-disable-next-line unicorn/no-array-sort
  const intSort = ctx.Int.sort();
  const floating = elem === 'float64[]' || elem === 'float32[]';
  const valueSort =
    elem === 'string[]'
      ? ctx.String.sort()
      : elem === 'boolean[]'
        ? ctx.Bool.sort()
        : floating
          ? ctx.Float.sort64()
          : intSort;
  const values = ctx.Array.const('cells' + name, intSort, valueSort);
  // oxlint-disable-next-line unicorn/no-array-sort
  const signs = elem === 'number[]' ? ctx.Array.const('signs' + name, intSort, ctx.Bool.sort()) : undefined;
  return { sort: 'cells', z: length, elem, values, signs };
}

export function view(ctx: Context, { z: length, elem, values, signs }: Cells): ArrayValue {
  if (elem === 'float64[]' || elem === 'float32[]') {
    return {
      length,
      sort: elem === 'float32[]' ? 'float32' : 'float64',
      read: (index) => {
        const raw = values.select(index) as FP;
        return elem === 'float32[]' ? { ...fp.floating(fp.fround(raw)), binary32: true } : fp.floating(raw);
      },
    };
  }
  if (elem === 'string[]')
    return { length, sort: 'string', read: (index) => ({ sort: 'string', z: values.select(index) as Seq }) };
  if (elem === 'boolean[]') return { length, sort: 'boolean', read: (index) => bool(values.select(index) as Bool) };
  const sort = elementSort(elem);
  if (isGeneric(sortParts(sort).base))
    return {
      length,
      sort,
      read: (index) => {
        const raw = values.select(index) as Arith;
        // Zero is a value that every type parameter can have.
        return { sort: 'generic', type: sort, z: ctx.If(admitted(sort, raw), raw, ctx.Int.val(0)) };
      },
    };
  return {
    length,
    sort: elem === 'bigint[]' ? 'bigint' : 'number',
    read: (index) => {
      const raw = values.select(index) as Arith;
      if (elem === 'bigint[]') return { sort: 'bigint', z: raw };
      const value = ctx.If(safe(raw), raw, ctx.Int.val(0));
      return { sort: 'number', z: value, negativeZero: value.eq(0).and(signs!.select(index) as Bool) };
    },
  };
}

// Write one element of a local array. The frontend converts the value to
// the element sort. Stored numbers are already safe integers, so the
// projection in `view` returns them unchanged.
export function write(cells: Cells, index: Arith, value: Term): Cells {
  return {
    ...cells,
    values: cells.values.store(index, value.z as Arith),
    signs: cells.signs?.store(index, minusZero(value as IntegerTerm)),
  };
}

// A callback evaluated once, at an arbitrary index of the array that is in range.
type Visit = { array: ArrayValue; index: Arith; range: Bool };

// The kept elements in order: a strictly increasing map from result
// positions to source indices that hit every matching index exactly once.
// This definition has exactly one solution, so it can be assumed outright.
export function filtered(
  ctx: Context,
  { array, index, range }: Visit,
  test: Bool,
  id: number,
  bound: string,
): { kept: ArrayValue; facts: Bool } {
  // oxlint-disable-next-line unicorn/no-array-sort
  const intSort = ctx.Int.sort();
  const length = ctx.Int.const('kept' + id);
  const source = ctx.Array.const('keep' + id, intSort, intSort);
  const rank = ctx.Array.const('rank' + id, intSort, intSort);
  const k = ctx.Int.const(bound);
  const at = (i: Arith) => source.select(i);
  const kept = (i: Arith) => ctx.substitute(test, [index, i]) as Bool;
  const n = array.length;
  const inside = k.ge(0).and(k.lt(length));
  const facts = [
    length.ge(0),
    length.le(n),
    ctx.ForAll([k], inside.implies(ctx.And(at(k).ge(k), at(k).lt(n), at(k).le(n.sub(length).add(k)), kept(at(k))))),
    ctx.ForAll(
      [k],
      k
        .ge(0)
        .and(k.add(1).lt(length))
        .implies(at(k).lt(at(k.add(1)))),
    ),
    // Completeness, Skolemized: each matching index has a result position.
    ctx.ForAll(
      [index],
      range.and(test).implies(
        rank
          .select(index)
          .ge(0)
          .and(rank.select(index).lt(length))
          .and(at(rank.select(index)).eq(index)),
      ),
    ),
    // A consequence of the definition that needs a counting argument.
    length.eq(n).eq(ctx.ForAll([index], range.implies(test))),
  ];
  return { kept: { length, sort: array.sort, read: (i) => array.read(at(i)) }, facts: ctx.And(...facts) };
}

// find and findIndex: the least matching index, or -1. This definition has
// exactly one solution for every array, so it can be assumed outright.
export function firstMatch(ctx: Context, { array, index, range }: Visit, test: Bool, found: Arith): Bool {
  const missing = found.eq(-1).and(ctx.ForAll([index], range.implies(test.not())));
  const first = found
    .ge(0)
    .and(found.lt(array.length))
    .and(
      ctx.ForAll(
        [index],
        index
          .ge(0)
          .and(index.le(found))
          .implies(test.eq(index.eq(found))),
      ),
    );
  return missing.or(first);
}
