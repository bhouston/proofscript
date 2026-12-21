# RattleScript

[![Tests](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

RattleScript brings the power of [Anthropic’s Rattle](https://github.com/anthropics/rattle) to JavaScript and TypeScript by letting you state and verify contracts alongside your code.

Write contracts in **JSDoc** on existing JavaScript or write **RattleScript modules** (`.rts`) to build verified JavaScript. Both use Z3 locally to look for inputs that break a guarantee.

[Documentation](https://bhouston.github.io/rattlescript/) · [JSDoc guide](packages/docs/docs/jsdoc.md) · [RattleScript guide](packages/docs/docs/rts.md) · [CLI reference](https://bhouston.github.io/rattlescript/docs/cli)

## Try it

From a checkout with the Node.js version in `.nvmrc` (26) and pnpm 12.16.1, run `pnpm install --frozen-lockfile` and `pnpm build`. The published packages run on Node.js 22.12 or later.

Both examples apply a coupon to a price in cents. The caller supplies nonnegative values (`requires`). The function promises to subtract the exact coupon amount when it is smaller than the price and return zero when it covers the price (`ensures`).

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
 * @ensures coupon < price || result === 0n
 */
export function discount(price, coupon) {
  return coupon >= price ? 0n : price - coupon;
}
```

```sh
pnpm check examples/discount.js
```

## RattleScript modules (`.rts`)

Write clauses directly before the function body in [discount.rts](examples/native/discount.rts). A successful build emits JavaScript and TypeScript declarations with proof clauses erased.

```ts
export function discount(price: bigint, coupon: bigint): bigint
  requires price >= 0n && coupon >= 0n;
  ensures result >= 0n && result <= price;
  ensures coupon >= price || result + coupon === price;
  ensures coupon < price || result === 0n;
{
  return coupon >= price ? 0n : price - coupon;
}
```

```sh
pnpm check examples/native/discount.rts
pnpm rattlescript build examples/native/discount.rts
```

## Packages

Use [`@rattlescript/core`](packages/core) to call `verify` and `compile` directly from Node.js. [`@rattlescript/cli`](packages/cli) provides the `rattlescript` command. [`@rattlescript/docs`](packages/docs) builds the documentation site.

## See a failure

Run `pnpm check examples/failing/broken.rts`. The absolute-value function returns `-1n` for `-1n`. Changing its condition from `x < -1n` to `x < 0n` fixes the counterexample.

RattleScript is experimental. A passing check covers the stated contracts and built-in checks under [the verifier’s assumptions](packages/docs/docs/verification.md). For example, `number` defaults to safe integers and external callers must honor preconditions.

Explore the [examples](examples/README.md), [TypeScript API](packages/docs/docs/api.md) or [contributing guide](CONTRIBUTING.md). [MIT license](LICENSE).
