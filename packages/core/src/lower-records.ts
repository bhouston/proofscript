import ts from 'typescript';
import { sortParts, type Expr, type Fn, type Shape, type Sort, type Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { contract, convert, type Lowering, type Mode } from './lowering.js';
import { leaves, missingField, propertyKey } from './records.js';
import { numericRefinement } from './numeric-refinement.js';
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
  // A string leaf is read by text().
  if (node.questionDotToken || !ts.isPropertyAccessExpression(node) || typeof parent.sort === 'string')
    return fail(node, 'Read record fields by name, as in p.x');
  const field = parent.sort.find((f) => f.name === node.name.text);
  if (!field) return missingField(node, checker.getSymbolAtLocation(node.name)?.declarations?.[0], checker);
  return { name: parent.name + '.' + field.name, sort: field.sort };
}

/** Whether an expression is a record parameter or is read from one. Nothing is reported. */
export function ofRecord(lowering: Lowering, node: ts.Expression): boolean {
  let root = node;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isParenthesizedExpression(root)
  )
    root = root.expression;
  return ts.isIdentifier(root) && !!recordPath(lowering, root);
}

/** Reject a write to a record parameter, which the caller would see. */
export const changedRecord = (node: ts.Node): never =>
  fail(
    node,
    `Object parameter ${node.getText()} is changed here, but a checked function can only read it. Return the new value instead`,
  );

/** Say why a name that a destructured parameter binds has no value here. */
export function missingBinding(lowering: Lowering, id: ts.Identifier) {
  const { checker } = lowering;
  const element = checker.getSymbolAtLocation(id)?.valueDeclaration;
  if (!element || !ts.isBindingElement(element)) return;
  const field = checker.getTypeAtLocation(element.parent).getProperty(propertyKey(element));
  missingField(id, field?.declarations?.[0], checker);
}

const dataFields = (literal: ts.ObjectLiteralExpression) =>
  literal.properties.map((p): [name: string, value: ts.Expression] => {
    if (
      (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) ||
      !ts.isIdentifier(p.name) ||
      // The object would inherit from the value.
      p.name.text === '__proto__'
    )
      return fail(p, 'Expected a named data field');
    return [p.name.text, ts.isPropertyAssignment(p) ? p.initializer : p.name];
  });

/** The expressions that can fail or call a function in the value of a field that the callee does not read. */
function effects(lowering: Lowering, value: ts.Expression, scope: Scope, mode: Mode): Expr[] {
  if (ts.isParenthesizedExpression(value)) return effects(lowering, value.expression, scope, mode);
  if (ts.isObjectLiteralExpression(value))
    return dataFields(value).flatMap(([, inner]) => effects(lowering, inner, scope, mode));
  if (ts.isArrayLiteralExpression(value))
    return value.elements.flatMap((inner) => effects(lowering, inner, scope, mode));
  // Nothing can call the function, because no checked function reads the field.
  if (ts.isArrowFunction(value)) return [];
  if (recordPath(lowering, value) || (ts.isIdentifier(value) && scope.has(lowering.irName(value)))) return [];
  return [lowering.expression(value, scope, mode).expr];
}

// A record argument is a record parameter (or nested field) with at least the
// expected fields, or a fresh literal. Literal values are lowered in source
// order, then arranged in parameter order. The defaults are in the pattern of
// a destructured parameter. An optional field that a literal leaves out is
// undefined. `unread` gets the values that have no input, which the caller
// still evaluates. `trusted` names a function of a package.
export function recordArgument(
  lowering: Lowering,
  arg: ts.Expression,
  shape: Shape,
  scope: Scope,
  mode: Mode,
  pattern?: ts.BindingName,
  unread: Expr[] = [],
  trusted?: string,
): Expr[] {
  const loc = location(arg);
  const element = (name: string) =>
    pattern && ts.isObjectBindingPattern(pattern) ? pattern.elements.find((e) => propertyKey(e) === name) : undefined;
  const absent: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
  const store = (name: string, sort: Sort, value: Typed, node: ts.Node): Expr => {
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
      const field = typeof source.sort === 'string' ? undefined : source.sort.find((f) => f.name === name);
      // Its type can leave out an optional field that the object has.
      if (!field) return fail(arg, `The type of the argument needs a field ${name} of a supported type`);
      const path = { name: source.name + '.' + name, sort: field.sort };
      if (typeof sort !== 'string') return project(path, sort);
      if (typeof field.sort !== 'string' || sortParts(field.sort).base !== sortParts(sort).base)
        return fail(arg, 'Record argument needs field ' + name + ' of type ' + sort);
      return [store(name, sort, { sort: field.sort, expr: { loc, kind: 'var', name: path.name } }, arg)];
    });
  const source = recordPath(lowering, arg);
  if (source) return project(source, shape);
  if (!ts.isObjectLiteralExpression(arg)) return fail(arg, 'Expected a record parameter or a fresh record literal');
  const values = new Map<string, Expr[]>();
  for (const [name, value] of dataFields(arg)) {
    const field = shape.find((f) => f.name === name);
    if (!field) {
      unread.push(...effects(lowering, value, scope, mode));
      continue;
    }
    values.set(
      name,
      typeof field.sort === 'string'
        ? [store(name, field.sort, lowering.expression(value, scope, mode), value)]
        : recordArgument(lowering, value, field.sort, scope, mode, element(name)?.name, unread, trusted),
    );
  }
  return shape.flatMap(({ name, sort, optional }) => {
    const given = values.get(name);
    if (given) return given;
    if (optional) return [store(name, sort as Sort, absent, arg)];
    const initial = element(name)?.initializer;
    if (!initial) return fail(arg, 'Missing field ' + name);
    return [lowering.expected(initial, new Map(), mode, sort as Sort)];
  });
}

/** Check each default of a destructured parameter against the type of its field, whoever leaves the field out. */
export function checkDefaults(
  lowering: Lowering,
  parameter: ts.ParameterDeclaration & { name: ts.ObjectBindingPattern },
  shape: Shape,
): Stmt[] {
  const checked: Stmt[] = [];
  const check = (expr: Expr, sort: Sort, refinement: string | undefined) => {
    const { loc } = expr;
    const name = `#default:${parameter.getStart()}:${checked.length}`;
    checked.push({ kind: 'const', loc, name, expr });
    const test = refinement && numericRefinement(refinement, name, loc, false, sort);
    if (test) checked.push({ kind: 'assert', loc, expr: test, refinement });
  };
  const visit = (pattern: ts.ObjectBindingPattern, fields: Shape) => {
    for (const { name, sort, refinement } of fields) {
      const element = pattern.elements.find((e) => propertyKey(e) === name);
      if (!element) continue;
      if (element.initializer)
        check(lowering.expected(element.initializer, new Map(), contract, sort as Sort), sort as Sort, refinement);
      if (ts.isObjectBindingPattern(element.name)) visit(element.name, sort as Shape);
    }
  };
  visit(parameter.name, shape);
  if (parameter.initializer) {
    const values = recordArgument(lowering, parameter.initializer, shape, new Map(), contract, parameter.name);
    leaves('', shape).forEach(({ sort, refinement }, i) => check(values[i]!, sort, refinement));
  }
  return checked;
}
