interface Buffer {
  readonly [index: number]: uint8;

  readonly length: NonNegativeInteger;

  /**
   * @reads 1
   * @encoding be
   */
  readUInt8(offset: NonNegativeInteger): uint8;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readUInt16LE(offset: NonNegativeInteger): int;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding be
   */
  readUInt16BE(offset: NonNegativeInteger): int;

  /**
   * @reads 4
   * @encoding le
   */
  readUInt32LE(offset: NonNegativeInteger): uint32;

  /**
   * @reads 4
   * @encoding be
   */
  readUInt32BE(offset: NonNegativeInteger): uint32;

  /**
   * @range Int8.MIN_VALUE Int8.MAX_VALUE
   * @reads 1
   * @encoding be
   */
  readInt8(offset: NonNegativeInteger): int;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readInt16LE(offset: NonNegativeInteger): int;

  /**
   * @range Int16.MIN_VALUE Int16.MAX_VALUE
   * @reads 2
   * @encoding be
   */
  readInt16BE(offset: NonNegativeInteger): int;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding le
   */
  readInt32LE(offset: NonNegativeInteger): int;

  /**
   * @range Int32.MIN_VALUE Int32.MAX_VALUE
   * @reads 4
   * @encoding be
   */
  readInt32BE(offset: NonNegativeInteger): int;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUIntLE(offset: NonNegativeInteger, byteLength: NonNegativeInteger): NonNegativeInteger;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUIntBE(offset: NonNegativeInteger, byteLength: NonNegativeInteger): NonNegativeInteger;

  /**
   * @reads 1
   * @encoding be
   */
  readUint8(offset: NonNegativeInteger): uint8;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding le
   */
  readUint16LE(offset: NonNegativeInteger): int;

  /**
   * @range 0 Uint16.MAX_VALUE
   * @reads 2
   * @encoding be
   */
  readUint16BE(offset: NonNegativeInteger): int;

  /**
   * @reads 4
   * @encoding le
   */
  readUint32LE(offset: NonNegativeInteger): uint32;

  /**
   * @reads 4
   * @encoding be
   */
  readUint32BE(offset: NonNegativeInteger): uint32;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUintLE(offset: NonNegativeInteger, byteLength: NonNegativeInteger): NonNegativeInteger;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= Uint8.MAX_VALUE
   * @ensures byteLength > 2 || result <= Uint16.MAX_VALUE
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= Uint32.MAX_VALUE
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUintBE(offset: NonNegativeInteger, byteLength: NonNegativeInteger): NonNegativeInteger;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires offset <= this.length - byteLength
   * @ensures -140737488355328 <= result && result <= 140737488355327
   * @ensures byteLength > 1 || (Int8.MIN_VALUE <= result && result <= Int8.MAX_VALUE)
   * @ensures byteLength > 2 || (Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE)
   * @ensures byteLength > 3 || (-8388608 <= result && result <= 8388607)
   * @ensures byteLength > 4 || (Int32.MIN_VALUE <= result && result <= Int32.MAX_VALUE)
   * @ensures byteLength > 5 || (-549755813888 <= result && result <= 549755813887)
   */
  readIntLE(offset: NonNegativeInteger, byteLength: NonNegativeInteger): int;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires offset <= this.length - byteLength
   * @ensures -140737488355328 <= result && result <= 140737488355327
   * @ensures byteLength > 1 || (Int8.MIN_VALUE <= result && result <= Int8.MAX_VALUE)
   * @ensures byteLength > 2 || (Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE)
   * @ensures byteLength > 3 || (-8388608 <= result && result <= 8388607)
   * @ensures byteLength > 4 || (Int32.MIN_VALUE <= result && result <= Int32.MAX_VALUE)
   * @ensures byteLength > 5 || (-549755813888 <= result && result <= 549755813887)
   */
  readIntBE(offset: NonNegativeInteger, byteLength: NonNegativeInteger): int;

  /**
   * @requires offset <= this.length - 8
   * @ensures -9223372036854775808n <= result && result <= 9223372036854775807n
   */
  readBigInt64LE(offset: NonNegativeInteger): bigint;

  /**
   * @requires offset <= this.length - 8
   * @ensures -9223372036854775808n <= result && result <= 9223372036854775807n
   */
  readBigInt64BE(offset: NonNegativeInteger): bigint;

  /**
   * @requires offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUInt64LE(offset: NonNegativeInteger): bigint;

  /**
   * @requires offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUInt64BE(offset: NonNegativeInteger): bigint;

  /**
   * @requires offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUint64LE(offset: NonNegativeInteger): bigint;

  /**
   * @requires offset <= this.length - 8
   * @ensures 0n <= result && result <= 18446744073709551615n
   */
  readBigUint64BE(offset: NonNegativeInteger): bigint;

  /**
   * @requires -this.length <= index && index < this.length
   */
  at(index: int): uint8;

  /**
   * @ensures -1 <= result && result < this.length
   */
  indexOf(value: uint8): int;

  /**
   * @ensures -1 <= result && result < this.length
   */
  lastIndexOf(value: uint8): int;

  /**
   * @ensures this.length > 0 || !result
   */
  includes(value: uint8): boolean;
}

interface NodeCrypto {
  /**
   * @requires min < max
   * @requires max - min < 281474976710656
   * @ensures min <= result && result < max
   */
  randomInt(min: int, max: int): int;
}

interface NodeOS {
  /** @ensures result > 0 */
  availableParallelism(): NonNegativeInteger;
}

interface SocketAddress {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
}

// Milliseconds since process start. Each call supplies a fresh sample.
interface NodePerformance {
  /** @ensures result >= 0 */
  now(): FiniteNumber;
}
