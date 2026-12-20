# ProofScript

[![Tests](https://github.com/bhouston/proofscript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/proofscript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

ProofScript checks what a function promises to do. Write contracts in **JSDoc** on existing JavaScript or use the **PTS language** to build verified modules. Both use Z3 locally to look for inputs that break a guarantee.

[Documentation](https://bhouston.github.io/proofscript/) · [JSDoc guide](website/docs/jsdoc.md) · [PTS guide](website/docs/pts.md) · [CLI reference](https://bhouston.github.io/proofscript/docs/cli)

## Try it

From a checkout with Node.js 26 and pnpm 12.16.1, run `pnpm install --frozen-lockfile`.

Both examples apply a coupon to a price in cents. The caller supplies nonnegative values (`requires`). The function promises to stay within the original price range and subtract the exact coupon amount when the coupon is smaller than the price (`ensures`).

## JavaScript with JSDoc

Add tags to [discount.js](examples/discount.js). The comments leave runtime behavior unchanged and require no imports.

```js
/**
 * Apply a fixed discount to a price in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @returns {bigint}
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 */
export function discount(price, coupon) {
  return coupon >= price ? 0n : price - coupon;
}
```

```sh
pnpm check examples/discount.js
```

## PTS language

Write clauses directly before the function body in [discount.pts](examples/native/discount.pts). A successful build emits JavaScript and TypeScript declarations with proof clauses erased.

```ts
export function discount(price: bigint, coupon: bigint): bigint
  requires price >= 0n && coupon >= 0n;
  ensures result >= 0n && result <= price;
  ensures coupon >= price || result + coupon === price;
{
  return coupon >= price ? 0n : price - coupon;
}
```

```sh
pnpm check examples/native/discount.pts
pnpm proofscript build examples/native/discount.pts
```

## See a failure

Run `pnpm check examples/failing/broken.pts`. The absolute-value function returns `-1n` for `-1n`. Changing its condition from `x < -1n` to `x < 0n` fixes the counterexample.

ProofScript is experimental. A passing check covers the stated contracts and built-in checks under [the verifier’s assumptions](website/docs/verification.md). For example, `number` defaults to safe integers and external callers must honor preconditions.

Explore the [examples](examples/README.md), [TypeScript API](website/docs/api.md) or [contributing guide](CONTRIBUTING.md). Inspired by [Rattle](https://github.com/anthropics/rattle). [MIT license](LICENSE).
