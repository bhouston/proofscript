import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { Arith, Bool } from 'z3-solver';
import { getContext } from './engine.js';
import type { Report } from './ir.js';

/** Dimensions of a component store, measured in elements. */
export interface ComponentLayout {
  /** Number of elements in the view. */
  length: number;
  /** Distance between consecutive rows. */
  stride: number;
  /** Index of the first component within each row. */
  offset: number;
  /** Number of components per row belonging to the attribute. */
  width: number;
}

/**
 * Verify that an unnormalized setComponent method updates exactly the intended cell.
 * Assumes stable fields, an attached numeric typed array and a complete indexed row.
 * @param file - JavaScript source to inspect.
 * @param owner - Class declaring the method.
 * @param layout - Fixed metadata, or omit to check all supported layouts symbolically.
 * @returns A verification report including a counterexample when one is available.
 */
export async function verifyComponentStore(file: string, owner: string, layout?: ComponentLayout): Promise<Report> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const classes = source.statements.filter(ts.isClassDeclaration).filter((c) => c.name?.text === owner);
  const members = classes[0]?.members.filter(
    (m) =>
      m.name &&
      (ts.isComputedPropertyName(m.name) ||
        (ts.isIdentifier(m.name) && m.name.text === 'setComponent') ||
        (ts.isStringLiteral(m.name) && m.name.text === 'setComponent')),
  );
  const method = members?.[0];
  const { line, character } = source.getLineAndCharacterOfPosition(method?.getStart() ?? 0);
  const reject = (message: string, counterexample?: Record<string, string>): Report => ({
    verified: [],
    diagnostics: [{ file, line: line + 1, column: character + 1, message, counterexample }],
  });
  const unsupported = () => reject('Unsupported setComponent layout or method body');
  if (
    (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length ||
    classes.length !== 1 ||
    members?.length !== 1 ||
    !method ||
    !ts.isMethodDeclaration(method) ||
    method.name.getText() !== 'setComponent' ||
    method.modifiers?.length ||
    method.asteriskToken ||
    method.parameters.map((p) => p.getText()).join(',') !== 'index,component,value' ||
    method.body?.statements.length !== 3
  )
    return unsupported();
  const [guard, write, exit] = method.body.statements;
  if (
    !/^if\s*\(\s*this\.normalized\s*\)\s*value\s*=\s*this\._normalize\(\s*value\s*\);$/.test(guard.getText()) ||
    !ts.isReturnStatement(exit) ||
    exit.expression?.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isExpressionStatement(write) ||
    !ts.isBinaryExpression(write.expression) ||
    write.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    write.expression.right.getText() !== 'value' ||
    !ts.isElementAccessExpression(write.expression.left)
  )
    return unsupported();
  const access = write.expression.left;
  const interleaved = access.expression.getText() === 'this.data.array';
  if (access.questionDotToken || (!interleaved && access.expression.getText() !== 'this.array')) return unsupported();

  const ctx = await getContext();
  const { Int } = ctx;
  const solver = new ctx.Solver();
  solver.set('timeout', 5000);
  const vars = {
    length: Int.const('length'),
    stride: Int.const('stride'),
    offset: Int.const('offset'),
    width: Int.const('width'),
    index: Int.const('index'),
    component: Int.const('component'),
  };
  const { length, stride, offset, width, index, component } = vars;
  if (layout) {
    for (const key of ['length', 'stride', 'offset', 'width'] as const) {
      if (!Number.isSafeInteger(layout[key])) return reject('Expected safe integer layout metadata');
      solver.add(vars[key].eq(layout[key]));
    }
  }
  if (!interleaved) solver.add(offset.eq(0), width.eq(stride));
  const row = index.mul(stride);
  solver.add(
    length.le(Number.MAX_SAFE_INTEGER),
    width.gt(0),
    offset.ge(0),
    offset.add(width).le(stride),
    component.ge(0),
    component.lt(width),
    index.ge(0),
    row.add(stride).le(length),
  );
  const feasible = await solver.check();
  if (feasible !== 'sat')
    return reject(feasible === 'unknown' ? 'Layout solver inconclusive' : 'Invalid layout or no complete row');

  const inputs = new Map<string, Arith>([
    ['index', index],
    ['component', component],
    [interleaved ? 'this.data.stride' : 'this.itemSize', stride],
  ]);
  if (interleaved) inputs.set('this.offset', offset);
  const unsafe: Bool[] = [];
  function address(n: ts.Expression): Arith | undefined {
    if (ts.isParenthesizedExpression(n)) return address(n.expression);
    if (ts.isNumericLiteral(n) && Number.isSafeInteger(Number(n.text))) return Int.val(Number(n.text));
    if (!ts.isBinaryExpression(n)) return inputs.get(n.getText());
    const a = address(n.left),
      b = address(n.right);
    if (!a || !b) return;
    const v =
      n.operatorToken.kind === ts.SyntaxKind.PlusToken
        ? a.add(b)
        : n.operatorToken.kind === ts.SyntaxKind.AsteriskToken
          ? a.mul(b)
          : n.operatorToken.kind === ts.SyntaxKind.MinusToken
            ? a.sub(b)
            : undefined;
    if (v) unsafe.push(v.lt(Number.MIN_SAFE_INTEGER), v.gt(Number.MAX_SAFE_INTEGER));
    return v;
  }
  const actual = address(access.argumentExpression);
  if (!actual) return unsupported();
  // Int tokens stand for arbitrary stored bit patterns, including the
  // converted value. Probe any backing-store cell, even outside the view.
  const base = Int.const('base'),
    probe = Int.const('probe');
  // oxlint-disable-next-line unicorn/no-array-sort -- Z3 sort constructor
  const before = ctx.Array.const('before', Int.sort(), Int.sort());
  const value = Int.const('stored');
  const expected = row.add(offset).add(component);
  const after = before.store(base.add(actual), value);
  solver.add(
    base.ge(0),
    ctx.Or(
      ...unsafe,
      actual.lt(0),
      actual.ge(length),
      actual.neq(expected),
      after.select(base.add(expected)).neq(value),
      probe.neq(base.add(expected)).and(after.select(probe).neq(before.select(probe))),
    ),
  );
  const result = await solver.check();
  if (result === 'unknown') return reject('Layout solver inconclusive');
  if (result === 'sat') {
    const model = solver.model();
    return reject(
      'Unsafe arithmetic, out-of-bounds or incorrect component store',
      Object.fromEntries(Object.entries(vars).map(([key, v]) => [key, model.eval(v, true).toString()])),
    );
  }
  return { verified: [owner + '.setComponent'], diagnostics: [] };
}
