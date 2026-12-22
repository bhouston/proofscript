# DOM contracts

Use `--contracts dom` or `{ contracts: ['dom'] }` for the [browser declarations](index.d.ts). Pass each platform object as a parameter in safe-integer mode. Keep the modeled fields stable for the duration of the call, including live collections, layout measurements and network state. Only use fields available in the target browser.

## Numeric reads

| Domain                                                                                                              | Coverage                                                                            |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [DOM](https://dom.spec.whatwg.org/)                                                                                 | Child element counts, collection and text lengths, range offsets                    |
| [CSSOM View](https://drafts.csswg.org/cssom-view/)                                                                  | Window and screen dimensions, element client and scroll sizes, HTML element offsets |
| [HTML](https://html.spec.whatwg.org/multipage/)                                                                     | Storage and history lengths, canvas and media dimensions                            |
| [File API](https://w3c.github.io/FileAPI/)                                                                          | Blob and file sizes, last modification time, file list length                       |
| [URL](https://url.spec.whatwg.org/#interface-urlsearchparams) and [WebSockets](https://websockets.spec.whatwg.org/) | Parameter count, connection state and queued bytes                                  |

The bounds follow the Web IDL field types. Layout offsets can be negative. Range endpoints can refer to different containers, so a larger start offset than end offset is possible. For 64-bit fields such as file sizes and offscreen canvas dimensions, callers must supply JavaScript safe integers.

## Checking graphics calls

```text
function draw(gl: WebGL2RenderingContext, firstIndex: int, count: int): void
  requires 0 <= firstIndex && firstIndex <= Int32.MAX_VALUE;
  requires 0 <= count && count <= Int32.MAX_VALUE;
{
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.clear(gl.COLOR_BUFFER_BIT + gl.DEPTH_BUFFER_BIT);
  gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, firstIndex * 4);
}
```

Without the `* 4`, the call is rejected because the byte offset must be a multiple of the index size.

- [Canvas paths](https://html.spec.whatwg.org/multipage/canvas.html#building-paths) require nonnegative radii for `arc`, `arcTo` and `ellipse`. Supply the direction boolean explicitly for `arc` and `ellipse`. These contracts cover `Path2D` and both regular and offscreen 2D contexts.
- [WebGL](https://registry.khronos.org/webgl/specs/latest/1.0/) and [WebGL 2](https://registry.khronos.org/webgl/specs/latest/2.0/) check calls whose arguments are all numbers or booleans. The conditions are the ones that generate `INVALID_ENUM`, `INVALID_VALUE` or `INVALID_OPERATION` from the arguments alone: enums, clear masks, signed 32-bit sizes, vertex and index offsets, blend factor pairs, mip level counts, and format and type combinations.
- [WebGL extensions](https://registry.khronos.org/webgl/extensions/) cover instancing, indexed draw buffer blending, and the constants for compressed and 16-bit textures, anisotropy, half floats and blend minimum and maximum.
- [WebGPU](https://gpuweb.github.io/gpuweb/) checks draw, dispatch, viewport, scissor and stencil arguments. Dispatch counts are limited to 65535, the default that every device supports.

Calls with fractional parameters, such as `clearColor`, `lineWidth` and `setViewport`, need the default number mode of `.rts` files. Safe-integer mode rejects them.

### WebGL constants

The contexts have the constants that these calls accept or return, plus the vertex, pixel and uniform types. Write a texture unit after `gl.TEXTURE7` as `gl.TEXTURE0 + unit`, and a color attachment after `gl.COLOR_ATTACHMENT3` as `gl.COLOR_ATTACHMENT0 + index`. Add distinct clear bits to combine them.

A context parameter adds each of its constants to the proof, so WebGL functions take longer to check than others. Keep long sequences of calls in separate functions.

### WebGPU flags and limits

Pass `GPUBufferUsage`, `GPUTextureUsage`, `GPUShaderStage`, `GPUMapMode` or `GPUColorWrite` as a parameter to use its flags.

Each maximum in `GPUSupportedLimits` is at least the default for compatibility mode, which every device meets. The two offset alignments are from 32 to 256, so `offset % limits.minUniformBufferOffsetAlignment` never divides by zero.

### What is not checked

- The state of the context or encoder: bound objects, the current program, framebuffer completeness, active queries and mapped buffers.
- Buffer bounds and attachment dimensions.
- Device limits in WebGL, such as the largest texture, the number of vertex attributes and the number of samples.
- Calls that take an object, string, array or `null`, such as `bindBuffer`, `uniform1f`, `setBindGroup` and `writeBuffer`.

WebGL calls follow the core specification. Values that only an enabled extension accepts, such as `UNSIGNED_INT` indices in WebGL, are rejected. Integer arguments must fit their Web IDL type, so write a full stencil mask as `0xffffffff` and not `-1`. RattleScript does not track changes to paths, framebuffer contents or encoder state.
