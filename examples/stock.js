/**
 * Return the stock of an item, or zero when the item is unknown.
 * @param {ReadonlyMap<string, int>} counts
 * @param {string} item
 * @returns {int}
 * @ensures counts.has(item) || result === 0
 */
export function stockOrZero(counts, item) {
  return counts.get(item) ?? 0;
}
