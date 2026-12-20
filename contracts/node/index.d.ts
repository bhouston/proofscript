interface Buffer {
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
}
