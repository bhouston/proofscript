interface NodeOS {
  /** @ensures result > 0 */
  availableParallelism(): NonNegativeInteger;
}
