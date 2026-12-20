/**
 * Validate the endpoints of a finite result contract.
 * @param {number} min
 * @param {number} max
 * @returns {boolean}
 * @ensures bounded: !result || (-Number.MAX_VALUE <= min && max <= Number.MAX_VALUE)
 * @ensures ordered: !result || min <= max
 * @ensures complete: !(-Number.MAX_VALUE <= min && min <= max && max <= Number.MAX_VALUE) || result
 */
export function validBounds(min, max) {
  return Number.isFinite(min) && Number.isFinite(max) && min <= max;
}

/**
 * Test a candidate against a validated closed interval.
 * @param {number} x
 * @param {number} min
 * @param {number} max
 * @returns {boolean}
 * @requires Number.isFinite(min) && Number.isFinite(max) && min <= max
 * @ensures finite: !result || Number.isFinite(x)
 * @ensures endpoints: (x !== min && x !== max) || result
 * @ensures excluded: result || Number.isNaN(x) || x < min || x > max
 * @ensures contained: !result || (min <= x && x <= max)
 */
export function inBounds(x, min, max) {
  return min <= x && x <= max;
}

/**
 * Validate an error budget before converting its components to exact units.
 * @param {number} reference
 * @param {number} tolerance
 * @returns {boolean}
 * @ensures bounded: !result || (Math.abs(reference) <= Number.MAX_VALUE && tolerance <= Number.MAX_VALUE)
 * @ensures nonnegative: !result || tolerance >= 0
 * @ensures complete: !(Math.abs(reference) <= Number.MAX_VALUE && 0 <= tolerance && tolerance <= Number.MAX_VALUE) || result
 */
export function validBudget(reference, tolerance) {
  return Number.isFinite(reference) && Number.isFinite(tolerance) && tolerance >= 0;
}

/**
 * Underflow warning for multiplication and division with finite operands.
 * Include results rounded to either signed zero. The smallest positive
 * normal binary64 value is 2.2250738585072014e-308 (2 to the power -1022).
 * @param {number} x
 * @param {number} y
 * @param {number} value
 * @returns {boolean}
 * @requires Number.isFinite(x) && Number.isFinite(y)
 * @ensures inputs: !result || (Math.abs(x) >= Number.MIN_VALUE && Math.abs(y) >= Number.MIN_VALUE)
 * @ensures small: !result || (-2.2250738585072014e-308 < value && value < 2.2250738585072014e-308)
 * @ensures roundedZero: x === 0 || y === 0 || value !== 0 || result
 * @ensures subnormal: x === 0 || y === 0 || !(Number.MIN_VALUE <= Math.abs(value) && Math.abs(value) < 2.2250738585072014e-308) || result
 */
export function possibleUnderflow(x, y, value) {
  return x !== 0 && y !== 0 && Math.abs(value) < 2.2250738585072014e-308;
}

/**
 * Classify the signs that permit cancellation for addition or subtraction.
 * @param {number} x
 * @param {number} y
 * @param {boolean} subtract
 * @returns {boolean}
 * @ensures nonzero: !result || (x !== 0 && y !== 0)
 * @ensures addition: subtract || result === ((x < 0 && y > 0) || (x > 0 && y < 0))
 * @ensures subtraction: !subtract || result === ((x < 0 && y < 0) || (x > 0 && y > 0))
 */
export function possibleCancellation(x, y, subtract) {
  return x !== 0 && y !== 0 && Math.sign(x) === (subtract ? Math.sign(y) : -Math.sign(y));
}

/**
 * Matrix storage requires a nonempty array. Object-array fields may be empty.
 * @param {number} width
 * @param {boolean} allowEmpty
 * @returns {boolean}
 * @ensures unsigned: !result || (Number.isSafeInteger(width) && 0 <= width && width < 4294967296)
 * @ensures empty: width !== 0 || result === allowEmpty
 * @ensures positive: !(Number.isInteger(width) && 0 < width && width < 4294967296) || result
 */
export function validArrayLength(width, allowEmpty) {
  return Number.isInteger(width) && width >= (allowEmpty ? 0 : 1) && width <= 0xffffffff;
}

/**
 * Restrict a folded matrix index to actual array elements.
 * @param {number} index
 * @param {number} width
 * @returns {boolean}
 * @requires Number.isInteger(width) && width >= 1 && width <= 0xffffffff
 * @ensures safe: !result || Number.isSafeInteger(index)
 * @ensures range: !result || (index >= 0 && index < width)
 * @ensures complete: result || !Number.isInteger(index) || index < 0 || index >= width
 */
export function validMatrixIndex(index, width) {
  return Number.isInteger(index) && index >= 0 && index < width;
}

/**
 * Limit the size of a matrix loop before unrolling.
 * @param {number} count
 * @returns {boolean}
 * @ensures small: !result || (Number.isSafeInteger(count) && count > 0 && count <= 64)
 * @ensures complete: result || !Number.isInteger(count) || count < 1 || count > 64
 */
export function validLoopCount(count) {
  return Number.isInteger(count) && count >= 1 && count <= 64;
}
