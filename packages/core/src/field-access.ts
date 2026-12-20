/** Data properties an isolated method assumes on one object. */
export interface FieldAccess {
  /** Object path relative to the receiver or a parameter. */
  root: string;
  /** Fields that must be readable own data properties. */
  read: string[];
  /** Fields that must be writable own data properties. */
  write: string[];
}

/** Effect permissions declared for an isolated method. */
export interface Permissions {
  /** Field paths the method may read. */
  reads?: string[];
  /** Numeric slots protected against writes through any alias. */
  preserves?: string[];
  /** Field paths the method may write. */
  writes?: string[];
  /** Authorized notification callback. */
  notification?: string;
  /** Original layout requirements and range guarantees for a strided store. */
  ranges?: string[];
}
export type MethodFields = Map<string, FieldAccess[]> & {
  permissions?: Map<string, Permissions>;
  dependencies?: Map<string, string[]>;
};

export function checkPermissions(usage: MethodFields, name: string, permissions: Permissions) {
  const fields = usage.get(name);
  if (!fields && (permissions.reads || permissions.writes || permissions.preserves))
    throw new Error('Field permissions require a complete effect summary');
  for (const { root, read, write } of fields ?? []) {
    for (const [kind, keys, allowed] of [
      ['read', read, permissions.reads],
      ['write', write, permissions.writes],
    ] as const) {
      for (const key of keys) {
        const path = root + '.' + key;
        if (allowed && !allowed.includes(path)) throw new Error('Undeclared ' + kind + ' of ' + path);
      }
    }
  }
  (usage.permissions ??= new Map()).set(name, permissions);
}

// Collect body accesses while the inliner still knows each argument's
// original path. Scalar lowering later introduces synthetic alias reads.
export class FieldUsage {
  constructor(private observe?: (root: string, field: string, kind: 'read' | 'write') => void) {}
  private paths = new Map<string, { read: Set<string>; write: Set<string> }>();
  private supported = true;

  get complete() {
    return this.supported;
  }

  unsupported() {
    this.supported = false;
  }

  add(root: string, field: string, kind: 'read' | 'write') {
    this.observe?.(root, field, kind);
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
