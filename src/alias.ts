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

  private writes = new Map<string, Map<string, string>>();

  // Evaluate a conditional call against its own store, then replay
  // the ordered writes with their entry values on the skipped path.
  private log?: [string, string, string][];
  conditional(test: string, run: () => void) {
    if (this.log) throw new Error('Nested conditional writes are unsupported');
    const before = this.writes;
    this.writes = new Map([...before].map(([field, history]) => [field, new Map(history)]));
    const log: [string, string, string][] = [];
    this.log = log;
    const excluded = /^!alias\$[\w$]+$/.test(test) ? test.slice(1) : undefined;
    const temporary = excluded && !this.distinct.has(excluded);
    if (temporary) this.distinct.add(excluded);
    run();
    if (temporary) this.distinct.delete(excluded);
    this.log = undefined;
    this.writes = before;
    for (const [root, field, value] of log)
      this.write(root, field, '(' + test + ' ? ' + value + ' : ' + this.read(root, field) + ')');
  }

  write(root: string, field: string, value: string) {
    this.log?.push([root, field, value]);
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

  constraints(fields: string[]): string[] {
    const result: string[] = [];
    for (const [i, a] of this.roots.entries()) {
      for (let j = i + 1; j < this.roots.length; j++) {
        const b = this.roots[j];
        const ab = this.identity(a, b);
        // Aliased fields must agree at entry, even for NaN and signed zero.
        // Equal fields alone never imply that two objects are aliases.
        for (const field of fields) result.push(`!${ab} || Object.is(${a}$${field}, ${b}$${field})`);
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
