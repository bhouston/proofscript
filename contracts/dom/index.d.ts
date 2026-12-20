// DOM tree positions and collection sizes. Live values must stay stable during the call.
interface Document {
  /** @range 0 4294967295 */
  readonly childElementCount: number;
}

interface DocumentFragment {
  /** @range 0 4294967295 */
  readonly childElementCount: number;
}

interface Element {
  /** @range 0 4294967295 */
  readonly childElementCount: number;

  /** @range -2147483648 2147483647 */
  readonly clientWidth: number;
  /** @range -2147483648 2147483647 */
  readonly clientHeight: number;
  /** @range -2147483648 2147483647 */
  readonly clientLeft: number;
  /** @range -2147483648 2147483647 */
  readonly clientTop: number;
  /** @range -2147483648 2147483647 */
  readonly scrollWidth: number;
  /** @range -2147483648 2147483647 */
  readonly scrollHeight: number;
}

interface HTMLElement {
  /** @range 0 4294967295 */
  readonly childElementCount: number;

  /** @range -2147483648 2147483647 */
  readonly clientWidth: number;
  /** @range -2147483648 2147483647 */
  readonly clientHeight: number;
  /** @range -2147483648 2147483647 */
  readonly clientLeft: number;
  /** @range -2147483648 2147483647 */
  readonly clientTop: number;
  /** @range -2147483648 2147483647 */
  readonly scrollWidth: number;
  /** @range -2147483648 2147483647 */
  readonly scrollHeight: number;

  /** @range -2147483648 2147483647 */
  readonly offsetWidth: number;
  /** @range -2147483648 2147483647 */
  readonly offsetHeight: number;
  /** @range -2147483648 2147483647 */
  readonly offsetLeft: number;
  /** @range -2147483648 2147483647 */
  readonly offsetTop: number;
}

interface CharacterData {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface Text {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface DOMTokenList {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface NamedNodeMap {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface Storage {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface History {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface FileList {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface Range {
  /** @range 0 4294967295 */
  readonly startOffset: number;
  /** @range 0 4294967295 */
  readonly endOffset: number;
}

interface StaticRange {
  /** @range 0 4294967295 */
  readonly startOffset: number;
  /** @range 0 4294967295 */
  readonly endOffset: number;
}

interface URLSearchParams {
  /** @range 0 4294967295 */
  readonly size: number;
}

interface Window {
  /** @range -2147483648 2147483647 */
  readonly innerWidth: number;
  /** @range -2147483648 2147483647 */
  readonly innerHeight: number;
  /** @range -2147483648 2147483647 */
  readonly outerWidth: number;
  /** @range -2147483648 2147483647 */
  readonly outerHeight: number;
  /** @range -2147483648 2147483647 */
  readonly screenX: number;
  /** @range -2147483648 2147483647 */
  readonly screenY: number;
  /** @range 0 4294967295 */
  readonly length: number;
}

interface Screen {
  /** @range -2147483648 2147483647 */
  readonly width: number;
  /** @range -2147483648 2147483647 */
  readonly height: number;
  /** @range -2147483648 2147483647 */
  readonly availWidth: number;
  /** @range -2147483648 2147483647 */
  readonly availHeight: number;
  /** @range 0 4294967295 */
  readonly colorDepth: number;
  /** @range 0 4294967295 */
  readonly pixelDepth: number;
}

// 64-bit fields are restricted to JavaScript safe integers.
interface Blob {
  /** @range 0 9007199254740991 */
  readonly size: number;
}

interface File {
  /** @range 0 9007199254740991 */
  readonly size: number;
  /** @range -9007199254740991 9007199254740991 */
  readonly lastModified: number;
}

interface WebSocket {
  /** @range 0 3 */
  readonly readyState: number;
  /** @range 0 9007199254740991 */
  readonly bufferedAmount: number;
}

interface OffscreenCanvas {
  /** @range 0 9007199254740991 */
  readonly width: number;
  /** @range 0 9007199254740991 */
  readonly height: number;
}

interface CanvasRenderingContext2D {
  /** @requires radius >= 0 */
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise: boolean,
  ): void;
}

interface OffscreenCanvasRenderingContext2D {
  /** @requires radius >= 0 */
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise: boolean,
  ): void;
}

interface Path2D {
  /** @requires radius >= 0 */
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise: boolean,
  ): void;
}

interface HTMLCanvasElement {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
}

interface ImageData {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
}

interface ImageBitmap {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
}

interface HTMLImageElement {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
  /** @range 0 4294967295 */
  readonly naturalWidth: number;
  /** @range 0 4294967295 */
  readonly naturalHeight: number;
}

interface HTMLVideoElement {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
  /** @range 0 4294967295 */
  readonly videoWidth: number;
  /** @range 0 4294967295 */
  readonly videoHeight: number;
}

interface WebGLRenderingContext {
  /** @range 0 2147483647 */
  readonly drawingBufferWidth: number;
  /** @range 0 2147483647 */
  readonly drawingBufferHeight: number;
  /** @range 0 0 */
  readonly POINTS: number;
  /** @range 1 1 */
  readonly LINES: number;
  /** @range 2 2 */
  readonly LINE_LOOP: number;
  /** @range 3 3 */
  readonly LINE_STRIP: number;
  /** @range 4 4 */
  readonly TRIANGLES: number;
  /** @range 5 5 */
  readonly TRIANGLE_STRIP: number;
  /** @range 6 6 */
  readonly TRIANGLE_FAN: number;
  /** @range 5120 5120 */
  readonly BYTE: number;
  /** @range 5121 5121 */
  readonly UNSIGNED_BYTE: number;
  /** @range 5122 5122 */
  readonly SHORT: number;
  /** @range 5123 5123 */
  readonly UNSIGNED_SHORT: number;
  /** @range 5124 5124 */
  readonly INT: number;
  /** @range 5125 5125 */
  readonly UNSIGNED_INT: number;
  /** @range 5126 5126 */
  readonly FLOAT: number;
  /** @range 6407 6407 */
  readonly RGB: number;
  /** @range 6408 6408 */
  readonly RGBA: number;
  /** @range 34962 34962 */
  readonly ARRAY_BUFFER: number;
  /** @range 34963 34963 */
  readonly ELEMENT_ARRAY_BUFFER: number;
  /** @range 16384 16384 */
  readonly COLOR_BUFFER_BIT: number;
  /** @range 256 256 */
  readonly DEPTH_BUFFER_BIT: number;
  /** @range 1024 1024 */
  readonly STENCIL_BUFFER_BIT: number;
  /** @range 0 0 */
  readonly NO_ERROR: number;
  /** @range 512 512 */
  readonly NEVER: number;
  /** @range 513 513 */
  readonly LESS: number;
  /** @range 514 514 */
  readonly EQUAL: number;
  /** @range 515 515 */
  readonly LEQUAL: number;
  /** @range 516 516 */
  readonly GREATER: number;
  /** @range 517 517 */
  readonly NOTEQUAL: number;
  /** @range 518 518 */
  readonly GEQUAL: number;
  /** @range 519 519 */
  readonly ALWAYS: number;
  /** @range 1028 1028 */
  readonly FRONT: number;
  /** @range 1029 1029 */
  readonly BACK: number;
  /** @range 1032 1032 */
  readonly FRONT_AND_BACK: number;
  /** @range 2304 2304 */
  readonly CW: number;
  /** @range 2305 2305 */
  readonly CCW: number;

  /** @requires this.NEVER <= func && func <= this.ALWAYS */
  depthFunc(func: number): void;

  /** @requires mode === this.FRONT || mode === this.BACK || mode === this.FRONT_AND_BACK */
  cullFace(mode: number): void;

  /** @requires mode === this.CW || mode === this.CCW */
  frontFace(mode: number): void;

  /**
   * @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT
   */
  clear(mask: number): void;

  /**
   * @requires -2147483648 <= x && x <= 2147483647
   * @requires -2147483648 <= y && y <= 2147483647
   * @requires 0 <= width && width <= 2147483647
   * @requires 0 <= height && height <= 2147483647
   */
  viewport(x: number, y: number, width: number, height: number): void;

  /**
   * @requires -2147483648 <= x && x <= 2147483647
   * @requires -2147483648 <= y && y <= 2147483647
   * @requires 0 <= width && width <= 2147483647
   * @requires 0 <= height && height <= 2147483647
   */
  scissor(x: number, y: number, width: number, height: number): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires 0 <= first && first <= 2147483647
   * @requires 0 <= count && count <= 2147483647
   */
  drawArrays(mode: number, first: number, count: number): void;
}

interface WebGL2RenderingContext {
  /** @range 0 2147483647 */
  readonly drawingBufferWidth: number;
  /** @range 0 2147483647 */
  readonly drawingBufferHeight: number;
  /** @range 0 0 */
  readonly POINTS: number;
  /** @range 1 1 */
  readonly LINES: number;
  /** @range 2 2 */
  readonly LINE_LOOP: number;
  /** @range 3 3 */
  readonly LINE_STRIP: number;
  /** @range 4 4 */
  readonly TRIANGLES: number;
  /** @range 5 5 */
  readonly TRIANGLE_STRIP: number;
  /** @range 6 6 */
  readonly TRIANGLE_FAN: number;
  /** @range 5120 5120 */
  readonly BYTE: number;
  /** @range 5121 5121 */
  readonly UNSIGNED_BYTE: number;
  /** @range 5122 5122 */
  readonly SHORT: number;
  /** @range 5123 5123 */
  readonly UNSIGNED_SHORT: number;
  /** @range 5124 5124 */
  readonly INT: number;
  /** @range 5125 5125 */
  readonly UNSIGNED_INT: number;
  /** @range 5126 5126 */
  readonly FLOAT: number;
  /** @range 6407 6407 */
  readonly RGB: number;
  /** @range 6408 6408 */
  readonly RGBA: number;
  /** @range 34962 34962 */
  readonly ARRAY_BUFFER: number;
  /** @range 34963 34963 */
  readonly ELEMENT_ARRAY_BUFFER: number;
  /** @range 16384 16384 */
  readonly COLOR_BUFFER_BIT: number;
  /** @range 256 256 */
  readonly DEPTH_BUFFER_BIT: number;
  /** @range 1024 1024 */
  readonly STENCIL_BUFFER_BIT: number;
  /** @range 0 0 */
  readonly NO_ERROR: number;
  /** @range 512 512 */
  readonly NEVER: number;
  /** @range 513 513 */
  readonly LESS: number;
  /** @range 514 514 */
  readonly EQUAL: number;
  /** @range 515 515 */
  readonly LEQUAL: number;
  /** @range 516 516 */
  readonly GREATER: number;
  /** @range 517 517 */
  readonly NOTEQUAL: number;
  /** @range 518 518 */
  readonly GEQUAL: number;
  /** @range 519 519 */
  readonly ALWAYS: number;
  /** @range 1028 1028 */
  readonly FRONT: number;
  /** @range 1029 1029 */
  readonly BACK: number;
  /** @range 1032 1032 */
  readonly FRONT_AND_BACK: number;
  /** @range 2304 2304 */
  readonly CW: number;
  /** @range 2305 2305 */
  readonly CCW: number;

  /** @requires this.NEVER <= func && func <= this.ALWAYS */
  depthFunc(func: number): void;

  /** @requires mode === this.FRONT || mode === this.BACK || mode === this.FRONT_AND_BACK */
  cullFace(mode: number): void;

  /** @requires mode === this.CW || mode === this.CCW */
  frontFace(mode: number): void;

  /**
   * @requires mask === 0 || mask === this.COLOR_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT || mask === this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT || mask === this.COLOR_BUFFER_BIT + this.DEPTH_BUFFER_BIT + this.STENCIL_BUFFER_BIT
   */
  clear(mask: number): void;
  /** @range 5131 5131 */
  readonly HALF_FLOAT: number;
  /** @range 6403 6403 */
  readonly RED: number;
  /** @range 33319 33319 */
  readonly RG: number;
  /** @range 35345 35345 */
  readonly UNIFORM_BUFFER: number;
  /** @range 4294967295 4294967295 */
  readonly INVALID_INDEX: number;

  /**
   * @requires -2147483648 <= x && x <= 2147483647
   * @requires -2147483648 <= y && y <= 2147483647
   * @requires 0 <= width && width <= 2147483647
   * @requires 0 <= height && height <= 2147483647
   */
  viewport(x: number, y: number, width: number, height: number): void;

  /**
   * @requires -2147483648 <= x && x <= 2147483647
   * @requires -2147483648 <= y && y <= 2147483647
   * @requires 0 <= width && width <= 2147483647
   * @requires 0 <= height && height <= 2147483647
   */
  scissor(x: number, y: number, width: number, height: number): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires 0 <= first && first <= 2147483647
   * @requires 0 <= count && count <= 2147483647
   */
  drawArrays(mode: number, first: number, count: number): void;

  /**
   * @requires mode === this.POINTS || mode === this.LINES || mode === this.LINE_LOOP || mode === this.LINE_STRIP || mode === this.TRIANGLES || mode === this.TRIANGLE_STRIP || mode === this.TRIANGLE_FAN
   * @requires 0 <= first && first <= 2147483647
   * @requires 0 <= count && count <= 2147483647
   * @requires 0 <= instanceCount && instanceCount <= 2147483647
   */
  drawArraysInstanced(mode: number, first: number, count: number, instanceCount: number): void;
}

interface WebGLActiveInfo {
  /** @range 0 2147483647 */
  readonly size: number;
  /** @range 0 4294967295 */
  readonly type: number;
}

interface WebGLShaderPrecisionFormat {
  /** @range -2147483648 2147483647 */
  readonly rangeMin: number;
  /** @range -2147483648 2147483647 */
  readonly rangeMax: number;
  /** @range 0 2147483647 */
  readonly precision: number;
}

interface NodeList {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface HTMLCollection {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface Response {
  /** @range 0 65535 */
  readonly status: number;
}

interface XMLHttpRequest {
  /** @range 0 65535 */
  readonly status: number;
  /** @range 0 4 */
  readonly readyState: number;
}

// WebGPU 64-bit sizes and source locations must fit in a JavaScript safe integer.
interface GPUBuffer {
  /** @range 0 9007199254740991 */
  readonly size: number;
  /** @range 0 4294967295 */
  readonly usage: number;
}

interface GPUTexture {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
  /** @range 0 4294967295 */
  readonly depthOrArrayLayers: number;
  /** @range 0 4294967295 */
  readonly mipLevelCount: number;
  /** @range 0 4294967295 */
  readonly sampleCount: number;
  /** @range 0 4294967295 */
  readonly usage: number;
}

interface GPUQuerySet {
  /** @range 0 4294967295 */
  readonly count: number;
}

interface GPUCompilationMessage {
  /** @range 0 9007199254740991 */
  readonly lineNum: number;
  /** @range 0 9007199254740991 */
  readonly linePos: number;
  /** @range 0 9007199254740991 */
  readonly offset: number;
  /** @range 0 9007199254740991 */
  readonly length: number;
}

interface GPUAdapterInfo {
  /** @range 0 4294967295 */
  readonly subgroupMinSize: number;
  /** @range 0 4294967295 */
  readonly subgroupMaxSize: number;
}

interface GPUSupportedLimits {
  /** @range 0 4294967295 */
  readonly maxTextureDimension1D: number;
  /** @range 0 4294967295 */
  readonly maxTextureDimension2D: number;
  /** @range 0 4294967295 */
  readonly maxTextureDimension3D: number;
  /** @range 0 4294967295 */
  readonly maxTextureArrayLayers: number;
  /** @range 0 4294967295 */
  readonly maxBindGroups: number;
  /** @range 0 4294967295 */
  readonly maxBindGroupsPlusVertexBuffers: number;
  /** @range 0 4294967295 */
  readonly maxImmediateSize: number;
  /** @range 0 4294967295 */
  readonly maxBindingsPerBindGroup: number;
  /** @range 0 4294967295 */
  readonly maxDynamicUniformBuffersPerPipelineLayout: number;
  /** @range 0 4294967295 */
  readonly maxDynamicStorageBuffersPerPipelineLayout: number;
  /** @range 0 4294967295 */
  readonly maxSampledTexturesPerShaderStage: number;
  /** @range 0 4294967295 */
  readonly maxSamplersPerShaderStage: number;
  /** @range 0 4294967295 */
  readonly maxStorageBuffersPerShaderStage: number;
  /** @range 0 4294967295 */
  readonly maxStorageBuffersInVertexStage: number;
  /** @range 0 4294967295 */
  readonly maxStorageBuffersInFragmentStage: number;
  /** @range 0 4294967295 */
  readonly maxStorageTexturesPerShaderStage: number;
  /** @range 0 4294967295 */
  readonly maxStorageTexturesInVertexStage: number;
  /** @range 0 4294967295 */
  readonly maxStorageTexturesInFragmentStage: number;
  /** @range 0 4294967295 */
  readonly maxUniformBuffersPerShaderStage: number;
  /** @range 0 9007199254740991 */
  readonly maxUniformBufferBindingSize: number;
  /** @range 0 9007199254740991 */
  readonly maxStorageBufferBindingSize: number;
  /** @range 0 4294967295 */
  readonly minUniformBufferOffsetAlignment: number;
  /** @range 0 4294967295 */
  readonly minStorageBufferOffsetAlignment: number;
  /** @range 0 4294967295 */
  readonly maxVertexBuffers: number;
  /** @range 0 9007199254740991 */
  readonly maxBufferSize: number;
  /** @range 0 4294967295 */
  readonly maxVertexAttributes: number;
  /** @range 0 4294967295 */
  readonly maxVertexBufferArrayStride: number;
  /** @range 0 4294967295 */
  readonly maxInterStageShaderVariables: number;
  /** @range 0 4294967295 */
  readonly maxColorAttachments: number;
  /** @range 0 4294967295 */
  readonly maxColorAttachmentBytesPerSample: number;
  /** @range 0 4294967295 */
  readonly maxComputeWorkgroupStorageSize: number;
  /** @range 0 4294967295 */
  readonly maxComputeInvocationsPerWorkgroup: number;
  /** @range 0 4294967295 */
  readonly maxComputeWorkgroupSizeX: number;
  /** @range 0 4294967295 */
  readonly maxComputeWorkgroupSizeY: number;
  /** @range 0 4294967295 */
  readonly maxComputeWorkgroupSizeZ: number;
  /** @range 0 4294967295 */
  readonly maxComputeWorkgroupsPerDimension: number;
}

// Use the portable maxComputeWorkgroupsPerDimension limit.
interface GPUComputePassEncoder {
  /**
   * @requires 0 <= x && x <= 65535
   * @requires 0 <= y && y <= 65535
   * @requires 0 <= z && z <= 65535
   */
  dispatchWorkgroups(x: number, y: number, z: number): void;
}

// Only argument representability is checked. Attachment and buffer bounds depend on encoder state.
interface GPURenderPassEncoder {
  /**
   * @requires 0 <= x && x <= 4294967295
   * @requires 0 <= y && y <= 4294967295
   * @requires 0 <= width && width <= 4294967295
   * @requires 0 <= height && height <= 4294967295
   */
  setScissorRect(x: number, y: number, width: number, height: number): void;

  /** @requires 0 <= reference && reference <= 4294967295 */
  setStencilReference(reference: number): void;

  /**
   * @requires 0 <= vertexCount && vertexCount <= 4294967295
   * @requires 0 <= instanceCount && instanceCount <= 4294967295
   * @requires 0 <= firstVertex && firstVertex <= 4294967295
   * @requires 0 <= firstInstance && firstInstance <= 4294967295
   */
  draw(vertexCount: number, instanceCount: number, firstVertex: number, firstInstance: number): void;

  /**
   * @requires 0 <= indexCount && indexCount <= 4294967295
   * @requires 0 <= instanceCount && instanceCount <= 4294967295
   * @requires 0 <= firstIndex && firstIndex <= 4294967295
   * @requires -2147483648 <= baseVertex && baseVertex <= 2147483647
   * @requires 0 <= firstInstance && firstInstance <= 4294967295
   */
  drawIndexed(
    indexCount: number,
    instanceCount: number,
    firstIndex: number,
    baseVertex: number,
    firstInstance: number,
  ): void;
}

interface GPURenderBundleEncoder {
  /**
   * @requires 0 <= vertexCount && vertexCount <= 4294967295
   * @requires 0 <= instanceCount && instanceCount <= 4294967295
   * @requires 0 <= firstVertex && firstVertex <= 4294967295
   * @requires 0 <= firstInstance && firstInstance <= 4294967295
   */
  draw(vertexCount: number, instanceCount: number, firstVertex: number, firstInstance: number): void;

  /**
   * @requires 0 <= indexCount && indexCount <= 4294967295
   * @requires 0 <= instanceCount && instanceCount <= 4294967295
   * @requires 0 <= firstIndex && firstIndex <= 4294967295
   * @requires -2147483648 <= baseVertex && baseVertex <= 2147483647
   * @requires 0 <= firstInstance && firstInstance <= 4294967295
   */
  drawIndexed(
    indexCount: number,
    instanceCount: number,
    firstIndex: number,
    baseVertex: number,
    firstInstance: number,
  ): void;
}
