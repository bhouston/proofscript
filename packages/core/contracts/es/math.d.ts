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
