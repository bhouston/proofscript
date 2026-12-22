interface SocketAddress {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
}

// The object that server.address() returns for an IP socket.
interface AddressInfo {
  /** @range 0 Uint16.MAX_VALUE */
  readonly port: uint32;
}

// net.Socket, not dgram.Socket.
interface Socket {
  readonly bytesRead: NonNegativeInteger;
  readonly bytesWritten: NonNegativeInteger;
  readonly readableLength: NonNegativeInteger;
  readonly readableHighWaterMark: NonNegativeInteger;
  readonly writableLength: NonNegativeInteger;
  readonly writableHighWaterMark: NonNegativeInteger;
}
