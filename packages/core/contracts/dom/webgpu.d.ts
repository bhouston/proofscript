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
