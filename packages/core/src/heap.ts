import type { AnySort, Bool, Context, Expr, SMTArray } from 'z3-solver';
import type { Encoding, HeapField, Sort } from './ir.js';

/** A reference. Equal terms denote one object, and null is a value of the same sort. */
export type ObjectTerm = { sort: 'object'; z: Expr };
/**
 * Pairs of references, as {@link Heap.pair} names them, that are distinct if a Boolean has this
 * value. An `exact` one compares a single pair, so it has this value whenever they are distinct.
 */
export type Apart = { yes?: readonly string[]; no?: readonly string[]; exact?: boolean };
type Value<T> = T | ObjectTerm;
/** The current value of one field in every object. Merging branches and writing a field make a new map. */
export type FieldMap<T> = {
  sort: 'field';
  read: (object: ObjectTerm) => Value<T>;
  /** Only with the 'arrays' encoding. */
  cells?: SMTArray;
};
/** What the entry heap needs from the execution that owns it. */
interface Host<T> {
  ctx: Context;
  symbol(sort: Sort): T;
  /** The value of a sort that has a term in an SMT array. */
  wrap(sort: Sort, z: Expr): T;
  /** Equality that also tells NaN from numbers and -0 from +0. */
  same(a: Value<T>, b: Value<T>): Bool;
  select(test: Bool, yes: Value<T>, no: Value<T>): Value<T>;
  assume(fact: Bool): void;
  /** What the declared type of a field says about its entry value. */
  domain(field: HeapField, value: Value<T>): Bool | undefined;
}

// The entry heap is a total function of each field, so these facts hold on
// every path. Nothing here assumes that two references are distinct.
export class Heap<T extends { sort: string; z: Expr }> {
  /** The entry value of each field. */
  readonly entry = new Map<string, FieldMap<T>>();
  /** Entry values that the method or its contract reads, for counterexamples. */
  readonly inputs: { name: string; value: T }[] = [];
  /** Entry objects by the first path that leads to them. */
  readonly objects: { name: string; value: ObjectTerm }[] = [];
  readonly null: ObjectTerm;
  private readonly identity;
  /** Pairs that are distinct wherever the current path is taken, in order. */
  private distinct: readonly string[] = [];
  /** The pairs that the preconditions of the checked method separate, on every path. */
  private always: readonly string[] = [];
  /** Z3 can use the number of a term again after the last reference to it, so these stay. */
  private readonly terms = new Map<number, Expr>();
  private count = 0;

  constructor(
    private readonly host: Host<T>,
    readonly fields: HeapField[],
    private readonly encoding: Encoding,
  ) {
    this.identity = host.ctx.Sort.declare('Object');
    this.null = this.reference('null');
    for (const field of fields) this.entry.set(field.name, this.initial(field));
  }

  private reference(name: string): ObjectTerm {
    return { sort: 'object', z: this.host.ctx.Const(name, this.identity) };
  }

  /** An object that is there at entry. Any two of these can be the same object. */
  object(name: string, nullable = false): ObjectTerm {
    const value = this.reference('object' + this.count++);
    this.introduce(name, value, nullable);
    return value;
  }

  private introduce(name: string, value: ObjectTerm, nullable: boolean) {
    this.objects.push({ name, value });
    if (!nullable) this.host.assume(this.isNull(value).not());
  }

  private id({ z }: ObjectTerm) {
    const id = z.id();
    if (!this.terms.has(id)) this.terms.set(id, z);
    return id;
  }

  /** The name of a pair of references, in either order. */
  pair(a: ObjectTerm, b: ObjectTerm) {
    return [this.id(a), this.id(b)].toSorted((x, y) => x - y).join('/');
  }

  /** Assume for every later read that these pairs are distinct. */
  separate(pairs: readonly string[] = []) {
    this.distinct = this.always = [...new Set([...this.always, ...pairs])].toSorted();
  }

  /**
   * Read with the knowledge that these pairs are distinct. A read then skips the writes that cannot
   * reach it, before the solver sees them. The caller must use the values only where that holds.
   */
  within<R>(pairs: readonly string[] | undefined, run: () => R): R {
    if (!pairs?.length) return run();
    const outer = this.distinct;
    this.distinct = [...new Set([...outer, ...pairs])].toSorted();
    try {
      return run();
    } finally {
      this.distinct = outer;
    }
  }

  /** What {@link within} needs to read a value again where the current path is taken. */
  get known() {
    return this.distinct;
  }

  isNull(object: ObjectTerm) {
    return object.z.eq(this.null.z);
  }

  private initial(field: HeapField): FieldMap<T> {
    const { host } = this;
    const { ctx } = host;
    const seen: { object: ObjectTerm; value: Value<T> }[] = [];
    const range = this.encoding === 'scalars' ? undefined : this.range(field.sort);
    const raw = range && ctx.Array.const('field ' + field.name, this.identity as AnySort, range);
    const read = (object: ObjectTerm) => {
      const known = seen.find((other) => other.object.z.eqIdentity(object.z));
      if (known) return known.value;
      const owner = this.objects.find(({ value }) => value.z.eqIdentity(object.z))?.name;
      const name = (owner ?? 'object') + '.' + field.name;
      const cell = raw && (raw.select(object.z as never) as Expr);
      const value: Value<T> =
        field.sort === 'object'
          ? cell
            ? { sort: 'object', z: cell }
            : this.reference('object' + this.count++)
          : cell
            ? host.wrap(field.sort, cell)
            : host.symbol(field.sort);
      // One object has one value for each field. The solver knows this of an array.
      if (!raw)
        for (const other of seen)
          if (!this.always.includes(this.pair(other.object, object)))
            host.assume(other.object.z.eq(object.z).implies(host.same(other.value, value)));
      seen.push({ object, value });
      if (value.sort === 'object') this.introduce(name, value as ObjectTerm, !!field.nullable);
      else if (owner) this.inputs.push({ name, value: value as T });
      const domain = host.domain(field, value);
      if (domain) host.assume(domain);
      return value;
    };
    return { sort: 'field', read, ...(this.encoding === 'arrays' && { cells: raw }) };
  }

  // Other sorts, such as integers with a sign of zero, always have a symbol for each value.
  private range(sort: Sort): AnySort | undefined {
    const { ctx } = this.host;
    // Z3's sort() constructs a logical sort, unrelated to Array.prototype.sort.
    // oxlint-disable-next-line unicorn/no-array-sort
    if (sort === 'boolean') return ctx.Bool.sort();
    if (sort === 'float64') return ctx.Float.sort64();
    if (sort === 'object') return this.identity as AnySort;
  }

  // A chain of writes would otherwise be read again for every later branch.
  private memo(read: FieldMap<T>['read']): FieldMap<T>['read'] {
    const values = new Map<string, Value<T>>();
    return (object) => {
      const key = [this.id(object), ...this.distinct].join(' ');
      if (!values.has(key)) values.set(key, read(object));
      return values.get(key)!;
    };
  }

  private fromCells(sort: string, cells: SMTArray): FieldMap<T> {
    const read = ({ z }: ObjectTerm): Value<T> => {
      const cell = cells.select(z as never) as Expr;
      return sort === 'object' ? { sort: 'object', z: cell } : this.host.wrap(sort as Sort, cell);
    };
    return { sort: 'field', cells, read };
  }

  write(map: FieldMap<T>, object: ObjectTerm, value: Value<T>): FieldMap<T> {
    if (map.cells) return this.fromCells(value.sort, map.cells.store(object.z as never, value.z as never));
    const read = this.memo((other) =>
      other.z.eqIdentity(object.z)
        ? value
        : this.distinct.includes(this.pair(other, object))
          ? map.read(other)
          : this.host.select(other.z.eq(object.z), value, map.read(other)),
    );
    return { sort: 'field', read };
  }

  /** `apart` has the distinct pairs of each side, whose value is used only if that side is taken. */
  merge(test: Bool, yes: FieldMap<T>, no: FieldMap<T>, sort: Sort, apart: Apart = {}): FieldMap<T> {
    if (yes.cells && no.cells) return this.fromCells(sort, this.host.ctx.If(test, yes.cells, no.cells) as SMTArray);
    const decided = (pairs?: readonly string[]) => apart.exact && pairs?.every((pair) => this.distinct.includes(pair));
    const read = this.memo((object) => {
      if (decided(apart.yes)) return yes.read(object);
      if (decided(apart.no)) return no.read(object);
      return this.host.select(
        test,
        this.within(apart.yes, () => yes.read(object)),
        this.within(apart.no, () => no.read(object)),
      );
    });
    return { sort: 'field', read };
  }
}
