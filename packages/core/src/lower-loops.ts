import ts from 'typescript';
import { isArray } from './ir.js';
import type { Expr, Stmt } from './ir.js';
import { guess, inferLoop, type Scope } from './loop-inference.js';
import { assign, variables } from './lower-locals.js';
import { contract, elementSort, loopTest, marker, type Lowering } from './lowering.js';
import { isNative } from './syntax.js';
import { fail, location } from './unsupported.js';

export function measure(lowering: Lowering, arg: ts.Expression, scope: Scope): Expr {
  const value = lowering.expression(arg, scope, contract);
  if (value.sort === 'float64' || value.sort === 'float32')
    fail(arg, 'Use a bigint termination measure in float64 mode');
  if (value.sort === 'boolean') fail(arg, 'Expected numeric decreases measure');
  return value.expr;
}

export function condition(lowering: Lowering, node: ts.Expression, scope: Scope): Expr {
  return lowering.expected(node, scope, loopTest, 'boolean');
}

// Every loop form lowers to the same checked while. `head` runs after the
// annotations (so invariants cannot see it) and `tail` after the body.
// A for...of counter is hidden, so its bounds are always added.
export function loop(
  lowering: Lowering,
  node: ts.IterationStatement,
  scope: Scope,
  test: Expr,
  head: (inner: Scope) => Stmt[] = () => [],
  tail: Stmt[] = [],
  counter = false,
): Stmt[] {
  const { checker, fn, tails } = lowering;
  const statements = ts.isBlock(node.statement) ? node.statement.statements : [node.statement];
  const invariants: Expr[] = [];
  let decreases: Expr | undefined;
  for (const annotation of statements) {
    if (!ts.isExpressionStatement(annotation) || !ts.isCallExpression(annotation.expression)) break;
    const call = annotation.expression;
    const kind = marker(checker, call);
    if (kind !== 'invariant' && kind !== 'decreases') break;
    if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one loop annotation argument');
    const arg = call.arguments[0]!;
    if (kind === 'decreases') {
      decreases = measure(lowering, arg, scope);
      break;
    }
    invariants.push(lowering.expected(arg, scope, contract, 'boolean'));
  }
  const annotations = invariants.length + (decreases ? 1 : 0);
  const first = statements[annotations];
  if (
    decreases &&
    first &&
    ts.isExpressionStatement(first) &&
    ts.isCallExpression(first.expression) &&
    marker(checker, first.expression) === 'invariant'
  )
    fail(first, 'Unsupported loop. Put invariants before decreases');
  const inner = new Map(scope);
  tails.push(tail);
  const body = [...head(inner), ...statements.slice(annotations).flatMap((s) => lowering.statement(s, inner)), ...tail];
  tails.pop();
  const inferred: { invariant?: string; decreases?: string } = {};
  let candidates: Expr[] | undefined;
  // Unique, so that no loop inside this one changes it.
  const start = '#start' + node.pos;
  const before: Stmt[] = [];
  if (!invariants.length || !decreases || counter) {
    const candidate = inferLoop(test, scope, body, start, (index) => counter || startsAt(lowering, node, index, '0'));
    if (!candidate)
      fail(
        node,
        isNative(node.getSourceFile())
          ? 'Unsupported loop. Write invariant and decreases clauses before the body'
          : 'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
      );
    if (!invariants.length) {
      const { index, sort, limit, guesses } = candidate;
      inferred.invariant = candidate.bounds;
      candidates = guess(index, sort, limit, scope, body, fn, 'down' in candidate, guesses);
      const loc = location(node);
      if (candidate.start) before.push({ kind: 'const', name: start, expr: { kind: 'var', name: index, loc }, loc });
    }
    if (!invariants.length || counter) invariants.push(candidate.invariant);
    if (!decreases) {
      decreases = candidate.decreases;
      inferred.decreases = candidate.distance;
    }
  }
  return [
    ...before,
    {
      kind: 'while',
      loc: location(node),
      test,
      invariants,
      decreases,
      inferred,
      body,
      ...(candidates?.length && { candidates }),
    },
  ];
}

/** Whether the last mention of a local before a loop declares it with this literal. The engine still checks the bounds. */
function startsAt(lowering: Lowering, node: ts.IterationStatement, name: string, value: string) {
  const { parent } = node;
  const before: ts.Node[] = ts.isBlock(parent) ? parent.statements.slice(0, parent.statements.indexOf(node)) : [];
  if (ts.isForStatement(node) && node.initializer) before.push(node.initializer);
  const names = (n: ts.Node): boolean =>
    (ts.isIdentifier(n) && lowering.irName(n) === name) || !!ts.forEachChild(n, names);
  const last = before.findLast(names);
  const list = last && ts.isVariableStatement(last) ? last.declarationList : last;
  return (
    !!list &&
    ts.isVariableDeclarationList(list) &&
    list.declarations.some((d) => names(d.name) && d.initializer?.getText().replace(/n$/, '') === value)
  );
}

// `for (const x of xs)` over a readonly array parameter or const array local reads `xs[k]` for a
// counter k from 0 to xs.length. `for (const [i, x] of xs.entries())` names k.
export function forOf(lowering: Lowering, node: ts.ForOfStatement, scope: Scope): Stmt[] {
  const loc = location(node);
  const list = node.initializer;
  if (
    node.awaitModifier ||
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    list.declarations.length !== 1
  )
    fail(node, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
  const binding = list.declarations[0]!.name;
  let source = node.expression;
  let index: ts.Identifier | undefined;
  let element: ts.Identifier;
  if (ts.isArrayBindingPattern(binding)) {
    const [i, x] = binding.elements;
    if (
      binding.elements.length !== 2 ||
      !i ||
      !x ||
      !ts.isBindingElement(i) ||
      !ts.isBindingElement(x) ||
      i.dotDotDotToken ||
      x.dotDotDotToken ||
      i.initializer ||
      x.initializer ||
      !ts.isIdentifier(i.name) ||
      !ts.isIdentifier(x.name) ||
      !ts.isCallExpression(source) ||
      source.arguments.length ||
      source.questionDotToken ||
      !ts.isPropertyAccessExpression(source.expression) ||
      source.expression.questionDotToken ||
      source.expression.name.text !== 'entries'
    )
      fail(binding, 'Expected for (const [i, x] of xs.entries()) over a readonly array');
    index = i.name;
    element = x.name;
    source = source.expression.expression;
  } else if (ts.isIdentifier(binding)) element = binding;
  else fail(binding, 'Expected for (const x of xs) or for (const [i, x] of xs.entries())');
  const array = ts.isIdentifier(source) ? scope.get(lowering.irName(source)) : undefined;
  if (!isArray(array) || !ts.isIdentifier(source))
    fail(
      node.expression,
      'for...of is only supported over a readonly array parameter or const array local. Strings, Maps, Sets and other iterables are unsupported',
    );
  const name = lowering.irName(source);
  const inner = new Map(scope);
  const first = index && lowering.introduce(index, inner);
  const item = lowering.introduce(element, inner);
  const k = first ?? item + '#index';
  const kLoc = index ? location(index) : loc;
  const at = location(element);
  const counter: Expr = { loc: kLoc, kind: 'var', name: k };
  inner.set(k, 'number');
  const test: Expr = {
    loc: location(node.expression),
    kind: 'binary',
    op: '<',
    left: counter,
    right: { loc: location(source), kind: 'length', name },
  };
  const next: Stmt = {
    loc: kLoc,
    kind: 'assign',
    name: k,
    expr: { loc: kLoc, kind: 'binary', op: '+', left: counter, right: { loc: kLoc, kind: 'literal', value: 1 } },
  };
  const read: Stmt = {
    loc: at,
    kind: 'const',
    name: item,
    expr: { loc: at, kind: 'index', name, index: counter },
  };
  const head = (body: Scope) => {
    body.set(item, elementSort(array));
    return [read];
  };
  return [
    { loc: kLoc, kind: 'let', name: k, expr: { loc: kLoc, kind: 'literal', value: 0 } },
    ...loop(lowering, node, inner, test, head, [next], true),
  ];
}

// `for (let i = a; test; update) body` is `let i = a; while (test) { body; update }`,
// and `continue` is `update; continue`. Without closures the per-iteration binding is unobservable.
export function forLoop(lowering: Lowering, node: ts.ForStatement, scope: Scope): Stmt[] {
  const inner = new Map(scope);
  const init = node.initializer;
  if (init && (!ts.isVariableDeclarationList(init) || (init.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Let))
    fail(init, 'Expected a let declaration in the for initializer');
  if (!node.condition) fail(node, 'Unsupported for loop without a condition');
  const start = init ? variables(lowering, init, inner, false) : [];
  const test = condition(lowering, node.condition, inner);
  const update = node.incrementor ? assign(lowering, node.incrementor, node.incrementor, inner) : [];
  if (!update) fail(node.incrementor!, 'Expected an update such as i++, i--, i += c or i -= c');
  return [...start, ...loop(lowering, node, inner, test, undefined, update)];
}
