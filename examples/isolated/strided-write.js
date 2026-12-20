export class Positions {
  /**
   * @param {number} index
   * @param {number} x
   * @param {number} y
   * @param {number} z
   * @requires stridedFloat64(this.array, this.stride, this.offset, 3, index)
   * @requires completeRow(this.array)
   * @reads this.array, this.stride, this.offset
   * @writes this.array
   * @ensures result === this
   * @ensures writesRow(this.array, x, y, z)
   */
  setXYZ(index, x, y, z) {
    index = index * this.stride + this.offset;
    this.array[index] = x;
    this.array[index + 1] = y;
    this.array[index + 2] = z;
    return this;
  }
}
