// DOM tree positions and collection sizes. Live values must stay stable during the call.
interface Document {
  readonly childElementCount: uint32;
  readonly fullscreenEnabled: boolean;
  readonly pictureInPictureEnabled: boolean;
  readonly hidden: boolean;
  readonly isConnected: boolean;
  readonly URL: string;
  readonly documentURI: string;
  readonly compatMode: string;
  readonly characterSet: string;
  readonly contentType: string;
  readonly referrer: string;
  readonly readyState: string;
  readonly title: string;
  readonly dir: string;
  readonly designMode: string;
  readonly visibilityState: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly images: HTMLCollection;
  readonly embeds: HTMLCollection;
  readonly plugins: HTMLCollection;
  readonly links: HTMLCollection;
  readonly forms: HTMLCollection;
  readonly scripts: HTMLCollection;
  readonly styleSheets: StyleSheetList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly documentElement: Element | null;
  readonly scrollingElement: Element | null;
  readonly location: Location | null;
  readonly body: HTMLElement | null;
  readonly head: HTMLElement | null;
  readonly defaultView: Window | null;
  readonly fullscreenElement: Element | null;
  readonly activeElement: Element | null;
  readonly pictureInPictureElement: Element | null;
  readonly pointerLockElement: Element | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  /** @requires true */
  hasFocus(): boolean;
}

interface DocumentFragment {
  readonly childElementCount: uint32;
  readonly isConnected: boolean;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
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
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;

  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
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
  readonly title: string;
  readonly lang: string;
  readonly dir: string;
  readonly accessKey: string;
  readonly innerText: string;
  readonly contentEditable: string;
  readonly localName: string;
  readonly tagName: string;
  readonly id: string;
  readonly className: string;
  readonly slot: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly style: CSSStyleDeclaration;
  readonly classList: DOMTokenList;
  readonly attributes: NamedNodeMap;
  readonly part: DOMTokenList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly popover: string | null;
  readonly offsetParent: Element | null;
  readonly namespaceURI: string | null;
  readonly prefix: string | null;
  readonly shadowRoot: ShadowRoot | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly assignedSlot: HTMLElement | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;

  hasPointerCapture(pointerId: int): boolean;
  /** @requires true */
  hasAttribute(qualifiedName: string): boolean;
  /** @requires true */
  hasAttributes(): boolean;
}

interface CharacterData {
  readonly length: uint32;
  readonly isConnected: boolean;
  readonly data: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly childNodes: NodeList;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;

  /**
   * @requires offset <= this.length
   * @ensures result.length === (count < this.length - offset ? count : this.length - offset)
   */
  substringData(offset: uint32, count: uint32): string;
}

interface Text {
  readonly length: uint32;
  readonly isConnected: boolean;
  readonly wholeText: string;
  readonly data: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly childNodes: NodeList;
  readonly assignedSlot: HTMLElement | null;
  readonly previousElementSibling: Element | null;
  readonly nextElementSibling: Element | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;

  /**
   * @requires offset <= this.length
   * @ensures result.length === (count < this.length - offset ? count : this.length - offset)
   */
  substringData(offset: uint32, count: uint32): string;
}

interface DOMTokenList {
  readonly length: uint32;
  /** @requires true */
  contains(token: string): boolean;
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
  readonly mode: string;
  readonly slotAssignment: string;
  readonly nodeName: string;
  readonly baseURI: string;
  readonly host: Element;
  readonly styleSheets: StyleSheetList;
  readonly children: HTMLCollection;
  readonly childNodes: NodeList;
  readonly fullscreenElement: Element | null;
  readonly activeElement: Element | null;
  readonly pictureInPictureElement: Element | null;
  readonly pointerLockElement: Element | null;
  readonly firstElementChild: Element | null;
  readonly lastElementChild: Element | null;
  readonly ownerDocument: Document | null;
  readonly parentElement: Element | null;
  readonly nodeValue: string | null;
  readonly textContent: string | null;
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
  readonly type: string;
  readonly direction: string;
}

interface CaretPosition {
  readonly offset: uint32;
}

interface DOMStringList {
  readonly length: uint32;
}
