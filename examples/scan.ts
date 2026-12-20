import { decreases, ensures, invariant } from '@rattlescript/core';

// The length is a sentinel for "no match". The short-circuit checks keep
// the read in bounds even for an empty array.
export function findNonzero(items: readonly bigint[]): number {
  ensures((result: number) => 0 <= result && result <= items.length);
  ensures((result: number) => result === items.length || items[result] !== 0n);

  let index = 0;
  while (index < items.length && items[index] === 0n) {
    invariant(0 <= index && index <= items.length);
    decreases(items.length - index);
    index = index + 1;
  }
  return index;
}
