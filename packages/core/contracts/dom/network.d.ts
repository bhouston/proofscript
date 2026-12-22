interface FileList {
  readonly length: uint32;
}

interface URLSearchParams {
  readonly size: uint32;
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
