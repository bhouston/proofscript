import { ensures, requires } from '@rattlescript/core';

// Multiply two 8-bit channel values before normalization. The verifier
// assumes safe integer inputs and checks that each intermediate stays safe.
export function multiplyChannels(a: number, b: number): number {
  requires(0 <= a && a <= 255);
  requires(0 <= b && b <= 255);
  ensures((result: number) => 0 <= result && result <= 65025);
  ensures((result: number) => b !== 255 || result === a * 255);

  return a * b;
}
