# Try the verifier

Run these commands from the repository root after `pnpm install` and `pnpm build`.

```sh
pnpm check examples/clamp.ts examples/refund.js examples/blend.ts
```

- [clamp.ts](clamp.ts) uses exact `bigint` arithmetic. Try removing
  `requires(radius >= 0n)` from `limitOffset`. With a negative radius, the
  lower bound passed to `clamp` exceeds the upper bound.
- [refund.js](refund.js) uses plain JavaScript with JSDoc types. Returning
  zero would satisfy the first three postconditions. The last one requires
  the refund to equal either the requested amount or the balance.
- [blend.ts](blend.ts) multiplies two 8-bit color channels. The verifier
  assumes each `number` parameter is a safe integer. A JavaScript caller
  must enforce this assumption before calling the function.

## Debug a counterexample

```sh
pnpm check examples/failing/clamp.ts
```

This command should exit with an error. Look for an input where `x > high`.
The function returns `x`, which violates the upper bound. Change that
branch to `return high;` and rerun the command.

Two other examples show where a proof can fail before a return value
is checked.

| Command                                   | Why it fails                                                      | Try this fix                               |
| ----------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------ |
| `pnpm check examples/failing/caller.ts`   | A zero balance cannot cover the fee.                              | Require `balance >= 1n` in `payFee`.       |
| `pnpm check examples/failing/overflow.ts` | Incrementing the largest safe integer leaves the supported range. | Add `requires(count < 9007199254740991);`. |

The tests expect the original bugs. Make a copy before editing if you
want to run `pnpm test` afterward.
