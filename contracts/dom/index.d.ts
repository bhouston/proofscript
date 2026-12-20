interface HTMLCanvasElement {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
}

interface ImageData {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
}

interface ImageBitmap {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
}

interface HTMLImageElement {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
  /** @range 0 4294967295 */
  readonly naturalWidth: number;
  /** @range 0 4294967295 */
  readonly naturalHeight: number;
}

interface HTMLVideoElement {
  /** @range 0 4294967295 */
  readonly width: number;
  /** @range 0 4294967295 */
  readonly height: number;
  /** @range 0 4294967295 */
  readonly videoWidth: number;
  /** @range 0 4294967295 */
  readonly videoHeight: number;
}

interface WebGLRenderingContext {
  /** @range 0 2147483647 */
  readonly drawingBufferWidth: number;
  /** @range 0 2147483647 */
  readonly drawingBufferHeight: number;
}

interface WebGL2RenderingContext {
  /** @range 0 2147483647 */
  readonly drawingBufferWidth: number;
  /** @range 0 2147483647 */
  readonly drawingBufferHeight: number;
}

interface NodeList {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface HTMLCollection {
  /** @range 0 4294967295 */
  readonly length: number;
}

interface Response {
  /** @range 0 65535 */
  readonly status: number;
}

interface XMLHttpRequest {
  /** @range 0 65535 */
  readonly status: number;
  /** @range 0 4 */
  readonly readyState: number;
}
