interface ArrayBuffer {
  readonly byteLength: NonNegativeInteger;
}

interface SharedArrayBuffer {
  readonly byteLength: NonNegativeInteger;
}

interface ArrayBufferView {
  readonly byteLength: NonNegativeInteger;
  readonly byteOffset: NonNegativeInteger;
}
