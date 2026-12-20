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
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
}

interface DataView {
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;

  /**
   * @range -128 127
   * @reads 1
   * @encoding view
   */
  getInt8(byteOffset: number): number;

  /**
   * @range 0 255
   * @reads 1
   * @encoding view
   */
  getUint8(byteOffset: number): number;

  /**
   * @range -32768 32767
   * @reads 2
   * @encoding view
   */
  getInt16(byteOffset: number, littleEndian?: boolean): number;

  /**
   * @range 0 65535
   * @reads 2
   * @encoding view
   */
  getUint16(byteOffset: number, littleEndian?: boolean): number;

  /**
   * @range -2147483648 2147483647
   * @reads 4
   * @encoding view
   */
  getInt32(byteOffset: number, littleEndian?: boolean): number;

  /**
   * @range 0 4294967295
   * @reads 4
   * @encoding view
   */
  getUint32(byteOffset: number, littleEndian?: boolean): number;
}

/** @elements -128 127 */
interface Int8Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures -128 <= result && result <= 127
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && -128 <= searchElement && searchElement <= 127) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (-128 <= searchElement && searchElement <= 127)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (-128 <= searchElement && searchElement <= 127)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 255 */
interface Uint8Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= 255
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= 255) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 255)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 255)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 255 */
interface Uint8ClampedArray {
  /** @range 0 9007199254740991 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 1 1 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= 255
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= 255) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 255)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 255)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements -32768 32767 */
interface Int16Array {
  /** @range 0 4503599627370495 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 2 2 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures -32768 <= result && result <= 32767
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && -32768 <= searchElement && searchElement <= 32767) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (-32768 <= searchElement && searchElement <= 32767)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (-32768 <= searchElement && searchElement <= 32767)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 65535 */
interface Uint16Array {
  /** @range 0 4503599627370495 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 2 2 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= 65535
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= 65535) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 65535)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 65535)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements -2147483648 2147483647 */
interface Int32Array {
  /** @range 0 2251799813685247 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures -2147483648 <= result && result <= 2147483647
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && -2147483648 <= searchElement && searchElement <= 2147483647) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (-2147483648 <= searchElement && searchElement <= 2147483647)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (-2147483648 <= searchElement && searchElement <= 2147483647)
   */
  lastIndexOf(searchElement: number): number;
}

/** @elements 0 4294967295 */
interface Uint32Array {
  /** @range 0 2251799813685247 */
  readonly length: number;
  /** @range 0 9007199254740991 */
  readonly byteLength: number;
  /** @range 0 9007199254740991 */
  readonly byteOffset: number;
  /** @range 4 4 */
  readonly BYTES_PER_ELEMENT: number;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= 4294967295
   */
  at(index: number): number;

  /** @ensures !result || (this.length > 0 && 0 <= searchElement && searchElement <= 4294967295) */
  includes(searchElement: number): boolean;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 4294967295)
   */
  indexOf(searchElement: number): number;

  /**
   * @ensures -1 <= result && result < this.length
   * @ensures result === -1 || (0 <= searchElement && searchElement <= 4294967295)
   */
  lastIndexOf(searchElement: number): number;
}
