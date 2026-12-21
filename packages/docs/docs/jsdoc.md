# JavaScript and TypeScript with JSDoc

Write one contract expression per line. Use JSDoc types in JavaScript and ordinary type annotations in TypeScript. Contract tags require no runtime imports and leave the function’s behavior unchanged.

Use the exact spelling and case of each tag. The CLI exits with code 1 and the Node API returns a diagnostic for likely typos such as `@ensure` at the start of a JSDoc line. This check catches missing letters, swapped adjacent letters, capitalization errors and `@invariants`. Unrelated custom tags remain available.

## Check a discount

In [discount.js](https://github.com/bhouston/rattlescript/blob/main/examples/discount.js), the price and coupon must be nonnegative. The result must stay between zero and the original price. A smaller coupon reduces the price by exactly its value. A coupon worth at least the price makes the purchase free.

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

Try changing `? 0n` to `? price` in a copy. The first guarantee allows the original price, and the second is automatically true when `coupon >= price`. Only the final guarantee catches the mistake. For example, a 100-cent coupon on a 100-cent purchase must leave zero to pay.

## State a conditional guarantee

Use `implies(condition, consequence)` in a native contract clause or JSDoc contract, including isolated method specifications. Both arguments must be Boolean. For a function that returns the first number or zero on an empty array, write

```js
/**
 * @param {readonly int[]} xs
 * @ensures implies(xs.length > 0, result === xs[0])
 * @ensures implies(xs.length === 0, result === 0)
 */
export function head(xs) {
  return xs.length > 0 ? xs[0] : 0;
}
```

The checker treats this proof syntax as `!condition || consequence`. It checks the array access only when the guard holds. No runtime helper is imported. In executable TypeScript and JavaScript expressions, use the short-circuit form directly.

## Prove an array access is in bounds

In [lookup.js](https://github.com/bhouston/rattlescript/blob/main/examples/lookup.js), the caller must supply a valid index. Try removing the upper bound in a copy. RattleScript will find a length and index for which the access would fail.

```js
/**
 * Return the requested sample from a dense array.
 * @param {readonly int[]} samples
 * @param {int} index
 * @returns {int}
 * @requires 0 <= index && index < samples.length
 * @ensures result === samples[index]
 */
export function lookup(samples, index) {
  return samples[index];
}
```

```sh
pnpm rts check examples/discount.js examples/lookup.js
```

Use `@requires` for caller obligations, `@ensures` for guarantees about `result`, and `@decreases` for a recursion measure. These tags work on top-level named JavaScript and TypeScript functions, including functions imported from other checked files. They are static specifications. Check external inputs separately. In `.rts` files, use native clauses. JSDoc contract tags there are an error. Function bodies use the same subset as TypeScript: `x -= e`, `x++` and `a != b` between same-type primitives check exactly like `x = x - e`, `x = x + 1` and `a !== b`, so overflow and `@type` refinements such as `uint8` still apply. A parameter documented as optional, such as `@param {number} [b]`, needs a constant default such as `b = 1`. The [checked subset](verification.md#what-is-checked) also covers top-level constants, parameter reassignment, block shadowing, `??` on non-nullable values and the built-in `Math` and `Number` members listed there.

Contract tags can contain single-line string literals, for example `@ensures result.startsWith("v")`. A literal cannot contain `@`. See [Strings](strings.md) for the supported operations. For methods that read or write fields, see [Class methods](classes.md).

## Loop over an array

JSDoc tags describe functions only. A [counted `for` loop or `for...of`](rts.md#loop-with-for-and-forof) over a readonly array infers its index bounds and progress. [count.js](https://github.com/bhouston/rattlescript/blob/main/examples/count.js) imports `invariant` to bound the count by the number of elements processed so far.

```js
let count = 0;
for (const [i, amount] of amounts.entries()) {
  invariant(0 <= count && count <= i);
  if (amount > 0n) count++;
}
```

To build an array in a loop, annotate the local and push to it. [positives.js](https://github.com/bhouston/rattlescript/blob/main/examples/positives.js) keeps the positive amounts. See [push](rts.md#build-an-array-with-push) for the rules.

```js
/** @type {number[]} */
const kept = [];
for (const [i, x] of xs.entries()) {
  invariant(kept.length <= i);
  invariant(kept.every((k) => k > 0));
  if (x > 0) kept.push(x);
}
return kept;
```

A `ReadonlyMap` or `ReadonlySet` parameter supports [the Map and Set subset](rts.md#use-map-and-set). Since JavaScript has no non-null assertion, read values with a fallback, as in [stock.js](https://github.com/bhouston/rattlescript/blob/main/examples/stock.js):

```js
/**
 * @param {ReadonlyMap<string, int>} counts
 * @param {string} item
 * @returns {int}
 * @ensures counts.has(item) || result === 0
 */
export function stockOrZero(counts, item) {
  return counts.get(item) ?? 0;
}
```

## Check array callbacks

JSDoc contracts and function bodies can use `every`, `some`, `findIndex`, `map`, `filter` and `reduce` with inline arrow callbacks, as described in [array callbacks](rts.md#check-array-callbacks). Write fold invariants with the imported `invariant(...)` helper at the start of a block-bodied reducer. Declare an array result with `@returns {readonly int[]}`. In [curve.js](https://github.com/bhouston/rattlescript/blob/main/examples/curve.js),

```js
/**
 * @param {readonly int[]} scores
 * @param {int} bonus
 * @returns {readonly int[]}
 * @requires 0 <= bonus && bonus <= 10
 * @requires scores.every((s) => 0 <= s && s <= 100)
 * @ensures result.length === scores.length
 * @ensures result.every((s, i) => s === scores[i] + bonus)
 */
export function curve(scores, bonus) {
  return scores.map((s) => s + bonus);
}
```

## Check a TypeScript function

In [change.ts](https://github.com/bhouston/rattlescript/blob/main/examples/change.ts), the signature supplies the types of both parameters and of `result`. You can omit `@param` and `@returns`.

```ts
/**
 * @requires paid >= price && price >= 0n
 * @ensures result >= 0n
 * @ensures result + price === paid
 */
export function change(paid: bigint, price: bigint): bigint {
  return paid - price;
}
```

```sh
pnpm rts check examples/change.ts
```

The caller must pay at least the price. Returning `0n` would satisfy the first guarantee but fail the second whenever the customer overpays. RattleScript reports the failure at the expression in the comment.

You can combine tags with imported helpers. The checker reads the tags before the clauses at the start of the body. Use the imported `invariant(...)` helper for loops.

## Use helpers in TypeScript or JavaScript

Use imported contract helpers in a supported function and keep your current build pipeline. Both forms use the same proof engine.

```ts
import { type int, ensures, requires } from '@rattlescript/core';

export function increment(x: int): int {
  requires(x < 9007199254740991);
  ensures((result: int) => result > x);
  return x + 1;
}
```

```sh
pnpm rts check examples/clamp.ts examples/refund.js
pnpm rts check --json examples/failing/overflow.ts
```

The second command intentionally fails. See the [example guide](https://github.com/bhouston/rattlescript/blob/main/examples/README.md) and [plain JavaScript with JSDoc](https://github.com/bhouston/rattlescript/blob/main/examples/refund.js).

| Source       | How contracts are written                      | Runtime behavior                                                                                                                  |
| ------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `.rts`       | Native clauses before function and loop bodies | RattleScript erases every proof clause, including proof-only `assert`                                                             |
| `.ts`, `.js` | JSDoc contract tags                            | Comments only. No runtime checks or imports                                                                                       |
| `.ts`, `.js` | Imported helpers, with JSDoc types for JS      | Your build retains calls. `requires`, `assert` and `invariant` throw on failure. `ensures` and `decreases` do no runtime checking |
