interface Storage {
  readonly length: uint32;
}

interface History {
  readonly length: uint32;
}

interface Window {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly innerWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly innerHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly outerWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly outerHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenX: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenY: int;
  readonly length: uint32;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly screenTop: int;
  readonly originAgentCluster: boolean;
  readonly isSecureContext: boolean;
  readonly crossOriginIsolated: boolean;
  clearTimeout(id: int): void;
  clearInterval(id: int): void;
  cancelAnimationFrame(handle: uint32): void;
  cancelIdleCallback(handle: uint32): void;
}

interface Screen {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly width: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly height: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly availWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly availHeight: int;
  readonly colorDepth: uint32;
  readonly pixelDepth: uint32;
}

interface Navigator {
  /** @range 1 Number.MAX_SAFE_INTEGER */
  readonly hardwareConcurrency: NonNegativeInteger;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly maxTouchPoints: int;
}

interface ScreenOrientation {
  /** @range 0 Uint16.MAX_VALUE */
  readonly angle: uint32;
}

interface VisualViewport {
  readonly width: FiniteNumber;
  readonly height: FiniteNumber;
  readonly offsetLeft: FiniteNumber;
  readonly offsetTop: FiniteNumber;
  readonly pageLeft: FiniteNumber;
  readonly pageTop: FiniteNumber;
  readonly scale: FiniteNumber;
}
