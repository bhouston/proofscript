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
