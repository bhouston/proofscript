# ProofScript and Anthropic Rattle

A reviewer reading a successful verification report needs to know which assumptions could invalidate it. [Rattle](https://github.com/anthropics/rattle) offers a practical idea for ProofScript here. It gives reviewers a list of the foreign contracts they must trust. ProofScript could do the same for JavaScript library calls without taking on the much larger project of proving a compiler correct.

This comparison uses ProofScript at `4abf229` and Rattle at `3237c14`. Anthropic describes Rattle as an unmaintained research preview.

## What a checked array access buys you

In [ProofScript’s lookup example](../../examples/lookup.js), a JSDoc contract requires `0 <= index && index < samples.length`. The verifier checks the access and the promise that the result equals the requested element. Drop the upper bound and even an empty array with index zero can reach the read. A maintainer can find this mistake without rewriting the JavaScript or shipping a runtime checker.

The annotation leaves some important facts implicit. The default model assumes safe integers and dense arrays. Try calling the original function from unchecked JavaScript with `lookup(new Array(1), 0)`. Both inequalities hold, yet the function returns `undefined`. The caller supplied an array outside the model. Adding another bounds assertion inside the function would leave this problem intact.

Rattle’s [Vec.at](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/vec/src/lib.rt) takes an unsigned index and requires it to be smaller than the vector’s logical length. Its implementation performs an unsafe pointer read. The proof must justify that operation and connect the returned reference to the logical element. This makes the implementation of the data structure itself subject to verification. The cost is adopting Rattle’s ownership model, specifications and AnTT proof machinery. For teams maintaining JavaScript libraries, ProofScript’s ability to check existing exports is a substantial advantage.

## Where the guarantee ends

Rattle checks proofs against its intermediate representation (MIR). Its [backend theorem](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/README.md) relates executions on a model of x86-64 Linux to MIR executions. The frontend remains trusted, resource exhaustion can abort execution, and the theorem excludes programs with foreign code. Rattle’s [threat model](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL.md) explains that foreign contracts become axioms and that verification writes them to `NAME.verdict.axioms`.

ProofScript’s [optional certificates](../../README.md#require-checked-linear-certificates) independently check certain linear arithmetic contradictions. They leave the translation into obligations, [JavaScript emitter](../../src/emit.ts) and runtime trusted. Consider the [24-bit decoder](../../examples/platform/buffer.pts). Its result depends on the [Node pack](../../contracts/node/index.d.ts) describing byte order correctly. A certificate for arithmetic using that description could survive a mistaken specification. The [CLI’s JSON output](../../src/cli.ts) lists verified names and diagnostics, leaving reviewers to reconstruct those dependencies by hand.

## Action items for ProofScript

1. **Expose external assumptions first.** Add an opt-in JSON report of trusted declarations used per export, including source locations. Test that the decoder lists `readUInt16LE` and `readUInt8` and excludes unused Buffer methods.
2. **Surface implicit input requirements.** Include numeric mode and array assumptions in that report. Add a regression test that pairs a successful lookup proof with the sparse-array call above and identifies the unmet density requirement.
3. **Flag changes to trusted dependencies in CI.** The [runtime tests](../../tests/runtime.test.ts) already compare the emitted decoder with Node. Supplement them with a reviewable snapshot of the declarations and byte models used. Test that a changed endianness rule triggers a diff even when the emitted JavaScript stays identical.
