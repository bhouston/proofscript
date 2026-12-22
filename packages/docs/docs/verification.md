# How verification works

## What is checked

The [parser](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/syntax.ts) lowers native clauses to typed annotations. The [frontend](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/frontend.ts) uses the TypeScript compiler API in strict mode and lowers supported code to a small [intermediate representation](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/ir.ts). The [engine](https://github.com/bhouston/rattlescript/blob/main/packages/core/src/engine.ts) follows branches symbolically and asks Z3, running in WebAssembly, whether any permitted input violates a proof obligation.

- Use named synchronous functions, [readonly record parameters](rts.md#pass-a-readonly-record), explicit scalar or [readonly record](rts.md#verify-a-record-result) return types, `const`, `let`, assignments, branches, ternaries, short-circuit logic and direct calls. Compound assignments (`+=`, `-=`, `*=`, `/=`, `%=`) and `++`/`--` statements on a local check exactly like `x = x op e` and `x = x ± 1`; `++` and `--` cannot be used as values. `==` and `!=` are accepted only between two numbers, two bigints or two booleans, where they equal `===` and `!==`. Contracts go before executable statements. Native files may import named proofs from relative .rts paths. TS and JS can use unaliased named relative imports with unique function names per connected group.
- A top-level `const` can bind a synchronous arrow function, for example `export const identity = (x: int): int => x`. The verifier checks the expression as a return value. Use a block body to put `requires` and `ensures` before executable statements.
- Parameters can be reassigned. `ensures` reads each parameter's value at entry, and invariants and assertions read its current value. A `let` or `const` in a nested block, including a plain `{ ... }` block or a `for` initializer, can shadow a scalar local or parameter, which is unchanged after the block. Shadowing an array, a `Map`, a `Set`, a record or a `for...of` variable is rejected. A parameter can have a default that is a closed constant expression of literals, operators, top-level constants and `Math` or `Number` members. A verified caller that omits the argument passes the default, and the default's own checks and its parameter's type hold at entry. The default must also satisfy any `@requires` clause on that parameter, but only a checked caller that omits the argument proves that. Optional parameters without a default are rejected. Top-level `const` declarations with such an initializer can be used in any function, and each use is checked as the initializer in that function's numeric mode. Top-level `let` declarations are ignored, but functions that read or write their bindings are unsupported. `a ?? b` is accepted when the type of `a` excludes `null` and `undefined`, and it equals `a`. `Number.MIN_SAFE_INTEGER`, `Number.MAX_SAFE_INTEGER`, `Math.abs`, `Math.sign` and nonempty `Math.min` and `Math.max` need no contract pack. In float mode they keep signed zeros and NaN.
- For a `while` loop, provide one or more `invariant` clauses and a `decreases` measure or use [integer scan inference](rts.md#infer-bounds-and-progress-for-an-integer-scan), which also [guesses and checks invariants](rts.md#infer-invariants-for-sums-counts-maxima-and-searches) for sums, counts, maxima and searches. RattleScript checks the initial state, an arbitrary iteration, and progress. A [counted `for` loop or `for...of` over a readonly array](rts.md#loop-with-for-and-forof) is checked as the equivalent `while` loop. Unlabeled [`break` and `continue`](rts.md#leave-or-skip-an-iteration-with-break-and-continue) are supported. Labeled statements, `for...in` and other iterables are rejected. Direct and [mutual recursion](rts.md#prove-mutually-recursive-calls) use the callee's postconditions as the induction hypothesis for strictly smaller nonnegative measures.
- Plain `number` includes fractions, infinities, NaN and both signed zeros by default. Use [`int`](numbers.md#check-floating-point-code) for safe integers. Safe integers support exact [rounded quotients](numbers.md#integer-division-and-shifts) and `>>` and `>>>` by a literal count. With `--safe-integer`, these are the only forms of number division.
- [Strings](strings.md) are sequences of UTF-16 code units. Comparison, concatenation, `length`, indexing and a subset of search and slicing methods follow JavaScript exactly. `String(n)` and template literals print safe integers and bigints exactly. `/pattern/.test(s)` checks membership for regular-expression literals without backreferences, lookaround or the `g`, `y` and `u` flags. Other string methods are rejected.
- Readonly arrays support `.length`, indexed reads and [inline array callbacks](rts.md#check-array-callbacks): `every`, `some`, `findIndex`, `map` and `filter` with a pure arrow `(x) => e` or `(x, i) => e`, and [`reduce`](rts.md#fold-an-array-with-reduce) with an explicit initial value and optional fold invariants. A callback block can also contain simple numeric, boolean or string `const` locals (with optional primitive or built-in numeric refinement annotations), `if` statements and returns on every path. Locals can shadow scalar outer bindings, while shadowing an array, collection or record remains unsupported. A block can contain at most eight branches. Writes remain unsupported. Each callback obligation, such as overflow, division or an index bound, is checked for every element, even after the point where `some` or `findIndex` would stop. A reducer's obligations are checked from every accumulator its invariants allow. Functions can return a `readonly` array built by `map`, `filter`, a dense literal, another array result or a [local array filled with `push`](rts.md#build-an-array-with-push) that never escapes before it is returned. `find`, `reduceRight`, `reduce` without an initial value, function references, `thisArg` and extra callback parameters are rejected.
- [`Map` and `Set`](rts.md#use-map-and-set) support `size`, `has`, `get` with `!` or `??`, and `set`, `add`, `delete` and `clear` on an empty local that never escapes. Keys compare by SameValueZero. Iteration, object keys and Map or Set results are rejected.
- Arrays must be dense and stable, with elements of the declared type. External callers must validate inputs and honor preconditions. A plain `.d.ts` signature does not enforce these obligations.
- A successful check establishes only the stated properties and built-in obligations under these assumptions. Some diagnostics describe possible states allowed by a weak invariant or library contract. Such states may be unreachable at runtime.
- Unsupported syntax, contradictory preconditions and inconclusive solver answers fail the check. Unsupported syntax inside one function is reported at that function, and the other functions in the module are still checked. The unsupported function is not verified, and a caller that relies on it, including any member of its mutual recursion group, is rejected. Named top-level `const` arrows outside the supported subset are also reported individually, because creating the function does not execute its body. [Classes with JSDoc method contracts](classes.md#check-a-class-in-an-ordinary-module) are checked by the isolated method checker. Interfaces and type aliases that do not declare a readonly record, and other classes without static initializers, static blocks, `extends`, decorators or computed member names are reported and skipped in the same way. Other unsupported top-level statements, imports, refinement aliases, duplicate functions, TypeScript errors, parse and JSDoc projection errors still reject the whole module and every module connected to it by relative imports. Pass `--fail-fast` to `check` or `build`, or set `{ failFast: true }` in the API, to reject the whole module at the first unsupported function instead. `build` never writes output while any diagnostic remains. The default main solver budget is three seconds per query or ten seconds in isolated mode. The Node API accepts a positive integer `queryTimeoutMs` up to 2147483647. Self-verification allows 60 seconds per main query for expensive floating-point proofs. The engine limits each function to 10,000 expression visits, 64 quantified expressions and eight nested quantifiers. Actual stack, time and memory limits are outside the model.

## What you still have to trust

- **Translation.** The parser, TypeScript frontend and symbolic engine must translate the source and its contracts faithfully. Any library contracts used in the proof must also describe the real libraries accurately.
- **Proof checking.** RattleScript relies on its solver integration and on Z3’s answers. [Checked linear certificates](api.md#require-checked-linear-certificates) independently validate certain arithmetic contradictions. For those results you still rely on the certificate checker and the translation that produced the obligations.
- **Classes and names.** For [class methods](classes.md#getters-setters-and-replaced-methods) and `--isolated`, a getter that is a single `return` over fields is replaced by that expression. Other getters, writes to accessors, unresolved base classes, and methods that the module may replace are rejected. You still have to trust that code in other modules does not replace a method or redefine a field, that an object has the class its type names, that a field declared with a numeric type or with no type holds a number, and that a type RattleScript cannot find has plain numeric fields. An untyped constructor parameter counts here too: a proof about a field set from it does not cover a caller that passes a string. The same goes for writes to an object frozen with `Object.freeze`, which JavaScript may ignore, and for code created with `new Function`.
- **Execution.** For native builds, the JavaScript emitter must preserve the behavior of the checked source. The runtime must implement the modeled operations, and external callers must meet the input assumptions. The [helper proofs](#how-rattlescript-checks-its-own-arithmetic) cover selected production functions. They leave the overall verifier and compiler in the trusted code.

Keep regression tests that run the code you ship against independently chosen expected results. For example, a test that expects `discount(100n, 100n)` to return `0n` catches a full-price charge even if someone removes the [clause covering that case](jsdoc.md#check-a-discount). Running the emitted JavaScript also exercises the compiler and runtime.

## How RattleScript checks its own arithmetic

Run `pnpm check:core` to verify production helpers in `verified-*.js`. Arithmetic, typed window bounds, contract range checks and linear certificate helpers require checked linear certificates and load no trusted packs. The [report](https://github.com/bhouston/rattlescript/blob/main/scripts/check-core.ts) writes JSON and Markdown to `coverage/self/`. It counts top-level named functions with bodies, class methods and accessors in core and CLI. It excludes nested functions, arrow functions, constructors and declaration files. Proofs cover helper bodies under their input contracts. Callers remain outside those proofs.

The certificate checker participates in checking its own arithmetic. These proofs cover witness terms, coefficient limits, strict inequalities, conjunction sizes and pivot multipliers. Independent runtime and mutation tests exercise the checker separately. This leaves translation and the overall checker in the trusted base.

Binary64 budgets, hazard checks, array limits and float32 store rounding load the ES pack. The report lists the declarations referenced by each proof, including intrinsics such as `Math.fround` whose semantics are implemented by the verifier. These floating-point checks rely on the solver. Tests also compare stored values with a real `Float32Array`.

The Node pack models [performance.now()](https://nodejs.org/api/perf_hooks.html#performancenow) as a fresh, finite, nonnegative sample in milliseconds. Core passes the actual clock to the deadline and query helpers. The verifier assumes no ordering between reads, so the duration proof guarantees finiteness but allows negative differences. Filesystem operations, paths and process effects remain outside the model.

CLI exploration uses the ES pack to check budgets, seed validation, the unsigned generator step and shrinking decisions. Tests compare seeded sequences with the previous bitwise implementation. Neither the random distribution nor the behavior of user-provided fixtures is verified.

### Reading the self-check evidence

In `coverage/self/report.json`, each function lists its goals, locations, solver results and checks. The three counts in `checks` partition the goals. A goal can also depend on external assumptions.

- **Linear.** The engine generates a violation formula. The certificate code translates it to integer inequalities, finds nonnegative weights and checks that their sum gives a contradiction. [Proof replay](api.md#save-and-replay-a-linear-proof) reuses the translation and row checker, so a shared translation error can survive both checks.
- **Replayed SAT.** A satisfiable precondition needs only one valid input. For the integer helpers under the certificate policy, [the feasibility checker](https://github.com/bhouston/rattlescript/blob/main/scripts/replay-feasibility.ts) checks a hand-written assignment directly against every source `@requires` tag. It binds each declared parameter, checks its safe-integer or bigint type, then evaluates comparisons joined by `&&` and `||`. Unsupported expressions fail the self-check. The goal retains the solver's `method` and adds the separately validated `witness`. The checker shares TypeScript's JSDoc parsing and trusts Node arithmetic. It bypasses IR lowering, Z3 and certificate code. A witness establishes source feasibility only. It cannot establish that the solver received equivalent constraints or that the implementation meets its guarantees.
- **Solver only.** Remaining answers include floating-point obligations and feasibility goals outside the integer policy. For unsatisfiable goals, `support.used` lists sufficient premise groups from a separate solver audit. The external count includes goals with an external premise in that set, which can be conservative when `minimal` is false. The function's `trusted` list includes every referenced pack declaration, including intrinsics.

CI checks the per-function method counts and the names of verified functions, guarantees, explicit preconditions, numeric mode, certificate policy and trusted dependencies against `scripts/self-coverage.json`. After reviewing a deliberate change, run `pnpm exec tsx scripts/check-core.ts --update` and format the updated snapshot with `pnpm exec oxfmt scripts/self-coverage.json`.

For example, when multiplying two intervals, the analyzer computes four endpoint products. The lower bound must be at most each product and equal to one of them. The second condition rules out an implementation that always returns a smaller value. The upper bound has the corresponding maximum guarantee.

The check also covers safe integer limits, the lower bound used for signed remainders and the accepted ranges for encoded byte reads. It assumes callers meet each helper’s preconditions. The parser, solver integration, overall certificate checker and compiler remain outside these proofs.

## Check an async task

`verifyAsync` checks one async function against a fixed protocol of recognized helper calls (`acquire`, `release`, `read`, `write`, `assert`, `await pause()` and buffer `transfer`, `detach` and `slice(0)`) and returns `unsupported` for anything else. It is not a general async verifier. Within the protocol it enumerates every interleaving at each suspension without executing source. The regular file checker still requires synchronous functions.

```js
import { verifyAsync } from '@rattlescript/core';

// Covered: recognized helpers only. Reports verified.
verifyAsync(`async function save(signal) {
  acquire();
  try {
    await pause();
    if (signal.aborted) return;
    write();
  } finally {
    release();
  }
}`);

// Not covered: any other awaited call. Reports unsupported ("Expected await pause()").
verifyAsync(`async function save(signal) {
  await fetch('/api');
  write();
}`);
```

A larger example:

```js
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

RattleScript takes inspiration from [Anthropic’s Rattle](https://github.com/anthropics/rattle). Both let you specify what a function must do and check that its implementation meets those requirements. Rattle’s backend theorem relates executions on a model of x86-64 Linux to executions of its intermediate representation (MIR), subject to assumptions including the exclusion of foreign code. RattleScript uses Z3 to check a supported source subset. It has no equivalent proof connecting that model to execution of the emitted JavaScript.

This comparison draws on the [Rattle guide](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/GUIDE.md), its [backend theorem](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/backend/refinement/README.md) and [threat model](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/docs/THREAT_MODEL.md).

**Supported** applies to the stated subset. **Partial** means a related guarantee still needs a separate model, additional assumptions or a narrower language. The ordinary checker, dedicated APIs and runtime experiments provide different evidence.

| Feature                                     | Rattle                                                 | RattleScript today                                                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language and output                         | Rust-like source to x86-64 Linux                       | Native `.rts` to ES modules and declarations, plus checks on existing TS and JS                                                                                                                                                                                   |
| Preconditions and postconditions            | AnTT propositions                                      | **Supported** for a restricted expression language, including [readonly record results](rts.md#verify-a-record-result)                                                                                                                                            |
| Compile-time contract erasure               | Yes                                                    | **Supported** for native modules                                                                                                                                                                                                                                  |
| Proof automation                            | Compiler, tactics and AnTT                             | **Partial**. Symbolic execution, Z3 and [checked loop inference](rts.md#infer-bounds-and-progress-for-an-integer-scan). Suggested properties still need review.                                                                                                   |
| Bounds and arithmetic                       | Index, overflow and division checks                    | **Partial**. Dense arrays, safe integer arithmetic, bigint division and [symbolic strided and component writes](api.md#strided-writes-in-isolated-javascript) for specific layouts. Arbitrary buffer code is outside this model.                                  |
| Loop invariants and termination             | Invariants and decreasing measures                     | **Supported** for annotated `while`, counted `for` and array `for...of` loops. [Stride tests](https://github.com/bhouston/rattlescript/blob/main/tests/strides.test.ts) cover incomplete final records and early exits.                                           |
| Recursive proofs                            | Recursive functions with measures                      | **Supported** for [direct and mutual induction](rts.md#prove-mutually-recursive-calls) with a nonnegative integer measure. Every recursive edge must decrease. This proves mathematical descent, without a JavaScript stack guarantee.                            |
| Calls across modules                        | Crates and contracts                                   | **Partial**. Named TS and JS imports and [native proof imports](rts.md#share-proofs-between-native-modules). Native imports cannot yet call executable exports.                                                                                                   |
| Mutation and ownership                      | Borrow checking, linear types and verified unsafe code | **Partial**. [Field permissions](classes.md#limit-field-access-and-notification-writes) and [protected inputs](classes.md#protect-live-inputs-across-calls) cover nested writes through named imports. Callers still account for external aliases.                |
| Quantified specifications                   | AnTT propositions                                      | **Partial**. Bounded integer `forall` and `exists` support prefix properties. [Strided writes](https://github.com/bhouston/rattlescript/blob/main/examples/isolated/strided-write.js) check every untouched cell, including overlapping fixed Float64Array views. |
| Type invariants and ghost models            | AnTT models and proof-only fields                      | **Partial**. [Scalar refinements](rts.md#give-a-scalar-type-an-invariant), snapshots and [numeric class invariants](classes.md#protect-live-inputs-across-calls) at checked boundaries. Existing inputs must satisfy their invariants.                            |
| Floating point                              | Obligations for selected operations                    | **Partial**. [Mixed numeric modes](numbers.md#mix-integers-and-floats) model binary64 and explicit binary32 rounding. [Method postconditions](numbers.md#error-guarantees-on-methods) can bound midpoint error on a specified domain.                             |
| Handwritten proofs and independent checking | AnTT proofs and kernel checking                        | **Partial**. [Lemmas](rts.md#reuse-a-proof-in-a-native-module) and [linear proof replay](api.md#save-and-replay-a-linear-proof) cover selected obligations. Replay checks premises and weights independently. Z3 still checks feasibility.                        |
| Verified backend and self-hosting           | Verified MIR lowering and self-hosted compiler         | **No**. RattleScript trusts the frontend, emitter and runtime. Rattle's backend theorem also has assumptions, including restrictions on foreign code.                                                                                                             |

Two dedicated APIs check control flow beyond ordinary synchronous contracts. [`verifyCleanup`](https://github.com/bhouston/rattlescript/blob/main/tests/cleanup.test.ts) checks a synchronous body that calls only `acquire()`, `use()` and `release()` for a single resource across normal exits, throws and finalizers; any other statement is unsupported. [`verifyAsync`](#check-an-async-task) considers interference at explicit suspension points. Neither establishes an ownership guarantee for arbitrary callbacks.

### An example from Three.js

A passing formula contract can miss a geometric error. In the [Three.js audit](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md), `Sphere.containsPoint` accepts a distant point when both squared quantities overflow. An independent coordinate bound exposes the error. The solver checks the contract, while Node replay confirms the behavior of the actual method.

For the detailed comparison and executable examples, see the [Rattle capability audit](https://github.com/bhouston/rattlescript/blob/main/docs/comparisons/rattle.md). To measure adoption, use the [Three.js coverage report](classes.md#check-threejs-contracts).

## Explore aliases at runtime

Run `rts explore-aliases fixture.mjs --budget 64 --gen-tests regression.mjs` only on **trusted code**. The command imports and executes the fixture in Node. See `packages/three/scripts/box3-aliases.mjs` for a complete example. The JSON report records concrete runtime checks, independently of abstract witnesses from `check`. Exit 1 indicates a failed predicate. Replay with `node --test regression.mjs`. Keep the fixture alongside its generated tests.

Export synchronous functions from the fixture. Return a new deterministic graph of named receiver and argument roots from `create()`. Put inputs before output targets. Supply a pure boolean `requires(roots)` for disjointness, input ranges and other preconditions, including any JSDoc restrictions. Use `snapshot(roots)` to copy relevant entry values, `invoke(roots)` to call the implementation and `check(before, roots, result)` to return one boolean property. Exceptions abort the run.

The explorer tries the original graph and each pair of objects with identical prototypes in enumerable own data fields, visiting each object once in depth-first order. It assigns the later slot to the earlier object. This covers one direction per pair and excludes ancestor assignments and read-only targets. Use small ordinary object graphs since listing skipped pairs takes quadratic space. The configuration budget (default 64) includes rejected preconditions. Shrinking separately tries zero and signed unit values on up to 32 writable finite nonzero numbers per failure, retaining only valid failing changes. Each generated Node test recreates its graph and checks identity before invoking the implementation. A passing run covers only the exercised inputs.
