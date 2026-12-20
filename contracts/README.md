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

## Browser APIs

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

The same unsigned bounds apply to
[ImageBitmap](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#imagebitmap)
dimensions, [HTMLImageElement](https://html.spec.whatwg.org/multipage/embedded-content.html#htmlimageelement)
dimensions including `naturalWidth` and `naturalHeight`, and
[HTMLVideoElement](https://html.spec.whatwg.org/multipage/media.html#htmlvideoelement)
dimensions including `videoWidth` and `videoHeight`.
[The square crop example](../examples/platform/video.pts) uses the decoded frame size.
The element's layout may differ.

[WebGL](https://registry.khronos.org/webgl/specs/latest/1.0/) and
[WebGL 2](https://registry.khronos.org/webgl/specs/latest/2.0/) expose
`drawingBufferWidth` and `drawingBufferHeight` as nonnegative sizes of
type `GLsizei`, a signed 32-bit integer. The pack permits zero and makes
no assumption that the drawing buffer matches the canvas.
[The pixel count example](../examples/platform/viewport.pts) bounds each
dimension before multiplying to keep the area within the safe integer range.

Other supported fields include the following.

- [NodeList and HTMLCollection](https://dom.spec.whatwg.org/#old-style-collections)
  provide unsigned 32-bit lengths. A live collection must stay unchanged during the call.
- [Response](https://fetch.spec.whatwg.org/#response-class) and
  [XMLHttpRequest](https://xhr.spec.whatwg.org/#interface-xmlhttprequest)
  expose status as a [Web IDL unsigned short](https://webidl.spec.whatwg.org/#idl-unsigned-short).
  The model permits 0 through 65,535, including zero for an unavailable status.
  [XMLHttpRequest.readyState](https://xhr.spec.whatwg.org/#the-readystate-attribute)
  ranges from 0 through 4.

## Node buffers

The [node pack](node/index.d.ts) uses the largest
[documented Buffer length](https://nodejs.org/api/buffer.html#bufferconstantsmax_length)
across supported architectures as its upper bound. The supported reads
require an explicit integer offset. Each call must satisfy
`0 <= offset && offset <= length - width`.

| Node method                                                                                                                                        | Width in bytes |          Inclusive result range |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------: | ------------------------------: |
| [readUInt8](https://nodejs.org/api/buffer.html#bufreaduint8offset)                                                                                 |              1 |                           0–255 |
| [readUInt16LE](https://nodejs.org/api/buffer.html#bufreaduint16leoffset), [readUInt16BE](https://nodejs.org/api/buffer.html#bufreaduint16beoffset) |              2 |                        0–65,535 |
| [readUInt32LE](https://nodejs.org/api/buffer.html#bufreaduint32leoffset), [readUInt32BE](https://nodejs.org/api/buffer.html#bufreaduint32beoffset) |              4 |                 0–4,294,967,295 |
| [readInt8](https://nodejs.org/api/buffer.html#bufreadint8offset)                                                                                   |              1 |                     −128 to 127 |
| [readInt16LE](https://nodejs.org/api/buffer.html#bufreadint16leoffset), [readInt16BE](https://nodejs.org/api/buffer.html#bufreadint16beoffset)     |              2 |               −32,768 to 32,767 |
| [readInt32LE](https://nodejs.org/api/buffer.html#bufreadint32leoffset), [readInt32BE](https://nodejs.org/api/buffer.html#bufreadint32beoffset)     |              4 | −2,147,483,648 to 2,147,483,647 |

As a [Uint8Array subclass](https://nodejs.org/api/buffer.html#buffer),
a Buffer also supports indexed reads with values from 0 to 255. ProofScript
requires `0 <= index && index < length` before each read.
[The PCM audio example](../examples/platform/audio.pts) combines two
indexed bytes with a signed high byte to decode a 24-bit sample.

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
