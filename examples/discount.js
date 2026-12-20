/**
 * Apply a fixed discount to a price in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @returns {bigint}
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 */
export function discount(price, coupon) {
  return coupon >= price ? 0n : price - coupon;
}
