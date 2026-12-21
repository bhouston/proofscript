// lodash-es@4.17.21 / eq.js (see ../licenses/)
/**
 * @param {boolean} value
 * @param {boolean} other
 * @returns {boolean}
 * @ensures result === (value ? other : !other)
 */
function eq(value, other) {
  return value === other || (value !== value && other !== other);
}
