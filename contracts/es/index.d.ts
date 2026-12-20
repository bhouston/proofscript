// Intrinsics use built-in semantics and can appear inside specifications.
interface Math {
  /**
   * @float64
   * @requires x >= 0
   * @ensures result >= 0
   */
  sqrt(x: number): number;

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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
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

  /** @ensures -1 <= result && result < this.length */
  indexOf(searchElement: number): number;
}
