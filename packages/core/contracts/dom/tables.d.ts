// Positions are -1 for an element outside a table or row.
interface HTMLTableRowElement {
  /** @range -1 Int32.MAX_VALUE */
  readonly rowIndex: int;
  /** @range -1 Int32.MAX_VALUE */
  readonly sectionRowIndex: int;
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

interface HTMLTableCellElement {
  /** @range -1 Int32.MAX_VALUE */
  readonly cellIndex: int;
  /** @range 1 1000 */
  readonly colSpan: uint32;
  /** @range 0 65534 */
  readonly rowSpan: uint32;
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

interface HTMLTableColElement {
  /** @range 1 1000 */
  readonly span: uint32;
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

interface HTMLOListElement {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly start: int;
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
  readonly reversed: boolean;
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

interface HTMLLIElement {
  /** @range Int32.MIN_VALUE Int32.MAX_VALUE */
  readonly value: int;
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
