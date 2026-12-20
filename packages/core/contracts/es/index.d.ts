// Intrinsics use built-in semantics and can appear inside specifications.
interface Math {
  /**
   * @float64
   * @requires x >= 0
   * @ensures result >= 0
   */
  sqrt(x: number): number;

  /**
   * @float64
   * @requires x === x
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   */
  cbrt(x: number): number;

  /**
   * @float64
   * @requires x === x && y === y
   * @ensures result >= 0
   */
  hypot(x: number, y: number): number;

  /**
   * @float64
   * @requires x === x
   * @ensures result >= 0
   */
  exp(x: number): number;

  /**
   * @float64
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   */
  log(x: number): number;

  /**
   * @float64
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   */
  log2(x: number): number;

  /**
   * @float64
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   */
  log10(x: number): number;

  /**
   * @float64
   * @requires -1.7976931348623157e308 <= x && x <= 1.7976931348623157e308
   * @ensures -1 <= result && result <= 1
   */
  sin(x: number): number;

  /**
   * @float64
   * @ensures x !== 0 || result === 0
   */
  tan(x: number): number;

  /**
   * @float64
   * @requires -1.7976931348623157e308 <= x && x <= 1.7976931348623157e308
   * @ensures -1 <= result && result <= 1
   */
  cos(x: number): number;

  /**
   * @float64
   * @requires -1 <= x && x <= 1
   * @ensures -2 < result && result < 2
   */
  asin(x: number): number;

  /**
   * @float64
   * @requires -1 <= x && x <= 1
   * @ensures 0 <= result && result < 4
   */
  acos(x: number): number;

  /**
   * @float64
   * @requires x === x
   * @ensures -2 < result && result < 2
   */
  atan(x: number): number;

  /**
   * @float64
   * @requires y === y && x === x
   * @ensures -4 < result && result < 4
   */
  atan2(y: number, x: number): number;

  /** @intrinsic */
  abs(x: number): number;
  /** @intrinsic */
  max(...values: number[]): number;
  /** @intrinsic */
  min(...values: number[]): number;
  /** @intrinsic */
  sign(x: number): number;
  /** @intrinsic */
  floor(x: number): number;
  /** @intrinsic */
  ceil(x: number): number;
  /** @intrinsic */
  round(x: number): number;
  /** @intrinsic */
  trunc(x: number): number;
  /** @intrinsic */
  imul(a: number, b: number): number;
  /** @intrinsic */
  clz32(x: number): number;
}

interface NumberConstructor {
  /** @intrinsic */
  readonly MAX_SAFE_INTEGER: number;
  /** @intrinsic */
  readonly MIN_SAFE_INTEGER: number;
  /** @intrinsic */
  isFinite(value: number): boolean;
  /** @intrinsic */
  isInteger(value: number): boolean;
  /** @intrinsic */
  isSafeInteger(value: number): boolean;
  /** @intrinsic */
  isNaN(value: number): boolean;
}

interface ArrayBuffer {
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
}

interface DataView {
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;

  /**
   * @range Int8.MIN_VALUE Int8.MAX_VALUE
   * @reads 1
   * @encoding view
   */
  getInt8(byteOffset: number): number;

  /**
   * @range 0 Uint8.MAX_VALUE
   * @reads 1
   * @encoding view
   */
  getUint8(byteOffset: number): number;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding view
   */
  getInt16(byteOffset: number, littleEndian?: boolean): number;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding view
   */
  getUint16(byteOffset: number, littleEndian?: boolean): number;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding view
   */
  getInt32(byteOffset: number, littleEndian?: boolean): number;

  /**
   * @range 0 Uint32.MAX_VALUE
   * @reads 4
   * @encoding view
   */
  getUint32(byteOffset: number, littleEndian?: boolean): number;
}

/** @elements Int8.MIN_VALUE Int8.MAX_VALUE */
interface Int8Array {
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int8.MIN_VALUE <= result && result <= Int8.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && Int8.MIN_VALUE <= searchElement && searchElement <= Int8.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int8.MIN_VALUE <= searchElement && searchElement <= Int8.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int8.MIN_VALUE <= searchElement && searchElement <= Int8.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 Uint8.MAX_VALUE */
interface Uint8Array {
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= Uint8.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint8.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 Uint8.MAX_VALUE */
interface Uint8ClampedArray {
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= Uint8.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint8.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint8.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements Int16.MIN_VALUE Int16.MAX_VALUE */
interface Int16Array {
  /** @range 0 4503599627370495 */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 2 2 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && Int16.MIN_VALUE <= searchElement && searchElement <= Int16.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int16.MIN_VALUE <= searchElement && searchElement <= Int16.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int16.MIN_VALUE <= searchElement && searchElement <= Int16.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 Uint16.MAX_VALUE */
interface Uint16Array {
  /** @range 0 4503599627370495 */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 2 2 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= Uint16.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint16.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint16.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint16.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements Int32.MIN_VALUE Int32.MAX_VALUE */
interface Int32Array {
  /** @range 0 2251799813685247 */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures Int32.MIN_VALUE <= result && result <= Int32.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && Int32.MIN_VALUE <= searchElement && searchElement <= Int32.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int32.MIN_VALUE <= searchElement && searchElement <= Int32.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (Int32.MIN_VALUE <= searchElement && searchElement <= Int32.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 Uint32.MAX_VALUE */
interface Uint32Array {
  /** @range 0 2251799813685247 */
  readonly length: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteLength: number;
  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly byteOffset: number;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= Uint32.MAX_VALUE
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= Uint32.MAX_VALUE) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint32.MAX_VALUE)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= Uint32.MAX_VALUE)
   */
  lastIndexOf(searchElement: number): number;
}
