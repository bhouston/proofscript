// DOM tree positions and collection sizes. Live values must stay stable during the call.
interface Document {
  readonly childElementCount: uint32;
}

interface DocumentFragment {
  readonly childElementCount: uint32;
}

interface Element {
  readonly childElementCount: uint32;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
}

interface HTMLElement {
  readonly childElementCount: uint32;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
}

interface CharacterData {
  readonly length: uint32;
}

interface Text {
  readonly length: uint32;
}

interface DOMTokenList {
  readonly length: uint32;
}

interface NamedNodeMap {
  readonly length: uint32;
}

interface Storage {
  readonly length: uint32;
}

interface History {
  readonly length: uint32;
}

interface FileList {
  readonly length: uint32;
}

interface Range {
  readonly startOffset: uint32;
  readonly endOffset: uint32;
}

interface StaticRange {
  readonly startOffset: uint32;
  readonly endOffset: uint32;
}

interface URLSearchParams {
  readonly size: uint32;
}

interface Window {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly innerWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly innerHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly outerWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly outerHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenX: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenY: int;
  readonly length: uint32;
}

interface Screen {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly width: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly height: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly availWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly availHeight: int;
  readonly colorDepth: uint32;
  readonly pixelDepth: uint32;
}

// 64-bit fields are restricted to JavaScript safe integers.
interface Blob {
  readonly size: NonNegativeInteger;
}

interface File {
  readonly size: NonNegativeInteger;
  readonly lastModified: int;
}

interface WebSocket {
  /** @range 0 3 */
  readonly readyState: uint32;
  readonly bufferedAmount: NonNegativeInteger;
}

interface OffscreenCanvas {
  readonly width: NonNegativeInteger;
  readonly height: NonNegativeInteger;
}

interface CanvasRenderingContext2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise: boolean,
  ): void;
}

interface OffscreenCanvasRenderingContext2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise: boolean,
  ): void;
}

interface Path2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise: boolean,
  ): void;
}

interface HTMLCanvasElement {
  readonly width: uint32;
  readonly height: uint32;
}

interface ImageData {
  readonly width: uint32;
  readonly height: uint32;
}

interface ImageBitmap {
  readonly width: uint32;
  readonly height: uint32;
}

interface HTMLImageElement {
  readonly width: uint32;
  readonly height: uint32;
  readonly naturalWidth: uint32;
  readonly naturalHeight: uint32;
}

interface HTMLVideoElement {
  readonly width: uint32;
  readonly height: uint32;
  readonly videoWidth: uint32;
  readonly videoHeight: uint32;
}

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

interface NodeList {
  readonly length: uint32;
}

interface HTMLCollection {
  readonly length: uint32;
}

interface Response {
  /** @range 0 Uint16.MAX_VALUE */
  readonly status: uint32;
}

interface XMLHttpRequest {
  /** @range 0 Uint16.MAX_VALUE */
  readonly status: uint32;
  /** @range 0 4 */
  readonly readyState: uint32;
}

// WebGPU 64-bit sizes and source locations must fit in a JavaScript safe integer.
interface GPUBuffer {
  readonly size: NonNegativeInteger;
  readonly usage: uint32;
}

interface GPUTexture {
  readonly width: uint32;
  readonly height: uint32;
  readonly depthOrArrayLayers: uint32;
  readonly mipLevelCount: uint32;
  readonly sampleCount: uint32;
  readonly usage: uint32;
}

interface GPUQuerySet {
  readonly count: uint32;
}

interface GPUCompilationMessage {
  readonly lineNum: NonNegativeInteger;
  readonly linePos: NonNegativeInteger;
  readonly offset: NonNegativeInteger;
  readonly length: NonNegativeInteger;
}

interface GPUAdapterInfo {
  readonly subgroupMinSize: uint32;
  readonly subgroupMaxSize: uint32;
}

interface GPUSupportedLimits {
  readonly maxTextureDimension1D: uint32;
  readonly maxTextureDimension2D: uint32;
  readonly maxTextureDimension3D: uint32;
  readonly maxTextureArrayLayers: uint32;
  readonly maxBindGroups: uint32;
  readonly maxBindGroupsPlusVertexBuffers: uint32;
  readonly maxImmediateSize: uint32;
  readonly maxBindingsPerBindGroup: uint32;
  readonly maxDynamicUniformBuffersPerPipelineLayout: uint32;
  readonly maxDynamicStorageBuffersPerPipelineLayout: uint32;
  readonly maxSampledTexturesPerShaderStage: uint32;
  readonly maxSamplersPerShaderStage: uint32;
  readonly maxStorageBuffersPerShaderStage: uint32;
  readonly maxStorageBuffersInVertexStage: uint32;
  readonly maxStorageBuffersInFragmentStage: uint32;
  readonly maxStorageTexturesPerShaderStage: uint32;
  readonly maxStorageTexturesInVertexStage: uint32;
  readonly maxStorageTexturesInFragmentStage: uint32;
  readonly maxUniformBuffersPerShaderStage: uint32;
  readonly maxUniformBufferBindingSize: NonNegativeInteger;
  readonly maxStorageBufferBindingSize: NonNegativeInteger;
  readonly minUniformBufferOffsetAlignment: uint32;
  readonly minStorageBufferOffsetAlignment: uint32;
  readonly maxVertexBuffers: uint32;
  readonly maxBufferSize: NonNegativeInteger;
  readonly maxVertexAttributes: uint32;
  readonly maxVertexBufferArrayStride: uint32;
  readonly maxInterStageShaderVariables: uint32;
  readonly maxColorAttachments: uint32;
  readonly maxColorAttachmentBytesPerSample: uint32;
  readonly maxComputeWorkgroupStorageSize: uint32;
  readonly maxComputeInvocationsPerWorkgroup: uint32;
  readonly maxComputeWorkgroupSizeX: uint32;
  readonly maxComputeWorkgroupSizeY: uint32;
  readonly maxComputeWorkgroupSizeZ: uint32;
  readonly maxComputeWorkgroupsPerDimension: uint32;
}

// Use the portable maxComputeWorkgroupsPerDimension limit.
interface GPUComputePassEncoder {
  /**
   * @requires x <= Uint16.MAX_VALUE
   * @requires y <= Uint16.MAX_VALUE
   * @requires z <= Uint16.MAX_VALUE
   */
  dispatchWorkgroups(x: NonNegativeInteger, y: NonNegativeInteger, z: NonNegativeInteger): void;
}

// Only argument representability is checked. Attachment and buffer bounds depend on encoder state.
interface GPURenderPassEncoder {
  setScissorRect(x: uint32, y: uint32, width: uint32, height: uint32): void;

  setStencilReference(reference: uint32): void;

  draw(vertexCount: uint32, instanceCount: uint32, firstVertex: uint32, firstInstance: uint32): void;

  /**
   * @requires Int32.MIN_VALUE <= baseVertex && baseVertex <= Int32.MAX_VALUE
   */
  drawIndexed(
    indexCount: uint32,
    instanceCount: uint32,
    firstIndex: uint32,
    baseVertex: int,
    firstInstance: uint32,
  ): void;
}

interface GPURenderBundleEncoder {
  draw(vertexCount: uint32, instanceCount: uint32, firstVertex: uint32, firstInstance: uint32): void;

  /**
   * @requires Int32.MIN_VALUE <= baseVertex && baseVertex <= Int32.MAX_VALUE
   */
  drawIndexed(
    indexCount: uint32,
    instanceCount: uint32,
    firstIndex: uint32,
    baseVertex: int,
    firstInstance: uint32,
  ): void;
}
