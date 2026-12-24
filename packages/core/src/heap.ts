import type { BitVec, Bool, Context, Expr } from 'z3-solver';
import type { HeapField, Sort } from './ir.js';
import { reference, type Apart, type ObjectTerm, type Term } from './terms.js';

/** The current value of one field in every object. Merging branches and writing a field make a new map. */
export type FieldMap = {
  sort: 'field';
  read: (object: ObjectTerm) => Term;
  /** Where the object has no value, for {@link Heap.unset}. */
  unset: (object: ObjectTerm) => Bool | undefined;
};
/** What the entry heap needs from the execution that owns it. */
interface Host {
  ctx: Context;
  symbol(sort: Sort, name: string): Term;
  /** Equality that also tells NaN from numbers and -0 from +0. */
  same(a: Term, b: Term): Bool;
  select(test: Bool, yes: Term, no: Term): Term;
  assume(fact: Bool): void;
  /** What the declared type of a field says about its entry value. */
  domain(field: HeapField, value: Term): Bool | undefined;
  /** Called once for each object that is there at entry, when it is first read. */
  entered(object: ObjectTerm, declared: Pick<HeapField, 'class' | 'nullable'>): void;
}

/** The words of the objects at entry are below this one, and those of the objects made later are not. */
const half = 2 ** 31;

// The entry heap is a total function of each field, so these facts hold on
// every path. Its values for an object that is made later mean nothing, and
// `unset` says where a read could use one. Nothing here assumes that two
// references at entry are distinct.
export class Heap {
  /** The entry value of each field. */
  readonly entry = new Map<string, FieldMap>();
  /** Entry values that the method or its contract reads, for counterexamples. */
  readonly inputs: { name: string; value: Term }[] = [];
  /** Entry objects by the first path that leads to them. */
  readonly objects: { name: string; value: ObjectTerm }[] = [];
  readonly null: ObjectTerm;
  /** The objects that are made while the method runs. */
  private readonly made: ObjectTerm[] = [];
  /** The private objects of the module. No reference outside the method leads to one. */
  readonly globals: { name: string; value: ObjectTerm; fixed: boolean }[] = [];
  /** The terms of {@link objects} and of null. */
  private readonly there = new Map<number, ObjectTerm>();
  /** Pairs that are distinct wherever the current path is taken, in order. */
  private distinct: readonly string[] = [];
  /** The pairs that the preconditions of the checked method separate, on every path. */
  private always: readonly string[] = [];
  /** Z3 can use the number of a term again after the last reference to it, so these stay. */
  private readonly terms = new Map<number, Expr>();
  private count = 0;

  constructor(
    private readonly host: Host,
    readonly fields: HeapField[],
    /** How many parameters the method has. Counterexamples number the inputs after them. */
    private readonly params: number,
  ) {
    this.null = this.reference('null');
    this.there.set(this.id(this.null), this.null);
    for (const field of fields) this.entry.set(field.name, this.arbitrary(field));
  }

  private reference(name: string): ObjectTerm {
    return { sort: 'object', z: reference(this.host.ctx, name, this.count) };
  }

  /** An object that is there at entry. Any two of these can be the same object. */
  object(name: string, type?: string): ObjectTerm {
    const value = this.reference('object' + ++this.count);
    this.host.assume(this.isNull(value).not());
    this.enter(name, value, { class: type });
    return value;
  }

  private enter(name: string, value: ObjectTerm, declared: Pick<HeapField, 'class' | 'nullable'>) {
    this.objects.push({ name, value });
    this.there.set(this.id(value), value);
    if (this.made.length) this.older(value);
    this.host.entered(value, declared);
  }

  private older({ z }: ObjectTerm) {
    this.host.assume((z as BitVec<32>).ult(half));
  }

  /** Make an object without any field. It is not one that is there at entry, whenever that one is first read. */
  make(): ObjectTerm {
    if (!this.made.length) for (const object of this.there.values()) this.older(object);
    const object: ObjectTerm = { sort: 'object', z: this.host.ctx.BitVec.val(half + this.made.length, 32) };
    this.made.push(object);
    return object;
  }

  /** Make a private object of the module, with the fields that nothing changes. */
  global(name: string, fields: [string, Term][]) {
    const value = this.make();
    this.globals.push({ name, value, fixed: fields.length > 0 });
    for (const [field, constant] of fields) this.entry.set(field, this.write(this.entry.get(field)!, value, constant));
  }

  /** Where the object is a private one of the module, or one of those with fixed fields. */
  isGlobal(object: ObjectTerm, fixed = false) {
    return this.among(
      object,
      this.globals.flatMap((global) => (global.fixed || !fixed ? global.value : [])),
    );
  }

  /** Whether two terms that are not the same one are distinct objects wherever the current path is taken. */
  private apart(a: ObjectTerm, b: ObjectTerm) {
    if (this.distinct.includes(this.pair(a, b))) return true;
    const isMade = ({ z }: ObjectTerm) => this.made.some((object) => object.z.eqIdentity(z));
    const isThere = (object: ObjectTerm) => this.there.has(this.id(object));
    return (isMade(a) && (isThere(b) || isMade(b))) || (isMade(b) && isThere(a));
  }

  /** Where the object is one of these, or undefined if it is none. */
  private among(object: ObjectTerm, objects: ObjectTerm[]): Bool | undefined {
    const possible = objects.filter((other) => other.z.eqIdentity(object.z) || !this.apart(other, object));
    return possible.length ? this.host.ctx.Or(...possible.map((other) => other.z.eq(object.z))) : undefined;
  }

  /** Where a read of the field finds no value, or undefined if it always finds one. */
  unset(map: FieldMap, object: ObjectTerm) {
    return this.made.length && !this.there.has(this.id(object)) ? map.unset(object) : undefined;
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

  /**
   * A map that can have any value of the declared type in each object. It is the map at entry, or with `shown`
   * the one at the start of an iteration, which needs a check of that type at every write. `shown` gets the
   * scalar values that are read from the objects in {@link objects}. A field that has a value `before` keeps one.
   */
  arbitrary(field: HeapField, shown?: [string, Term][], before?: FieldMap): FieldMap {
    const { host } = this;
    const seen: { object: ObjectTerm; value: Term }[] = [];
    const read = (object: ObjectTerm) => {
      const known = seen.find((other) => other.object.z.eqIdentity(object.z));
      if (known) return known.value;
      // The name of a field that the lowering made up means nothing to the reader.
      const owner = field.name.startsWith('#')
        ? undefined
        : this.objects.find(({ value }) => value.z.eqIdentity(object.z))?.name;
      const name = (owner ?? 'object') + '.' + field.name;
      const value =
        field.sort === 'object'
          ? this.reference('object' + ++this.count)
          : host.symbol(
              field.sort,
              owner && !shown ? 'p' + (this.params + this.inputs.length) : 'unnamed' + this.count++,
            );
      // One object has one value for each field.
      for (const other of seen)
        if (!this.always.includes(this.pair(other.object, object)))
          host.assume(other.object.z.eq(object.z).implies(host.same(other.value, value)));
      seen.push({ object, value });
      if (value.sort === 'object') {
        if (!field.nullable) host.assume(this.isNull(value).not());
        if (!shown) this.enter(name, value, field);
      } else if (owner) {
        if (shown) shown.push([name + ' (iteration start)', value]);
        else this.inputs.push({ name, value });
      }
      const domain = host.domain(field, value);
      if (domain) host.assume(domain);
      return value;
    };
    return { sort: 'field', read, unset: before?.unset ?? ((object) => this.among(object, this.made)) };
  }

  // A chain of writes would otherwise be read again for every later branch.
  private memo<T>(read: (object: ObjectTerm) => T): (object: ObjectTerm) => T {
    const values = new Map<string, T>();
    return (object) => {
      const key = [this.id(object), ...this.distinct].join(' ');
      if (!values.has(key)) values.set(key, read(object));
      return values.get(key)!;
    };
  }

  write(map: FieldMap, object: ObjectTerm, value: Term): FieldMap {
    const read = this.memo((other) =>
      other.z.eqIdentity(object.z)
        ? value
        : this.apart(other, object)
          ? map.read(other)
          : this.host.select(other.z.eq(object.z), value, map.read(other)),
    );
    const unset = this.memo((other) => {
      if (other.z.eqIdentity(object.z)) return;
      const missing = map.unset(other);
      return this.apart(other, object) ? missing : missing?.and(other.z.neq(object.z));
    });
    return { sort: 'field', read, unset };
  }

  /** `apart` has the distinct pairs of each side, whose value is used only if that side is taken. */
  merge(test: Bool, yes: FieldMap, no: FieldMap, apart: Apart = {}): FieldMap {
    const decided = (pairs?: readonly string[]) => apart.exact && pairs?.every((pair) => this.distinct.includes(pair));
    const merged = <T>(of: (map: FieldMap) => T, select: (a: T, b: T) => T): T => {
      if (decided(apart.yes)) return of(yes);
      if (decided(apart.no)) return of(no);
      return select(
        this.within(apart.yes, () => of(yes)),
        this.within(apart.no, () => of(no)),
      );
    };
    const { ctx, select } = this.host;
    const never = ctx.Bool.val(false);
    const read = this.memo((object) =>
      merged(
        (map) => map.read(object),
        (a, b) => select(test, a, b),
      ),
    );
    const unset = this.memo((object) =>
      merged(
        (map) => map.unset(object),
        (a, b) => (a || b) && ctx.If(test, a ?? never, b ?? never),
      ),
    );
    return { sort: 'field', read, unset };
  }
}
