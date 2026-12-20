# Library contracts

Like type declarations in DefinitelyTyped, [contract packs](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md) describe libraries separately from their implementation. They give the verifier trusted facts about library behavior. Opt in explicitly.

```sh
pnpm check --contracts es,dom,node examples/platform/*.rts
pnpm rattlescript build --contracts es,dom,node --outDir build/platform examples/platform/*.rts
```

| Pack                                                                                               | Modeled subset                                                                    | Example                                                                                                    |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [es](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/es/index.d.ts)     | Math, Number, typed arrays, ArrayBuffer and DataView                              | [Clamp a color adjustment](https://github.com/bhouston/rattlescript/blob/main/examples/platform/pixel.rts) |
| [dom](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/dom/index.d.ts)   | Canvas and media dimensions, collections, HTTP status, WebGL and WebGPU           | [Size a GPU binding](https://github.com/bhouston/rattlescript/blob/main/examples/platform/webgpu.rts)      |
| [node](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/node/index.d.ts) | Buffer indexing, bounds, signed and unsigned integer decoding in both byte orders | [Read a 24-bit value](https://github.com/bhouston/rattlescript/blob/main/examples/platform/buffer.rts)     |

[Method contracts](https://github.com/bhouston/rattlescript/blob/main/packages/core/contracts/README.md#specify-allowed-method-arguments) let you declare allowed arguments with `@requires` and return guarantees with `@ensures`. The verifier checks each call using the caller's preconditions and control flow. For example, [drawTriangle](https://github.com/bhouston/rattlescript/blob/main/examples/platform/draw.rts) verifies the viewport dimensions and drawing mode before issuing WebGL commands.

For your own API, pass a path such as `--contracts ./sensor.d.ts`. Only the documented declaration subset is supported. Review these assumptions as carefully as the code. An inaccurate pack can invalidate a proof.

## Audit the inputs to a proof

```sh
pnpm check --assumptions --contracts node examples/platform/buffer.rts
```

The JSON report adds an `assumptions` entry for each verified function. For `readUInt24LE`, inspect the declarations for `Buffer.readUInt16LE` and `Buffer.readUInt8`, the length bound and the indexed byte range. A change from little-endian to big-endian in a pack changes this report even if emitted JavaScript stays identical. Use `verifyWithAssumptions(paths, options)` from `@rattlescript/core` for the same data in memory.

Each entry includes the source location, verification scope, effective numeric mode, default number sort, lowered parameters, reachable callees and trusted pack declarations with source text. A parameter with sort `number` assumes a safe integer. Array parameters require dense, stable elements. Isolated mode can represent fields as separate parameters.

This is a conservative inventory. All declared object field ranges enter the proof, and calls on unreachable branches can appear. The checker follows dependencies through private functions and proofs. Review each callee's own entry for its numeric policy. The report does not establish that a pack describes the runtime correctly or enumerate the verifier's internal arithmetic rules. Use this option separately from test generation and contract review.
