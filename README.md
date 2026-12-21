# RattleScript

[![Tests](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/rattlescript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

RattleScript is an experimental static contract verifier for a subset of JavaScript and TypeScript, inspired by [Anthropic’s Rattle](https://github.com/anthropics/rattle). It uses Z3 locally to look for inputs that break a guarantee.

Write contracts in **JSDoc** on existing JavaScript or TypeScript, or write **RattleScript modules** (`.rts`) that compile to JavaScript. RattleScript checks the source and trusts the JavaScript emitter and runtime. [Compare this with Rattle’s backend theorem](packages/docs/docs/verification.md#how-it-compares-with-rattle).

[Documentation](https://bhouston.github.io/rattlescript/) · [JSDoc guide](packages/docs/docs/jsdoc.md) · [RattleScript guide](packages/docs/docs/rts.md) · [CLI reference](https://bhouston.github.io/rattlescript/docs/cli)

## Try it

From a checkout with the Node.js version in `.nvmrc` (26) and pnpm 12.16.1, run `pnpm install --frozen-lockfile` and `pnpm build`. The published packages run on Node.js 22.12 or later.

Both examples apply a coupon to a price in cents. The caller supplies nonnegative values (`requires`). The function promises to subtract the exact coupon amount when it is smaller than the price and return zero when it covers the price (`ensures`).

## JavaScript with JSDoc

For TypeScript, keep the types in the signature and use the same contract tags. See [change.ts](examples/change.ts) and the [TypeScript guide](packages/docs/docs/jsdoc.md#check-a-typescript-function).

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
pnpm rts check examples/discount.js
```

A passing check covers the contracts RattleScript recognizes and its built-in safety checks under the [selected model and assumptions](packages/docs/docs/verification.md#what-you-still-have-to-trust). These examples use `bigint`. Plain `number` follows JavaScript binary64 semantics by default. Use [`int`](packages/docs/docs/numbers.md) for safe integers. External callers must supply inputs of the declared types and satisfy `requires`.

Without the final `@ensures`, returning the full price for a coupon worth exactly that price would pass the other checks. [Try that change](packages/docs/docs/jsdoc.md#check-a-discount) and keep a regression test for the expected result.

## RattleScript modules (`.rts`)

Write clauses directly before the function body in [discount.rts](examples/native/discount.rts). By default, a successful build emits JavaScript and TypeScript declarations with proof clauses erased. The emitted code performs no runtime checks for those clauses. Use [checked exports](packages/docs/docs/rts.md#validate-callers-of-a-native-module) to validate arguments and preconditions at runtime.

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
pnpm rts check examples/native/discount.rts
pnpm rts build examples/native/discount.rts
```

## Packages

Use [`@rattlescript/core`](packages/core) to call `verify` and `compile` directly from Node.js. [`@rattlescript/cli`](packages/cli) provides the `rts` command. [`@rattlescript/docs`](packages/docs) builds the documentation site.

## See a failure

Run `pnpm rts check examples/failing/broken.rts`. The absolute-value function returns `-1n` for `-1n`. Changing its condition from `x < -1n` to `x < 0n` fixes the counterexample.

Explore the [examples](examples/README.md), [TypeScript API](packages/docs/docs/api.md) or [contributing guide](CONTRIBUTING.md). [MIT license](LICENSE).
