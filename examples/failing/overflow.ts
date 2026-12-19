import { ensures, requires } from 'proofscript';

export function increment(count: number): number {
  requires(count >= 0);
  ensures((result: number) => result > count);

  // At Number.MAX_SAFE_INTEGER this leaves the safe integer domain.
  return count + 1;
}
