/** @elements 0 Uint8.MAX_VALUE */
interface Buffer {
  readonly [index: number]: number;

  /** @range 0 Number.MAX_SAFE_INTEGER */
  readonly length: number;

  /**
   * @range 0 Uint8.MAX_VALUE
   * @reads 1
   * @encoding be
   */
  readUInt8(offset: number): number;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readUInt16LE(offset: number): number;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding be
   */
  readUInt16BE(offset: number): number;

  /**
   * @range 0 Uint32.MAX_VALUE
   * @reads 4
   * @encoding le
   */
  readUInt32LE(offset: number): number;

  /**
   * @range 0 Uint32.MAX_VALUE
   * @reads 4
   * @encoding be
   */
  readUInt32BE(offset: number): number;

  /**
   * @range Int8.MIN_VALUE Int8.MAX_VALUE
   * @reads 1
   * @encoding be
   */
  readInt8(offset: number): number;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readInt16LE(offset: number): number;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding be
   */
  readInt16BE(offset: number): number;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding le
   */
  readInt32LE(offset: number): number;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding be
   */
  readInt32BE(offset: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUIntLE(offset: number, byteLength: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUIntBE(offset: number, byteLength: number): number;

  /**
   * @range 0 Uint8.MAX_VALUE
   * @reads 1
   * @encoding be
   */
  readUint8(offset: number): number;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readUint16LE(offset: number): number;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding be
   */
  readUint16BE(offset: number): number;

  /**
   * @range 0 Uint32.MAX_VALUE
   * @reads 4
   * @encoding le
   */
  readUint32LE(offset: number): number;

  /**
   * @range 0 Uint32.MAX_VALUE
   * @reads 4
   * @encoding be
   */
  readUint32BE(offset: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUintLE(offset: number, byteLength: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUintBE(offset: number, byteLength: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures -140737488355328 <= result && result <= 140737488355327
   * @ensures byteLength > 1 || (Int8.MIN_VALUE <= result && result <= Int8.MAX_VALUE)
   * @ensures byteLength > 2 || (Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE)
   * @ensures byteLength > 3 || (-8388608 <= result && result <= 8388607)
   * @ensures byteLength > 4 || (Int32.MIN_VALUE <= result && result <= Int32.MAX_VALUE)
   * @ensures byteLength > 5 || (-549755813888 <= result && result <= 549755813887)
   */
  readIntLE(offset: number, byteLength: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures -140737488355328 <= result && result <= 140737488355327
   * @ensures byteLength > 1 || (Int8.MIN_VALUE <= result && result <= Int8.MAX_VALUE)
   * @ensures byteLength > 2 || (Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE)
   * @ensures byteLength > 3 || (-8388608 <= result && result <= 8388607)
   * @ensures byteLength > 4 || (Int32.MIN_VALUE <= result && result <= Int32.MAX_VALUE)
   * @ensures byteLength > 5 || (-549755813888 <= result && result <= 549755813887)
   */
  readIntBE(offset: number, byteLength: number): number;

  /**
   * @requires 0 <= offset && offset <= this.length - 8
   * @ensures -9223372036854775808n <= result && result <= 9223372036854775807n
   */
  readBigInt64LE(offset: number): bigint;

  /**
   * @requires 0 <= offset && offset <= this.length - 8
   * @ensures -9223372036854775808n <= result && result <= 9223372036854775807n
   */
  readBigInt64BE(offset: number): bigint;

  /**
   * @requires 0 <= offset && offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUInt64LE(offset: number): bigint;

  /**
   * @requires 0 <= offset && offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUInt64BE(offset: number): bigint;

  /**
   * @requires 0 <= offset && offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUint64LE(offset: number): bigint;

  /**
   * @requires 0 <= offset && offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUint64BE(offset: number): bigint;

  /**
   * @requires -this.length <= index && index < this.length
   * @ensures 0 <= result && result <= Uint8.MAX_VALUE
   */
  at(index: number): number;

  /**
   * @requires 0 <= value && value <= Uint8.MAX_VALUE
   * @ensures -1 <= result && result < this.length
   */
  indexOf(value: number): number;

  /**
   * @requires 0 <= value && value <= Uint8.MAX_VALUE
   * @ensures -1 <= result && result < this.length
   */
  lastIndexOf(value: number): number;

  /**
   * @requires 0 <= value && value <= Uint8.MAX_VALUE
   * @ensures this.length > 0 || !result
   */
  includes(value: number): boolean;
}

interface NodeCrypto {
  /**
   * @requires min < max
   * @requires max - min < 281474976710656
   * @ensures min <= result && result < max
   */
  randomInt(min: number, max: number): number;
}

interface NodeOS {
  /** @ensures result > 0 */
  availableParallelism(): number;
}

interface SocketAddress {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: number;
}
