import type { Arith, Bool, Expr } from 'z3-solver';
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
