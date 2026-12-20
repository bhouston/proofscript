export interface FieldAccess {
  root: string;
  read: string[];
  write: string[];
}

export type MethodFields = Map<string, FieldAccess[]>;

// Collect body accesses while the inliner still knows each argument's
// original path. Scalar lowering later introduces synthetic alias reads.
export class FieldUsage {
  private paths = new Map<string, { read: Set<string>; write: Set<string> }>();
  private supported = true;

  unsupported() {
    this.supported = false;
  }

  add(root: string, field: string, kind: 'read' | 'write') {
    const path = root.replaceAll('$', '.');
    const fields = this.paths.get(path) ?? { read: new Set<string>(), write: new Set<string>() };
    fields[kind].add(field);
    this.paths.set(path, fields);
  }

  save(methods: MethodFields, name: string) {
    if (!this.supported) return;
    methods.set(
      name,
      [...this.paths].map(([root, { read, write }]) => ({
        root,
        read: [...read].toSorted(),
        write: [...write].toSorted(),
      })),
    );
  }
}
