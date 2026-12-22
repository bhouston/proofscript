# Library contracts

RattleScript reads the contracts of the packages you import, in the same way that TypeScript reads their types. For built-in APIs such as `Math`, the DOM and Node's `Buffer`, use a [contract pack](#contract-packs).

## Contracts of packages

A package needs JSDoc contract tags in its type declarations. This is the `index.d.ts` of a package named `acme`.

```ts
/**
 * Whole boxes needed for a number of items.
 * @requires items >= 0n && size > 0n
 * @ensures enough: result * size >= items
 * @ensures tight: result * size < items + size
 */
export declare function boxes(items: bigint, size: bigint): bigint;
```

Import the function and call it. There is nothing to configure.

```ts
import { boxes } from 'acme';

/**
 * @requires items >= 0n
 * @ensures result * 12n >= items
 */
export function cartons(items: bigint): bigint {
  return boxes(items, 12n);
}

export function crates(items: bigint): bigint {
  return boxes(items, 40n);
}
```

```text
✓ cartons
  1 precondition, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64
boxes.ts:12:10  Precondition failed calling acme.boxes
  12 |   return boxes(items, 40n);
     |          ^
  Solver model (may be abstract)  items = -1
1 verified, 1 diagnostics
```

The checker proves each `@requires` at every call and then assumes each `@ensures`. It never looks at the implementation in the package, so **the contract is trusted**. See [what you still have to trust](verification.md#what-you-still-have-to-trust).

### Where contracts come from

TypeScript finds the declarations through `types` and `exports` in `package.json`, subpaths and `@types` packages. If a package has no contracts, describe the functions you use in a declaration file, and include that file with a reference.

```ts
// acme.d.ts
declare module 'acme' {
  /**
   * @requires items >= 0n && size > 0n
   * @ensures result * size >= items
   */
  export function boxes(items: bigint, size: bigint): bigint;
}
```

```ts
/// <reference path="./acme.d.ts" />
import { boxes } from 'acme';
```

As in TypeScript, this declaration replaces the package's own. It cannot replace code that you check or the TypeScript source of a workspace package.

`rts check --watch` does not notice changes in declaration files. Restart it after you edit one.

### Publish contracts

- `rts build` writes the contracts of a `.rts` module into its `.d.ts` file. See [`.rts` modules](rts.md).
- `tsc` copies JSDoc comments into declaration files, unless `removeComments` is set. Use JSDoc tags for this. Contracts written as `requires(...)` calls are in the function body, which a declaration file does not have.

Start each comment on a line of its own before the declaration. TypeScript does not attach a comment that follows `{` or `;` on the same line, and the checker reports a contract there as an error.

In a declaration, `int` and the other [numeric types](numbers.md) can appear in `@param` and `@returns`, or in `@type` on a record field. Plain `number` always means any number, whichever mode your project uses.

### What is supported

| Declaration                                                                                   | Status                                                                                          |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Exported functions                                                                            | Supported, by named import. You can rename them with `as`.                                      |
| Parameters                                                                                    | Scalars, readonly records, readonly arrays, `ReadonlyMap` and `ReadonlySet`.                    |
| Results                                                                                       | Scalars, readonly arrays and record types written in place, such as `{ readonly low: bigint }`. |
| Readonly record types                                                                         | Supported, with `import type`.                                                                  |
| A function without `@requires` or `@ensures`                                                  | Rejected. Its types do not say whether it can throw, run forever or change something.           |
| Generic or overloaded functions, callbacks, classes, constants, default and namespace imports | Rejected.                                                                                       |
| Mutable array and record parameters                                                           | Rejected, because the function could change them.                                               |
| Several declarations of one function, or a contract added by module augmentation              | Rejected. The checker does not merge contracts.                                                 |
| Calls from class methods and with `--isolated`                                                | Rejected.                                                                                       |

If a function needs nothing and you know that it returns normally, say so with `@requires true`.

A misspelled tag or a contract that the checker cannot read is an error at the import. So is a call for which no result could satisfy the contract, if the solver finds that out:

```text
No result can satisfy the contract of acme.pick for this call
```

### Your own code is not trusted

Only declaration files outside the code being checked are trusted. The checker rejects an import that reaches the checked package by its own name or a `#` import, and a package that resolves to TypeScript source, as in some workspaces. Import such code by its relative path. A workspace package with built declarations is trusted like any other package, unless the same run checks files of that package.

## Contract packs

Like type declarations in DefinitelyTyped, [contract packs](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md) describe built-in APIs separately from their implementation. They give the verifier trusted facts about library behavior. Opt in explicitly.

```sh
pnpm rts check --contracts es,dom,node examples/platform/*.rts
pnpm rts build --contracts es,dom,node --outDir build/platform examples/platform/*.rts
```

| Pack                                                                                               | Modeled subset                                                                    | Example                                                                                                    |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [es](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/es/index.d.ts)     | Math, Number, typed arrays, ArrayBuffer and DataView                              | [Clamp a color adjustment](https://github.com/bhouston/rattlescript/blob/main/examples/platform/pixel.rts) |
| [dom](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/dom/index.d.ts)   | Canvas and media dimensions, collections, HTTP status, WebGL and WebGPU           | [Size a GPU binding](https://github.com/bhouston/rattlescript/blob/main/examples/platform/webgpu.rts)      |
| [node](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/node/index.d.ts) | Buffer indexing, bounds, signed and unsigned integer decoding in both byte orders | [Read a 24-bit value](https://github.com/bhouston/rattlescript/blob/main/examples/platform/buffer.rts)     |

[Method contracts](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md#specify-allowed-method-arguments) let you declare allowed arguments with `@requires` and return guarantees with `@ensures`. The verifier checks each call using the caller's preconditions and control flow. For example, [drawTriangle](https://github.com/bhouston/rattlescript/blob/main/examples/platform/draw.rts) verifies the viewport dimensions and drawing mode before issuing WebGL commands.

For your own API, pass a path such as `--contracts ./sensor.d.ts`. Only the documented declaration subset is supported. Review these assumptions as carefully as the code. An inaccurate pack can invalidate a proof.

### Numeric declarations

Packs accept the same [numeric types](numbers.md#numeric-types-in-javascript) as JSDoc. For example, the Node pack models a byte read with a safe nonnegative offset, one byte of storage and a result in the range 0 through 255.

```ts
interface Buffer {
  readonly length: NonNegativeInteger;
  readonly [index: number]: uint8;

  /**
   * @reads 1
   * @encoding be
   */
  readUInt8(offset: NonNegativeInteger): uint8;
}
```

The verifier checks that the offset leaves room for the read. The byte range and decoding rule are trusted. A narrower `@range` must fit the declared integer type. Keep additional constraints for operations such as GPU dispatch, where the portable limit is smaller than the full argument type.

Use mixed mode for floating fields or methods that combine integers with floating-point values. The ES pack keeps plain `number` on intrinsics whose interpretation follows the caller's mode. Static method contracts using `@float64` and integer fields with explicit `@range` annotations remain supported.

## Audit the inputs to a proof

```sh
pnpm rts check --assumptions --contracts node examples/platform/buffer.rts
```

The JSON report adds an `assumptions` entry for each verified function. For `readUInt24LE`, inspect the declarations for `Buffer.readUInt16LE` and `Buffer.readUInt8`, the length bound and the indexed byte range. A change from little-endian to big-endian in a pack changes this report even if emitted JavaScript stays identical. Use `verifyWithAssumptions(paths, options)` from `@rattlescript/core` for the same data in memory.

Each entry includes the source location, verification scope, effective numeric mode, default number sort, lowered parameters, reachable callees and trusted declarations with source text. A function from a package also has a `package` entry, such as `acme@1.2.0`, next to its file and line. A parameter with sort `number` assumes a safe integer. Array parameters require dense, stable elements. Isolated mode can represent fields as separate parameters.

This is a conservative inventory. All declared object field ranges enter the proof, and calls on unreachable branches can appear. The checker follows dependencies through private functions and proofs. Review each callee's own entry for its numeric policy. The report does not establish that a contract describes the runtime correctly or enumerate the verifier's internal arithmetic rules. Use this option separately from test generation and contract review.
