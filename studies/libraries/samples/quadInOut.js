// d3-ease@3.0.1 / src/quad.js (see ../licenses/)
/**
 * @param {number} t
 * @returns {number}
 * @requires 0 <= t && t <= 1
 * @ensures t !== 0 || result === 0
 * @ensures t !== 0.5 || result === 0.5
 * @ensures t !== 1 || result === 1
 */
export function quadInOut(t) {
  return ((t *= 2) <= 1 ? t * t : --t * (2 - t) + 1) / 2;
}
