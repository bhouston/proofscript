// Type-only proof annotations. These have no runtime representation.
export type int = number;
export type float64 = number;
export type float32 = number;

/** Check a caller obligation at runtime and assume it during verification. */
export function requires(condition: boolean): void {
  if (!condition) throw new Error('Precondition failed');
}

/** Static annotation only. The verifier checks this predicate on each return. */
export function ensures<T>(_predicate: (result: T) => boolean): void {}

/** Check an obligation at this point, both statically and at runtime. */
export function assert(condition: boolean): asserts condition {
  if (!condition) throw new Error('Assertion failed');
}

/** Checked at loop entry and after every iteration by the verifier. */
export function invariant(condition: boolean): void {
  if (!condition) throw new Error('Loop invariant failed');
}

/** Static termination measure for the enclosing loop. */
export function decreases(_measure: bigint | number): void {}

/** Universal quantification over the safe integer interval [lower, upper). */
export function forall(lower: number, upper: number, test: (i: number) => boolean): boolean {
  if (!Number.isSafeInteger(lower) || !Number.isSafeInteger(upper))
    throw new RangeError('Expected safe integer bounds');
  for (let i = lower; i < upper; i++) if (!test(i)) return false;
  return true;
}

/** Existential quantification over the safe integer interval [lower, upper). */
export function exists(lower: number, upper: number, test: (i: number) => boolean): boolean {
  return !forall(lower, upper, (i) => !test(i));
}
