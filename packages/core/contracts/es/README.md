# ECMAScript contracts

Load the [ES pack](index.d.ts) when checking code that uses the supported JavaScript built-ins.

```sh
pnpm rts check --contracts es examples/platform/es.rts examples/platform/pixel.rts
```

The [audio example](../../../../examples/platform/es.rts) reads the last two bytes of a view. Its precondition establishes that both bytes exist. The signed read produces a value between −32,768 and 32,767, then the function limits the sample to the requested peak.

## Numbers and Math

This table describes the explicit safe-integer mode. For floating-point values, see [binary64 mode](../../../docs/docs/numbers.md#check-floating-point-code).

With `--safe-integer`, RattleScript assumes every `number` input is a safe integer. Validate this assumption at the JavaScript boundary. A proof of `Number.isSafeInteger(x)` inside a verified function relies on this assumption. The verifier checks intermediate arithmetic even inside predicates, so testing `Number.isSafeInteger(x + 1)` still requires proof that the addition stays in range.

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

The safe integer bounds and `Math.abs`, `Math.sign`, `Math.min` and `Math.max` are also modeled without this pack. These expressions work in contracts. RattleScript assumes the global objects and methods are unchanged. Signed zeros compare equally. Empty calls to `Math.min` and `Math.max` would produce infinities and are unsupported.

### Floating-point Math calls

In float64 mode, RattleScript checks these additional calls in executable code. Every argument must exclude NaN. A finite argument must also exclude both infinities. Use `Number.isFinite(x)` or `!Number.isNaN(x)` in a precondition or branch guard as appropriate.

| Method on `Math`                | Input domain        | Result guarantee                                                          |
| ------------------------------- | ------------------- | ------------------------------------------------------------------------- |
| `sqrt(x)`                       | `x >= 0`            | Nonnegative                                                               |
| `cbrt(x)`                       | Any non-NaN value   | Nonnegative for nonnegative inputs and nonpositive for nonpositive inputs |
| `hypot(x, y)`                   | Two non-NaN values  | Nonnegative                                                               |
| `exp(x)`                        | Any non-NaN value   | Nonnegative, including zero on underflow. At most 1 for `x <= 0`          |
| `log(x)`, `log2(x)`, `log10(x)` | `x >= 0`            | Nonpositive for `x <= 1` and nonnegative for `x >= 1`                     |
| `sin(x)`, `cos(x)`              | Finite              | Between −1 and 1 inclusive                                                |
| `tan(x)`                        | Any binary64 value  | Zero at either signed zero. No other accuracy or range guarantee.         |
| `asin(x)`                       | `-1 <= x && x <= 1` | Strictly between −2 and 2 radians                                         |
| `acos(x)`                       | `-1 <= x && x <= 1` | At least 0 and below 4 radians                                            |
| `atan(x)`                       | Any non-NaN value   | Strictly between −2 and 2 radians                                         |
| `atan2(y, x)`                   | Two non-NaN values  | Strictly between −4 and 4 radians                                         |

[ECMAScript Math functions](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-function-properties-of-the-math-object) can use implementation-dependent approximations. These contracts trust the host to preserve the listed ranges. They leave rounding unspecified. A sign guarantee alone permits infinity, for example when `Math.exp` overflows or `Math.log` receives zero. [Math.exp](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.exp) returns exactly 1 at either zero and +0 at negative infinity. Between them the contract trusts the host's approximation not to exceed 1. It claims no strict bound or monotonicity, and no upper bound for positive inputs.

## Buffers and views

- `ArrayBuffer` exposes `byteLength`.
- `DataView` exposes `byteLength`, `byteOffset`, and the integer readers `getInt8`, `getUint8`, `getInt16`, `getUint16`, `getInt32` and `getUint32`. For a read of width `w`, the caller must establish `0 <= offset && offset <= view.byteLength - w`. Offsets are relative to the view. The optional boolean byte order argument on multibyte reads is evaluated and checked. Both orders have the same output range.
- Signed and unsigned 8-, 16- and 32-bit integer typed arrays and `Uint8ClampedArray` expose `length`, `byteOffset`, `byteLength` and `BYTES_PER_ELEMENT`. Indexing requires `0 <= index && index < array.length`. The [pixel example](../../../../examples/platform/pixel.rts) proves a channel stays in range.

The model assumes valid attached buffers, stable sizes and offsets, and ordinary host implementations. Field ranges are independent. The verifier does not derive a relationship between `byteLength` and `length`. Indexed reads from a given typed array use a stable sequence of integers. DataView reads decode shared bytes within one view, using big endian by default or little endian when the flag is true. The model does not infer shared storage between different parameters. Contents must stay stable during a verified call.

## Integer typed array methods

The [typed array methods](https://tc39.es/ecma262/multipage/indexed-collections.html#sec-properties-of-the-%typedarray%-prototype-object) below take one safe integer argument. Use them in executable code. The verifier checks the argument and assumes the result satisfies the method's contract.

| Call                               | What RattleScript checks or proves                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| `a.at(i)`                          | Requires `-a.length <= i && i < a.length`. The result is in the array's element range. |
| `a.indexOf(x)`, `a.lastIndexOf(x)` | Returns −1 or a valid index. An empty array or an out-of-range value always gives −1.  |
| `a.includes(x)`                    | A match implies that the array is nonempty and `x` is in the element range.            |

For example, a negative index counts from the end. The precondition rules out an `undefined` result.

```ts
export function lastSample(samples: Int16Array): number
  requires samples.length > 0;
  ensures Int16.MIN_VALUE <= result && result <= Int16.MAX_VALUE;
{
  return samples.at(-1);
}
```

Searches compare the input directly, so a `Uint8Array` cannot match 256 even though storing 256 would wrap to zero. Supply ordinary typed arrays with the standard methods. In particular, Node's `Buffer` overrides search methods and can convert the input before searching. The model treats each method result independently and does not connect it to indexed reads or other searches. Use `a[i]` for proofs that depend on the exact value at an index.
