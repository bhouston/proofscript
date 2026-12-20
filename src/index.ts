// Type-only proof annotations. These have no runtime representation.
/** Pure callback with no precondition and a result strictly greater than its argument. */
export type IncreasingBigInt = (value: bigint) => bigint;
/** Pure step increasing its first argument for every read-only context. */
export type GrowingStep<T> = (value: bigint, context: T) => bigint;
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

/** Test descriptor assumptions on an ordinary object. Proxies are outside this check. */
export function assertDataFields(
  target: object,
  { read = [], write = [] }: { read?: readonly PropertyKey[]; write?: readonly PropertyKey[] },
): void {
  function check(key: PropertyKey, writable: boolean) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value'))
      throw new TypeError(`Expected an own data property for ${String(key)}`);
    if (writable && !descriptor.writable) throw new TypeError(`Expected a writable data property for ${String(key)}`);
  }
  for (const key of read) check(key, false);
  for (const key of write) check(key, true);
}

export { withinAbsolute, withinRelative, withinUlps, withinMidpoint } from './error-budget.js';
