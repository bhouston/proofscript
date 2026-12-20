# Node.js contracts

Load the [Node pack](index.d.ts) with `--contracts node` or
`{ contracts: ['node'] }`. Use the interface names below on parameters.
Pass the actual Node objects from your JavaScript or TypeScript caller.

## Selecting a byte

A precondition on the buffer length makes the random range valid. The
exclusive upper bound on the returned index then proves the byte access safe.

```text
export function pick(c: NodeCrypto, b: Buffer): number
  requires 1 <= b.length && b.length < 281474976710656;
  ensures 0 <= result && result <= Uint8.MAX_VALUE;
{
  return b[c.randomInt(0, b.length)];
}
```

Pass the namespace imported with `import * as crypto from 'node:crypto'`
as the first argument. The pack models the synchronous two-argument form of
[`randomInt`](https://nodejs.org/api/crypto.html#cryptorandomintmin-max-callback).
The arguments must be safe integers with `0 < max - min < 2 ** 48`.
Each call has a fresh result in the half-open interval from `min` to `max`.
The proof covers the range only.

## Buffer reads

Supply stable, attached [Buffers](https://nodejs.org/api/buffer.html) and
an explicit offset. For a read of `width` bytes, prove
`0 <= offset && offset <= b.length - width`.

| Methods                                                                  | Width                                      | Result                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------ | -------------------------------------------------------- |
| `readInt8`, `readUInt8` and the 16-bit and 32-bit LE/BE variants         | 1, 2 or 4                                  | Exact signed or unsigned value in terms of indexed bytes |
| `readIntLE`, `readIntBE`, `readUIntLE`, `readUIntBE`                     | 1 through 6, passed as the second argument | Signed or unsigned integer range for that width          |
| `readBigInt64LE`, `readBigInt64BE`, `readBigUInt64LE`, `readBigUInt64BE` | 8                                          | Signed or unsigned 64-bit `bigint` range                 |

All unsigned reads also accept the `Uint` spelling in place of `UInt`.
The [fixed-width example](../../../../examples/platform/buffer.rts) uses exact byte
semantics. Variable-width and 64-bit reads provide bounds only. Save the
result in a local to refer to it more than once.

- `b[i]` needs `0 <= i && i < b.length`.
  [`b.at(i)`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/TypedArray/at)
  also accepts negative indices down to `-b.length`. This excludes
  out-of-bounds calls that would return `undefined`.
- [`indexOf`](https://nodejs.org/api/buffer.html#bufindexofvalue-byteoffset-encoding)
  and `lastIndexOf` return either `-1` or a valid index. `includes` returns
  a boolean and is always false for an empty buffer. The pack accepts one
  byte argument from 0 through 255 for these searches to avoid implicit
  truncation. There is no guarantee relating a search result to byte contents.

## Other Node APIs

- Pass the `node:os` namespace as `NodeOS`.
  [`availableParallelism()`](https://nodejs.org/api/os.html#osavailableparallelism)
  returns a positive integer.
- Pass a [`net.SocketAddress`](https://nodejs.org/api/net.html#socketaddressport)
  as `SocketAddress`. Its `port` is an integer from 0 through 65,535.
