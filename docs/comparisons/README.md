# Where ProofScript can improve

Start by helping authors write the guarantee they intend and see what it covers. A stronger solver still accepts a function that always reports “no match” if its contract allows that result. ProofScript already has the vocabulary to catch that bug. A second opportunity is to let the verifier supply routine loop annotations so authors can spend their time on the guarantee.

## Which tool offers the most useful idea?

Each study links to primary sources, works through an example and ends with testable improvements. The rows compare specific capabilities. A tool can check more properties of one program while accepting fewer programs overall.

| Tool                                     | What it does well                                                                                              | What adopting the idea would cost                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [TheoremTS](theoremts.md) · TypeScript   | Extracts candidate contracts from guards and recreates shared object arguments in tests.                       | Authors must review inferred requirements. A guard may handle a valid input by returning early.                                   |
| [formver-ts](formver-ts.md) · TypeScript | Keeps runtime checks at public entry points and can remove redundant internal checks.                          | Validating every element of an exported numeric array can turn a constant-time lookup into a linear scan.                         |
| [RefScript](refscript.md) · TypeScript   | Infers local index bounds from control flow and refinements.                                                   | Facts about length need a reason to survive writes through aliases.                                                               |
| [esverify](esverify.md) · JavaScript     | Specifies what a callback accepts and returns, allowing a proof for multiple implementations.                  | Captured state, exceptions and numeric rounding complicate that promise.                                                          |
| [JaVerT](javert.md) · JavaScript         | Describes property descriptors and prototype lookup, including why a write can fail.                           | Authors must describe more of the heap than ProofScript requires for ordinary fields.                                             |
| [Dafny](dafny.md)                        | Guesses termination measures and checks them.                                                                  | A failed guess needs a useful explanation and a way to override it.                                                               |
| [Verus](verus.md) · Rust                 | Packages inductive arguments as reusable proof functions.                                                      | The checker must prevent erased proof code from changing executable behavior.                                                     |
| [Rattle](rattle.md) · Rust-like          | Reports foreign assumptions and proves backend properties from an intermediate representation to machine code. | Auditing trusted declarations is feasible here. Extending a proof through a JavaScript engine would be a much larger undertaking. |

## How could `ensures` read more naturally?

Consider the lower endpoint of [clamp](../../examples/native/clamp.pts). When the input falls below the lower bound, the result must equal that bound. Here are three ways to state the same rule for integers, assuming a named result in Dafny.

```text
ProofScript today    ensures x >= low || result === low;
Dafny                ensures x < low ==> result == low
Proposed JSDoc       @ensures implies(x < low, result === low)
```

[Dafny’s implication operator](https://dafny.org/dafny/DafnyRef/DafnyRef) lets the author write the triggering case directly. ProofScript's current spelling asks the reader to reverse the first comparison. A proof-only helper would keep JavaScript expression syntax and could point diagnostics at the failed consequence.

The translation needs care. Lower `implies(a, b)` to `!a || b` so the verifier checks an indexed read in `b` only when `a` holds. A normal JavaScript function evaluates both arguments first. Also, rewriting `!(x < low)` as `x >= low` changes the answer for `NaN`. Keep the logical negation in [floating-point mode](../../README.md#check-floating-point-code).

## What would a deeper check catch?

In [findNonzero](../../examples/native/scan.pts), returning the array length always satisfies the range and conditional element checks. For `[0n, 3n, 5n]`, results 1, 2 and 3 all pass. [firstNonzero](../../examples/native/first.pts) additionally promises that every earlier element is zero. Only 1 passes. A useful review tool could show the author this difference by testing alternative implementations against the contract. It should let the author decide whether the weaker promise was deliberate.

A separate risk arises when the caller violates the model. A sparse array can pass a bounds check and still return `undefined`. The [lookup example](../../examples/lookup.js) needs a dense array. Showing this requirement next to the verified result would help a JavaScript caller decide where to validate data.

## Which verifier gets back to the developer faster?

TheoremTS finished sooner on three small TypeScript checks on one Apple M3. These are **fresh CLI process times** in milliseconds, including startup, parsing, verification and reporting. Each cell gives the median and observed range. A long-running editor session, a large project or a different specification could reverse the order.

| Workload                          |     ProofScript |       TheoremTS |
| --------------------------------- | --------------: | --------------: |
| One correct function              |   418 (366–706) | 273.5 (243–468) |
| Twenty correct copies in one file | 603.5 (491–758) |   381 (350–447) |
| One broken function               | 380.5 (363–437) | 261.5 (244–305) |

Here is the complete ProofScript input.

```ts
import { ensures } from 'proofscript';
export function clip(x: number): number {
  ensures((result: number) => 0 <= result && result <= 10);
  if (x < 0) return 0;
  if (x > 10) return 10;
  return x;
}
```

For [TheoremTS](https://github.com/theoremts/theorem#writing-contracts), import `ensures` and `output` from `theoremts` and use `ensures(0 <= output() && output() <= 10)`. For the batch, keep one import and name the functions `clip0` through `clip19`. For the failure, replace `return 10` with `return x`. Both tools proved every correct copy and reported `x = 11` on the broken branch. TheoremTS also printed the branch decisions and fractional witnesses including `10.5`. ProofScript assumes safe integers by default. The same range check therefore covers different inputs. Neither contract requires the function to preserve in-range inputs.

To reproduce, use Node 26.3.0 on arm64, ProofScript at `ed6c78f` with `z3-solver` 5.5.0 and `theoremts-cli` 0.11.0 with `z3-solver` 4.16.0. Run the built files directly with `node dist/cli.js check file.ts` and `node node_modules/theoremts-cli/dist/index.js verify --strict file.ts` in the corresponding projects. For each workload, alternate which tool goes first, run sequentially, discard two warm-ups per tool and time ten runs each with a monotonic clock through process exit, capturing output. Round each sample to milliseconds before computing the median.

This measures the feedback delay for these examples. It cannot isolate solver speed or establish an overall winner among eight tools. The small increase from one to twenty functions makes it worth measuring repeated edits in a single process. ProofScript already [reuses its Z3 context](../../src/engine.ts) within a process.

## Action items for ProofScript

1. **Expose gaps in guarantees.** Add an opt-in review that tries constant or sentinel returns. Report the surviving array-length replacement for `findNonzero` and reject it for `firstNonzero`. List trusted declarations and input assumptions separately.
2. **Make conditional guarantees easier to read.** Prototype proof-only `implies` in JSDoc. Test a guarded array read on empty input and a floating-point comparison with `NaN`.
3. **Automate routine annotations.** Suggest both a counter bound and a decreasing measure for a unit-step scan. Verify each suggestion independently. With a step of two, suppress the inclusive upper bound if the counter can overshoot.
4. **Make failures reproducible.** Generate tests that preserve object identity. Reproduce the in-place swap failure from TheoremTS’s comparison and explain skipped cases.
5. **Expand proof reuse.** Begin with erased lemmas, then introduce contracts for pure callbacks. Reject an identity callback where strict growth is required and verify that lemma calls leave emitted JavaScript unchanged.
6. **Reduce edit latency.** Measure unchanged checks and one-function edits in a persistent process. Compare diagnostics with clean runs after changing a callee contract, a library declaration or numeric mode. Require matching results before enabling reuse.
