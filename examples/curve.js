/**
 * Add a bonus to every score. `map` returns a fresh array of the same length.
 * @param {readonly number[]} scores
 * @param {number} bonus
 * @returns {readonly number[]}
 * @requires 0 <= bonus && bonus <= 10
 * @requires scores.every((s) => 0 <= s && s <= 100)
 * @ensures result.length === scores.length
 * @ensures result.every((s, i) => s === scores[i] + bonus)
 */
export function curve(scores, bonus) {
  return scores.map((s) => s + bonus);
}
