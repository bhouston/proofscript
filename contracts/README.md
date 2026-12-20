# Platform contracts

A contract pack gives ProofScript a small, trusted model of an external API.
Load only the declarations you need. The verifier assumes the ranges and
read behavior you declare. It cannot check that the host honors them.

```sh
pnpm check --contracts es,dom,node examples/platform/*.pts
```

```ts
import { verify } from 'proofscript/verify';

const report = await verify(['examples/platform/buffer.pts'], { contracts: ['node'] });
```

## JavaScript standard library

The [es pack](es/index.d.ts) enables exact safe-integer models for
`Math.abs`, `Math.sign`, two-argument `Math.min` and `Math.max`, and the
identity operations `Math.floor`, `Math.ceil`, `Math.trunc` and `Math.round`
on integer inputs. These work inside contracts too. The verifier assumes
the global methods are unchanged. The `@intrinsic` tag selects the built-in
model for that method.

The same pack models indexed reads of signed and unsigned 8-, 16- and
32-bit integer typed arrays and `Uint8ClampedArray`. Its `@elements min max`
tag gives the inclusive range of an in-bounds read. Bind a read to a local
before asserting properties about its value. Each read gets an independent
symbolic value, so two reads of one index may differ in the model.

Try the [pixel adjustment example](../examples/platform/pixel.pts).

## Browser dimensions

The [dom pack](dom/index.d.ts) models the width and height of
[HTMLCanvasElement](https://html.spec.whatwg.org/multipage/canvas.html#htmlcanvaselement)
and [ImageData](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#imagedata).
Both interfaces expose dimensions as
[Web IDL unsigned long](https://webidl.spec.whatwg.org/#idl-unsigned-long),
so the pack allows every integer from 0 to 4,294,967,295 inclusive.
This is a conservative bound. A browser can impose smaller allocation limits.

[The canvas example](../examples/platform/canvas.pts) finds the left
coordinate of a right-aligned image. It assumes both dimensions fit.
A canvas can be resized in JavaScript. Its dimensions must remain stable
for the duration of the verified call.

## Node buffers

The [node pack](node/index.d.ts) uses the largest
[documented Buffer length](https://nodejs.org/api/buffer.html#bufferconstantsmax_length)
across supported architectures as its upper bound. The supported reads
require an explicit integer offset. Each call must satisfy
`0 <= offset && offset <= length - width`.

| Node method                                                                                                                                        | Width in bytes | Inclusive result range |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------: | ---------------------: |
| [readUInt8](https://nodejs.org/api/buffer.html#bufreaduint8offset)                                                                                 |              1 |                  0–255 |
| [readUInt16LE](https://nodejs.org/api/buffer.html#bufreaduint16leoffset), [readUInt16BE](https://nodejs.org/api/buffer.html#bufreaduint16beoffset) |              2 |               0–65,535 |
| [readUInt32LE](https://nodejs.org/api/buffer.html#bufreaduint32leoffset), [readUInt32BE](https://nodejs.org/api/buffer.html#bufreaduint32beoffset) |              4 |        0–4,294,967,295 |

[The buffer example](../examples/platform/buffer.pts) combines two reads
into a 24-bit value. ProofScript checks both offsets and the result range.
The pack leaves byte order and the relationship between reads unspecified,
so the proof cannot detect swapping LE and BE.

## Add a local pack

Save an ambient interface in `./sensor.d.ts` and pass its path in
`{ contracts: ['./sensor.d.ts'] }`.

```ts
interface Sensor {
  /** @range 0 100 */
  readonly humidity: number;
}
```

- Give each required, readonly numeric field an inclusive `@range min max`
  using safe integer bounds.
- A reader also needs a nonnegative `length` field and a method with one
  required numeric offset and a numeric result. Put `@range` and
  `@reads width` on separate JSDoc lines as in [the Node pack](node/index.d.ts).
- Use the interface directly as a parameter type. Read fields in contracts
  or executable code. Call read methods only in executable code. Forwarding
  the platform object to another function is unsupported.

Review packs as trusted code. Supply objects with stable fields, ordinary
side-effect-free reads, and no detached or changing backing storage. A
proxy, overridden method, or inaccurate declaration can invalidate a proof.
