// simple-statistics@7.8.8 / src/min.js (see ../licenses/)
/**
 * @param {readonly number[]} x
 * @returns {number}
 * @requires x.length === 2 && x[0] === 3 && x[1] === -2
 * @ensures result === -2
 */
function min(x) {
    if (x.length === 0) {
        throw new Error("min requires at least one data point");
    }

    let value = x[0];
    for (let i = 1; i < x.length; i++) {
        if (x[i] < value) {
            value = x[i];
        }
    }
    return value;
}
