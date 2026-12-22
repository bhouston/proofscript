// Lengths and high water marks count bytes, or objects in object mode.
interface Readable {
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
}

interface Writable {
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
  readonly writableCorked: NonNegativeInteger;
}

interface Duplex {
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
  readonly writableCorked: NonNegativeInteger;
}
