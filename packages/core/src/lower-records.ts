import ts from 'typescript';
import { sortParts, type Expr, type Fn, type Shape, type Sort, type Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { contract, convert, type Lowering, type Mode } from './lowering.js';
import { leaves, missingField, propertyKey } from './records.js';
import { platformFile } from './library.js';
import { numericRefinement } from './numeric-refinement.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

export function bindRecord(lowering: Lowering, id: ts.Identifier, fields: NonNullable<Fn['fields']>) {
  const { checker, records } = lowering;
  const binding = checker.getSymbolAtLocation(id);
  if (!binding) fail(id, 'Unbound record');
  records.set(binding, fields);
}

/** The binding that a name reads, also in the shorthand `{ name }`. */
const valueSymbol = (node: ts.Identifier, checker: ts.TypeChecker) =>
  ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);

const missing = (node: ts.Node, field: ts.Symbol | undefined, checker: ts.TypeChecker) =>
  missingField(node, field?.declarations?.[0], checker, !!field && !!(field.flags & ts.SymbolFlags.Optional));

export function recordPath(lowering: Lowering, node: ts.Expression): Shape[number] | undefined {
  const { checker, recordParams } = lowering;
  if (ts.isIdentifier(node)) {
    const binding = valueSymbol(node, checker);
    return binding && recordParams.get(binding);
  }
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
  const parent = recordPath(lowering, node.expression);
  if (!parent) return;
  // A string leaf is read by text().
  if (node.questionDotToken || !ts.isPropertyAccessExpression(node) || typeof parent.sort === 'string')
    return fail(node, 'Read record fields by name, as in p.x');
  const field = parent.sort.find((f) => f.name === node.name.text);
  if (!field) return missing(node, checker.getSymbolAtLocation(node.name), checker);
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
  missing(id, field, checker);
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

/** Whether an expression is a parameter, or a property that the type of one declares as data. Reading it has no effect. */
function isStored(node: ts.Expression, checker: ts.TypeChecker): boolean {
  if (ts.isPropertyAccessExpression(node))
    return (
      !node.questionDotToken &&
      !!checker
        .getSymbolAtLocation(node.name)
        ?.declarations?.every(
          (d) => (ts.isPropertySignature(d) || ts.isMethodSignature(d)) && !platformFile(d.getSourceFile()),
        ) &&
      isStored(node.expression, checker)
    );
  if (!ts.isIdentifier(node)) return false;
  let from = valueSymbol(node, checker)?.valueDeclaration;
  while (from && ts.isBindingElement(from)) from = from.parent.parent;
  return !!from && ts.isParameter(from);
}

/** The names in a chain of properties, from the parameter on. */
function steps(node: ts.Expression, checker: ts.TypeChecker): { name: string; optional?: boolean }[] {
  if (!ts.isPropertyAccessExpression(node)) return [{ name: node.getText() }];
  const optional = !!(checker.getSymbolAtLocation(node.name)!.flags & ts.SymbolFlags.Optional);
  return [...steps(node.expression, checker), { name: node.name.text, optional }];
}

const computed = (d: ts.Declaration) => ts.isAccessor(d) || ts.isAutoAccessorPropertyDeclaration(d);
const plain = (field: ts.Symbol) =>
  !(field.flags & ts.SymbolFlags.Accessor) &&
  !field.declarations?.some((d) => computed(d) || platformFile(d.getSourceFile()));

/**
 * Check that each field that a parameter declares as data is data in the type of the argument. TypeScript accepts a
 * getter there, which would run in the called function, and hides one behind a type that leaves out an optional field.
 */
export function checkFields(checker: ts.TypeChecker, arg: ts.Expression, wanted: ts.Type) {
  const seen = new Map<ts.Type, Set<ts.Type>>();
  let left = 1000;
  // The object types that a value can have.
  const objects = (type: ts.Type) =>
    (type.isUnion() ? type.types : [type])
      .map((t) => checker.getBaseConstraintOfType(t) ?? t)
      .flatMap((t) => (t.isUnion() ? t.types : [t]))
      .filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)));
  const fields = (type: ts.Type) =>
    type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)
      ? checker.getPropertiesOfType(type).filter(plain)
      : [];
  const refuse = (name: string) =>
    fail(
      arg,
      `The type of the argument does not declare ${name} as a plain field, so reading it could run a getter. Pass a new object with the values`,
    );
  function compare(given: ts.Type, want: ts.Type, path: string) {
    if (given === want || seen.get(want)?.has(given)) return;
    seen.set(want, (seen.get(want) ?? new Set()).add(given));
    for (const to of objects(want))
      for (const field of fields(to))
        for (const from of objects(given)) {
          // A value of a union has the fields of the member that it fits.
          if (want.isUnion() && !checker.isTypeAssignableTo(from, to)) continue;
          const found = checker.getPropertyOfType(from, field.name);
          if (!found || !plain(found)) return refuse(path + field.name);
          if (--left < 0)
            fail(arg, 'The types of the argument and the parameter have too many nested fields to compare');
          compare(checker.getTypeOfSymbol(found), checker.getTypeOfSymbol(field), path + field.name + '.');
        }
  }
  function visit(node: ts.Expression, want: ts.Type, path: string): void {
    // A cast in a comment does not change the object.
    if (ts.isParenthesizedExpression(node)) return visit(node.expression, want, path);
    if (!ts.isObjectLiteralExpression(node)) return compare(checker.getTypeAtLocation(node), want, path);
    for (const [name, value] of dataFields(node))
      for (const to of objects(want)) {
        const field = checker.getPropertyOfType(to, name);
        if (field) visit(value, checker.getTypeOfSymbol(field), path + name + '.');
      }
  }
  visit(arg, wanted, '');
}

/** The expressions that can fail or call a function in the value of a field that the callee does not read. */
function effects(lowering: Lowering, value: ts.Expression, scope: Scope, mode: Mode): Expr[] {
  if (ts.isParenthesizedExpression(value)) return effects(lowering, value.expression, scope, mode);
  if (ts.isObjectLiteralExpression(value))
    return dataFields(value).flatMap(([, inner]) => effects(lowering, inner, scope, mode));
  if (ts.isArrayLiteralExpression(value))
    return value.elements.flatMap((inner) => effects(lowering, inner, scope, mode));
  // Nothing can call the function, because no checked function reads the field.
  if (ts.isArrowFunction(value)) return [];
  if (isStored(value, lowering.checker)) {
    if (ts.isPropertyAccessExpression(value)) (lowering.fn.copied ??= []).push(steps(value, lowering.checker));
    return [];
  }
  const binding = ts.isIdentifier(value) && valueSymbol(value, lowering.checker);
  if (binding && lowering.ghosts.has(binding) && !lowering.proofContext(mode))
    fail(value, 'Ghost values cannot affect executable code');
  if (recordPath(lowering, value) || (ts.isIdentifier(value) && scope.has(lowering.irName(value)))) return [];
  return [lowering.expression(value, scope, mode).expr];
}

// A record argument is a record parameter (or nested field) with at least the
// expected fields, or a fresh literal. Literal values are lowered in source
// order, then arranged in parameter order. The defaults are in the pattern of
// a destructured parameter. An optional field that a literal leaves out is
// undefined. `unread` gets the values that have no input, which the caller
// still evaluates.
export function recordArgument(
  lowering: Lowering,
  arg: ts.Expression,
  shape: Shape,
  scope: Scope,
  mode: Mode,
  pattern?: ts.BindingName,
  unread: Expr[] = [],
): Expr[] {
  const loc = location(arg);
  const element = (name: string) =>
    pattern && ts.isObjectBindingPattern(pattern) ? pattern.elements.find((e) => propertyKey(e) === name) : undefined;
  const absent: Typed = { sort: 'undefined', expr: { kind: 'literal', value: undefined, loc } };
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
      return [convert({ sort: field.sort, expr: { loc, kind: 'var', name: path.name } }, sort, arg)];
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
        ? [convert(lowering.expression(value, scope, mode), field.sort, value)]
        : recordArgument(lowering, value, field.sort, scope, mode, element(name)?.name, unread),
    );
  }
  return shape.flatMap(({ name, sort, optional }) => {
    const given = values.get(name);
    if (given) return given;
    if (optional) return [convert(absent, sort as Sort, arg)];
    const initial = element(name)?.initializer;
    if (!initial)
      return fail(
        arg,
        `The declaration does not show whether the field ${name} has a default. Pass a value that is not undefined`,
      );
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
