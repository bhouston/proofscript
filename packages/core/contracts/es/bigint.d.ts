interface BigInt64Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 1125899906842623 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 8 8 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int64.MIN_VALUE <= result && result <= Int64.MAX_VALUE
   */
  at(index: int): bigint;

  /** @ensures !result || (this.length > 0 && Int64.MIN_VALUE <= searchElement && searchElement <= Int64.MAX_VALUE) */
  includes(searchElement: bigint): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int64.MIN_VALUE <= searchElement && searchElement <= Int64.MAX_VALUE)
   */
  indexOf(searchElement: bigint): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int64.MIN_VALUE <= searchElement && searchElement <= Int64.MAX_VALUE)
   */
  lastIndexOf(searchElement: bigint): int;
}

interface BigUint64Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 1125899906842623 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 8 8 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Uint64.MIN_VALUE <= result && result <= Uint64.MAX_VALUE
   */
  at(index: int): bigint;

  /** @ensures !result || (this.length > 0 && Uint64.MIN_VALUE <= searchElement && searchElement <= Uint64.MAX_VALUE) */
  includes(searchElement: bigint): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Uint64.MIN_VALUE <= searchElement && searchElement <= Uint64.MAX_VALUE)
   */
  indexOf(searchElement: bigint): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Uint64.MIN_VALUE <= searchElement && searchElement <= Uint64.MAX_VALUE)
   */
  lastIndexOf(searchElement: bigint): int;
}
