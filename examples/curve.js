import { invariant } from '@rattlescript/core';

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

/**
 * Sum the scores. The invariant bounds the running total before index `i`.
 * @param {readonly number[]} scores
 * @returns {number}
 * @requires scores.length <= 1000000
 * @requires scores.every((s) => 0 <= s && s <= 100)
 * @ensures 0 <= result && result <= 100 * scores.length
 */
export function total(scores) {
  return scores.reduce((sum, s, i) => {
    invariant(0 <= sum && sum <= 100 * i);
    return sum + s;
  }, 0);
}
