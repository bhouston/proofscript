import type { Arith, Bool, Context, FP, Seq, SMTArray } from 'z3-solver';
import * as fp from './float64.js';
import type { IntegerTerm } from './float64.js';
import { collectionParts, type CollectionSort, type Sort } from './ir.js';
import { bool, minusZero, safe, type Term } from './terms.js';

// A Map or Set: which normalized keys are present, their values and the size.
export type Coll = {
  sort: 'collection';
  z: Arith;
  type: CollectionSort;
  present: SMTArray;
  values?: SMTArray;
  signs?: SMTArray;
};

function smtSort(ctx: Context, sort: Sort) {
  // oxlint-disable-next-line unicorn/no-array-sort
  if (sort === 'boolean') return ctx.Bool.sort();
  // oxlint-disable-next-line unicorn/no-array-sort
  if (sort === 'string') return ctx.String.sort();
  if (sort === 'float64' || sort === 'float32') return ctx.Float.sort64();
  // oxlint-disable-next-line unicorn/no-array-sort
  return ctx.Int.sort();
}

// An arbitrary Map or Set. Every real collection has a safe-integer size
// that is zero exactly when no key is present.
export function freshCollection(
  ctx: Context,
  type: CollectionSort,
  name: string,
  bound: string,
): { coll: Coll; facts: Bool } {
  const { key, value } = collectionParts(type);
  const domain = smtSort(ctx, key);
  const size = ctx.Int.const('size' + name);
  // oxlint-disable-next-line unicorn/no-array-sort
  const boolean = ctx.Bool.sort();
  const present = ctx.Array.const('present' + name, domain, boolean);
  const values = value && ctx.Array.const('values' + name, domain, smtSort(ctx, value));
  const signs = value === 'number' ? ctx.Array.const('zeros' + name, domain, boolean) : undefined;
  const coll: Coll = { sort: 'collection', z: size, type, present, values, signs };
  const k = ctx.Const(bound, domain);
  let facts = size
    .ge(0)
    .and(size.le(Number.MAX_SAFE_INTEGER))
    .and(size.eq(0).eq(ctx.ForAll([k], (present.select(k) as Bool).not())));
  if (key === 'boolean') {
    const one = (b: boolean) => ctx.If(present.select(ctx.Bool.val(b)) as Bool, 1, 0);
    facts = facts.and(size.eq(one(true).add(one(false))));
  }
  return { coll, facts };
}

// SameValueZero: -0 and +0 are one key. SMT floating point has a single NaN,
// so every NaN is one key too. Safe-integer zero carries its sign separately.
export function keyOf(ctx: Context, value: Term) {
  if (value.sort !== 'float64') return value.z;
  return ctx.If(value.z.isZero(), ctx.Float.val(0, ctx.Float.sort64()), value.z);
}

export function valueAt(ctx: Context, coll: Coll, key: unknown): Term {
  const value = collectionParts(coll.type).value!;
  const raw = coll.values!.select(key as Arith);
  if (value === 'number') {
    const z = ctx.If(safe(raw as Arith), raw as Arith, ctx.Int.val(0));
    return { sort: 'number', z, negativeZero: z.eq(0).and(coll.signs!.select(key as Arith) as Bool) };
  }
  if (value === 'float64' || value === 'float32')
    return fp.floating(value === 'float32' ? fp.fround(raw as FP) : (raw as FP));
  if (value === 'boolean') return bool(raw as Bool);
  if (value === 'string') return { sort: 'string', z: raw as Seq };
  return { sort: 'bigint', z: raw as Arith };
}

// A collection of the same type without entries.
export function emptied(ctx: Context, coll: Coll): Coll {
  const { key } = collectionParts(coll.type);
  return {
    ...coll,
    z: ctx.Int.val(0),
    present: ctx.Array.K(smtSort(ctx, key), ctx.Bool.val(false)),
  };
}

export function has(coll: Coll, key: unknown): Bool {
  return coll.present.select(key as Arith) as Bool;
}

export function removed(ctx: Context, coll: Coll, key: unknown): Coll {
  const had = has(coll, key);
  return {
    ...coll,
    z: coll.z.sub(ctx.If(had, 1, 0)),
    present: coll.present.store(key as Arith, ctx.Bool.val(false)),
  };
}

// `value` is absent for a Set. `assume` receives a fact about the new size.
export function inserted(
  ctx: Context,
  coll: Coll,
  key: unknown,
  value: Term | undefined,
  assume: (fact: Bool) => void,
): Coll {
  const had = has(coll, key);
  const z = coll.z.add(ctx.If(had, 0, 1));
  // No engine holds 2^53 entries; this bounds the size as it grows.
  assume(z.le(Number.MAX_SAFE_INTEGER));
  const next: Coll = { ...coll, z, present: coll.present.store(key as Arith, ctx.Bool.val(true)) };
  if (!value) return next;
  return {
    ...next,
    values: coll.values!.store(key as Arith, value.z as Arith),
    signs: coll.signs?.store(key as Arith, minusZero(value as IntegerTerm)),
  };
}
