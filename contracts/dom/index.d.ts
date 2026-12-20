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
