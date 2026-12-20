# How verification works

## What is checked

The [parser](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/syntax.ts) lowers native clauses to typed annotations. The [frontend](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/frontend.ts) uses the TypeScript compiler API in strict mode and lowers supported code to a small [intermediate representation](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/ir.ts). The [engine](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/engine.ts) follows branches symbolically and asks Z3, running in WebAssembly, whether any permitted input violates a proof obligation.

- Use named synchronous functions, explicit scalar or [readonly record](rts.md#verify-a-record-result) return types, `const`, `let`, assignments, branches, ternaries, short-circuit logic and direct calls. Contracts go before executable statements. Native files may import named proofs from relative .rts paths. TS and JS can use unaliased named relative imports with unique function names per connected group.
- For a `while` loop, provide one or more `invariant` clauses and a `decreases` measure or use [integer scan inference](rts.md#infer-bounds-and-progress-for-an-integer-scan). RattleScript checks the initial state, an arbitrary iteration, and progress. Direct and [mutual recursion](rts.md#prove-mutually-recursive-calls) use the callee's postconditions as the induction hypothesis for strictly smaller nonnegative measures.
- In functions without numeric annotations or flags, `number` inputs are assumed to be safe integers. Select [float mode](numbers.md#check-floating-point-code) to include fractions, infinities, NaN and signed zeros.
- Arrays must be dense and stable, with elements of the declared type. External callers must validate inputs and honor preconditions. A plain `.d.ts` signature does not enforce these obligations.
- A successful check establishes only the stated properties and built-in obligations under these assumptions. Some diagnostics describe possible states allowed by a weak invariant or library contract. Such states may be unreachable at runtime.
- Unsupported syntax, contradictory preconditions and inconclusive solver answers fail the check. The engine limits each query to three seconds and each function analysis to 10,000 expression visits, 64 quantified expressions and eight nested quantifiers. Actual stack, time and memory limits are outside the model.

## How RattleScript checks its own arithmetic

Run `pnpm check:core` from a checkout to verify [the arithmetic helpers](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/verified-arithmetic.js) used in interval analysis and contract pack validation. The check loads no trusted packs and requires a checked linear certificate for each unsatisfiable query.

For example, when multiplying two intervals, the analyzer computes four endpoint products. The lower bound must be at most each product and equal to one of them. The second condition rules out an implementation that always returns a smaller value. The upper bound has the corresponding maximum guarantee.

The check also covers safe integer limits, the lower bound used for signed remainders and the accepted ranges for encoded byte reads. It assumes callers meet each helper’s preconditions. The parser, solver integration, certificate checker and compiler remain outside these proofs.

## Check an async task

`verifyAsync` enumerates interleavings for one plain async JavaScript function. This separate API checks a restricted protocol without executing source. The regular file checker still requires synchronous functions.

```js
import { verifyAsync } from '@rattlescript/core';

const report = verifyAsync(`async function publish(signal, state, buffer) {
  if (signal.aborted) return;
  const ready = state.ready;
  if (!ready) return;
  acquire();
  try {
    await pause();
    if (signal.aborted) return;
    assert(ready);
    if (!state.ready) return;
    if (buffer.detached) return;
    read(buffer);
    write();
  } finally {
    release();
  }
}`);
```

The required `signal` and optional `state` and `buffer` parameters have stable identities. The model assumes a single event loop, ordinary boolean fields, a standard abort signal, no reentrant calls and nonthrowing synchronous primitives. Entry covers both signal values and both readiness values. Each `await pause()` independently either fulfills or rejects. During every suspension the signal may become aborted, readiness may change arbitrarily and a transferable buffer may detach. An aborted signal or detached buffer stays that way. Top-level boolean `const` snapshots keep their values. A snapshot of a live signal does not establish permission to publish after resumption.

- `write()` models an externally visible publication. Remove the second abort check and the report includes a trace reaching a write after cancellation. `assert(test)` checks a boolean field or snapshot, optionally negated. Use `if`, `else` and bare `return` for control flow.
- `acquire()` and `release()` manage one initially unheld resource. Every exit must release it exactly once per acquisition. A normal return or fallthrough with an aborted signal counts as cancelled. A rejected suspension propagates as rejected, even if the signal is aborted. A `finally` block runs on every exit and can override it with its own return or rejection.
- `read(buffer)` and `buffer.slice(0)` require attached storage. `transfer(buffer)`, `detach(buffer)` and `buffer.transfer()` consume it. The default buffer starts attached. Pass `{ buffer: 'exclusive' }` only with independent evidence of exclusive ownership, or `{ buffer: 'detached' }` for an already detached input.
- The report lists possible outcomes and a witness for each failing check. Shared memory, Atomics, unrecognized calls, loops, catches and explorations over 4,096 statement transitions return `unsupported`. The model makes no scheduling, fairness or progress guarantee.

## How it compares with Rattle

RattleScript takes inspiration from [Anthropic’s Rattle](https://github.com/anthropics/rattle). Both let you specify what a function must do and check that its implementation meets those requirements. RattleScript uses Z3 to check source code and trusts the JavaScript emitter and runtime.

This comparison draws on the [Rattle guide](https://github.com/anthropics/rattle/blob/main/rattle/docs/GUIDE.md), its [backend theorem](https://github.com/anthropics/rattle/blob/main/rattle/compiler/backend/refinement/README.md) and [threat model](https://github.com/anthropics/rattle/blob/main/rattle/docs/THREAT_MODEL.md).

| Feature                                     | Rattle                                               | RattleScript today                                                                                                                                   |
| ------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language and output                         | Rust-like source to x86-64 Linux                     | Native `.rts` to ES modules and `.d.ts`, plus checking existing TS and JS                                                                            |
| Preconditions and postconditions            | AnTT propositions                                    | **Supported** for a restricted expression language                                                                                                   |
| Compile-time contract erasure               | Yes                                                  | **Supported** for native modules                                                                                                                     |
| Proof automation                            | Compiler, tactics and AnTT                           | **Partial**. Symbolic execution and Z3                                                                                                               |
| Bounds and arithmetic obligations           | Index, overflow, division and other checks           | **Partial**. Dense arrays, integer ranges and bigint division by zero                                                                                |
| Loop invariants and termination             | Invariants and decreasing measures                   | **Supported** for [annotated while loops](https://github.com/bhouston/rattlescript/blob/main/examples/native/scan.rts)                               |
| Recursive proofs                            | Recursive functions with measures                    | **Partial**. [Direct induction](https://github.com/bhouston/rattlescript/blob/main/examples/native/triangular.rts) with a decreasing integer measure |
| Calls across modules                        | Crates and contracts                                 | **Partial**. Named TS and JS imports with modular reasoning from proven contracts                                                                    |
| Mutation and ownership                      | Borrow checking, linear types, verified unsafe code  | **Partial**. Scalar locals, read-only views and isolated receiver writes. No ownership proofs                                                        |
| Quantified specifications                   | AnTT propositions                                    | **Partial**. Bounded integer `forall` and `exists`                                                                                                   |
| Type invariants and ghost models            | AnTT models and proof-only fields                    | **Partial**. Scalar refinements, proof-only snapshots and pure specification functions                                                               |
| Floating point                              | Proof obligations for some floating-point operations | **Partial**. [Mixed integers, binary64 and explicit binary32 rounding](numbers.md#mix-integers-and-floats)                                           |
| Handwritten proofs and independent checking | AnTT proofs and kernel checking                      | **Partial**. Optional checked linear certificates for unsatisfiable queries                                                                          |
| Verified backend and self-hosting           | Verified MIR lowering and self-hosted compiler       | **No**. The emitter, TypeScript, Z3 and runtime are trusted                                                                                          |

## Explore aliases at runtime

Run `rattlescript explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs` only on **trusted code**. The command imports and executes the fixture in Node. See `scripts/box3-aliases.mjs` for a complete example. The JSON report records concrete runtime checks, independently of abstract witnesses from `check`. Exit 1 indicates a failed predicate. Replay with `node --test regression.mjs`. Keep the fixture alongside its generated tests.

Export synchronous functions from the fixture. Return a new deterministic graph of named receiver and argument roots from `create()`. Put inputs before output targets. Supply a pure boolean `requires(roots)` for disjointness, input ranges and other preconditions, including any JSDoc restrictions. Use `snapshot(roots)` to copy relevant entry values, `invoke(roots)` to call the implementation and `check(before, roots, result)` to return one boolean property. Exceptions abort the run.

The explorer tries the original graph and each pair of objects with identical prototypes in enumerable own data fields, visiting each object once in depth-first order. It assigns the later slot to the earlier object. This covers one direction per pair and excludes ancestor assignments and read-only targets. Use small ordinary object graphs since listing skipped pairs takes quadratic space. The configuration budget (default 64) includes rejected preconditions. Shrinking separately tries zero and signed unit values on up to 32 writable finite nonzero numbers per failure, retaining only valid failing changes. Each generated Node test recreates its graph and checks identity before invoking the implementation. A passing run covers only the exercised inputs.
