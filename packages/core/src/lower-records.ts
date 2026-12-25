import ts from 'typescript';
import { sortParts, type Expr, type Fn, type Shape, type Sort } from './ir.js';
import type { Scope } from './loop-inference.js';
import { convert, type Lowering, type Mode } from './lowering.js';
import type { Typed } from './scalar.js';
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
  // TypeScript has already checked the field names. A string leaf is read by text().
  if (node.questionDotToken || !ts.isPropertyAccessExpression(node) || typeof parent.sort === 'string')
    return fail(node, 'Read record fields by name, as in p.x');
  const field = parent.sort.find((f) => f.name === node.name.text)!;
  return { name: parent.name + '.' + field.name, sort: field.sort };
}

// A record argument is a record parameter (or nested field) with at least the
// expected fields, or a fresh literal with exactly those fields. Literal
// values are lowered in source order, then arranged in parameter order.
// An optional field that a literal leaves out is undefined. `trusted` names a function of a package.
export function recordArgument(
  lowering: Lowering,
  arg: ts.Expression,
  shape: Shape,
  scope: Scope,
  mode: Mode,
  trusted?: string,
): Expr[] {
  const loc = location(arg);
  const absent: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
  const field = (name: string, sort: Sort, value: Typed, node: ts.Node): Expr => {
    // The contract of a package can read a field after its default, and a declaration does not show the default.
    if (trusted && sortParts(sort).undefined && sortParts(value.sort).undefined)
      fail(
        node,
        `The declaration of ${trusted} does not show whether ${name} has a default. Pass a value that is not undefined`,
      );
    return convert(value, sort, node);
  };
  // TypeScript has checked the shape, but int, float64 and float32 are all number there.
  const project = (source: Shape[number], want: Shape): Expr[] =>
    want.flatMap(({ name, sort }) => {
      const own = (source.sort as Shape).find((f) => f.name === name);
      // TypeScript lets the type leave out an optional field that the object can still have.
      if (!own) return fail(arg, `The type of the argument does not say what its field ${name} holds`);
      const path = { name: source.name + '.' + name, sort: own.sort };
      if (typeof sort !== 'string') return project(path, sort);
      if (typeof own.sort !== 'string' || sortParts(own.sort).base !== sortParts(sort).base)
        return fail(arg, 'Record argument needs field ' + name + ' of type ' + sort);
      return [field(name, sort, { sort: own.sort, expr: { loc, kind: 'var', name: path.name } }, arg)];
    });
  const source = recordPath(lowering, arg);
  if (source) return project(source, shape);
  if (!ts.isObjectLiteralExpression(arg)) return fail(arg, 'Expected a record parameter or a fresh record literal');
  const values = new Map<string, Expr[]>();
  for (const p of arg.properties) {
    if ((!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || !ts.isIdentifier(p.name))
      fail(p, 'Expected a named data field');
    const name = p.name.text;
    const { sort } = shape.find((f) => f.name === name)!;
    const value = ts.isPropertyAssignment(p) ? p.initializer : p.name;
    values.set(
      name,
      typeof sort === 'string'
        ? [field(name, sort, lowering.expression(value, scope, mode), value)]
        : recordArgument(lowering, value, sort, scope, mode, trusted),
    );
  }
  return shape.flatMap(({ name, sort }) => values.get(name) ?? field(name, sort as Sort, absent, arg));
}
