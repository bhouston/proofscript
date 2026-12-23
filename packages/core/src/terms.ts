import type { Arith, Bool } from 'z3-solver';
import type { FloatTerm, IntegerTerm } from './float64.js';
import type { StringTerm } from './strings.js';

/** The Z3 encoding of one scalar value. */
export type Term = FloatTerm | { sort: 'boolean'; z: Bool } | IntegerTerm | StringTerm;

export function bool(z: Bool): Term {
  return { sort: 'boolean', z };
}

export function safe(x: Arith): Bool {
  return x.ge(Number.MIN_SAFE_INTEGER).and(x.le(Number.MAX_SAFE_INTEGER));
}

export function minusZero(value: IntegerTerm) {
  return value.negativeZero ?? value.z.ctx.Bool.val(false);
}
