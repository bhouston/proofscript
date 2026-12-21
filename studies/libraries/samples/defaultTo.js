// lodash-es@4.17.21 / defaultTo.js (see ../licenses/)
/**
 * @param {number} value
 * @param {number} defaultValue
 * @returns {number}
 * @requires Number.isNaN(value) && defaultValue === 7
 * @ensures result === 7
 */
function defaultTo(value, defaultValue) {
  return (value == null || value !== value) ? defaultValue : value;
}
