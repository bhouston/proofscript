// A Boolean per unordered pair represents object identity. All partitions
// of the inputs are possible, including the case where every input is this.
// The isolated method lowerer reserves '$' for generated identifiers.
export class Aliases {
  constructor(private objects: Set<string>) {}

  private get roots() {
    return [...this.objects];
  }

  identity(a: string, b: string): string {
    const i = this.roots.indexOf(a);
    const j = this.roots.indexOf(b);
    if (i < 0 || j < 0) throw new Error('Unknown object in alias comparison');
    if (i === j) return 'true';
    return i < j ? `alias$${a}$${b}` : `alias$${b}$${a}`;
  }

  // Each scalar snapshot represents one write. Later reads see the most
  // recent write to an identical object, even through a different name.
  // An unconditional entry disequality eliminates a conditional read
  // before the solver expands its floating-point arithmetic.
  private distinct = new Set<string>();
  exclude(identity: string) {
    this.distinct.add(identity);
  }

  // Two names proven to denote different objects on the current path.
  separate(a: string, b: string) {
    return this.distinct.has(this.identity(a, b));
  }

  private writes = new Map<string, Map<string, string>>();

  // Fork each path from the same store. Read the final value of every
  // changed location through its aliases before committing any merge. An
  // unchanged arm contributes the entry value, including earlier writes.
  branch<T>(test: string, arm: (yes: boolean) => T, select: (yes: string, no: string) => string): [T, T] {
    const before = this.writes;
    const changed = new Map<string, Set<string>>();
    const evaluate = (yes: boolean) => {
      this.writes = new Map([...before].map(([field, history]) => [field, new Map(history)]));
      const excluded = /^!alias\$[\w$]+$/.test(test) && yes ? test.slice(1) : undefined;
      const temporary = excluded && !this.distinct.has(excluded);
      if (temporary) this.distinct.add(excluded);
      const result = arm(yes);
      if (temporary) this.distinct.delete(excluded);
      for (const [field, history] of this.writes) {
        for (const [root, value] of history) {
          if (before.get(field)?.get(root) === value) continue;
          if (!changed.has(field)) changed.set(field, new Set());
          changed.get(field)!.add(root);
        }
      }
      return { result, store: this.writes };
    };
    const yes = evaluate(true);
    const no = evaluate(false);
    for (const [field, roots] of changed)
      for (const root of roots) {
        this.writes = yes.store;
        const a = this.read(root, field);
        this.writes = no.store;
        const b = this.read(root, field);
        this.writes = before;
        this.write(root, field, select(a, b));
      }
    this.writes = before;
    return [yes.result, no.result];
  }

  write(root: string, field: string, value: string) {
    const history = this.writes.get(field) ?? new Map<string, string>();
    history.delete(root);
    history.set(root, value);
    this.writes.set(field, history);
  }

  read(root: string, field: string): string {
    let value = root + '$' + field;
    for (const [writer, snapshot] of this.writes.get(field) ?? []) {
      if (root === writer) value = snapshot;
      else {
        const id = this.identity(writer, root);
        if (!this.distinct.has(id)) value = '(' + id + ' ? ' + snapshot + ' : ' + value + ')';
      }
    }
    return value;
  }

  params(): string[] {
    return this.roots.flatMap((a, i) => this.roots.slice(i + 1).map((b) => this.identity(a, b)));
  }

  // A root names an entry object by its path, whatever the method stores
  // there later. The same path from one object leads to one object. The
  // nearest owners suffice, since farther ones constrain those in turn.
  private owners(a: string, b: string): string | undefined {
    const [x, y] = [a.split('$'), b.split('$')];
    // An empty part belongs to a generated name such as fresh$$0, not a path.
    while (x.length > 1 && y.length > 1 && x.at(-1) && x.pop() === y.pop()) {
      const [p, q] = [x.join('$'), y.join('$')];
      if (this.objects.has(p) && this.objects.has(q)) return this.identity(p, q);
    }
  }

  constraints(fields: string[], tokens = new Set<string>()): string[] {
    const result: string[] = [];
    for (const [i, a] of this.roots.entries()) {
      for (let j = i + 1; j < this.roots.length; j++) {
        const b = this.roots[j];
        const ab = this.identity(a, b);
        // Aliased fields must agree at entry, even for NaN and signed zero.
        // Equal fields alone never imply that two objects are aliases.
        for (const field of fields)
          result.push(
            tokens.has(field)
              ? `!${ab} || ${a}$${field} === ${b}$${field}`
              : `!${ab} || Object.is(${a}$${field}, ${b}$${field})`,
          );
        const owners = this.owners(a, b);
        if (owners) result.push(`!${owners} || ${ab}`);
        // Identity is transitive: no triangle may have exactly two equal pairs.
        for (const c of this.roots.slice(j + 1)) {
          const ac = this.identity(a, c);
          const bc = this.identity(b, c);
          result.push(`!${ab} || (${ac} === ${bc})`, `!${ac} || !${bc} || ${ab}`);
        }
      }
    }
    return result;
  }
}
