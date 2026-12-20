/**
 * Check a half-open window without overflowing when the two inputs are large.
 * @param {number} start
 * @param {number} count
 * @param {number} limit
 * @returns {boolean}
 * @requires limit >= 0
 * @ensures bounds: !result || (start >= 0 && count >= 0 && start <= limit && count <= limit)
 * @ensures fits: !result || start + count <= limit
 * @ensures complete: start < 0 || count < 0 || start > limit - count || result
 */
export function fitsWindow(start, count, limit) {
  return start >= 0 && count >= 0 && count <= limit - start;
}

/**
 * Check containment of an ordered declaration in its named integer domain.
 * @param {number} min
 * @param {number} max
 * @param {number} lower
 * @param {number} upper
 * @returns {boolean}
 * @requires min <= max
 * @ensures endpoints: !result || (min >= lower && min <= upper && max >= lower && max <= upper)
 * @ensures complete: min < lower || max > upper || result
 */
export function withinDomain(min, max, lower, upper) {
  return min >= lower && max <= upper;
}

/**
 * @param {number} width
 * @returns {boolean}
 * @ensures sizes: !result || width === 1 || width === 2 || width === 3 || width === 4
 * @ensures complete: width <= 0 || width >= 5 || result
 */
export function validReadWidth(width) {
  return width >= 1 && width <= 4;
}

/**
 * @param {number} width
 * @returns {boolean}
 * @requires width >= 1 && width <= 4
 * @ensures sizes: !result || width === 1 || width === 2 || width === 4
 * @ensures complete: width === 3 || result
 */
export function validEncodingWidth(width) {
  return width !== 3;
}
