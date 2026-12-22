// Milliseconds since process start. Each call supplies a fresh sample.
interface NodePerformance {
  /** @ensures result >= 0 */
  now(): FiniteNumber;
}
