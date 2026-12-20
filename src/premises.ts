import type { Bool } from 'z3-solver';

export interface Premise {
  kind: 'external' | 'field' | 'read' | 'callee' | 'callback';
  name: string;
}

export interface Assumption {
  assume: Bool;
  source?: Premise;
}

export interface Support {
  minimal: boolean;
  used: Premise[];
}

// Audit the *same* violation in a separate solver. Group repetitions of
// one declaration so an equivalent second call cannot hide its use. If
// removal makes the violation satisfiable, later removals cannot undo that
// witness. This gives inclusion-minimal support, not minimum cardinality.
export async function support(formula: Bool, assumptions: Assumption[]): Promise<Support> {
  const grouped = new Map<string, { source: Premise; facts: Bool[] }>();
  const fixed: Bool[] = [formula];
  for (const { assume, source } of assumptions) {
    if (!source) {
      fixed.push(assume);
      continue;
    }
    const key = source.kind + ':' + source.name;
    const group = grouped.get(key) ?? { source, facts: [] };
    group.facts.push(assume);
    grouped.set(key, group);
  }
  if (!grouped.size) return { minimal: true, used: [] };
  const solver = new formula.ctx.Solver();
  let minimal = true;
  try {
    solver.set('timeout', 250);
    solver.add(...fixed);
    const deadline = performance.now() + 1000;
    for (const key of grouped.keys()) {
      if (performance.now() > deadline) {
        minimal = false;
        break;
      }
      const remaining = [...grouped].flatMap(([name, group]) => (name === key ? [] : group.facts));
      const result = await solver.check(...remaining);
      if (result === 'unsat') grouped.delete(key);
      if (result === 'unknown') minimal = false;
    }
    return { minimal, used: [...grouped.values()].map((group) => group.source) };
  } finally {
    solver.release();
  }
}
