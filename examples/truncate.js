/**
 * Shorten a label to at most `width` UTF-16 code units, marking a cut with
 * an ellipsis. Short labels are returned unchanged.
 *
 * @param {string} label
 * @param {number} width
 * @returns {string}
 * @requires width >= 1
 * @ensures result.length <= width
 * @ensures label.length > width || result === label
 * @ensures label.length <= width || (result.endsWith("…") && result.slice(0, -1) === label.slice(0, width - 1))
 */
export function truncate(label, width) {
  if (label.length <= width) return label;
  return label.slice(0, width - 1) + '…';
}
