# ProofScript development plan

The spike asks whether a TypeScript-like language can check contracts at build time and emit ordinary JavaScript. Each stage pairs a working example with a deliberately broken case.

## Implemented

| Stage                    | Acceptance check                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check existing code      | Verify TypeScript and JSDoc JavaScript. Find the failing branch, unmet caller obligation and unsafe arithmetic in [the examples](examples/failing). |
| Reason about algorithms  | Prove the [scan](examples/native/scan.pts) stays in bounds and terminates. Reject a nondecreasing loop measure and a broken induction step.         |
| Add language syntax      | Compile a [recursive sum](examples/native/triangular.pts) to runnable JavaScript with TypeScript declarations. Emit nothing when a proof fails.     |
| Model library boundaries | Load trusted ES, DOM, Node and local declarations. Reject short reads and compare compiled code with Node's Buffer and typed arrays.                |

## Next experiments

1. **Make diagnostics easier to reproduce.** Include referenced array cells and loop state. Distinguish concrete replay, abstract models and solver timeouts.
2. **Improve editor feedback.** Map syntax and solver diagnostics into a language server. Test source ranges on multiline expressions and reuse unchanged verification results.
3. **Extend specifications.** Start with pure specification functions and bounded quantifiers. Verify that a scan finds the first matching element, including the case where no element matches.
4. **Scale verification across modules.** Check callers against exported contracts, cache checked dependencies and reject stale summaries when code or trusted declarations change.
5. **Reduce the trusted base.** Differentially test emitted code against the intermediate representation, investigate independently checkable proofs, and document which lowering steps still need a correctness argument.

A verified backend, full JavaScript semantics and verification of external runtime implementations remain open research problems for this project.
