# ProofScript

[![Tests](https://github.com/bhouston/proofscript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/proofscript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

ProofScript adds a layer of behavioral validation to JavaScript and TypeScript. Write contracts in ordinary source files, then ask the verifier to find an input that breaks them.

Inspired by [Rattle](https://github.com/anthropics/rattle), which brings contracts and proofs to a Rust-like language, ProofScript explores the same idea for the JavaScript ecosystem. TypeScript can tell you that a clamp function returns a `bigint`. A contract can also tell you that the result stays between the bounds for every valid input.

This experimental verifier uses the TypeScript compiler API and Z3 running in WebAssembly. It runs locally on Node.js, including on Apple Silicon. You can keep using your usual JavaScript build tools.

## Try it

Use Node.js 26 and pnpm 12.16.1, as pinned in this repository.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check examples/clamp.ts examples/refund.js
```

Here's a simplified version of the [clamp example](examples/clamp.ts).

```ts
import { ensures, requires } from 'proofscript';

export function clamp(x: bigint, low: bigint, high: bigint): bigint {
  requires(low <= high);
  ensures((result: bigint) => low <= result && result <= high);
  ensures((result: bigint) => x < low || x > high || result === x);

  if (x < low) return low;
  if (x > high) return high;
  return x;
}
```

The caller must establish that the bounds are ordered. The implementation must return a value in range and leave an in-range input unchanged. Try the [broken version](examples/failing/clamp.ts), which returns `x` when it exceeds `high`.

```sh
pnpm check examples/failing/clamp.ts
```

One possible result is

```text
examples/failing/clamp.ts:5:31  Postcondition failed
  Counterexample  x = 1, low = 0, high = 0, $result = 1
```

The two bounds are both zero, so the only correct result is zero. Change that branch to `return high;` and run the check again. See the [example guide](examples/README.md) for more exercises, including [plain JavaScript with JSDoc](examples/refund.js).

## How it works

1. TypeScript parses each file and checks types in strict mode, including JavaScript with JSDoc.
2. The [frontend](src/frontend.ts) translates supported functions into a small [intermediate representation](src/ir.ts). Unsupported syntax produces a diagnostic.
3. The [engine](src/engine.ts) follows branches symbolically, including short-circuit conditions. At each call it checks the callee's preconditions and analyzes its body.
4. Z3 searches for a violation of each obligation. A satisfying assignment gives a counterexample. An unsatisfiable violation means the property holds under the model. Contradictory preconditions and inconclusive solver results fail verification.

Use `pnpm check --json examples/clamp.ts` for machine-readable output. The CLI exits with 0 for success, 1 for diagnostics, and 2 for usage or internal errors. For programmatic use, import `verify` from `proofscript/verify` and call `await verify(['examples/clamp.ts'])`.

## What a successful check means

- A function passes the checks you wrote and the built-in checks for supported operations. A missing requirement can still leave a bug. For example, returning the lower bound unconditionally satisfies the first clamp postcondition.
- Use `bigint` for mathematical integers. **Every `number` input is assumed to be a safe integer**. The verifier checks intermediate integer results. Fractions, infinities and NaN are outside this model. Validate input at unverified boundaries.
- `requires` and `assert` throw at runtime. `ensures` is a static annotation. ProofScript leaves the original source intact and does not strip these calls.
- The checker trusts its translation, Z3 and the execution environment. There is no independent proof certificate or verified JavaScript backend. Resource exhaustion is outside the model.

## Development

```sh
pnpm build
pnpm tsc
pnpm lint
pnpm format
pnpm test --coverage
```

## License

[MIT](LICENSE)
