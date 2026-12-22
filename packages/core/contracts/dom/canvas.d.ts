interface OffscreenCanvas {
  readonly width: NonNegativeInteger;
  readonly height: NonNegativeInteger;
}

interface CanvasRenderingContext2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise: boolean,
  ): void;
}

interface OffscreenCanvasRenderingContext2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise: boolean,
  ): void;
}

interface Path2D {
  /** @requires radius >= 0 */
  arc(x: int, y: int, radius: NonNegativeInteger, startAngle: int, endAngle: int, counterclockwise: boolean): void;

  /** @requires radius >= 0 */
  arcTo(x1: int, y1: int, x2: int, y2: int, radius: NonNegativeInteger): void;

  /** @requires radiusX >= 0 && radiusY >= 0 */
  ellipse(
    x: int,
    y: int,
    radiusX: NonNegativeInteger,
    radiusY: NonNegativeInteger,
    rotation: int,
    startAngle: int,
    endAngle: int,
    counterclockwise: boolean,
  ): void;
}

interface HTMLCanvasElement {
  readonly width: uint32;
  readonly height: uint32;
}

interface ImageData {
  readonly width: uint32;
  readonly height: uint32;
}

interface ImageBitmap {
  readonly width: uint32;
  readonly height: uint32;
}
