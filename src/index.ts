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
