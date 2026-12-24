import type { Arith, Bool, Context, Expr } from 'z3-solver';
import type { FloatTerm, IntegerTerm } from './float64.js';
import type { StringTerm } from './strings.js';

/** A reference. Equal terms denote one object, and null is a value of the same sort. */
export type ObjectTerm = { sort: 'object'; z: Expr };
/**
 * Pairs of references, as `Heap.pair` names them, that are distinct if a Boolean has this value.
 * An `exact` one compares a single pair, so it has this value whenever they are distinct.
 */
export type Apart = { yes?: readonly string[]; no?: readonly string[]; exact?: boolean };

/** The Z3 encoding of one value that is not an array or a collection. */
export type Term = FloatTerm | { sort: 'boolean'; z: Bool; apart?: Apart } | IntegerTerm | StringTerm | ObjectTerm;

export function bool(z: Bool, apart?: Apart): Term {
  return { sort: 'boolean', z, ...(apart && { apart }) };
}

export function safe(x: Arith): Bool {
  return x.ge(Number.MIN_SAFE_INTEGER).and(x.le(Number.MAX_SAFE_INTEGER));
}

export function minusZero(value: IntegerTerm) {
  return value.negativeZero ?? value.z.ctx.Bool.val(false);
}

/**
 * The identity of an object. It is a word so that Z3 can use its solver for binary64, where an abstract sort
 * needs the general one. There are always more words than references, so nothing forces two to be equal.
 * Z3 likes to choose zero, so a number for each reference keeps unrelated objects apart in a counterexample.
 */
export const reference = (ctx: Context, name: string, number = 0): Expr =>
  ctx.BitVec.const(name, 32).xor(ctx.BitVec.val(number, 32));
