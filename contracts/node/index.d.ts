/** @elements 0 255 */
interface Buffer {
  readonly [index: number]: number;

  /** @range 0 9007199254740991 */
  readonly length: number;

  /**
   * @range 0 255
   * @reads 1
   */
  readUInt8(offset: number): number;

  /**
   * @range 0 65535
   * @reads 2
   */
  readUInt16LE(offset: number): number;

  /**
   * @range 0 65535
   * @reads 2
   */
  readUInt16BE(offset: number): number;

  /**
   * @range 0 4294967295
   * @reads 4
   */
  readUInt32LE(offset: number): number;

  /**
   * @range 0 4294967295
   * @reads 4
   */
  readUInt32BE(offset: number): number;

  /**
   * @range -128 127
   * @reads 1
   */
  readInt8(offset: number): number;

  /**
   * @range -32768 32767
   * @reads 2
   */
  readInt16LE(offset: number): number;

  /**
   * @range -32768 32767
   * @reads 2
   */
  readInt16BE(offset: number): number;

  /**
   * @range -2147483648 2147483647
   * @reads 4
   */
  readInt32LE(offset: number): number;

  /**
   * @range -2147483648 2147483647
   * @reads 4
   */
  readInt32BE(offset: number): number;
}
