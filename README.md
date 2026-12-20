# ProofScript

[![Tests](https://github.com/bhouston/proofscript/actions/workflows/ci.yml/badge.svg)](https://github.com/bhouston/proofscript/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> Write behavioral contracts alongside JavaScript and TypeScript. Check them before you ship.

ProofScript is an experimental language and static verifier inspired by [Rattle](https://github.com/anthropics/rattle). Rattle brings contracts and proofs to a Rust-like language. ProofScript applies that idea to the JavaScript ecosystem, adding a layer of validation alongside TypeScript and tests.

TypeScript can check that `clamp` returns a `bigint`. With ProofScript you can also check that it returns a value in range, preserves inputs already in range, and picks the correct endpoint otherwise.

```text
export function clamp(x: bigint, low: bigint, high: bigint): bigint
  requires low <= high;
  ensures low <= result && result <= high;
  ensures x >= low || result === low;
  ensures x <= high || result === high;
  ensures x < low || x > high || result === x;
{
  if (x < low) return low;
  if (x > high) return high;
  assert low <= x && x <= high;
  return x;
}
```

This is [a native ProofScript module](examples/native/clamp.pts). The caller must prove the precondition. The function must establish the assertion and all four postconditions. A successful build emits JavaScript and TypeScript declarations with **no runtime dependency on ProofScript or Z3**.

## Quick start

From a checkout, use Node.js 26 and pnpm 12.16.1. The verifier runs locally, including on Apple Silicon.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check examples/native/*.pts
pnpm proofscript build examples/native/*.pts
node --input-type=module -e "import { clamp } from './build/clamp.js'; console.log(clamp(12n, 0n, 10n))"
```

The last command prints `10n`. Open `build/clamp.js` to see what ships. Proof clauses have been erased.

```js
export function clamp(x, low, high) {
  if (x < low) return low;
  if (x > high) return high;
  return x;
}
```

### Find a bug

[broken.pts](examples/failing/broken.pts) computes an absolute value using `x < -1n`. Ask ProofScript for a counterexample.

```sh
pnpm check examples/failing/broken.pts
```

```text
examples/failing/broken.pts:3:11  Postcondition failed
  Counterexample  x = -1, $result = -1
0 verified, 1 diagnostics
```

Only `-1n` exposes this mistake. Change the condition to `x < 0n` in a copy and rerun the check.

### Keep existing TypeScript and JavaScript

Use imported contract helpers in a supported function and keep your current build pipeline. Both forms use the same proof engine.

```ts
import { ensures, requires } from 'proofscript';

export function increment(x: number): number {
  requires(x < 9007199254740991);
  ensures((result: number) => result > x);
  return x + 1;
}
```

```sh
pnpm check examples/clamp.ts examples/refund.js
pnpm check --json examples/failing/overflow.ts
```

The second command intentionally fails. See the [example guide](examples/README.md) and [plain JavaScript with JSDoc](examples/refund.js).

| Source       | How contracts are written                      | Runtime behavior                                                                                                                  |
| ------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `.pts`       | Native clauses before function and loop bodies | ProofScript erases every proof clause, including proof-only `assert`                                                              |
| `.ts`, `.js` | Imported helpers, with JSDoc types for JS      | Your build retains calls. `requires`, `assert` and `invariant` throw on failure. `ensures` and `decreases` do no runtime checking |

## Library contracts

Like type declarations in DefinitelyTyped, [contract packs](contracts/README.md) describe libraries separately from their implementation. They give the verifier trusted facts about library behavior. Opt in explicitly.

```sh
pnpm check --contracts es,dom,node examples/platform/*.pts
pnpm proofscript build --contracts es,dom,node --outDir build/platform examples/platform/*.pts
```

| Pack                              | Modeled subset                                   | Example                                                 |
| --------------------------------- | ------------------------------------------------ | ------------------------------------------------------- |
| [es](contracts/es/index.d.ts)     | Integer Math operations and integer typed arrays | [Clamp a color adjustment](examples/platform/pixel.pts) |
| [dom](contracts/dom/index.d.ts)   | Canvas and ImageData dimensions                  | [Align an image](examples/platform/canvas.pts)          |
| [node](contracts/node/index.d.ts) | Buffer length, offsets and unsigned read ranges  | [Read a 24-bit value](examples/platform/buffer.pts)     |

For your own API, pass a path such as `--contracts ./sensor.d.ts`. Only the documented declaration subset is supported. Review these assumptions as carefully as the code. An inaccurate pack can invalidate a proof.

## How it compares with Rattle

Based on the [Rattle guide](https://github.com/anthropics/rattle/blob/main/rattle/docs/GUIDE.md), its [backend theorem](https://github.com/anthropics/rattle/blob/main/rattle/compiler/backend/refinement/README.md) and [threat model](https://github.com/anthropics/rattle/blob/main/rattle/docs/THREAT_MODEL.md).

| Feature                                     | Rattle                                               | ProofScript today                                                                                 |
| ------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Language and output                         | Rust-like source to x86-64 Linux                     | Native `.pts` to ES modules and `.d.ts`, plus checking existing TS and JS                         |
| Preconditions and postconditions            | AnTT propositions                                    | **Supported** for a restricted expression language                                                |
| Compile-time contract erasure               | Yes                                                  | **Supported** for native modules                                                                  |
| Proof automation                            | Compiler, tactics and AnTT                           | **Partial**. Symbolic execution and Z3                                                            |
| Bounds and arithmetic obligations           | Index, overflow, division and other checks           | **Partial**. Dense arrays, integer ranges and bigint division by zero                             |
| Loop invariants and termination             | Invariants and decreasing measures                   | **Supported** for [annotated while loops](examples/native/scan.pts)                               |
| Recursive proofs                            | Recursive functions with measures                    | **Partial**. [Direct induction](examples/native/triangular.pts) with a decreasing integer measure |
| Calls across modules                        | Crates and contracts                                 | **Partial**. Named relative imports in TS and JS, checked from source                             |
| Mutation and ownership                      | Borrow checking, linear types, verified unsafe code  | **Partial**. Mutable scalar locals and read-only views. No ownership proofs                       |
| Type invariants and ghost models            | AnTT models and proof-only fields                    | **No** user-defined ghost state or type invariants                                                |
| Floating point                              | Proof obligations for some floating-point operations | **No** general IEEE-754 semantics                                                                 |
| Handwritten proofs and independent checking | AnTT proofs and kernel checking                      | **No** independent proof certificates                                                             |
| Verified backend and self-hosting           | Verified MIR lowering and self-hosted compiler       | **No**. The emitter, TypeScript, Z3 and runtime are trusted                                       |

## What is checked

The [parser](src/syntax.ts) lowers native clauses to typed annotations. The [frontend](src/frontend.ts) uses the TypeScript compiler API in strict mode and lowers supported code to a small [intermediate representation](src/ir.ts). The [engine](src/engine.ts) follows branches symbolically and asks Z3, running in WebAssembly, whether any permitted input violates a proof obligation.

- Use named synchronous functions, explicit scalar return types, `const`, `let`, assignments, branches, ternaries, short-circuit logic and direct calls. Contracts go before executable statements. Native files are standalone. TS and JS can use unaliased named relative imports with unique function names per connected group.
- For a `while` loop, provide one or more `invariant` clauses and a `decreases` measure. ProofScript checks the initial state, an arbitrary iteration, and progress. Direct recursion uses the function's postconditions as the induction hypothesis for smaller arguments. Mutual recursion is unsupported.
- Use `bigint` for exact integers. **Every `number` input is assumed to be a safe integer.** Intermediate integer results are checked. Fractions, infinities, NaN and observable distinctions between signed zeros are outside the model.
- Arrays must be dense and stable, with elements of the declared type. External callers must validate inputs and honor preconditions. A plain `.d.ts` signature does not enforce these obligations.
- A successful check establishes only the stated properties and built-in obligations under these assumptions. Some diagnostics describe possible states allowed by a weak invariant or library contract. Such states may be unreachable at runtime.
- Unsupported syntax, contradictory preconditions and inconclusive solver answers fail the check. The engine limits each query to three seconds and each function analysis to 10,000 expression visits. Actual stack, time and memory limits are outside the model.

## CLI and API

`check` accepts mixed sources and optional `--json`. `build` accepts native files and writes to `build/` by default. Any failed verification blocks all emission for that invocation. Old files from earlier builds remain on disk. The CLI exits with 0 for success, 1 for diagnostics, and 2 for usage or configuration errors.

```ts
import { compile, verify } from 'proofscript/verify';

const report = await verify(['examples/transfer.ts', 'examples/refund.js']);
const { outputs, diagnostics } = await compile(['examples/platform/pixel.pts'], { contracts: ['es'] });
```

The programmatic compiler returns JavaScript and declarations in memory. Use `pnpm pack` to try the package locally in another project.

## Development

```sh
pnpm build
pnpm tsc
pnpm lint
pnpm format
pnpm test --coverage
```

See [the development plan](PLAN.md) and [contributing guide](CONTRIBUTING.md).

## License

[MIT](LICENSE)
