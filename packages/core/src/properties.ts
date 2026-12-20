import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';
import type { Report } from './ir.js';

/** Result of checking one proposed JavaScript contract. */
export interface PropertySuggestion {
  /** Source file containing the declaration. */
  file: string;
  /** Function or method under review. */
  name: string;
  /** Proposed contract expression. */
  property: string;
  /** Input conditions used to check the property. */
  domain: string;
  /** Outcome of checking the candidate. */
  status: 'proved' | 'refuted' | 'inconclusive' | 'unsupported';
  /** Explanation when verification cannot establish the property. */
  reason?: string;
  /** Model values that violate the candidate. */
  counterexample?: Record<string, string>;
}

type Proposal = { property: string; domain: string; relational?: boolean; probe?: string };
type Declaration = ts.MethodDeclaration | ts.FunctionDeclaration;

function proposals(node: Declaration, owner: string): Proposal[] {
  if (
    !node.body ||
    !node.name ||
    !ts.isIdentifier(node.name) ||
    node.parameters.some((p) => !ts.isIdentifier(p.name) || p.dotDotDotToken)
  )
    return [];
  const name = node.name.text;
  const params = node.parameters.map((p) => p.name.getText());
  const [a, b, c] = params;
  const ids = new Set<string>();
  const writes = new Set<string>();
  function visit(n: ts.Node) {
    if (ts.isIdentifier(n)) ids.add(n.text);
    if (
      ts.isBinaryExpression(n) &&
      ts.isElementAccessExpression(n.left) &&
      n.operatorToken.kind === ts.SyntaxKind.EqualsToken
    )
      writes.add(n.left.expression.getText());
    ts.forEachChild(n, visit);
  }
  visit(node.body);
  const out: Proposal[] = [];
  function add(property: string, domain: string, relational = false) {
    out.push({ property, domain, relational });
  }
  const numeric = node.parameters.every(
    (p) => ts.getJSDocType(p)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(ts.getJSDocType(p)),
  );
  if (params.length === 3 && numeric && params.some((p) => ids.has(p))) {
    if (name === 'clamp')
      add(
        `!(${b} <= ${c}) || Number.isNaN(${a}) || (${b} <= result && result <= ${c})`,
        'Ordered bounds and non-NaN input, exact',
      );
    if (name === 'lerp')
      for (const [i, end] of [a, b].entries())
        add(
          `!Number.isFinite(${a}) || !Number.isFinite(${b}) || ${c} !== ${i} || result === ${end}`,
          'Finite endpoints, exact numeric equality',
        );
    if (name === 'inverseLerp')
      out.push({
        property: `!Number.isFinite(${a}) || ${a} === 0 || ${a} !== -${b} || ${c} !== 0 || result === 0.5`,
        domain: 'Distinct finite symmetric endpoints at zero, exact',
        probe: `Object.is(${a}, -1e308) && Object.is(${b}, 1e308) && Object.is(${c}, 0)`,
      });
  }

  if (
    name === 'getCenter' &&
    a &&
    params.length === 1 &&
    ids.has(a) &&
    ids.has('min') &&
    ids.has('max') &&
    /^Box[23]$/.test(owner)
  ) {
    const axes = owner === 'Box2' ? ['x', 'y'] : ['x', 'y', 'z'];
    const ordered = axes.map((k) => `old(this.min.${k}) <= old(this.max.${k})`).join(' && ');
    for (const k of axes)
      add(
        `!(${ordered}) || (old(this.min.${k}) <= ${a}.${k} && ${a}.${k} <= old(this.max.${k}))`,
        'Nonempty box, inclusive bounds on each axis',
      );
  }
  if (name === 'containsPoint' && owner === 'Sphere' && a && params.length === 1 && ids.has(a) && ids.has('radius'))
    out.push({
      property:
        '!result || this.radius < 0 || ' +
        ['x', 'y', 'z']
          .map((k) => `(${a}.${k} - this.center.${k} <= this.radius && this.center.${k} - ${a}.${k} <= this.radius)`)
          .join(' && '),
      domain: 'Accepted point within each axis bound for nonnegative radius, binary64 subtraction',
      probe: [
        'Object.is(this.radius, 1e200)',
        ...['x', 'y', 'z'].flatMap((axis) => [`Object.is(this.center.${axis}, 0)`, `Object.is(${a}.${axis}, 2e200)`]),
      ].join(' && '),
    });
  for (const p of params)
    if (writes.has(p)) {
      const requires = ts
        .getJSDocTags(node)
        .filter((t) => t.tagName.text === 'requires')
        .map((t) => t.comment);
      const length = requires
        .map((s) => typeof s === 'string' && /^(\w+)\.length\s*===\s*(\d+)$/.exec(s.trim()))
        .find((m) => m && m[1] === p);
      const width = Number(/^Vector([234])$/.exec(owner)?.[1]);
      const start = requires
        .map((s) => typeof s === 'string' && /^(\w+)\s*===\s*(\d+)$/.exec(s.trim()))
        .find((m) => m && m[1] === b);
      if (name === 'toArray' && b && p === a && width && length && start && +length[2]! <= 32) {
        for (let i = 0; i < +length[2]!; i++)
          if (i < +start[2]! || i >= +start[2]! + width)
            add(
              `Object.is(${p}[${i}], old(${p}[${i}]))`,
              'Integer offset and fixed buffer length, SameValue outside the vector span',
            );
      } else
        add(
          `Every cell of ${p} outside the intended write span retains its old value`,
          'Specify the intended span and a bounded buffer, SameValue',
          true,
        );
    }
  if (/^Vector[234]$/.test(owner)) {
    const axes = [...'xyzw'].slice(0, Number(owner.at(-1)));
    if (name === 'copy' && a && params.length === 1 && ids.has(a))
      for (const k of axes)
        add(`Object.is(this.${k}, old(${a}.${k}))`, 'All components including NaN and signed zero, SameValue');
    if (name === 'normalize' && !params.length)
      add('The result has unit length', 'Finite nonzero vector, absolute error <= 1e-12', true);
    if (name === 'clone' && !params.length)
      add('The result is distinct and preserves every component', 'SameValue on each component', true);
    if (name === 'toArray' && a && writes.has(a))
      add(
        'fromArray(toArray(v)) preserves every component',
        'Fresh ordinary array, same valid offset, SameValue',
        true,
      );
    if (name === 'add' && a && params.length === 1 && ids.has(a))
      add(
        `add(${a}).sub(${a}) restores the input`,
        'Distinct finite operands with components in [-1,1], absolute error <= 1e-15 per component',
        true,
      );
  }
  if (/^Matrix[234]$/.test(owner) && !params.length) {
    if (name === 'transpose') add('Two transposes restore every entry', 'SameValue on each entry', true);
    if (name === 'invert')
      add(
        'The input times its inverse equals identity',
        'Finite nonsingular matrix with condition number <= 10, absolute error <= 1e-12 per entry',
        true,
      );
  }
  return out;
}

function refutation(report: Report, label: string) {
  const error = report.diagnostics[0];
  if (error?.clause === label && !error.abstract && error.message === 'Postcondition failed')
    return error.counterexample;
}

export async function inspectProperties(file: string, input: string, check: (source: string) => Promise<Report>) {
  const source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
  const results: PropertySuggestion[] = [];
  for (const stmt of source.statements) {
    const owner = ts.isClassDeclaration(stmt) ? stmt.name?.text : '';
    for (const node of ts.isClassDeclaration(stmt) ? stmt.members : [stmt]) {
      if (owner === undefined || (!ts.isMethodDeclaration(node) && !ts.isFunctionDeclaration(node))) continue;
      const name = (owner ? owner + '.' : '') + node.name?.getText();
      const tag = ts.getJSDocTags(node).at(-1);
      for (const { property, domain, relational, probe } of proposals(node, owner)) {
        const base = { file, name, property, domain };
        if (relational || !tag) {
          results.push({
            ...base,
            status: 'unsupported',
            reason: relational ? 'Requires a separate harness' : 'Missing JSDoc types',
          });
          continue;
        }
        const offset = tag.parent.end - 2;
        let label = 'suggestedProperty';
        while (input.includes(label)) label += '_';
        const candidate =
          input.slice(0, offset) + '\n * @ensures ' + label + ': ' + property + '\n ' + input.slice(offset);
        // A bounded probe can only refute. A proof always uses the original domain.
        if (probe) {
          const witness = await check(candidate.slice(0, offset) + '\n * @requires ' + probe + candidate.slice(offset));
          const counterexample = refutation(witness, label);
          if (counterexample) {
            results.push({ ...base, status: 'refuted', counterexample });
            continue;
          }
        }
        const report = await check(candidate);
        const error = report.diagnostics[0];
        const counterexample = refutation(report, label);
        if (!error && report.verified.includes(name)) results.push({ ...base, status: 'proved' });
        else if (counterexample) results.push({ ...base, status: 'refuted', counterexample });
        else
          results.push({
            ...base,
            status:
              error && /unsupported|expected|requires .* mode/i.test(error.message) ? 'unsupported' : 'inconclusive',
            reason: error?.message ?? 'No verification result',
          });
      }
    }
  }
  return results;
}
