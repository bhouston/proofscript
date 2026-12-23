/** @elements Int8.MIN_VALUE Int8.MAX_VALUE */
interface Int8Array {
  readonly buffer: ArrayBuffer;
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int8.MIN_VALUE <= result && result <= Int8.MAX_VALUE
   */
  at(index: int): int;

  /** @ensures !result || (this.length > 0 && Int8.MIN_VALUE <= searchElement && searchElement <= Int8.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int8.MIN_VALUE <= searchElement && searchElement <= Int8.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int8.MIN_VALUE <= searchElement && searchElement <= Int8.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

/** @elements 0 Uint8.MAX_VALUE */
interface Uint8Array {
  readonly buffer: ArrayBuffer;
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   */
  at(index: int): uint8;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint8.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

/** @elements 0 Uint8.MAX_VALUE */
interface Uint8ClampedArray {
  readonly buffer: ArrayBuffer;
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   */
  at(index: int): uint8;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint8.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

/** @elements Int16.MIN_VALUE Int16.MAX_VALUE */
interface Int16Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 4503599627370495 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 2 2 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE
   */
  at(index: int): int;

  /** @ensures !result || (this.length > 0 && Int16.MIN_VALUE <= searchElement && searchElement <= Int16.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int16.MIN_VALUE <= searchElement && searchElement <= Int16.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int16.MIN_VALUE <= searchElement && searchElement <= Int16.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

/** @elements 0 Uint16.MAX_VALUE */
interface Uint16Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 4503599627370495 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 2 2 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= Uint16.MAX_VALUE
   */
  at(index: int): int;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint16.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint16.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint16.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

/** @elements Int32.MIN_VALUE Int32.MAX_VALUE */
interface Int32Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 2251799813685247 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int32.MIN_VALUE <= result && result <= Int32.MAX_VALUE
   */
  at(index: int): int;

  /** @ensures !result || (this.length > 0 && Int32.MIN_VALUE <= searchElement && searchElement <= Int32.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int32.MIN_VALUE <= searchElement && searchElement <= Int32.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int32.MIN_VALUE <= searchElement && searchElement <= Int32.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

/** @elements 0 Uint32.MAX_VALUE */
interface Uint32Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 2251799813685247 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: uint32;

  /**
   * @requires -this.length <= index && index < this.length
   */
  at(index: int): uint32;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint32.MAX_VALUE) */
  includes(searchElement: int): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint32.MAX_VALUE)
   */
  indexOf(searchElement: int): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint32.MAX_VALUE)
   */
  lastIndexOf(searchElement: int): int;
}

interface Float32Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 2251799813685247 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: uint32;

  /** @requires -this.length <= index && index < this.length */
  at(index: int): float32;

  /** @ensures !result || this.length > 0 */
  includes(searchElement: float64): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || searchElement === searchElement
   */
  indexOf(searchElement: float64): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || searchElement === searchElement
   */
  lastIndexOf(searchElement: float64): int;
}

interface Float64Array {
  readonly buffer: ArrayBuffer;
  /** @range 0 1125899906842623 */
  readonly length: NonNegativeInteger;
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
  /** @range 8 8 */
  readonly BYTES_PER_ELEMENT: uint32;

  /** @requires -this.length <= index && index < this.length */
  at(index: int): float64;

  /** @ensures !result || this.length > 0 */
  includes(searchElement: float64): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || searchElement === searchElement
   */
  indexOf(searchElement: float64): int;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || searchElement === searchElement
   */
  lastIndexOf(searchElement: float64): int;
}
