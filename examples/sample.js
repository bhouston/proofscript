/**
 * Scale a sample and round the result to binary32 once.
 *
 * @param {readonly float64[]} values
 * @param {NonNegativeInteger} index
 * @param {float32} gain
 * @returns {float32}
 * @requires index < values.length
 * @ensures Object.is(result, Math.fround(values[index] * gain))
 */
export function sample(values, index, gain) {
  return Math.fround(values[index] * gain);
}
