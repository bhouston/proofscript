// d3-ease@3.0.1 / src/quad.js (see ../licenses/)
/**
 * @param {number} t
 * @returns {number}
 * @requires 0 <= t && t <= 1
 * @ensures t !== 0 || result === 0
 * @ensures t !== 0.5 || result === 0.75
 * @ensures t !== 1 || result === 1
 */
export function quadOut(t) {
  return t * (2 - t);
}
