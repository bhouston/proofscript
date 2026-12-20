/**
 * Return the requested sample from a dense array.
 * @param {readonly number[]} samples
 * @param {number} index
 * @returns {number}
 * @requires 0 <= index && index < samples.length
 * @ensures result === samples[index]
 */
export function lookup(samples, index) {
  return samples[index];
}
