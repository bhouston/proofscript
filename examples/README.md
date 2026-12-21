# Try the verifier

Run these commands from the repository root after `pnpm install` and `pnpm build`.

```sh
pnpm rts check examples/change.ts examples/clamp.ts examples/refund.js examples/blend.ts
```

- [change.ts](change.ts) combines TypeScript types with JSDoc contracts. Try returning zero when the customer overpays to see the second guarantee fail.
- [clamp.ts](clamp.ts) uses exact `bigint` arithmetic. Try removing
  `requires(radius >= 0n)` from `limitOffset`. With a negative radius, the
  lower bound passed to `clamp` exceeds the upper bound.
- [refund.js](refund.js) uses plain JavaScript with JSDoc types. Returning
  zero would satisfy the first three postconditions. The last one requires
  the refund to equal either the requested amount or the balance.
- [blend.ts](blend.ts) multiplies two 8-bit color channels. The verifier
  assumes each `int` parameter is a safe integer. A JavaScript caller
  must enforce this assumption before calling the function.

## Check string code

```sh
pnpm check examples/truncate.js
```

- [truncate.js](truncate.js) shortens a label with an ellipsis. Lengths and
  indices count UTF-16 code units, as in JavaScript, so an emoji counts as
  two. Try `label.slice(0, width)`: the result is then one unit too long.

```sh
pnpm rts check examples/slug.ts
```

- [slug.ts](slug.ts) joins two slugs and proves the result matches the slug
  pattern. Try joining with `'--'`: the checker reports `a = "0", b = "0"`.

## Explore loops, arrays and division

```sh
pnpm rts check examples/scan.ts examples/transfer.ts examples/division.ts
```

- [scan.ts](scan.ts) reads an element only if its index is in bounds.
  The postconditions guarantee that the result is the length or an index
  containing a nonzero value. They leave open whether an earlier match exists.
  Supply dense, stable arrays of bigints to this function.
- [transfer.ts](transfer.ts) moves tokens one at a time. Both invariants
  must hold initially and survive each step. The number of remaining
  tokens must be nonnegative when the loop runs and strictly decrease
  with every iteration. Try removing the decrement to break both proofs.
- [division.ts](division.ts) checks the identity relating a quotient and
  remainder for signed `bigint` durations. With `-1500n` milliseconds,
  JavaScript yields `-1n` whole seconds and `-500n` leftover milliseconds.

```sh
pnpm rts check examples/count.js examples/search.js
```

- [count.js](count.js) counts with `for...of` and searches with a counted
  `for` loop. RattleScript supplies the index bounds and the progress
  measure. `entries()` names the index so the invariant can bound the count.
  Remove the invariant and `count++` may overflow, because the verifier
  knows nothing about `count` in an arbitrary iteration.
- [search.js](search.js) is a binary search over sorted numbers. The
  midpoint `Math.floor((lo + hi) / 2)` is exact integer division, so the
  verifier proves it stays in bounds and narrows the search range.

## Check array callbacks

```sh
pnpm rts check examples/curve.js examples/native/arrays.rts
```

- [curve.js](curve.js) and [arrays.rts](native/arrays.rts) use `every`,
  `findIndex`, `map`, `filter` and `reduce` with inline arrow callbacks.
  Remove the score range precondition to see the callback's addition
  overflow. Remove the fold invariant in `total` to see the running sum
  overflow.

## Debug a counterexample

```sh
pnpm rts check examples/failing/clamp.ts
```

This command should exit with an error. Look for an input where `x > high`.
The function returns `x`, which violates the upper bound. Change that
branch to `return high;` and rerun the command.

Two other examples show where a proof can fail before a return value
is checked.

| Command                                       | Why it fails                                                      | Try this fix                               |
| --------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------ |
| `pnpm rts check examples/failing/caller.ts`   | A zero balance cannot cover the fee.                              | Require `balance >= 1n` in `payFee`.       |
| `pnpm rts check examples/failing/overflow.ts` | Incrementing the largest safe integer leaves the supported range. | Add `requires(count < 9007199254740991);`. |

The tests expect the original bugs. Make a copy before editing if you
want to run `pnpm test` afterward.
