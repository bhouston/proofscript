import ts from 'typescript';
import type { Expr, Fn, Shape } from './ir.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import { fail, location } from './unsupported.js';

export function bindRecord(lowering: Lowering, id: ts.Identifier, fields: NonNullable<Fn['fields']>) {
  const { checker, records } = lowering;
  const binding = checker.getSymbolAtLocation(id);
  if (!binding) fail(id, 'Unbound record');
  records.set(binding, fields);
}

export function recordPath(lowering: Lowering, node: ts.Expression): Shape[number] | undefined {
  const { checker, recordParams } = lowering;
  if (ts.isIdentifier(node)) {
    const binding = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return binding && recordParams.get(binding);
  }
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  const parent = recordPath(lowering, node.expression);
  if (!parent) return;
  // TypeScript has already checked the field names. A string leaf is read by text(lowering).
  if (node.questionDotToken || !ts.isPropertyAccessExpression(node) || typeof parent.sort === 'string')
    return fail(node, 'Read record fields by name, as in p.x');
  const field = parent.sort.find((f) => f.name === node.name.text)!;
  return { name: parent.name + '.' + field.name, sort: field.sort };
}

// A record argument is a record parameter (or nested field) with at least the
// expected fields, or a fresh literal with exactly those fields. Literal
// values are lowered in source order, then arranged in parameter order.
export function recordArgument(lowering: Lowering, arg: ts.Expression, shape: Shape, scope: Scope, mode: Mode): Expr[] {
  const loc = location(arg);
  // TypeScript has checked the shape, but int, float64 and float32 are all number there.
  const project = (source: Shape[number], want: Shape): Expr[] =>
    want.flatMap(({ name, sort }) => {
      const field = (source.sort as Shape).find((f) => f.name === name)!;
      const path = { name: source.name + '.' + name, sort: field.sort };
      if (typeof sort !== 'string') return project(path, sort);
      if (field.sort !== sort) fail(arg, 'Record argument needs field ' + name + ' of type ' + sort);
      return [{ loc, kind: 'var', name: path.name } as Expr];
    });
  const source = recordPath(lowering, arg);
  if (source) return project(source, shape);
  if (!ts.isObjectLiteralExpression(arg)) return fail(arg, 'Expected a record parameter or a fresh record literal');
  const values = new Map<string, Expr[]>();
  for (const p of arg.properties) {
    if ((!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || !ts.isIdentifier(p.name))
      fail(p, 'Expected a named data field');
    const name = p.name.text;
    const field = shape.find((f) => f.name === name)!;
    const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
    values.set(
      name,
      typeof field.sort === 'string'
        ? [lowering.expected(value, scope, mode, field.sort)]
        : recordArgument(lowering, value, field.sort, scope, mode),
    );
  }
  return shape.flatMap(({ name }) => values.get(name)!);
}
