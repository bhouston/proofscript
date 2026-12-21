// Intrinsics use built-in semantics and can appear inside specifications.
interface Math {
  /**
   * @requires x >= 0
   * @ensures result >= 0
   */
  sqrt(x: float64): float64;

  /**
   * @requires x === x
   * @ensures (x < 0 || result >= 0) && (x > 0 || result <= 0)
   */
  cbrt(x: float64): float64;

  /**
   * @requires x === x && y === y
   * @ensures result >= 0
   */
  hypot(x: float64, y: float64): float64;

  /**
   * @requires x === x
   * @ensures result >= 0 && (x > 0 || result <= 1)
   */
  exp(x: float64): float64;

  /**
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   */
  log(x: float64): float64;

  /**
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   */
  log2(x: float64): float64;

  /**
   * @requires x >= 0
   * @ensures (x < 1 || result >= 0) && (x > 1 || result <= 0)
   */
  log10(x: float64): float64;

  /**
   * @ensures -1 <= result && result <= 1
   */
  sin(x: FiniteNumber): float64;

  /**
   * @ensures x !== 0 || result === 0
   */
  tan(x: float64): float64;

  /**
   * @ensures -1 <= result && result <= 1
   */
  cos(x: FiniteNumber): float64;

  /**
   * @requires -1 <= x && x <= 1
   * @ensures -2 < result && result < 2
   */
  asin(x: float64): float64;

  /**
   * @requires -1 <= x && x <= 1
   * @ensures 0 <= result && result < 4
   */
  acos(x: float64): float64;

  /**
   * @requires x === x
   * @ensures -2 < result && result < 2
   */
  atan(x: float64): float64;

  /**
   * @requires y === y && x === x
   * @ensures -4 < result && result < 4
   */
  atan2(y: float64, x: float64): float64;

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
  fround(x: number): number;
  /** @intrinsic */
  trunc(x: number): number;
  /** @intrinsic */
  imul(a: number, b: number): number;
  /** @intrinsic */
  clz32(x: number): number;
}

interface NumberConstructor {
  /** @intrinsic */
  readonly MAX_VALUE: number;
  /** @intrinsic */
  readonly MIN_VALUE: number;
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
  readonly byteLength: NonNegativeInteger;
}

interface DataView {
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;

  /**
   * @range Int8.MIN_VALUE Int8.MAX_VALUE
   * @reads 1
   * @encoding view
   */
  getInt8(byteOffset: NonNegativeInteger): int;

  /**
   * @reads 1
   * @encoding view
   */
  getUint8(byteOffset: NonNegativeInteger): uint8;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding view
   */
  getInt16(byteOffset: NonNegativeInteger, littleEndian?: boolean): int;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding view
   */
  getUint16(byteOffset: NonNegativeInteger, littleEndian?: boolean): int;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding view
   */
  getInt32(byteOffset: NonNegativeInteger, littleEndian?: boolean): int;

  /**
   * @reads 4
   * @encoding view
   */
  getUint32(byteOffset: NonNegativeInteger, littleEndian?: boolean): uint32;
}

/** @elements Int8.MIN_VALUE Int8.MAX_VALUE */
interface Int8Array {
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
