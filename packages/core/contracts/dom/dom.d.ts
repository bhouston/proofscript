// DOM tree positions and collection sizes. Live values must stay stable during the call.
interface Document {
  readonly childElementCount: uint32;
  readonly fullscreenEnabled: boolean;
  readonly pictureInPictureEnabled: boolean;
  readonly isConnected: boolean;
}

interface DocumentFragment {
  readonly childElementCount: uint32;
  readonly isConnected: boolean;
}

interface Element {
  readonly childElementCount: uint32;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;
  readonly isConnected: boolean;

  hasPointerCapture(pointerId: int): boolean;
}

interface HTMLElement {
  readonly childElementCount: uint32;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly clientTop: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly scrollHeight: int;

  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetWidth: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetHeight: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetLeft: int;
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly offsetTop: int;
  readonly translate: boolean;
  readonly inert: boolean;
  readonly draggable: boolean;
  readonly spellcheck: boolean;
  readonly autocorrect: boolean;
  readonly isContentEditable: boolean;
  readonly autofocus: boolean;
  readonly isConnected: boolean;

  hasPointerCapture(pointerId: int): boolean;
}

interface CharacterData {
  readonly length: uint32;
  readonly isConnected: boolean;
}

interface Text {
  readonly length: uint32;
  readonly isConnected: boolean;
}

interface DOMTokenList {
  readonly length: uint32;
}

interface NamedNodeMap {
  readonly length: uint32;
}

interface Range {
  readonly startOffset: uint32;
  readonly endOffset: uint32;
  readonly collapsed: boolean;
}

interface StaticRange {
  readonly startOffset: uint32;
  readonly endOffset: uint32;
  readonly collapsed: boolean;
}

interface NodeList {
  readonly length: uint32;
}

interface HTMLCollection {
  readonly length: uint32;
}

interface ShadowRoot {
  readonly childElementCount: uint32;
  readonly delegatesFocus: boolean;
  readonly serializable: boolean;
  readonly clonable: boolean;
  readonly isConnected: boolean;
}

interface AbstractRange {
  readonly startOffset: uint32;
  readonly endOffset: uint32;
  readonly collapsed: boolean;
}

interface Selection {
  readonly anchorOffset: uint32;
  readonly focusOffset: uint32;
  readonly rangeCount: uint32;
  readonly isCollapsed: boolean;
}

interface CaretPosition {
  readonly offset: uint32;
}

interface DOMStringList {
  readonly length: uint32;
}
