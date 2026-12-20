# ECMAScript contracts

Load the [ES pack](index.d.ts) when checking code that uses the supported JavaScript built-ins.

```sh
pnpm check --contracts es examples/platform/es.pts examples/platform/pixel.pts
```

The [audio example](../../examples/platform/es.pts) reads the last two bytes of a view. Its precondition establishes that both bytes exist. The signed read produces a value between −32,768 and 32,767, then the function limits the sample to the requested peak.

## Numbers and Math

This table describes the default safe-integer mode. For floating-point values, see [binary64 mode](../../README.md#check-floating-point-code).

By default, ProofScript assumes every `number` input is a safe integer. Validate this assumption at the JavaScript boundary. A proof of `Number.isSafeInteger(x)` inside a verified function relies on this assumption. The verifier checks intermediate arithmetic even inside predicates, so testing `Number.isSafeInteger(x + 1)` still requires proof that the addition stays in range.

| Expression                                                    | Model                                                                    |
| ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `Number.MIN_SAFE_INTEGER`, `Number.MAX_SAFE_INTEGER`          | Exact inclusive bounds, −9,007,199,254,740,991 and 9,007,199,254,740,991 |
| `Number.isInteger`, `Number.isFinite`, `Number.isSafeInteger` | True for modeled numbers, false for booleans and bigints                 |
| `Number.isNaN`                                                | False for every supported input                                          |
| `Math.min`, `Math.max`                                        | Minimum or maximum of one or more safe integers                          |
| `Math.abs`, `Math.sign`                                       | Absolute value and sign                                                  |
| `Math.floor`, `Math.ceil`, `Math.round`, `Math.trunc`         | Identity on integers                                                     |
| `Math.imul`                                                   | Low 32 bits of the product interpreted as a signed integer               |
| `Math.clz32`                                                  | Leading zero bits in the low 32 bits, including 32 for zero              |

These expressions work in contracts. ProofScript assumes the global objects and methods are unchanged. Signed zeros compare equally. Empty calls to `Math.min` and `Math.max` would produce infinities and are unsupported.

In float64 mode, the pack also checks `Math.sqrt(x)` in executable code.
The caller must establish `x >= 0`, which excludes NaN. The result is
nonnegative. This contract leaves its exact value unspecified.

## Buffers and views

- `ArrayBuffer` exposes `byteLength`.
- `DataView` exposes `byteLength`, `byteOffset`, and the integer readers `getInt8`, `getUint8`, `getInt16`, `getUint16`, `getInt32` and `getUint32`. For a read of width `w`, the caller must establish `0 <= offset && offset <= view.byteLength - w`. Offsets are relative to the view. The optional boolean byte order argument on multibyte reads is evaluated and checked. Both orders have the same output range.
- Signed and unsigned 8-, 16- and 32-bit integer typed arrays and `Uint8ClampedArray` expose `length`, `byteOffset`, `byteLength` and `BYTES_PER_ELEMENT`. The one-argument call `array.indexOf(value)` returns −1 or an index below `array.length`. Indexing requires `0 <= index && index < array.length`. The [pixel example](../../examples/platform/pixel.pts) proves a channel stays in range.

The model assumes valid attached buffers, stable sizes and offsets, and ordinary host implementations. Field ranges are independent. The verifier does not derive a relationship between `byteLength` and `length`. Indexed reads from a given typed array use a stable sequence of integers. DataView reads decode shared bytes within one view, using big endian by default or little endian when the flag is true. The model does not infer shared storage between different parameters. Contents must stay stable during a verified call.
