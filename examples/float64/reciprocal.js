/**
 * A non-NaN input can still produce an infinite reciprocal.
 * @param {number} x
 * @returns {number}
 * @requires !Number.isNaN(x)
 * @ensures !Number.isNaN(result)
 * @ensures !Object.is(x, -0) || result === -Infinity
 * @ensures !Object.is(x, 0) || result === Infinity
 */
export function reciprocal(x) {
  return 1 / x;
}
