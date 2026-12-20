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

### Name individual guarantees

A function with several guarantees can give each one a name. For example, the first two postconditions of `clamp` can read

```text
ensures inRange: low <= result && result <= high;
ensures unchanged: x < low || x > high || result === x;
```

Use the same syntax in JSDoc, including isolated methods, as in `@ensures inRange: low <= result && result <= high`. Names start with an ASCII letter or underscore and may also contain digits. They are case-sensitive and must be unique within the function. Named and unnamed clauses can coexist.

On failure the CLI prints `Postcondition failed [inRange]`. JSON and API diagnostics carry `clause: "inRange"` alongside the usual message and source location. Labels have no effect on proof obligations or emitted code.

### Check whether a contract permits a simpler implementation

```sh
pnpm check --review examples/native/scan.pts examples/native/first.pts
```

Both searches verify. The review finds that [findNonzero](examples/native/scan.pts) could always return `items.length`, even when a match exists. [firstNonzero](examples/native/first.pts) rules out that replacement by specifying what must hold before the result. An allowed replacement is a reason to review the contract. A deliberately weak contract can be useful.

After a group verifies, the checker independently tries replacing each eligible function body with a constant (zero or one, false or true), a parameter of the result type or an array length for an integer result. It checks every original guarantee, then checks whether the original result always equals a surviving replacement. Floating-point comparisons use `Object.is` and other results use `===`. The review checks return values only. It never executes application code.

Use `--json` or `reviewContracts(paths, options)` from `proofscript/verify` to see every case in `review`. An `allowed` case includes a model where results differ, which may be abstract. An `equivalent` case proved equality. A `rejected` candidate failed verification. An `inconclusive` case could not be decided. The CLI highlights allowed and inconclusive cases without changing the normal verification exit code.

Review skips specifications, lemmas, functions without guarantees, functions with a recursion measure and isolated methods or specialized projections with synthetic names. Passing this finite set of checks cannot establish that a specification is complete. Use `--review` separately from `build` and `--gen-tests`.

### Turn counterexamples into regression tests

Inspired by [TheoremTS](https://github.com/theoremts/theorem), `check --gen-tests` writes a Node test that calls the original export with the solver’s inputs and checks the failed postcondition. Generation never executes your module. Running the test does.

```sh
pnpm check --gen-tests clamp.test.mjs examples/failing/clamp.ts
node --test clamp.test.mjs
```

The first command exits with 1 because verification failed. The generated test fails too. Change the high branch to `return high;` and rerun the same test to confirm the fix. Use the project's TypeScript loader (for example, `node --import tsx --test clamp.test.mjs`) if Node cannot import the source directly.

Use a new `.mjs` path in an existing directory. The CLI never overwrites a file. It writes nothing if there are no eligible cases. The generator supports concrete scalar inputs to named JS and TS exports with postconditions using literals, parameters, the result, unary and binary operators, and conditionals. It skips abstract models, native modules, default exports, calls and quantifiers in predicates, and other kinds of failures. The API `verifyWithTests(paths, testFile, options)` returns the report plus a `tests` string or `undefined` without writing to disk.

Both the API and `--gen-tests --json` include a `generation` object with `generated` and `skipped` counts. Each entry in `generation.reasons` pairs the zero-based `diagnostic` index with a reason such as `abstract-model`, `not-named-export` or `unsupported-predicate`. A skipped case still counts as a verification failure.

## Verify plain JavaScript with JSDoc

Use ordinary JSDoc types and add one contract expression per line. The verifier checks these comments without changing your JavaScript. No import or build step is needed to run the function.

### Check a discount

In [discount.js](examples/discount.js), the price and coupon must be nonnegative. The result must stay between zero and the original price. The last clause also rules out a function that always returns zero for small coupons.

```js
/**
 * Apply a fixed discount to a price in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @returns {bigint}
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 */
export function discount(price, coupon) {
  return coupon >= price ? 0n : price - coupon;
}
```

### State a conditional guarantee

Use `implies(condition, consequence)` in a native contract clause or JSDoc contract, including isolated method specifications. Both arguments must be Boolean. For a function that returns the first number or zero on an empty array, write

```js
/**
 * @param {readonly number[]} xs
 * @ensures implies(xs.length > 0, result === xs[0])
 * @ensures implies(xs.length === 0, result === 0)
 */
export function head(xs) {
  return xs.length > 0 ? xs[0] : 0;
}
```

The checker treats this proof syntax as `!condition || consequence`. It checks the array access only when the guard holds. No runtime helper is imported. In executable TypeScript and JavaScript expressions, use the short-circuit form directly.

### Prove an array access is in bounds

In [lookup.js](examples/lookup.js), the caller must supply a valid index. Try removing the upper bound in a copy. ProofScript will find a length and index for which the access would fail.

```js
/**
 * Return the requested sample from a dense array.
 * @param {readonly number[]} samples
 * @param {number} index
 * @returns {number}
 * @requires 0 <= index && index < samples.length
 * @ensures result === samples[index]
 */
export function lookup(samples, index) {
  return samples[index];
}
```

```sh
pnpm check examples/discount.js examples/lookup.js
```

Use `@requires` for caller obligations, `@ensures` for guarantees about `result`, and `@decreases` for a recursion measure. These tags work on top-level named JavaScript functions, including functions imported from other checked files. They are static specifications. Check external inputs separately.

### Check class methods in isolation

Use `pnpm check --isolated --float64 Box.js` or `verify(['Box.js'], { isolated: true, numericMode: 'float64' })` to check JSDoc contracts in a larger JavaScript file.

```js
class Box {
  /**
   * @param {Point} point
   * @return {boolean}
   * @ensures !result || this.min.x <= point.x
   * @ensures !result || point.x <= this.max.x
   */
  containsX(point) {
    return point.x >= this.min.x && point.x <= this.max.x;
  }
}
```

ProofScript reports `Box.containsX`. In a read-only method each distinct dotted path rooted at `this` or a named object parameter becomes a numeric input. Repeated reads of a path have the same value. The caller must supply stable numeric fields and valid intermediate objects. ProofScript assumes these conditions without checking constructors, getters, object types or aliases. Scalar parameters can use `number`, `bigint` or `boolean`. Methods must be synchronous instance methods with simple required parameters. Optional chaining is unsupported.

A mutating method can use local constants, write direct numeric fields of `this` with `=`, `+=`, `-=`, `*=` or `/=`, and return an object such as `this` or an output parameter. In a postcondition, `old(p.x)` means the value on entry. Use `Object.is` to check signed zero and NaN exactly.

```js
class Point {
  /**
   * @param {Point} p
   * @return {Point}
   * @ensures result === this
   * @ensures Object.is(this.x, old(p.y))
   * @ensures Object.is(this.y, old(p.x))
   */
  swapFrom(p) {
    const x = p.x;
    this.x = p.y;
    this.y = x;
    return this;
  }
}
```

This contract includes `point.swapFrom(point)`. Try reading `p.x` again after the first write. The verifier can then find a failure with `alias.this.p` set to true. It models identity between object arguments and the receiver, including transitive aliases. Use `@requires p !== this` only for APIs that disallow in-place use. Fields must be ordinary data properties with numeric or explicitly declared string values and writable receiver fields. Getters, proxies, direct nested assignments, and direct assignments through parameters are outside this model.

A numeric `switch` can return one receiver field per case or assign a parameter to one field and break, followed by `return this`. Each case needs a distinct safe integer label. A throwing default creates a proof obligation that the selector matches a case. Branches can update different fields, change scalar locals and call other methods. ProofScript checks the selected path's preconditions and merges writes through aliases. Early returns must yield scalars of matching type or the same object identity. Fixed loops can repeat a single method call in order. In isolated mode the solver has a ten-second budget per query. Required numeric fields are defined, so a check such as `v.w !== undefined` covers only the numeric-field variant of an API.

### Check field assumptions in library tests

An ordinary object with its own writable data property `x` can accept `this.x = other.x` even when the receiver is nonextensible. If `x` comes from a prototype, the same assignment may need to create a new property and can throw in strict mode. Use `assertDataFields` in a test to check the actual instances before calling a verified method.

```js
import { assertDataFields } from 'proofscript';

const point = Object.preventExtensions({ x: 2, y: 7 });
const source = point;
assertDataFields(source, { read: ['x', 'y'] });
assertDataFields(point, { write: ['x', 'y'] });
Point.prototype.swapFrom.call(point, source);
```

Both lists require own data properties. Reads allow read-only fields, while writes require writable fields. The helper throws a `TypeError` naming the first incompatible field. It examines descriptors without invoking getters or setters. Check value types and stability separately. Proxies are outside this guarantee because descriptor lookup itself can trigger a trap.

Use `--isolated` with `--assumptions` or `--evidence` to get these lists from a verified method. Both `verifyWithAssumptions` and `verifyWithEvidence` expose the same field requirements. For the `Point.swapFrom` example, bind both names even when they refer to the same object.

```js
import { verifyWithAssumptions } from 'proofscript/verify';

const report = await verifyWithAssumptions(['point.js'], { isolated: true, numericMode: 'float64' });
const fields = report.assumptions.find((item) => item.name === 'Point.swapFrom')?.fields;
if (!fields) throw new Error('Field requirements unavailable');
const objects = { this: point, p: source };
for (const entry of fields) assertDataFields(objects[entry.root], entry);
```

Each entry groups the named data fields a method body may read or write across branches and inlined calls. Compound assignments appear in both lists. A nested path such as `this.min.x` requires checking `min` on `this` before checking `x` on `this.min`. Map each root to its instance explicitly. The lists exclude contracts, default argument evaluation and method lookup. Check those assumptions separately. An empty list means no modeled body field accesses. Missing `fields` means the information is unavailable, including for specialized buffer, bitmask and indexed storage projections, scratch objects, null guards and notification callbacks.

### Copy and compare string fields

An isolated method can copy and compare opaque strings. Declare a parameter with `@param {string} order` or a field with `/** @type {string} */ this.order = order` in the constructor. For example, `@ensures this.order === old(other.order)` checks a copy even when the two receivers alias. A default such as `order = this.order` refers to a declared string field. Contracts see parameter values after defaults are applied. Only strict equality and inequality between strings are supported. String literals, indexing, concatenation and ordering remain unsupported.

### Name an entry value

An isolated instance method can use `@snapshot name = expression` to name a scalar value before the first write. Later snapshots and postconditions may refer to it. The name must be fresh and cannot be used in executable code or preconditions.

```js
class Pair {
  /**
   * @snapshot sum = this.x + this.y
   * @ensures Object.is(this.x, sum)
   * @ensures result === this
   */
  accumulate() {
    this.x += this.y;
    return this;
  }
}
```

### Follow calls between methods

An isolated check starts at each tagged top-level function or instance method in the input files. When a method calls another method, ProofScript resolves the receiver from its JSDoc type, including local classes and named imports from relative `.js` files. Use `@type {Point}` on a class field or its constructor assignment for an object member such as `this.start`.

```js
class Span {
  constructor(start, end) {
    /** @type {Point} */
    this.start = start;
    /** @type {Point} */
    this.end = end;
  }

  /**
   * @param {Point} target
   * @ensures result === target
   * @ensures Object.is(target.x, old(this.end.x) - old(this.start.x))
   */
  delta(target) {
    return target.subtract(this.end, this.start);
  }
}

class Point {
  /**
   * @param {Point} a
   * @param {Point} b
   */
  subtract(a, b) {
    this.x = a.x - b.x;
    return this;
  }
}
```

ProofScript expands the actual body of `subtract`, even though it has no contract. It checks callee preconditions against the state at each call, captures scalar arguments before writes, and follows object identities through chained returns. A callee's postconditions are checked separately when its file is an input. The caller does not assume them.

This mode assumes the declared implementations run with stable object references. It skips module initialization and unrelated code. Overridden methods, dynamic dispatch, recursion, arbitrary control flow inside expanded methods and calls to user methods in contracts are unsupported. A leading undefined check on a required numeric parameter can be skipped because the argument is present and numeric. Each input file must have a contract. To replay a concrete failure like the in-place swap, run `pnpm check --isolated --float64 --gen-tests swap.test.mjs Point.js` on a named exported class. The test calls its prototype method on plain objects with numeric fields, reuses one object per alias group and saves `old(field)` values before the call. It bypasses constructors. Method calls inside the body, nested fields, missing identity information and unsupported predicates are skipped. Running the test imports the original module.

Isolated functions with a single return can reference module constants initialized with numeric literals, `Math.PI` and arithmetic. Isolated methods can call single-return numeric helpers in the same module or through named relative imports. Read-only calls on the right of short-circuit operators use the branch condition when checking preconditions. A JSDoc field type can also refer to a class in a same-named sibling module. Fixed matrix cells require an explicit length such as `@requires this.elements.length === 16` and ordinary dense writable numeric storage. Aliases can share the same array. Array parameters use `Array<number>` with an explicit length and fixed numeric indices. Only supplied arrays meeting the shape contract are covered. Fixed forward loops support cell copies and read-only searches with a bound of at most 64. A read-only search may also stop at a receiver field with a top-level upper bound such as `@requires this.count <= 2`. Both early success and early failure are supported. Declare the storage size separately, including nested array shapes such as `@requires this.views[0].planes.length === 6`. A guard such as `if (a !== b) b.update()` can prevent a second write to a shared object.

### State-preserving notifications

Use `@requires preservesState( this.notify )` on an isolated method that calls `this.notify()` immediately before `return this`. The class must declare an empty synchronous zero-argument placeholder. Every checked wrapper must repeat the same requirement on the same receiver.

This is a caller obligation. If the application replaces the placeholder, its callback must return normally, preserve the modeled state of all objects including aliases and captured inputs, and leave the relevant method bindings unchanged. ProofScript does not analyze the replacement. A callback that mutates a modeled field or throws invalidates this assumption. The checker rejects a missing declaration, calls with arguments, and notifications earlier in the method.

### Verify private temporary objects

Some geometry methods reuse a vector across calls. Mark a private module declaration with `/** @scratch */ const temp = new Vector3();` when the constructor creates a distinct ordinary object and the reference stays private. Each verified entry starts with no initialized temporary fields. A call such as `temp.copy(point)` can initialize them. Subsequent inlined calls see those writes, including writes through a local alias of `temp`.

The checker rejects uninitialized reads, conditional scratch writes, direct exports and returning a scratch object to the caller. The annotation asserts that no caller input aliases the object, no unchecked code leaks it, and execution cannot reenter while the temporary is live. Isolated verification cannot establish these guarantees for the entire module. Audit helpers and callbacks before applying the annotation.

### Verify fixed-size Float64Array operations

In isolated float64 mode, use `@requires disjointFloat64(this.input, this.output)` to assume two stable, non-overlapping standard Float64Array views. The first is read-only and the method returns the second. Exclude concurrent writes, resizing, detachment and custom accessors. Specify both lengths with literal equalities such as `@requires this.input.length === 6` and `@requires this.output.length === 3`.

The checker tracks each cell symbolically. It accepts widths from 1 to 64, a single indexed write per loop iteration, and a counter of the form `for (let i = 0; i !== stride; ++i)`. Specify fixed stride and index values with literal equalities. Every access must resolve to an in-bounds cell. Numeric snapshots can describe intermediate expressions. A direct return of a call to an inherited helper can expand the immediate base method and check its preconditions. See [LinearInterpolant](submodules/three.js/src/math/interpolants/LinearInterpolant.js) for a complete contract.

A void method with one `@param {Float64Array} buffer` can write in place. Use a fixed length and offsets, then specify the destination and untouched cells with `old(buffer[i])` and literal indices. Iterations see earlier writes, including overlaps. The Three.js PropertyMixer contracts check all 15 cells for two three-component layouts.

Use `@requires float64View(this.array)` for one writable receiver view. Supply a fixed length, item size and index. A precondition such as `@requires this.normalized === false` can exclude a normalization branch. A postcondition such as `@ensures Object.is(this.array[0], old(this.array[0]))` checks that a write to a different vertex leaves the first component untouched.

### Check numeric getters and setters

Annotate the accessor itself. A getter can use `@ensures Object.is(result, this.intensity * Math.PI)`. A setter takes a numeric parameter and specifies the updated field directly, for example `@ensures Object.is(this.intensity, power / Math.PI)`. Setters expose no `result`. ProofScript reports separate names such as `SpotLight.get.power` and `SpotLight.set.power`. The supported bodies use numeric constants and a final return or field assignment. Other fields must be ordinary data properties. This does not model arbitrary property dispatch, proxies or chained accessors.

### Verify layer masks and camera constants

An isolated method with one bitwise assignment or return can use `&`, `|`, `^`, `~`, `1 << layer` and `mask >>> 0`. ProofScript checks all 32-bit input patterns and uses the low five bits of a shift count. Raw input numbers must first undergo bitwise conversion. For example, `@ensures ((this.mask ^ old(this.mask)) & ~(1 << layer)) === 0` requires every other bit to stay unchanged. Signed results and unsigned results differ when bit 31 is set.

Isolated methods can reference named constants from relative JavaScript imports when the exported constant is a closed expression over numeric literals, `Math.PI`, parentheses and basic arithmetic. ProofScript reads the declaration without executing the module.

### Name numeric limits in contracts

Use `@requires uintRange(n, Uint32.MAX_VALUE)` for an unsigned 32-bit input or `@ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE` for signed 16-bit bounds. ProofScript reserves these names in native `.pts` contract clauses, JavaScript contract comments and contract packs. They need no imports and create no runtime globals. Literal bounds still work.

| Names                                                 | Meaning of `MIN_VALUE` and `MAX_VALUE`                              |
| ----------------------------------------------------- | ------------------------------------------------------------------- |
| `Int8`, `Int16`, `Int32`, `Uint8`, `Uint16`, `Uint32` | Inclusive integer endpoints as numbers                              |
| `Int64`, `Uint64`                                     | Exact endpoints as bigint literals, for bigint expressions only     |
| `Float16`, `Float32`, `Float64`                       | Smallest positive subnormal and largest finite number, respectively |

Use `-Float64.MAX_VALUE` for the most negative finite double. A limit expands to a literal and does not change the arithmetic mode or round a value to that format. The usual restrictions on literals still apply. For example, `@range` and `@elements` accept safe integer bounds, including `Number.MAX_SAFE_INTEGER`.

### Prove dense array reductions

In isolated float64 mode, a top-level function taking one `Array<number>` can specify `@ensures result === someAtLeast(array, Uint16.MAX_VALUE)`. The checker recognizes a reverse unit-step scan from the last element through zero with an immediate true return on a match. For a forward scan initialized from the first element, use `@requires noNaN(array)` and `@ensures Object.is(result, firstMinimum(array))` or `firstMaximum(array)`. The empty minimum is positive infinity and the empty maximum is negative infinity. Elements must be stable ordinary numeric data properties, with no holes. The checker matches the whole loop and proves the induction step. Counterexamples name the current element `x` and, for extrema, the preceding accumulator `best`.

### Model receiver state

- A field typed with an inline numeric record such as `@type {{start:number,count:number}}` supports writes to its named properties. Use `@returns {void}` on straight-line assignment methods and specify their final fields without `result`.
- A constructor can declare typed data descriptors in `Object.defineProperties(this, ...)`. Mark a private three-coordinate constant with `/** @fixedXYZ */` only when its constructor stores the three literal arguments unchanged and no other code mutates or exposes it.
- A requirement such as `@requires this.handler === null` allows the checker to skip a guarded branch beginning with `this.handler !== null`. Checked calls must preserve the restriction. A numeric optional parameter covers supplied numeric arguments, so a fallback for `undefined` remains outside the proof.

### Check bounded integer layout calculations

For isolated float64 functions, `@requires uintRange(n, Uint32.MAX_VALUE)` means that `n` is an integer in the inclusive range from zero to 4,294,967,295. Provide a bound for every numeric parameter. A contract such as `@ensures result % 16 === 0`, together with `@ensures result >= n` and `@ensures result < n + 16`, proves minimal alignment.

ProofScript checks bounds on every intermediate operation in the body and specification before reasoning with exact integers. The subset includes addition, subtraction, multiplication, remainder by a positive constant, and comparisons that cannot distinguish signed zeros. Calls expand simple local functions, checking argument bounds. Numeric imports and helper bindings must remain stable.

### Check interleaved views and update ranges

A single view can use `@requires float64View(this.data.array)` with fixed stride, offset, index and length. The checker recognizes a getter that directly returns this view. Verify the selected cells and unchanged neighbors with `old(this.data.array[0])` and other fixed indices.

For range lists, `@requires writableRanges(this.updateRanges)` assumes a stable ordinary extensible array with writable length, configurable entries and standard push semantics. Exclude holes, proxies and indexed setters. Appending also requires `this.updateRanges.length < Uint32.MAX_VALUE`. The contract `@ensures appendedRange(this.updateRanges, start, count)` checks an in-place append of one record with exact numeric fields and an unchanged prefix. The checker matches the single operation structurally and checks field values symbolically. A clear operation can specify `@ensures this.updateRanges.length === 0`.

For several pushes, specify the entire suffix with `@ensures appended(this.updateRanges, {start, count}, {start: next, count: size})` and require `this.updateRanges.length + 2 <= Uint32.MAX_VALUE`. The checker accepts only direct pushes of fresh flat records made from numeric parameters. It checks each field with `Object.is`, in sequence order. Field enumeration order is outside the contract. No statement can modify the original prefix, including through a local alias.

The [bounded queue](examples/isolated/queue.js) uses `@invariant boundedSequence(this.items, this.capacity)`. Run `pnpm check --isolated examples/isolated/queue.js`. The constructor takes a `validCapacity` integer from zero through 4,294,967,295 and creates a fresh empty array. Each method assumes the invariant at entry and must preserve it on exit. An append needs room for the entire suffix. A shift needs a nonempty queue. A clear resets the same array in place. The checker rejects unmodeled members, including unannotated mutators. Check the whole class for diagnostics before relying on its invariant.

This model assumes ordinary writable receiver fields and exclusive control of an extensible dense array with writable length, writable and configurable indexed data properties, and standard `push` and `shift`. Exclude proxies, inherited setters, subclass overrides and outside mutation. The verifier models lengths and capacity as exact integers and payloads as binary64 values. It does not enforce ownership at runtime.

### Check Three.js contracts

The [verification report](threejs-formal-verification.md) records the counterexamples, fixes, proof assumptions and open issues.

The submodule pins the [annotated Three.js fork](https://github.com/bhouston/three.js/tree/proofscript-math). From a checkout with dependencies installed, run

```sh
git-dedup submodule update --init --depth 1 submodules/three.js
pnpm check:three
```

To check a single file and follow its method calls, run

```sh
pnpm check --isolated --float64 submodules/three.js/src/math/Vector3.js
```

The command discovers tagged JavaScript files throughout Three.js `src`, reports math and non-math counts separately, and compares verified names with the declarations carrying postconditions. The denominator counts top-level function declarations and methods of top-level classes, including static methods. It excludes constructors and nested functions. Getter and setter coverage is reported separately. A passing declaration establishes only its stated contracts under the documented assumptions.

For example, `Vector3.lengthSq` excludes NaN coordinates, checks the binary64 sum of squares and guarantees a nonnegative result. Overflow to infinity is allowed. `Vector3.crossVectors` specifies each component using the original inputs, even when an input is the destination. The interpolation checks distinguish endpoint behavior from the rounded calculation between endpoints. None of these guarantees a general error bound against real arithmetic.

### Use helpers in TypeScript or JavaScript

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
| `.js`        | JSDoc contract tags                            | Comments only. No runtime checks or imports                                                                                       |
| `.ts`, `.js` | Imported helpers, with JSDoc types for JS      | Your build retains calls. `requires`, `assert` and `invariant` throw on failure. `ensures` and `decreases` do no runtime checking |

## Mix integers and floats

Use `int` for an index and `float64` for data that can include fractions, NaN or infinities. You can use both in one function without a CLI flag. This example reads a sample and rounds the scaled result once.

```ts
export function sample(values: readonly float64[], index: int, gain: float32): float32
  requires 0 <= index && index < values.length;
  ensures Object.is(result, Math.fround(values[index] * gain));
{
  return Math.fround(values[index] * gain);
}
```

Run `pnpm proofscript build examples/native/samples.pts`. The [same module](examples/native/samples.pts) sums binary64 values using an integer loop counter and termination measure.

| Declaration | What ProofScript checks                                                                                                             |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `int`       | A JavaScript safe integer, including either sign of zero. Integer addition, subtraction and multiplication must each stay in range. |
| `float64`   | A JavaScript number with IEEE 754 binary64 rounding and special values.                                                             |
| `float32`   | A number representable in binary32. Use `Math.fround(x)` to request rounding.                                                       |
| `bigint`    | An arbitrary-precision integer. Implicit arithmetic with the other types is rejected.                                               |

The first three types emit as `number` in declarations. They introduce no runtime casts. External callers must satisfy the declared input types. For example, `0.1` needs rounding before it can be passed as a `float32`. The verifier checks arguments at verified call sites, annotated local writes and return values.

### Arithmetic and conversions

- In mixed functions, a safe integer literal such as `2` starts as an `int`. A decimal point or exponent selects binary64, so `2.0` forces floating-point arithmetic. An integer token like `9007199254740993` that would silently round is rejected.
- Integer division with `/` produces binary64. Mixing `int` and a float promotes the integer exactly. JavaScript evaluates arithmetic on two `float32` values in binary64 too. A `float32` destination requires a representable result, or explicit rounding with `Math.fround`.
- An `int` destination requires proof that the value is a safe integer. A guard or precondition such as `Number.isSafeInteger(x)` can establish this. Neither widening nor narrowing changes the sign of zero.
- An integer overflow fails even when a later operation would bring the value back into range. For instance, `(9007199254740991 + 2) - 9007199254740991` fails at the addition.
- Readonly arrays support these scalar element types. Indices, bounded quantifier limits and loop measures can stay integer-valued while the data uses floats. Number remainder is unsupported. Complex conversions can reach the solver timeout.

### Select a default for each function

Using a numeric annotation activates mixed checking in that function. Plain `number` then means `float64`. Use a leading JSDoc comment `/** @numeric int */` or `/** @numeric float64 */` to choose the meaning of `number` for one function. Explicit types override the default. Unannotated locals follow their initializer, so write `let total: float64 = 0` for a floating-point accumulator.

Native modules have the three type names in scope. In TypeScript, import them with `import type { int, float32, float64 } from 'proofscript'`. In JavaScript, use a JSDoc type such as `@param {import('proofscript').int} index`. To opt all functions into mixed checking, use `--mixed` or `{ numericMode: 'mixed' }`.

## Check floating-point code

JavaScript's [Number type](https://tc39.es/ecma262/#sec-ecmascript-language-types-number-type) uses IEEE 754 binary64. For code without numeric annotations, select a default with the CLI or API.

| Mode                     | Input domain                                                              | Arithmetic                                                         |
| ------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Default (`safe-integer`) | Safe integers                                                             | Checks that intermediate results stay in range                     |
| `--float64`              | All binary64 values, including NaN, infinities, subnormals and both zeros | Rounds each supported operation to nearest, with ties to even      |
| `--mixed`                | Plain `number` accepts every binary64 value                               | [Integer and float rules per expression](#mix-integers-and-floats) |

The selected default applies to imported functions too. All modes emit ordinary JavaScript. Use `bigint` for arbitrary-precision integer arithmetic.

```sh
pnpm check --float64 examples/float64/clamp.pts examples/float64/reciprocal.js
pnpm proofscript build --float64 examples/float64/clamp.pts
pnpm check --float64 examples/failing/rounding.pts
```

The last command intentionally fails. Adding `0.1` and `0.2` produces `0.30000000000000004`, so the postcondition `result === 0.3` is false.

The [clamp example](examples/float64/clamp.pts) permits infinities and excludes NaN. It requires the implementation to return a finite number in the unit interval.

```text
// Accept infinities, exclude NaN, and guarantee a finite normalized result.
export function clampUnit(x: number): number
  requires !Number.isNaN(x);
  ensures Number.isFinite(result);
  ensures 0 <= result && result <= 1;
  ensures x < 0 || x > 1 || result === x;
{
  return Math.min(1, Math.max(0, x));
}
```

In float mode, `1 / 0` yields infinity and `0 / 0` yields NaN. Use `Number.isFinite(result)` when the output must be finite. Use `Object.is` to distinguish `-0` from `+0` or to compare NaNs. See [reciprocal.js](examples/float64/reciprocal.js) for JSDoc examples.

- Supported scalar operations include `+`, `-`, `*`, `/`, comparisons, numeric `Object.is`, `Number.isFinite`, `Number.isNaN`, `Number.isInteger`, `Number.isSafeInteger`, `Math.abs`, `Math.sign`, and nonempty `Math.min` and `Math.max`. Float mode loads the ES pack automatically. The model assumes correctly rounded IEEE 754 square root. Executable `Math.sqrt(x)` requires `x >= 0`. Contracts can also use square root on negative inputs, which yields NaN.
- Numeric `x || y` with floating-point operands evaluates the fallback for either signed zero or NaN. ProofScript models `Math.PI`, `Math.floor`, `Math.ceil`, `Math.trunc`, and `Math.round` in binary64. In particular, `Math.round` breaks ties toward positive infinity and preserves negative zero for `-0.5`.
- `Math.sin`, `Math.cos`, `Math.acos`, `Math.atan`, `Math.tan`, and `Math.atan2` are deterministic abstract functions. Contracts can compare a result with the same call on identical arguments. Executable calls use the ES pack for domain checks and range guarantees. The model supplies no trigonometric identities or accuracy bounds, and counterexamples involving these functions can be abstract.
- For unannotated functions, `--float64` currently rejects remainder, unsupported Math methods, arrays, library object parameters and quantified expressions. Termination measures must use `bigint`. After a timeout on a possible violation, the checker can retry with floating-point arguments fixed to one or to values satisfying the preconditions. Only a counterexample can be established this way. Otherwise the diagnostic remains inconclusive.
- With the API, pass `{ numericMode: 'float64' }` to `verify` or `compile`. This works with native modules, TypeScript and JSDoc JavaScript.

## Verify a record result

In [halves.pts](examples/native/halves.pts), the caller can use both named guarantees from one call. Reversing the two fields violates only `ordered` on odd inputs. Removing either guarantee leaves the caller unable to prove its bound from the contract.

```ts
export function halves(n: bigint): { readonly low: bigint; readonly high: bigint }
  requires n >= 0n;
  ensures sum: result.low + result.high === n;
  ensures ordered: result.low <= result.high;
{
  const low = n / 2n;
  return { low, high: n - low };
}

export function largerHalf(n: bigint): bigint
  requires n >= 0n;
  ensures 2n * result >= n;
{
  const pair = halves(n);
  return pair.high;
}
```

Use a fresh object literal with inline `readonly` fields of type `bigint`, `number` or `boolean`. A tagged result can have the form `{ readonly ok: true; readonly value: bigint } | { readonly ok: false }`. Return literal tags and guard payload reads, for example with `!result.ok || result.value >= 0n`.

Bind a call directly to an inferred `const` and read fields by name. The verified subset excludes whole-record aliasing, writes, spreads, getters and nested records. The emitted declarations retain `readonly`. JavaScript callers receive ordinary objects and can invalidate the guarantees by mutating them. Scalar replacement review skips record results.

## Specify an algorithm

A search can return a matching index and still skip the first match. The [first-match example](examples/native/first.pts) proves a stronger guarantee by describing the entire prefix before the result.

```text
// The prefix before the result contains no matches.
spec function allZero(items: readonly bigint[], end: number): boolean {
  return end <= items.length && forall(0, end, i => items[i] === 0n);
}

export function firstNonzero(items: readonly bigint[]): number
  ensures 0 <= result && result <= items.length;
  ensures allZero(items, result);
  ensures result === items.length || items[result] !== 0n;
  ensures (result < items.length) === exists(0, items.length, i => items[i] !== 0n);
{
  let index = 0;
  while (index < items.length && items[index] === 0n)
    invariant 0 <= index && index <= items.length;
    invariant allZero(items, index);
    decreases items.length - index;
  {
    ghost const before = index;
    index = index + 1;
    assert before < index;
  }
  return index;
}
```

- `forall(lo, hi, i => ...)` checks every integer in the half-open interval. `exists` requires at least one witness. On an empty interval, `forall` is true and `exists` is false. Even an existential predicate must be defined at every candidate index.
- A `spec function` names a pure expression. It must contain one return statement and be defined on all its inputs. Specifications can compose earlier specifications.
- A `ghost const` records a proof-only value. The compiler rejects references to it in executable conditions or results. Neither the snapshot nor the specification function appears in emitted code.
- Once a callee is proven, callers can rely on its declared postconditions. If those guarantees are too weak, strengthen the contract. The verifier still expands functions without postconditions.

### Reuse a proof in a native module

A private `lemma function` proves a property of its inputs. For example, [stride.pts](examples/native/stride.pts) checks that the last component of an interleaved attribute lies within a vertex stride.

```text
lemma function fits(stride: bigint, offset: bigint, width: bigint): void
  requires 0n <= offset && 0n < width && offset + width <= stride;
  ensures offset + width - 1n < stride;
{
  assert offset + width <= stride;
}
```

Write `fits(stride, offset, width);` as a standalone statement. The verifier checks the precondition at that point and makes the proven guarantee available on that path. ProofScript checks the lemma independently, even if nobody calls it. The compiler erases both the lemma and its calls.

Lemmas take scalar or read-only array parameters, return `void` and need at least one `ensures` clause. They can use local reasoning, specifications and other lemmas. Mutual recursion, library effects, calls to executable functions and using a lemma as a value are unsupported.

### Share proofs between native modules

Mark a proof with `export spec function` or `export lemma function`. For example, save these declarations in `prefix.pts`.

```ts
export spec function zeroPrefix(a: readonly bigint[], end: number): boolean {
  return end <= a.length && forall(0, end, i => a[i] === 0n);
}

export lemma function extend(a: readonly bigint[], i: number): void
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, i + 1);
{}
```

A neighboring module can import both names.

```ts
import { extend, zeroPrefix } from './prefix.pts';

export function advance(a: readonly bigint[], i: number): number
  requires 0 <= i && i < a.length;
  requires zeroPrefix(a, i) && a[i] === 0n;
  ensures zeroPrefix(a, result);
{
  extend(a, i);
  return i + 1;
}
```

Pass the caller to `check` or `build`. ProofScript follows relative `.pts` imports, checks each dependency once and emits only the requested modules. The imports, proof declarations and lemma calls disappear from JavaScript and declaration files. A verification session rechecks dependent callers after a proof changes.

Use unique function names throughout a connected group. Cycles, aliases, default imports and importing executable functions are unsupported.

### Prove a lemma by induction

A lemma can call itself with an explicit integer measure. In [monotone.pts](examples/native/monotone.pts), the lemma proves that the product of two consecutive nonnegative integers grows with the starting value.

```text
lemma function monotone(i: bigint, j: bigint): void
  requires 0n <= i && i <= j;
  ensures i * (i + 1n) <= j * (j + 1n);
  decreases j;
{
  if (i < j) monotone(i, j - 1n);
}
```

When `i === j`, the two products are equal. On the other path the verifier checks the recursive precondition and proves that the new measure is nonnegative and strictly smaller. Only then can it use the guarantee for `j - 1n`. The induction adds no recursive calls to the emitted JavaScript.

### Infer bounds and progress for an integer scan

In a native module, TypeScript or JavaScript, a simple scan can omit both loop annotations.

```ts
let i = 0;
while (i < items.length && items[i] === 0n) {
  i = i + 1;
}
```

For an integer guard starting with `i < limit`, ProofScript tries `0 <= i && i <= limit` as the invariant and `limit - i` as the decreasing measure. The limit can be an integer variable, literal or array length. A leading comparison in a conjunction works because the loop body runs only when that comparison holds. A disjunction needs explicit annotations.

The verifier checks the inferred clauses on entry and across an arbitrary iteration. For example, incrementing by two can overshoot an odd length. Leaving `i` unchanged fails the progress check. Diagnostics point to the guard and show the inferred clause. An explicit measure overrides the inferred measure, and any explicit invariants replace the inferred bounds. Keep the prefix invariant and bounds in the first-match example to prove the stronger result. Inferred clauses add no runtime checks.

### Give a scalar type an invariant

[byte.pts](examples/native/byte.pts) defines a byte as a number that satisfies a named predicate.

```text
spec function isByte(value: number): boolean {
  return 0 <= value && value <= 255;
}

export type Byte = number where isByte;
```

ProofScript checks the predicate on arguments, return values, and writes to explicitly typed locals. This works for direct scalar annotations. The generated declaration exposes `Byte` as a TypeScript alias for `number`. An external TypeScript caller still has to enforce the range.

### Verify a callback once for all valid implementations

In [callbacks.pts](examples/native/callbacks.pts), each call to `step` returns a `bigint` strictly greater than its argument. Two calls guarantee growth by at least two. Even with `--inline-calls`, the proof of `twice` cannot assume a fixed step size.

```text
function twice(step: IncreasingBigInt, n: bigint): bigint
  ensures result > n + 1n;
{
  return step(step(n));
}
```

Pass a named function such as `increment` or `addTen` as the first argument. ProofScript checks growth on every bigint input and points to the argument if that proof fails. An identity function fails with a counterexample. The callback body must be one return expression using the bigint parameter, bigint literals, parentheses, and `+`, `-` or `*`. Optional `ensures` clauses are allowed. Preconditions, captures, writes, calls, recursion and throws are unsupported.

The receiving function must be private, with one callback as its first parameter. Invoke it directly in executable code. The concrete callback must be declared in the same module. This keeps every argument site visible to the verifier. In TypeScript, use `import type { IncreasingBigInt } from 'proofscript'`. The type alone checks only the function signature. Run ProofScript to check the contract.

### Pass a read-only context to a generic callback

[GrowingStep<T>](examples/native/growing-step.pts) adds a second argument to the callback. The same helper works with a bigint context and a fresh record containing one readonly bigint property.

```text
function twiceWith<T>(step: GrowingStep<T>, n: bigint, context: T): bigint
  ensures result > n + 1n;
{
  return step(step(n, context), context);
}

function advance(n: bigint, options: { readonly delta: bigint }): bigint {
  return n + options.delta * options.delta + 1n;
}
```

Call `twiceWith(advance, n, { delta: d })` with a bigint literal or binding for `d`. The verifier checks growth for **every** context. Removing `+ 1n` fails for zero even if all current calls supply positive values. The context is opaque to the generic helper, which can only forward it unchanged. A callback can read the context and has an empty write set. Captures, mutation, arbitrary objects, preconditions and effectful context expressions are rejected. In TypeScript, import `GrowingStep` as a type from `proofscript`.

### Use a helper's implementation in a proof

Suppose `next(n)` returns `n + 1n` but promises only `result > n`. By default, a caller can prove that the result increases, but cannot prove the exact increment. For a proof that depends on the implementation, pass `--inline-calls` to `check` or `build`, or set `{ inlineCalls: true }` in `verify` or `compile`. Emitted JavaScript is unchanged.

Inspired by [esverify](https://github.com/levjj/esverify#supported-features), this option expands one level of direct calls to verified functions with postconditions. Calls inside the expanded body use the usual rules. Functions with a `decreases` clause keep their summaries, and functions without postconditions are expanded as usual. Preconditions still apply. Expansion shares the caller's expression budget and can make verification more expensive.

## Library contracts

Like type declarations in DefinitelyTyped, [contract packs](contracts/README.md) describe libraries separately from their implementation. They give the verifier trusted facts about library behavior. Opt in explicitly.

```sh
pnpm check --contracts es,dom,node examples/platform/*.pts
pnpm proofscript build --contracts es,dom,node --outDir build/platform examples/platform/*.pts
```

| Pack                              | Modeled subset                                                                    | Example                                                 |
| --------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------- |
| [es](contracts/es/index.d.ts)     | Math, Number, typed arrays, ArrayBuffer and DataView                              | [Clamp a color adjustment](examples/platform/pixel.pts) |
| [dom](contracts/dom/index.d.ts)   | Canvas and media dimensions, collections, HTTP status, WebGL and WebGPU           | [Size a GPU binding](examples/platform/webgpu.pts)      |
| [node](contracts/node/index.d.ts) | Buffer indexing, bounds, signed and unsigned integer decoding in both byte orders | [Read a 24-bit value](examples/platform/buffer.pts)     |

[Method contracts](contracts/README.md#specify-allowed-method-arguments) let you declare allowed arguments with `@requires` and return guarantees with `@ensures`. The verifier checks each call using the caller's preconditions and control flow. For example, [drawTriangle](examples/platform/draw.pts) verifies the viewport dimensions and drawing mode before issuing WebGL commands.

For your own API, pass a path such as `--contracts ./sensor.d.ts`. Only the documented declaration subset is supported. Review these assumptions as carefully as the code. An inaccurate pack can invalidate a proof.

### Audit the inputs to a proof

```sh
pnpm check --assumptions --contracts node examples/platform/buffer.pts
```

The JSON report adds an `assumptions` entry for each verified function. For `readUInt24LE`, inspect the declarations for `Buffer.readUInt16LE` and `Buffer.readUInt8`, the length bound and the indexed byte range. A change from little-endian to big-endian in a pack changes this report even if emitted JavaScript stays identical. Use `verifyWithAssumptions(paths, options)` from `proofscript/verify` for the same data in memory.

Each entry includes the source location, verification scope, effective numeric mode, default number sort, lowered parameters, reachable callees and trusted pack declarations with source text. A parameter with sort `number` assumes a safe integer. Array parameters require dense, stable elements. Isolated mode can represent fields as separate parameters.

This is a conservative inventory. All declared object field ranges enter the proof, and calls on unreachable branches can appear. The checker follows dependencies through private functions and proofs. Review each callee's own entry for its numeric policy. The report does not establish that a pack describes the runtime correctly or enumerate the verifier's internal arithmetic rules. Use this option separately from test generation and contract review.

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
| Calls across modules                        | Crates and contracts                                 | **Partial**. Named TS and JS imports with modular reasoning from proven contracts                 |
| Mutation and ownership                      | Borrow checking, linear types, verified unsafe code  | **Partial**. Scalar locals, read-only views and isolated receiver writes. No ownership proofs     |
| Quantified specifications                   | AnTT propositions                                    | **Partial**. Bounded integer `forall` and `exists`                                                |
| Type invariants and ghost models            | AnTT models and proof-only fields                    | **Partial**. Scalar refinements, proof-only snapshots and pure specification functions            |
| Floating point                              | Proof obligations for some floating-point operations | **Partial**. [Mixed integers, binary64 and explicit binary32 rounding](#mix-integers-and-floats)  |
| Handwritten proofs and independent checking | AnTT proofs and kernel checking                      | **Partial**. Optional checked linear certificates for unsatisfiable queries                       |
| Verified backend and self-hosting           | Verified MIR lowering and self-hosted compiler       | **No**. The emitter, TypeScript, Z3 and runtime are trusted                                       |

## What is checked

The [parser](src/syntax.ts) lowers native clauses to typed annotations. The [frontend](src/frontend.ts) uses the TypeScript compiler API in strict mode and lowers supported code to a small [intermediate representation](src/ir.ts). The [engine](src/engine.ts) follows branches symbolically and asks Z3, running in WebAssembly, whether any permitted input violates a proof obligation.

- Use named synchronous functions, explicit scalar or [readonly record](#verify-a-record-result) return types, `const`, `let`, assignments, branches, ternaries, short-circuit logic and direct calls. Contracts go before executable statements. Native files may import named proofs from relative .pts paths. TS and JS can use unaliased named relative imports with unique function names per connected group.
- For a `while` loop, provide one or more `invariant` clauses and a `decreases` measure or use [integer scan inference](#infer-bounds-and-progress-for-an-integer-scan). ProofScript checks the initial state, an arbitrary iteration, and progress. Direct recursion uses the function's postconditions as the induction hypothesis for smaller arguments. Mutual recursion is unsupported.
- In functions without numeric annotations or flags, `number` inputs are assumed to be safe integers. Select [float mode](#check-floating-point-code) to include fractions, infinities, NaN and signed zeros.
- Arrays must be dense and stable, with elements of the declared type. External callers must validate inputs and honor preconditions. A plain `.d.ts` signature does not enforce these obligations.
- A successful check establishes only the stated properties and built-in obligations under these assumptions. Some diagnostics describe possible states allowed by a weak invariant or library contract. Such states may be unreachable at runtime.
- Unsupported syntax, contradictory preconditions and inconclusive solver answers fail the check. The engine limits each query to three seconds and each function analysis to 10,000 expression visits, 64 quantified expressions and eight nested quantifiers. Actual stack, time and memory limits are outside the model.

## CLI and API

`check` accepts mixed sources and optional `--json`. `build` accepts native files and writes to `build/` by default. Any failed verification blocks all emission for that invocation. Old files from earlier builds remain on disk. The CLI exits with 0 for success, 1 for diagnostics, and 2 for usage or configuration errors.

```ts
import { compile, verify } from 'proofscript/verify';

const report = await verify(['examples/transfer.ts', 'examples/refund.js']);
const { outputs, diagnostics } = await compile(['examples/platform/pixel.pts'], { contracts: ['es'] });
```

The programmatic compiler returns JavaScript and declarations in memory. Use `pnpm pack` to try the package locally in another project.

### Reuse proofs between edits

For editors and watch processes, keep one session per project. Pass the full set of root files on every edit.

```ts
import { createVerificationSession } from 'proofscript/verify';

const session = createVerificationSession();
const files = ['examples/native/scan.pts'];
await session.verify(files);
const report = await session.verify(files);
console.log(report.checked, report.reused); // 0 1 for an unchanged scan
```

Each call rereads the sources and contract packs, checks types and rebuilds the verification input. A successful proof from the previous completed call is reusable when the settings, lowered function (including locations and library assumptions) and all its dependencies match. Even an implementation edit that preserves a callee’s public contract can trigger a fresh proof of its callers. Moving code to a new line can also invalidate a proof. The session keeps this data in memory and discards failed results.

The report includes the usual `verified` names and `diagnostics`. The `checked` count records functions submitted for fresh verification and `reused` counts successful proofs carried forward. Functions blocked by a frontend error or a failed dependency contribute to neither count.

### Inspect proof evidence and restrict trusted packs

```sh
pnpm check --evidence --require-certificates examples/native/clamp.pts
pnpm proofscript build --contracts node --approved-contracts node examples/platform/buffer.pts
```

Use `verifyWithEvidence(paths, options)` from `proofscript/verify` or `check --evidence` for a JSON report. Each verified function has an `evidence` entry with its proof inputs and ordered `goals`. Each goal identifies the source location, the potential `violation` ruled out, the query result and the proof method. For example, clamp's preconditions have a `sat` witness from the solver. Each postcondition has an `unsat` result for its violation, marked `checked-linear-certificate` when certificate checking succeeds or `solver` under default settings. Several paths may generate goals at the same location. Failed functions appear in diagnostics and have no evidence entry.

For an `unsat` goal, inspect `support.used` to see which groups of assumptions suffice to prove it. These groups cover external return contracts, receiver field bounds, abstract reads, the growth contract and callee summaries. For example, a goal can depend on `Meter.sample` while another in the same function needs only the lower bound on `m.capacity`. The audit removes one group at a time and asks a separate solver whether the violation remains impossible. If `support.minimal` is true, removing any remaining group admits a violation. Other sufficient sets may exist. If a query is inconclusive or the audit reaches its time budget, the remaining set is conservative. Witnesses have no support report.

This audit uses the solver even for certified proofs. The certificate covers the original query. Entry requirements, path conditions and the semantics of primitives such as byte decoding remain fixed. An empty list therefore does not imply freedom from trusted code. The enclosing function's `trusted` declarations and `callees` still enumerate conservative transitive dependencies. A method's preconditions generate caller obligations. Its declared guarantees remain trusted even when the caller's goals have certificates.

By default all requested packs are allowed. Set `approvedContracts` to a list of allowed names or paths, or use `--approved-contracts es,node`. To reject all packs use `approvedContracts: []` or `--approved-contracts none`. Approval alone loads nothing. The policy checks every requested pack, even unused ones, and the implicit `es` pack in float64 mode. An unapproved pack prevents verification and emission. Approval compares resolved paths only. Review pack contents and any changes separately.

### Require checked linear certificates

```ts
const report = await verify(['examples/native/clamp.pts'], { requireCertificates: true });
```

Both `verify` and `compile` accept this opt-in API option. Inspired by [formver-ts](https://github.com/n3m6/formver-ts), ProofScript checks each successful unsatisfiability proof against the original query and assumptions. It splits Boolean combinations of linear integer comparisons into cases and uses bounded Fourier–Motzkin elimination to find Farkas certificates. A separate checker uses exact `bigint` arithmetic to confirm that a nonnegative weighted sum of the inequalities in each case produces a contradiction. Certificates stay in memory.

If any proof lacks a certificate, verification fails and compilation emits nothing. Even valid properties can fail this check. Nonlinear products, quantifiers, proofs requiring divisibility and large case splits can exceed the supported fragment or search budget. The checker still trusts the frontend, symbolic execution, Z3 expression construction and inspection, translation into inequalities, and Z3's satisfiability checks for preconditions. It does not certify the emitted program.

### Validate callers of a native module

Use `pnpm proofscript build --checked-exports examples/native/clamp.pts` or `compile(paths, { checkedExports: true })` when unchecked JavaScript calls a verified library. Each exported function validates its arguments and then evaluates its preconditions in order. For example, `clamp(1n, 3n, 0n)` throws a `TypeError` identifying the file, line, column and function. Default builds still erase all contracts. Checked builds keep the same declaration files and need no runtime package.

Guards distinguish safe integers, binary64 numbers, already rounded binary32 numbers, booleans and bigints. Readonly array guards inspect every index for an own data property of the expected type. They reject holes and accessors. The CLI lists each exported parameter requiring a full scan and the API returns those names in each output’s `arrayScans`. Every entry into an exported function pays that cost, including internal calls. A private helper inside a loop adds no further scan.

Checked exports support scalar expressions, short-circuit conditions, array reads and supported numeric intrinsics. External objects, calls to erased specifications (including parameter refinements), quantifiers and shadowing of `globalThis` at entry block a checked build. The guards assume ordinary stable arrays and standard built-ins. Proxies and changes after validation remain outside the guarantee. Postconditions stay static.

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
