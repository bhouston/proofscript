/**
 * @requires paid >= price && price >= 0n
 * @ensures result >= 0n
 * @ensures result + price === paid
 */
export function change(paid: bigint, price: bigint): bigint {
  return paid - price;
}
