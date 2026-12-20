// Only the safe-integer subset. These functions use the verifier's built-in
// mathematical semantics, including inside specification expressions.
interface Math {
  /** @intrinsic */
  abs(x: number): number;
  /** @intrinsic */
  max(a: number, b: number): number;
  /** @intrinsic */
  min(a: number, b: number): number;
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
}

/** @elements -128 127 */
interface Int8Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
}

/** @elements 0 255 */
interface Uint8Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
}

/** @elements 0 255 */
interface Uint8ClampedArray {
  /** @range 0 9007199254740991 */
  readonly length: number;
}

/** @elements -32768 32767 */
interface Int16Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
}

/** @elements 0 65535 */
interface Uint16Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
}

/** @elements -2147483648 2147483647 */
interface Int32Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
}

/** @elements 0 4294967295 */
interface Uint32Array {
  /** @range 0 9007199254740991 */
  readonly length: number;
}
