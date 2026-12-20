/** @elements 0 255 */
interface Buffer {
  readonly [index: number]: number;

  /** @range 0 9007199254740991 */
  readonly length: number;

  /**
   * @range 0 255
   * @reads 1
   * @encoding be
   */
  readUInt8(offset: number): number;

  /**
   * @range 0 65535
   * @reads 2
   * @encoding le
   */
  readUInt16LE(offset: number): number;

  /**
   * @range 0 65535
   * @reads 2
   * @encoding be
   */
  readUInt16BE(offset: number): number;

  /**
   * @range 0 4294967295
   * @reads 4
   * @encoding le
   */
  readUInt32LE(offset: number): number;

  /**
   * @range 0 4294967295
   * @reads 4
   * @encoding be
   */
  readUInt32BE(offset: number): number;

  /**
   * @range -128 127
   * @reads 1
   * @encoding be
   */
  readInt8(offset: number): number;

  /**
   * @range -32768 32767
   * @reads 2
   * @encoding le
   */
  readInt16LE(offset: number): number;

  /**
   * @range -32768 32767
   * @reads 2
   * @encoding be
   */
  readInt16BE(offset: number): number;

  /**
   * @range -2147483648 2147483647
   * @reads 4
   * @encoding le
   */
  readInt32LE(offset: number): number;

  /**
   * @range -2147483648 2147483647
   * @reads 4
   * @encoding be
   */
  readInt32BE(offset: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= 255
   * @ensures byteLength > 2 || result <= 65535
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= 4294967295
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUIntLE(offset: number, byteLength: number): number;

  /**
   * @requires 1 <= byteLength && byteLength <= 6
   * @requires 0 <= offset && offset <= this.length - byteLength
   * @ensures 0 <= result && result <= 281474976710655
   * @ensures byteLength > 1 || result <= 255
   * @ensures byteLength > 2 || result <= 65535
   * @ensures byteLength > 3 || result <= 16777215
   * @ensures byteLength > 4 || result <= 4294967295
   * @ensures byteLength > 5 || result <= 1099511627775
   */
  readUIntBE(offset: number, byteLength: number): number;
}
