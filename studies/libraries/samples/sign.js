// simple-statistics@7.8.8 / src/sign.js (see ../licenses/)
/**
 * @param {number} x
 * @returns {number}
 * @ensures x !== -1 || result === -1
 * @ensures x !== 0 || result === 0
 * @ensures x !== 1 || result === 1
 */
function sign(x) {
    if (typeof x === "number") {
        if (x < 0) {
            return -1;
        } else if (x === 0) {
            return 0;
        } else {
            return 1;
        }
    } else {
        throw new TypeError("not a number");
    }
}
