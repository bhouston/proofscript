# RattleScript development plan

The spike asks whether a TypeScript-like language can check contracts at build time and emit ordinary JavaScript. Each stage pairs a working example with a deliberately broken case.

## Implemented

| Stage                             | Acceptance check                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check existing code               | Verify TypeScript and JSDoc JavaScript. Find the failing branch, unmet caller obligation and unsafe arithmetic in [the examples](examples/failing).                  |
| Reason about algorithms           | Prove the [scan](examples/native/scan.rts) stays in bounds and terminates. Reject a nondecreasing loop measure and a broken induction step.                          |
| Add language syntax               | Compile a [recursive sum](examples/native/triangular.rts) to runnable JavaScript with TypeScript declarations. Emit nothing when a proof fails.                      |
| Model library boundaries          | Load trusted ES, DOM, Node and local declarations. Reject short reads and compare compiled code with Node's Buffer and typed arrays.                                 |
| Specify algorithms                | Prove [first-match search](examples/native/first.rts) via bounded quantifiers, spec functions and ghost snapshots. Reject a skipped first match.                     |
| Check type invariants             | Enforce [a byte range](examples/native/byte.rts) on inputs, outputs, local declarations and assignments.                                                             |
| Check existing JavaScript         | Verify [JSDoc contracts](examples/discount.js) without a runtime import. Check callers against proven postconditions.                                                |
| Verify scalar floating-point code | Check [binary64 clamping](examples/float64/clamp.rts), reproduce a [rounded sum](examples/failing/rounding.rts) and test signed zeros, NaN, overflow and subnormals. |
| Mix numeric types                 | [Scale a sample](examples/native/samples.rts) using a checked integer index and explicit binary32 rounding. Reject unsafe narrowing and integer intermediates.       |

## Next experiments

1. **Make diagnostics easier to reproduce.** Include referenced array cells and loop state. Distinguish concrete replay, abstract models and solver timeouts.
2. **Improve editor feedback.** Map syntax and solver diagnostics into a language server. Test source ranges on multiline expressions and reuse unchanged verification results.
3. **Extend specifications.** Explore immutable record invariants and proof lemmas with explicit dependencies.
4. **Scale verification across modules.** Cache checked dependencies and reject stale summaries when code or trusted declarations change.
5. **Reduce the trusted base.** Differentially test emitted code against the intermediate representation, investigate independently checkable proofs, and document which lowering steps still need a correctness argument.

A verified backend, full JavaScript semantics and verification of external runtime implementations remain open research problems for this project.
