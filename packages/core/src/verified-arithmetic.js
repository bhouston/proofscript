/**
 * Check whether both ends of an ordered interval fit in a JavaScript safe integer.
 * @param {bigint} min
 * @param {bigint} max
 * @returns {boolean}
 * @requires min <= max
 * @ensures safe: !result || (min > -9007199254740992n && max < 9007199254740992n)
 * @ensures complete: min <= -9007199254740992n || max >= 9007199254740992n || result
 */
export function safeInterval(min, max) {
  return min >= -9007199254740991n && max <= 9007199254740991n;
}

/**
 * Pick the lower endpoint from the four corner products of two intervals.
 * @param {bigint} a
 * @param {bigint} b
 * @param {bigint} c
 * @param {bigint} d
 * @returns {bigint}
 * @ensures lower: result <= a && result <= b && result <= c && result <= d
 * @ensures attained: result === a || result === b || result === c || result === d
 */
export function minimumProduct(a, b, c, d) {
  const left = a < b ? a : b;
  const right = c < d ? c : d;
  return left < right ? left : right;
}

/**
 * Pick the upper endpoint from the same four products.
 * @param {bigint} a
 * @param {bigint} b
 * @param {bigint} c
 * @param {bigint} d
 * @returns {bigint}
 * @ensures upper: result >= a && result >= b && result >= c && result >= d
 * @ensures attained: result === a || result === b || result === c || result === d
 */
export function maximumProduct(a, b, c, d) {
  const left = a > b ? a : b;
  const right = c > d ? c : d;
  return left > right ? left : right;
}

/**
 * Bound the signed remainder from below. Negative dividends can produce negative remainders.
 * @param {bigint} min - Smallest possible dividend.
 * @param {bigint} divisor - Constant positive modulus.
 * @returns {bigint}
 * @requires divisor > 0n
 * @ensures range: -divisor < result && result <= 0n
 * @ensures nonnegative: min < 0n || result === 0n
 * @ensures negative: min >= 0n || result + divisor === 1n
 */
export function remainderLower(min, divisor) {
  return min < 0n ? 1n - divisor : 0n;
}

/**
 * Recognize the full signed or unsigned range for an encoded byte read.
 * @param {number} min
 * @param {number} max
 * @param {number} half - Half the number of values at the selected byte width.
 * @returns {boolean}
 * @requires half === 128 || half === 32768 || half === 2147483648
 * @ensures width: !result || max - min + 1 === 2 * half
 * @ensures origin: !result || min === 0 || min === -half
 * @ensures unsigned: min !== 0 || max !== 2 * half - 1 || result
 * @ensures signed: min !== -half || max !== half - 1 || result
 */
export function matchesEncodingRange(min, max, half) {
  return (min === 0 && max === 2 * half - 1) || (min === -half && max === half - 1);
}
