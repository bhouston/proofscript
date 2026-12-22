# DOM contracts

The [browser declarations](index.d.ts) are loaded when `lib` in `tsconfig.json` or `--lib` includes `dom`. Pass each platform object as a parameter in safe-integer mode. Keep the modeled fields stable for the duration of the call, including live collections, layout measurements and network state. Only use fields available in the target browser.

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
function setup(gl: WebGL2RenderingContext, instances: number): number
  requires 0 <= instances && instances <= Int32.MAX_VALUE;
{
  gl.frontFace(gl.CCW);
  gl.cullFace(gl.BACK);
  gl.depthFunc(gl.LEQUAL);
  gl.clear(gl.COLOR_BUFFER_BIT + gl.DEPTH_BUFFER_BIT);
  gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, instances);
  return instances;
}
```

- [Canvas paths](https://html.spec.whatwg.org/multipage/canvas.html#building-paths) require nonnegative radii for `arc`, `arcTo` and `ellipse`. Supply the direction boolean explicitly for `arc` and `ellipse`. These contracts cover `Path2D` and both regular and offscreen 2D contexts.
- [WebGL](https://registry.khronos.org/webgl/specs/latest/1.0/) checks winding, culling and depth comparison enums, clear masks, viewport and scissor bounds, and draw arguments. Add distinct clear bits to combine them. [WebGL 2](https://registry.khronos.org/webgl/specs/latest/2.0/) also checks the instance count for `drawArraysInstanced`.
- [WebGPU](https://www.w3.org/TR/webgpu/#render-commands) checks the full argument lists of `draw` and `drawIndexed` on render passes and bundles. Only `baseVertex` is signed. Render passes also check unsigned 32-bit scissor coordinates, dimensions and stencil references.

These checks cover scalar arguments. The caller remains responsible for graphics state, resource validity, vertex and index buffer bounds, and attachment dimensions. RattleScript does not track changes to paths, framebuffer contents or encoder state.
