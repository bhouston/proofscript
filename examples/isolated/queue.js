/** @invariant boundedSequence(this.items, this.capacity) */
export class Queue {
  /**
   * @param {number} capacity
   * @requires validCapacity(capacity)
   */
  constructor(capacity) {
    this.items = [];
    this.capacity = capacity;
  }

  /**
   * @param {number} a
   * @param {number} b
   * @requires this.items.length + 2 <= this.capacity
   * @ensures appended(this.items, {value:a}, {value:b})
   */
  addPair(a, b) {
    this.items.push({ value: a });
    this.items.push({ value: b });
  }

  /**
   * @requires this.items.length > 0
   * @ensures shifted(this.items)
   */
  remove() {
    this.items.shift();
  }

  /**
   * @requires true
   * @ensures this.items.length === 0
   */
  clear() {
    this.items.length = 0;
  }
}
