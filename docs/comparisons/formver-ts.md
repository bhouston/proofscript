# ProofScript and formver-ts

A TypeScript library can prove that every call it makes satisfies a precondition. A JavaScript consumer can still break that precondition on the first call after installation. [formver-ts](https://github.com/n3m6/formver-ts/tree/a76c4eb811d492ae2c7e37a9e2f55607047f097d) gives library authors a useful way to handle that gap. Its Bun plugin keeps checks at public entry points even in production. ProofScript at `4abf229` leaves input validation to callers, which pays off when a program already validates data at ingestion.

## One read, two policies

ProofScript’s [lookup](../../examples/lookup.js) and formver-ts’s [safeGet](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/examples/pass/safeGet.ts) both require an index from zero up to the array length, excluding the length itself. ProofScript also specifies that the returned value equals the indexed sample. Consider two calls from plain JavaScript.

- With `[10, 20]` and index `1`, both return `20`.
- With the same array and index `2`, the original JavaScript `lookup` returns `undefined`. The formver-ts plugin’s instrumented `safeGet` throws a precondition error that identifies the offending clause. Running the standalone verifier alone leaves the source unchanged.

The [production rules](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/docs/INJECT_NOTES.md) also allow the plugin to drop a private function’s precondition check when all its callers are verified. That distinction matters for a lookup inside a loop.

The price depends on the signature. The [runtime](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/src/inject/runtime.ts) checks array shape and length for generic `safeGet<T>` without checking each element against `T`. Specializing the parameter to `readonly number[]` causes a scan of every element for safe integers. Reading each of _n_ samples through that public numeric function takes quadratic validation work. ProofScript can keep the whole traversal linear under its [dense, stable array assumptions](../../README.md#what-is-checked). Either approach still needs a reason to trust that successive reads are stable, especially when JavaScript getters can execute arbitrary code.

## What certification covers

ProofScript already credits formver-ts for [checked linear certificates](../../README.md#require-checked-linear-certificates). This optional mode independently checks arithmetic contradictions but trusts symbolic execution to generate the right queries. In formver-ts, [the kernel checks the translated function against its specification](https://github.com/n3m6/formver-ts/blob/a76c4eb811d492ae2c7e37a9e2f55607047f097d/README.md). That adds scrutiny to how individual proofs fit together. The source translation and runtime instrumentation remain trusted.

Copying the integer guards wholesale would break valid ProofScript programs. In [sample](../../examples/native/samples.pts), the index must be a safe integer while fractional array entries are legitimate and the result rounds to binary32. The [emitter](../../src/emit.ts) erases these numeric distinctions from declarations. Any guard generator needs access to them before erasure.

## Action items for ProofScript

1. **Offer opt-in checked exports for native modules.** Start with scalar arguments and executable comparisons. Test that reversed bounds in [clamp](../../examples/native/clamp.pts) produce a source-located error, valid calls match the original and default output stays unchanged.
2. **Generate guards from verified numeric modes.** Extend coverage to ordinary dense arrays. Test that `sample` accepts fractional samples and rejects fractional indices. Fail a checked build with an explicit diagnostic for unsupported predicates.
3. **Make validation cost visible.** Identify exported parameters requiring full scans in build output. Add a fixture with one public array function calling a private helper in a loop. Count element reads to ensure validation scans the input only once per public call.
