// Timestamps and durations are in microseconds.
interface VideoFrame {
  readonly timestamp: int;
  readonly codedWidth: uint32;
  readonly codedHeight: uint32;
  readonly displayWidth: uint32;
  readonly displayHeight: uint32;
}

interface AudioData {
  readonly timestamp: int;
  readonly duration: NonNegativeInteger;
  readonly sampleRate: FiniteNumber;
  readonly numberOfFrames: uint32;
  readonly numberOfChannels: uint32;
}

interface EncodedVideoChunk {
  readonly timestamp: int;
  readonly byteLength: uint32;
}

interface EncodedAudioChunk {
  readonly timestamp: int;
  readonly byteLength: uint32;
}

interface VideoDecoder {
  readonly decodeQueueSize: uint32;
}

interface AudioDecoder {
  readonly decodeQueueSize: uint32;
}

interface VideoEncoder {
  readonly encodeQueueSize: uint32;
}

interface AudioEncoder {
  readonly encodeQueueSize: uint32;
}
