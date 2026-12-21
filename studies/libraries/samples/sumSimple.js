// simple-statistics@7.8.8 / src/sum_simple.js (see ../licenses/)
/**
 * @param {readonly number[]} x
 * @returns {number}
 * @requires x.length === 2 && x[0] === 3 && x[1] === -2
 * @ensures result === 1
 */
function sumSimple(x) {
    let value = 0;
    for (let i = 0; i < x.length; i++) {
        if (typeof x[i] !== "number") {
            return Number.NaN;
        }
        value += x[i];
    }
    return value;
}
