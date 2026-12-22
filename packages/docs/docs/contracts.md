# Library contracts

Like type declarations in DefinitelyTyped, [contract packs](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md) describe libraries separately from their implementation. They give the verifier trusted facts about library behavior. Opt in explicitly.

```sh
pnpm rts check --contracts es,dom,node examples/platform/*.rts
pnpm rts build --contracts es,dom,node --outDir build/platform examples/platform/*.rts
```

| Pack                                                                                               | Modeled subset                                                                          | Example                                                                                                    |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [es](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/es/index.d.ts)     | Math, Number, typed arrays, ArrayBuffer and DataView                                    | [Clamp a color adjustment](https://github.com/bhouston/rattlescript/blob/main/examples/platform/pixel.rts) |
| [dom](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/dom/index.d.ts)   | Elements, events, forms, layout, media, canvas, files, network, audio, WebGL and WebGPU | [Size a GPU binding](https://github.com/bhouston/rattlescript/blob/main/examples/platform/webgpu.rts)      |
| [node](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/node/index.d.ts) | Buffer indexing, bounds, signed and unsigned integer decoding in both byte orders       | [Read a 24-bit value](https://github.com/bhouston/rattlescript/blob/main/examples/platform/buffer.rts)     |

[Method contracts](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md#specify-allowed-method-arguments) let you declare allowed arguments with `@requires` and return guarantees with `@ensures`. The verifier checks each call using the caller's preconditions and control flow. For example, [drawTriangle](https://github.com/bhouston/rattlescript/blob/main/examples/platform/draw.rts) verifies the viewport dimensions and drawing mode before issuing WebGL commands.

For your own API, pass a path such as `--contracts ./sensor.d.ts`. Only the documented declaration subset is supported. Review these assumptions as carefully as the code. An inaccurate pack can invalidate a proof.

## Numeric declarations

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

Each entry includes the source location, verification scope, effective numeric mode, default number sort, lowered parameters, reachable callees and trusted pack declarations with source text. A parameter with sort `number` assumes a safe integer. Array parameters require dense, stable elements. Isolated mode can represent fields as separate parameters.

This is a conservative inventory. All declared object field ranges enter the proof, and calls on unreachable branches can appear. The checker follows dependencies through private functions and proofs. Review each callee's own entry for its numeric policy. The report does not establish that a pack describes the runtime correctly or enumerate the verifier's internal arithmetic rules. Use this option separately from test generation and contract review.
