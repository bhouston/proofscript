/** @invariant 0 <= this.count && this.count <= this.limit */
export class Counter {
  /** @type {int} */
  count = 0;
  /** @type {int} */
  limit = 1000;

  /**
   * @param {int} step
   * @returns {int}
   * @requires 0 <= step && step <= this.limit - this.count
   * @ensures result === old(this.count) + step
   * @ensures this.count === result
   */
  increment(step) {
    this.count += step;
    return this.count;
  }

  /**
   * @param {Counter} other
   * @returns {Counter}
   * @requires other.limit === this.limit
   * @ensures result === this
   * @ensures this.count === old(other.count)
   */
  copyFrom(other) {
    this.count = other.count;
    return this;
  }
}
