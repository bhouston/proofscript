// Executable reference semantics for aligned, homogeneous fixed-length
// views. Use one store per backing buffer. Positions in the store are bytes.
const formats = {
  Float32: { bytes: 4, signed: true },
  Float64: { bytes: 8, signed: true },
  Int8: { bytes: 1, signed: true },
  Uint8: { bytes: 1, signed: false },
  Int16: { bytes: 2, signed: true },
  Uint16: { bytes: 2, signed: false },
  Int32: { bytes: 4, signed: true },
  Uint32: { bytes: 4, signed: false },
};
export type ViewFormat = keyof typeof formats;

function checkRange(start: number, count: number, limit: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) || start < 0 || count < 0 || start + count > limit)
    throw new RangeError('Invalid typed view range');
}

export class TypedStore {
  readonly bytes: number;
  readonly #cells = new Map<number, number>();
  constructor(
    readonly format: ViewFormat,
    readonly byteLength: number,
  ) {
    if (!Object.hasOwn(formats, format)) throw new Error('Unsupported typed view format');
    this.bytes = formats[format].bytes;
    checkRange(0, byteLength, Number.MAX_SAFE_INTEGER);
    if (byteLength % this.bytes) throw new RangeError('Unaligned store');
  }
  view(byteOffset = 0, length = (this.byteLength - byteOffset) / this.bytes) {
    return new TypedView(this, byteOffset, length);
  }
  read(byte: number) {
    checkRange(byte, this.bytes, this.byteLength);
    if (byte % this.bytes) throw new RangeError('Unaligned read');
    return this.#cells.get(byte) ?? 0;
  }
  write(byte: number, value: number, normalized = false) {
    checkRange(byte, this.bytes, this.byteLength);
    if (byte % this.bytes) throw new RangeError('Unaligned write');
    if (this.format === 'Float32') value = Math.fround(value);
    else if (this.format !== 'Float64') {
      const { signed } = formats[this.format];
      const modulus = 2 ** (8 * this.bytes);
      const limit = signed ? modulus / 2 : modulus;
      if (normalized) {
        if (!Number.isFinite(value) || value < (signed ? -1 : 0) || value > 1)
          throw new RangeError('Invalid normalized value');
        value = Math.round(value * (limit - 1));
      }
      value = Number.isFinite(value) ? ((Math.trunc(value) % modulus) + modulus) % modulus : 0;
      if (value >= limit) value -= modulus;
    }
    this.#cells.set(byte, value);
  }
}

export class TypedView {
  constructor(
    readonly buffer: TypedStore,
    readonly byteOffset: number,
    readonly length: number,
  ) {
    checkRange(byteOffset, length * buffer.bytes, buffer.byteLength);
    if (byteOffset % buffer.bytes || !Number.isSafeInteger(length)) throw new RangeError('Invalid typed view layout');
  }
  private address(index: number) {
    checkRange(index, 1, this.length);
    return this.byteOffset + this.buffer.bytes * index;
  }
  get(index: number) {
    return this.buffer.read(this.address(index));
  }
  put(index: number, value: number, normalized = false) {
    this.buffer.write(this.address(index), value, normalized);
  }
  subarray(begin: number, end = this.length) {
    checkRange(begin, end - begin, this.length);
    return this.buffer.view(this.byteOffset + begin * this.buffer.bytes, end - begin);
  }
  slice(begin = 0, end = this.length) {
    const source = this.subarray(begin, end);
    const copy = new TypedStore(this.buffer.format, source.length * this.buffer.bytes).view();
    copy.set(source);
    return copy;
  }
  set(source: TypedView, offset = 0) {
    if (source.buffer.format !== this.buffer.format) throw new Error('Mixed-format copies unsupported');
    checkRange(offset, source.length, this.length);
    // Read the full source from entry state before any overlapping writes.
    const snapshot = Array.from({ length: source.length }, (_, i) => source.get(i));
    snapshot.forEach((value, i) => this.put(offset + i, value));
  }
}
