interface WebGLRenderingContext {
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferWidth: uint32;
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferHeight: uint32;
  /** @range 0 0 */
  readonly POINTS: uint32;
  /** @range 1 1 */
  readonly LINES: uint32;
  /** @range 2 2 */
  readonly LINE_LOOP: uint32;
  /** @range 3 3 */
  readonly LINE_STRIP: uint32;
  /** @range 4 4 */
  readonly TRIANGLES: uint32;
  /** @range 5 5 */
  readonly TRIANGLE_STRIP: uint32;
  /** @range 6 6 */
  readonly TRIANGLE_FAN: uint32;
  /** @range 5120 5120 */
  readonly BYTE: uint32;
  /** @range 5121 5121 */
  readonly UNSIGNED_BYTE: uint32;
  /** @range 5122 5122 */
  readonly SHORT: uint32;
  /** @range 5123 5123 */
  readonly UNSIGNED_SHORT: uint32;
  /** @range 5124 5124 */
  readonly INT: uint32;
  /** @range 5125 5125 */
  readonly UNSIGNED_INT: uint32;
  /** @range 5126 5126 */
  readonly FLOAT: uint32;
  /** @range 6407 6407 */
  readonly RGB: uint32;
  /** @range 6408 6408 */
  readonly RGBA: uint32;
  /** @range 34962 34962 */
  readonly ARRAY_BUFFER: uint32;
  /** @range 34963 34963 */
  readonly ELEMENT_ARRAY_BUFFER: uint32;
  /** @range 16384 16384 */
  readonly COLOR_BUFFER_BIT: uint32;
  /** @range 256 256 */
  readonly DEPTH_BUFFER_BIT: uint32;
  /** @range 1024 1024 */
  readonly STENCIL_BUFFER_BIT: uint32;
  /** @range 0 0 */
  readonly NO_ERROR: uint32;
  /** @range 512 512 */
  readonly NEVER: uint32;
  /** @range 513 513 */
  readonly LESS: uint32;
  /** @range 514 514 */
  readonly EQUAL: uint32;
  /** @range 515 515 */
  readonly LEQUAL: uint32;
  /** @range 516 516 */
  readonly GREATER: uint32;
  /** @range 517 517 */
  readonly NOTEQUAL: uint32;
  /** @range 518 518 */
  readonly GEQUAL: uint32;
  /** @range 519 519 */
  readonly ALWAYS: uint32;
  /** @range 1028 1028 */
  readonly FRONT: uint32;
  /** @range 1029 1029 */
  readonly BACK: uint32;
  /** @range 1032 1032 */
  readonly FRONT_AND_BACK: uint32;
  /** @range 2304 2304 */
  readonly CW: uint32;
  /** @range 2305 2305 */
  readonly CCW: uint32;

  /** @requires this.NEVER <= func && func <= this.ALWAYS */
  depthFunc(func: int): void;

  /** @requires mode === this.FRONT || mode === this.BACK || mode === this.FRONT_AND_BACK */
  cullFace(mode: int): void;

  /** @requires mode === this.CW || mode === this.CCW */
  frontFace(mode: int): void;

  /**
   * @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT
   */
  clear(mask: int): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  viewport(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  scissor(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   */
  drawArrays(mode: int, first: NonNegativeInteger, count: NonNegativeInteger): void;
}

interface WebGL2RenderingContext {
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferWidth: uint32;
  /** @range 0 Int32.MAX_VALUE */
  readonly drawingBufferHeight: uint32;
  /** @range 0 0 */
  readonly POINTS: uint32;
  /** @range 1 1 */
  readonly LINES: uint32;
  /** @range 2 2 */
  readonly LINE_LOOP: uint32;
  /** @range 3 3 */
  readonly LINE_STRIP: uint32;
  /** @range 4 4 */
  readonly TRIANGLES: uint32;
  /** @range 5 5 */
  readonly TRIANGLE_STRIP: uint32;
  /** @range 6 6 */
  readonly TRIANGLE_FAN: uint32;
  /** @range 5120 5120 */
  readonly BYTE: uint32;
  /** @range 5121 5121 */
  readonly UNSIGNED_BYTE: uint32;
  /** @range 5122 5122 */
  readonly SHORT: uint32;
  /** @range 5123 5123 */
  readonly UNSIGNED_SHORT: uint32;
  /** @range 5124 5124 */
  readonly INT: uint32;
  /** @range 5125 5125 */
  readonly UNSIGNED_INT: uint32;
  /** @range 5126 5126 */
  readonly FLOAT: uint32;
  /** @range 6407 6407 */
  readonly RGB: uint32;
  /** @range 6408 6408 */
  readonly RGBA: uint32;
  /** @range 34962 34962 */
  readonly ARRAY_BUFFER: uint32;
  /** @range 34963 34963 */
  readonly ELEMENT_ARRAY_BUFFER: uint32;
  /** @range 16384 16384 */
  readonly COLOR_BUFFER_BIT: uint32;
  /** @range 256 256 */
  readonly DEPTH_BUFFER_BIT: uint32;
  /** @range 1024 1024 */
  readonly STENCIL_BUFFER_BIT: uint32;
  /** @range 0 0 */
  readonly NO_ERROR: uint32;
  /** @range 512 512 */
  readonly NEVER: uint32;
  /** @range 513 513 */
  readonly LESS: uint32;
  /** @range 514 514 */
  readonly EQUAL: uint32;
  /** @range 515 515 */
  readonly LEQUAL: uint32;
  /** @range 516 516 */
  readonly GREATER: uint32;
  /** @range 517 517 */
  readonly NOTEQUAL: uint32;
  /** @range 518 518 */
  readonly GEQUAL: uint32;
  /** @range 519 519 */
  readonly ALWAYS: uint32;
  /** @range 1028 1028 */
  readonly FRONT: uint32;
  /** @range 1029 1029 */
  readonly BACK: uint32;
  /** @range 1032 1032 */
  readonly FRONT_AND_BACK: uint32;
  /** @range 2304 2304 */
  readonly CW: uint32;
  /** @range 2305 2305 */
  readonly CCW: uint32;

  /** @requires this.NEVER <= func && func <= this.ALWAYS */
  depthFunc(func: int): void;

  /** @requires mode === this.FRONT || mode === this.BACK || mode === this.FRONT_AND_BACK */
  cullFace(mode: int): void;

  /** @requires mode === this.CW || mode === this.CCW */
  frontFace(mode: int): void;

  /**
   * @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT
   */
  clear(mask: int): void;
  /** @range 5131 5131 */
  readonly HALF_FLOAT: uint32;
  /** @range 6403 6403 */
  readonly RED: uint32;
  /** @range 33319 33319 */
  readonly RG: uint32;
  /** @range 35345 35345 */
  readonly UNIFORM_BUFFER: uint32;
  /** @range Uint32.MAX_VALUE Uint32.MAX_VALUE */
  readonly INVALID_INDEX: uint32;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  viewport(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires Int32.MIN_VALUE <= x && x <= Int32.MAX_VALUE
   * @requires Int32.MIN_VALUE <= y && y <= Int32.MAX_VALUE
   * @requires width <= Int32.MAX_VALUE
   * @requires height <= Int32.MAX_VALUE
   */
  scissor(x: int, y: int, width: NonNegativeInteger, height: NonNegativeInteger): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   */
  drawArrays(mode: int, first: NonNegativeInteger, count: NonNegativeInteger): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires first <= Int32.MAX_VALUE
   * @requires count <= Int32.MAX_VALUE
   * @requires instanceCount <= Int32.MAX_VALUE
   */
  drawArraysInstanced(
    mode: int,
    first: NonNegativeInteger,
    count: NonNegativeInteger,
    instanceCount: NonNegativeInteger,
  ): void;
}

interface WebGLActiveInfo {
  /** @range 0 Int32.MAX_VALUE */
  readonly size: uint32;
  readonly type: uint32;
}

interface WebGLShaderPrecisionFormat {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly rangeMin: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly rangeMax: int;
  /** @range 0 Int32.MAX_VALUE */
  readonly precision: uint32;
}
