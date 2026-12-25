# Will it work on my code?

RattleScript works best on small synchronous functions that compute a value, such as prices, ranges, indices, paging and geometry. Most application code is outside the subset. The usual approach is to put the logic you care about in its own function and check that.

Unsupported code in a checked function is meant to fail the check. If you see it reported as verified, that is a soundness bug. Please [report it](https://github.com/bhouston/rattlescript/blob/main/SECURITY.md).

For a sense of scale, a [small study](https://github.com/bhouston/rattlescript/blob/main/studies/libraries/README.md) tried 12 preselected functions from d3-ease, simple-statistics and lodash-es without changing their code. Four verified, and seven used something unsupported. A [larger study](case-studies/open-source.md) added contracts to 50 small functions inside five TypeScript projects. None verified in its original file, and 4 did in a file of their own.

See [common functions](common-functions.md) for complete examples that verify as written.

## Default and isolated mode

- **For an existing JavaScript file,** start with `rts check --isolated file.js`. It ignores functions without contracts.
- **For a new module, or TypeScript,** use `rts check file.ts`. Every function in the file should be typed and supported.
- **For a [TypeScript project](tsconfig.md),** run `rts check` without files. It checks each project file that has contracts.

The difference matters. One `async` function that calls `fetch` can stop a default check from verifying anything in the file. The first errors are often TypeScript's, such as `TS7006 Parameter 'url' implicitly has an 'any' type` or `TS2304 Cannot find name 'fetch'`.

|                                       | Default                                                              | `--isolated`                                                               |
| ------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Files                                 | `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.mts`, `.cts`, `.tsx`, `.rts` | `.js`, `.mjs`, `.cjs`, `.jsx`                                              |
| What is checked                       | Every function in the file, except [components](#jsx)                | Only functions and methods with contracts                                  |
| Unsupported or untyped code elsewhere | Reported, and can reject the whole file                              | Ignored                                                                    |
| Calling helpers in the same file      | Yes                                                                  | From a function, only if the helper has a contract                         |
| Calling imported helpers              | Yes, with [every form of import](#imports-and-exports)               | Not from functions. [Methods](classes.md#follow-calls-between-methods) can |
| Calling functions of a package        | Yes, if they have [contracts](contracts.md#contracts-of-packages)    | No                                                                         |
| Array parameters                      | Yes                                                                  | Only in functions, and not with `--float64`                                |
| `invariant(...)` for loops            | Yes                                                                  | No. Simple loops work without one                                          |
| `--gen-tests`                         | Exported functions                                                   | Exported class methods                                                     |
| Solver time per query                 | 3 seconds                                                            | 10 seconds                                                                 |

## Imports and exports

A call means the function that TypeScript resolves it to, through any number of re-exports. In default mode, these forms name a function of another file or of a [package](contracts.md#contracts-of-packages):

```ts
import { unit, unit as u } from './math.js';
import unit from './math.js';
import * as m from './math.js'; // m.unit(x)

export { unit, unit as u };
export { unit } from './math.js';
export * from './math.js';
export * as m from './math.js';
export default unit;
export default function unit(x: number): number {
  /* ... */
}
```

- A file that is imported or re-exported by a relative path or a [path alias](tsconfig.md#path-aliases) is checked too, even if nothing in it is used, because importing it runs it.
- An imported name that no checked function uses can be anything, such as a hook, a class or a constant. A checked function can use only checked functions, constants, package functions with contracts, readonly record types and aliases of `bigint`, `number`, `boolean` and `string` types, such as `type Unit = 'kg' | 'lb'`. Any other name is an error where the function uses it.
- An imported constant needs an initializer whose value RattleScript can calculate: numbers, `bigint`s, strings, booleans, operators, earlier constants of its own file, and `Math` or `Number` members, as in `export const minutesInDay = 24 * minutesInHour`. An imported `let`, and a constant of a package, are errors where a function uses them.
- Importing a package is assumed to leave JavaScript's built-ins as they are.
- A namespace can only be used to name its exports, as in `m.unit(x)`. It cannot be passed, copied or indexed.
- `export default` needs a name. Expressions and functions without a name are unsupported.
- `import './setup.js'`, which has no name, is unsupported.
- Import from `@rattlescript/core` by name, in the file that uses it.
- [`.rts` files](rts.md) use named imports, and `export` before a declaration.

Other module systems are not modelled. In a `.cjs` file, `require`, `module` and `exports` are errors in both modes. In a `.cts` file, `import x = require(...)` and `export =` are errors.

`rts build` compiles only `.rts` files. Use `tsc` to compile TypeScript.

## JSX

Functions with contracts are checked in `.tsx` and `.jsx` files as in other files. JSX itself is not modelled:

- A function with a contract that contains JSX is an error, reported at the JSX expression. Move the calculation to its own function.
- A top-level function or class that contains JSX and has no contract is skipped. The report counts it as not checked, and checked functions cannot call it.

Other code in the file follows the rules of the mode. Imports such as `import React from 'react'` are accepted, and components can use them. In default mode, a function without JSX that calls a hook is reported, as in any other file. For a `.jsx` file with such code, use `--isolated`. In TypeScript, move the calculation to its own `.ts` file.

## Values and types

| Feature                               | Status      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`                              | Supported   | Real JavaScript numbers, including fractions, NaN and infinities. A contract claiming `0.1 + 0.2 === 0.3` fails, as it should.                                                                                                                                                                                                                                                                                                                |
| `int` (safe integers)                 | Supported   | A [type name](numbers.md) for contracts. Reports `Unsafe integer arithmetic` if a result can leave the safe range.                                                                                                                                                                                                                                                                                                                            |
| `bigint`                              | Supported   | Exact. Division needs proof that the divisor is not zero, or reports `Division by zero`.                                                                                                                                                                                                                                                                                                                                                      |
| `boolean`                             | Supported   |                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `string`                              | Partial     | `length`, indexing, `slice`, `indexOf`, `startsWith`, templates and [a few more](strings.md#supported-operations). `trim`, `split`, `toLowerCase` and others are rejected.                                                                                                                                                                                                                                                                    |
| Regular expressions                   | Partial     | `/pattern/.test(s)` with a [subset of patterns](strings.md#regular-expressions).                                                                                                                                                                                                                                                                                                                                                              |
| `null` and `undefined`                | Partial     | Beside a scalar, as in `int \| null` and `string \| undefined`, for the [parameters, results and locals](#values-that-can-be-null-or-undefined) of functions. Record fields, array elements, whole records and arrays, and class methods cannot have them. Fields of [platform objects](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md#add-a-local-pack), such as `element.parentElement`, can be null. |
| Optional parameters                   | Partial     | Scalars, as in `b?: number`, or with a constant default, such as `b = 1`.                                                                                                                                                                                                                                                                                                                                                                     |
| Readonly records                      | Partial     | Parameters with `readonly` fields, such as `int`, that can nest. TypeScript and `.rts` functions can [return one](rts.md#verify-a-record-result). JSDoc functions cannot.                                                                                                                                                                                                                                                                     |
| Mutable object parameters             | Unsupported | `Expected a required readonly data field`. [Class methods](classes.md) can change fields.                                                                                                                                                                                                                                                                                                                                                     |
| Literal unions                        | Partial     | Accepted, but `'a' \| 'b'` is checked as any string and `0 \| 1` as any number. Add a `@requires` for the allowed values.                                                                                                                                                                                                                                                                                                                     |
| Generics, `any`, enums and `as` casts | Unsupported | `.rts` has one narrow [generic callback](rts.md#verify-a-callback-once-for-all-valid-implementations) form.                                                                                                                                                                                                                                                                                                                                   |

### Values that can be `null` or `undefined`

A parameter, result or local of a function can be a scalar or a missing value. `null` and `undefined` are different values, as in JavaScript:

```ts
import type { int } from '@rattlescript/core';

/** @ensures result === null || result < 0 */
export function firstNegative(xs: readonly int[]): int | null {
  for (let i = 0; i < xs.length; i++) if (xs[i] < 0) return xs[i];
  return null;
}

/** @ensures result <= 0 */
export function negativeOrZero(xs: readonly int[]): int {
  return firstNegative(xs) ?? 0;
}
```

- Compare with `===`, `!==`, `==` or `!=`, or use `??`. After a comparison, an early return, a ternary, `&&` or `||`, use the value like any other scalar, in code and in contracts.
- `x!` is an obligation. If `x` can be missing, the check reports `x can be null` or `x can be undefined`. What a type predicate such as `x is number` claims is checked in the same way.
- A caller can omit an argument for an optional parameter. A function whose result type includes `undefined` can end without a `return`.
- Give a local that starts without a value a type, as in `let best: int | null = null`.
- Conditions, arithmetic and templates need a value: `if (flag)` with `flag: boolean | null` reports `Compare it with null or undefined first`.
- `?.` and `as` are unsupported.

## Arrays and collections

| Feature                                       | Status      | Notes                                                                                                                                |
| --------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Reading `xs[i]`                               | Supported   | The index must be provably valid, or the check reports `Array index out of bounds`.                                                  |
| `map`, `filter`, `every`, `some`, `findIndex` | Supported   | With [inline arrow callbacks](rts.md#check-array-callbacks).                                                                         |
| `reduce`                                      | Partial     | Needs an initial value, and usually an [`invariant`](rts.md#fold-an-array-with-reduce).                                              |
| Building a local array with `push`            | Partial     | Usually needs [loop invariants](rts.md#build-an-array-with-push).                                                                    |
| Arrays of objects                             | Unsupported | `Array parameters need numeric, boolean or string elements`. Tracked in [#270](https://github.com/bhouston/rattlescript/issues/270). |
| Changing an array parameter                   | Unsupported | `Array parameter xs is changed here`. Read `number[]` freely, but build a new array to return.                                       |
| `find`, `includes`, `sort` and array spread   | Unsupported | Use `findIndex` instead of `find`, and `some` instead of `includes`.                                                                 |
| `Map` and `Set`                               | Partial     | `has`, `size`, `get(k) ?? fallback` and [updates to a local](rts.md#use-map-and-set). Iterating is rejected.                         |
| Typed arrays                                  | Partial     | Some [specific buffer patterns](api.md#strided-writes-in-isolated-javascript). A plain `Uint8Array` parameter is rejected.           |

## Statements and functions

| Feature                             | Status      | Notes                                                                                                                                 |
| ----------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `if`, `else`, ternary, early return | Supported   | Conditions must be booleans. `if (n)` on a number reports `Expected boolean, got number`.                                             |
| `for`, `for...of`, `while`          | Partial     | Simple loops work as written. Others need an [invariant](rts.md#loop-with-for-and-forof) from you.                                    |
| `break`, `continue`                 | Supported   | Labels are rejected.                                                                                                                  |
| `for...in`                          | Unsupported | Use `for...of` over a readonly array, or a counted loop.                                                                              |
| `switch`                            | Partial     | Only [some forms in class methods](classes.md#check-class-methods-in-isolation). Use `if` in functions.                               |
| Recursion                           | Supported   | Needs `@decreases` with a value that shrinks on every call.                                                                           |
| Calls between checked functions     | Supported   | The caller knows only what the callee's contract promises.                                                                            |
| `throw`, `try`, `catch`, `finally`  | Unsupported | `Unsupported statement: ThrowStatement`. Tracked in [#268](https://github.com/bhouston/rattlescript/issues/268).                      |
| `async`, `await` and generators     | Unsupported | Checked functions must be synchronous.                                                                                                |
| Repeated and shadowed names         | Supported   | Names follow [TypeScript's scoping rules](tsconfig.md). Methods and isolated functions can shadow only scalar names.                  |
| Arrow functions                     | Partial     | Top-level `const f = (a) => ...`, one per `const`. Put types on the parameters and the result. A type on `f` itself is not supported. |
| Destructured or rest parameters     | Unsupported | Name the parameter and read its fields.                                                                                               |
| Closures and nested functions       | Unsupported | Inline array callbacks are the exception.                                                                                             |
| Module-level `let`                  | Unsupported | Module-level constants work in the default mode.                                                                                      |
| `Math`                              | Partial     | `min`, `max`, `abs`, `sign`, `floor`, `ceil`, `trunc` and `round`. Also others, such as `sqrt`, `sin`, `pow` and `random`.            |
| Functions of a package              | Partial     | Those with [contracts in their type declarations](contracts.md#contracts-of-packages).                                                |
| Other library calls                 | Unsupported | `Date.now`, `parseInt`, `JSON.parse`, `console.log` and so on.                                                                        |
| `**`, and `%` on fractions          | Unsupported | `%` works on `int` and `bigint`.                                                                                                      |
| Bitwise operators                   | Partial     | [On numbers](numbers.md#32-bit-operators), not on `bigint`.                                                                           |

## Classes

| Feature                                    | Status      | Notes                                                                                                                      |
| ------------------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| Methods that read and write numeric fields | Supported   | Use `old(this.count)` for the value on entry. See [classes](classes.md).                                                   |
| Getters                                    | Partial     | One `return` over fields, with no calls. See [the rules](classes.md#getters-setters-and-replaced-methods).                 |
| Class invariants                           | Partial     | `@invariant` holds between method calls. Constructors must [establish it](classes.md#check-a-class-in-an-ordinary-module). |
| `extends`                                  | Partial     | Rejected by default. `--isolated` can check a subclass if it can resolve every base class.                                 |
| Private `#fields` and static methods       | Unsupported | `Unsupported method expression: this.#balance`.                                                                            |
| `throw` in a method                        | Unsupported | `Expected a straight-line method body`. A throwing `default` in a supported `switch` is the exception.                     |

## Common rejections and what to do

### `Unsupported statement: ThrowStatement`

Move the guard to a caller and state it as a precondition. The checker assumes `@requires`, and the caller enforces it at runtime.

```js
/**
 * @param {bigint} cents
 * @param {bigint} people
 * @returns {bigint}
 * @requires cents >= 0n && people > 0n
 * @ensures result * people <= cents
 * @ensures cents < (result + 1n) * people
 */
export function share(cents, people) {
  return cents / people;
}

/** Validates, then calls the checked function. */
export function shareOrThrow(cents, people) {
  if (cents < 0n || people <= 0n) throw new RangeError('Invalid split');
  return share(cents, people);
}
```

`rts check --isolated share.js` verifies `share` and leaves `shareOrThrow` unchecked. The same split works for `async` code: await the data in one function and compute in another.

### `Expected bigint, number, boolean or string`

A parameter or result has a type outside the subset. A scalar can be [beside `null` or `undefined`](#values-that-can-be-null-or-undefined), but a record or an array cannot. In TypeScript you can return a tagged record:

```ts
/** @ensures !result.ok || result.value >= 0n */
export function parseBalance(raw: bigint): { readonly ok: true; readonly value: bigint } | { readonly ok: false } {
  if (raw >= 0n) return { ok: true, value: raw };
  return { ok: false };
}
```

### A counterexample with `NaN`

Plain `number` includes NaN. A hint under the counterexample says when only NaN, an infinity or a negative zero can fail. If callers never pass it, say so with `@requires Number.isFinite(x)`, or use `int` when you mean whole numbers.

### `Unsafe integer arithmetic`

`a + 1` can exceed `Number.MAX_SAFE_INTEGER` when `a` is any `int`. Add a realistic bound such as `@requires a <= 1000000`, or use `bigint`.

### `Unsupported loop`

The checker could not work out why the loop stops or what it preserves. In the default mode, say what stays true and what shrinks.

```js
import { decreases, invariant } from '@rattlescript/core';

/**
 * @param {int} n
 * @returns {int}
 * @requires n >= 1
 * @ensures result === 1
 */
export function halveToOne(n) {
  while (n > 1) {
    invariant(n >= 1);
    decreases(n);
    n = Math.floor(n / 2);
  }
  return n;
}
```

#### What `invariant` costs

`invariant` and `decreases` are real imports, and `invariant` throws at runtime if its condition is false. That has a price that JSDoc contracts do not have:

- `@rattlescript/core` moves from `devDependencies` to `dependencies`. It brings Z3 and TypeScript with it, about 64 MB installed.
- Importing it loads the whole checker. On an Apple M3 with Node 26, the median startup of an empty script went from 0.03 s to 0.10 s. A separate test measured 0.05 s to 0.22 s.
- It imports Node.js modules, so keep it out of browser code.

Prefer a plain loop that verifies without an invariant, or write the function in a [`.rts` module](rts.md), where invariants are removed when it is built. Writing them in comments is tracked in [#230](https://github.com/bhouston/rattlescript/issues/230).

### `Inconclusive solver result`

The solver reached a limit, ran out of memory or gave up. This is neither a proof nor a bug, and it fails the check. The message says which. Rerun only if it ran out of time. Otherwise try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions.

## Something missing?

Search the [open issues](https://github.com/bhouston/rattlescript/issues) and [open a new one](https://github.com/bhouston/rattlescript/issues/new/choose) with the smallest function that shows the problem.
