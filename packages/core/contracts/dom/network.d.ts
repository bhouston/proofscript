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

  /** @range 0 0 */
  readonly CONNECTING: uint32;
  /** @range 1 1 */
  readonly OPEN: uint32;
  /** @range 2 2 */
  readonly CLOSING: uint32;
  /** @range 3 3 */
  readonly CLOSED: uint32;
}

interface Response {
  /** @range 0 Uint16.MAX_VALUE */
  readonly status: uint32;
  readonly redirected: boolean;
  readonly ok: boolean;
  readonly bodyUsed: boolean;
}

interface XMLHttpRequest {
  /** @range 0 Uint16.MAX_VALUE */
  readonly status: uint32;
  /** @range 0 4 */
  readonly readyState: uint32;

  readonly timeout: uint32;
  /** @range 0 0 */
  readonly UNSENT: uint32;
  /** @range 1 1 */
  readonly OPENED: uint32;
  /** @range 2 2 */
  readonly HEADERS_RECEIVED: uint32;
  /** @range 3 3 */
  readonly LOADING: uint32;
  /** @range 4 4 */
  readonly DONE: uint32;
  readonly withCredentials: boolean;
}

interface EventSource {
  /** @range 0 2 */
  readonly readyState: uint32;
  /** @range 0 0 */
  readonly CONNECTING: uint32;
  /** @range 1 1 */
  readonly OPEN: uint32;
  /** @range 2 2 */
  readonly CLOSED: uint32;
  readonly withCredentials: boolean;
}

interface FileReader {
  /** @range 0 2 */
  readonly readyState: uint32;
  /** @range 0 0 */
  readonly EMPTY: uint32;
  /** @range 1 1 */
  readonly LOADING: uint32;
  /** @range 2 2 */
  readonly DONE: uint32;
}

interface RTCDataChannel {
  readonly bufferedAmount: uint32;
  readonly bufferedAmountLowThreshold: uint32;
  readonly ordered: boolean;
  readonly negotiated: boolean;
}

interface CountQueuingStrategy {
  readonly highWaterMark: float64;
}

interface ByteLengthQueuingStrategy {
  readonly highWaterMark: float64;
}

interface BroadcastChannel {
  /** @requires true */
  close(): void;
}
