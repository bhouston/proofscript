import type { Bool, Context, Expr } from 'z3-solver';
import type { HeapField, Sort } from './ir.js';
import { reference, type Apart, type ObjectTerm, type Term } from './terms.js';

/** The current value of one field in every object. Merging branches and writing a field make a new map. */
export type FieldMap = { sort: 'field'; read: (object: ObjectTerm) => Term };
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

// The entry heap is a total function of each field, so these facts hold on
// every path. Nothing here assumes that two references are distinct.
export class Heap {
  /** The entry value of each field. */
  readonly entry = new Map<string, FieldMap>();
  /** Entry values that the method or its contract reads, for counterexamples. */
  readonly inputs: { name: string; value: Term }[] = [];
  /** Entry objects by the first path that leads to them. */
  readonly objects: { name: string; value: ObjectTerm }[] = [];
  readonly null: ObjectTerm;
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
    for (const field of fields) this.entry.set(field.name, this.arbitrary(field));
  }

  private reference(name: string): ObjectTerm {
    return { sort: 'object', z: reference(this.host.ctx, name, this.count) };
  }

  /** An object that is there at entry. Any two of these can be the same object. */
  object(name: string, type?: string): ObjectTerm {
    const value = this.reference('object' + ++this.count);
    this.objects.push({ name, value });
    this.host.assume(this.isNull(value).not());
    this.host.entered(value, { class: type });
    return value;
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
   * scalar values that are read from the objects in {@link objects}.
   */
  arbitrary(field: HeapField, shown?: [string, Term][]): FieldMap {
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
        if (!shown) {
          this.objects.push({ name, value });
          host.entered(value, field);
        }
      } else if (owner) {
        if (shown) shown.push([name + ' (iteration start)', value]);
        else this.inputs.push({ name, value });
      }
      const domain = host.domain(field, value);
      if (domain) host.assume(domain);
      return value;
    };
    return { sort: 'field', read };
  }

  // A chain of writes would otherwise be read again for every later branch.
  private memo(read: FieldMap['read']): FieldMap['read'] {
    const values = new Map<string, Term>();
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
        : this.distinct.includes(this.pair(other, object))
          ? map.read(other)
          : this.host.select(other.z.eq(object.z), value, map.read(other)),
    );
    return { sort: 'field', read };
  }

  /** `apart` has the distinct pairs of each side, whose value is used only if that side is taken. */
  merge(test: Bool, yes: FieldMap, no: FieldMap, apart: Apart = {}): FieldMap {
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
