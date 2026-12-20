import { canShrink, smallerMagnitude, validBudget } from './verified-exploration.js';

// Only called on explicit, trusted executable fixtures. No solver models are
// promoted to concrete tests. A new fixture instance is required for every run.
type Roots = Record<string, unknown>;
interface Fixture {
  create(): Roots;
  requires?(roots: Roots): boolean;
  snapshot(roots: Roots): unknown;
  invoke(roots: Roots): unknown;
  check(before: unknown, roots: Roots, result: unknown): boolean;
}

type Path = string[];
type Alias = { target: Path; source: Path };
type Edit = { path: Path; value: number };
function read(root: Roots, path: Path): unknown {
  return path.reduce<unknown>((object, key) => (object as Roots)[key], root);
}
function set(root: Roots, path: Path, value: unknown) {
  (read(root, path.slice(0, -1)) as Roots)[path.at(-1)!] = value;
}

// Traverse ordinary enumerable data properties only. Visit each object once
// so existing sharing and cycles don't inflate the budget.
function inventory(roots: Roots) {
  const objects: { path: Path; value: object; writable: boolean }[] = [];
  const numbers: Path[] = [];
  const seen = new Set<object>();
  function visit(value: object, path: Path) {
    seen.add(value);
    for (const key of Object.keys(value)) {
      const { value: child, writable } = Object.getOwnPropertyDescriptor(value, key)!;
      const next = [...path, key];
      if (typeof child === 'number' && writable && canShrink(child)) numbers.push(next);
      if (child && typeof child === 'object' && !seen.has(child)) {
        objects.push({ path: next, value: child, writable: !!writable });
        visit(child, next);
      }
    }
  }
  visit(roots, []);
  return { objects, numbers };
}

export function exploreAliases(fixture: Fixture, budget = 64) {
  if (!validBudget(budget)) throw new Error('Expected a positive safe integer budget');
  const { objects } = inventory(fixture.create());
  const cases: { alias: Alias | null; passed: boolean; edits: Edit[] }[] = [];
  const skipped: { alias: Alias | null; reason: string }[] = [];
  let attempts = 0,
    shrinkAttempts = 0;
  function probe(alias: Alias | null) {
    if (attempts >= budget) {
      skipped.push({ alias, reason: 'budget' });
      return;
    }
    attempts++;
    function run(edits: Edit[]) {
      const roots = fixture.create();
      if (alias) set(roots, alias.target, read(roots, alias.source));
      for (const edit of edits) set(roots, edit.path, edit.value);
      if (fixture.requires) {
        const allowed = fixture.requires(roots);
        if (typeof allowed !== 'boolean') throw new Error('Expected a synchronous boolean precondition');
        if (!allowed) return;
      }
      const numbers = inventory(roots).numbers.map((path) => ({ path, value: read(roots, path) as number }));
      const before = fixture.snapshot(roots);
      const result = fixture.invoke(roots);
      const passed = fixture.check(before, roots, result);
      if (typeof passed !== 'boolean') throw new Error('Expected a synchronous boolean check');
      return { passed, numbers };
    }
    const initial = run([]);
    if (!initial) {
      skipped.push({ alias, reason: 'precondition' });
      return;
    }
    const edits: Edit[] = [];
    if (!initial.passed) {
      // Greedy simplification. Recreate the entire graph even for rejected
      // candidates. Never count an invalid input as a smaller failure.
      for (const { path, value } of initial.numbers.slice(0, 32)) {
        for (const candidate of [0, Math.sign(value)]) {
          if (!smallerMagnitude(candidate, value)) continue;
          const edit = { path, value: candidate };
          shrinkAttempts++;
          if (run([...edits, edit])?.passed === false) {
            edits.push(edit);
            break;
          }
        }
      }
    }
    cases.push({ alias, passed: initial.passed, edits });
  }
  probe(null);
  for (const [i, target] of objects.entries()) {
    for (const source of objects.slice(0, i)) {
      if (Object.getPrototypeOf(target.value) !== Object.getPrototypeOf(source.value)) continue;
      const alias = { target: target.path, source: source.path };
      // Do not introduce cycles into a fresh tree.
      if (source.path.every((k, j) => target.path[j] === k)) skipped.push({ alias, reason: 'ancestor' });
      else if (!target.writable) skipped.push({ alias, reason: 'readonly' });
      else probe(alias);
    }
  }
  return { budget, attempts, shrinkAttempts, cases, skipped };
}

const ref = (path: Path) => 'roots' + path.map((key) => '[' + JSON.stringify(key) + ']').join('');

export function aliasTests(report: ReturnType<typeof exploreAliases>, specifier: string) {
  const lines = [
    "import { test } from 'node:test';",
    "import { strictEqual } from 'node:assert';",
    'import * as fixture from ' + JSON.stringify(specifier) + ';',
  ];
  for (const { alias, passed, edits } of report.cases) {
    if (passed) continue;
    const name = alias ? ref(alias.target) + ' === ' + ref(alias.source) : 'fresh';
    lines.push('', 'test(' + JSON.stringify(name) + ', () => {', '  const roots = fixture.create();');
    if (alias) lines.push('  ' + ref(alias.target) + ' = ' + ref(alias.source) + ';');
    for (const { path, value } of edits) lines.push('  ' + ref(path) + ' = ' + value + ';');
    if (alias) lines.push('  strictEqual(' + ref(alias.target) + ', ' + ref(alias.source) + ');');
    lines.push(
      '  if (fixture.requires) strictEqual(fixture.requires(roots), true);',
      '  const before = fixture.snapshot(roots);',
      '  const result = fixture.invoke(roots);',
      '  strictEqual(fixture.check(before, roots, result), true);',
      '});',
    );
  }
  if (lines.length > 3) return lines.join('\n') + '\n';
}
