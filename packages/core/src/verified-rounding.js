/**
 * Round a typed-store write to the nearest binary32 representation.
 * @param {float64} value
 * @returns {float64}
 * @ensures zero: value !== 0 || Object.is(value, result)
 * @ensures tie: value !== 16777217 || result === 16777216
 * @ensures subnormal: value !== 1.401298464324817e-45 || result === value
 * @ensures tiny: value !== -5e-324 || Object.is(result, -0)
 * @ensures overflow: value !== Number.MAX_VALUE || !Number.isFinite(result)
 */
export function roundStoreValue(value) {
  return Math.fround(value);
}
