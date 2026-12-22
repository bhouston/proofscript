interface IDBDatabase {
  readonly version: NonNegativeInteger;
  /** @requires true */
  close(): void;
}

interface IDBVersionChangeEvent {
  readonly oldVersion: NonNegativeInteger;
  readonly timeStamp: FiniteNumber;
  /** @requires true */
  preventDefault(): void;
  /** @requires true */
  stopPropagation(): void;
  /** @requires true */
  stopImmediatePropagation(): void;
}
