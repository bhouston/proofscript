import ts from 'typescript';
import { refuseNil } from './declared-sorts.js';
import type { Expr, Field, Shape, Sort } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { dateHint } from './unsupported.js';
import { numericRefinement, numericSort } from './numeric-refinement.js';

type Fail = (node: ts.Node, reason: string) => never;

// A type such as uint8 restricts its sort. Lowering turns this into a premise
// for a parameter field and an obligation for a result field.
function refined(type: string | undefined) {
  return type && numericRefinement(type, '', { file: '', line: 0, column: 0 }, false) ? { refinement: type } : {};
}

// Inline records have no aliases, index signatures, getters or inherited fields.
// A two-arm union uses a literal ok flag. Only the success arm carries data.
export function recordFields(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  numeric: Sort,
  fail: Fail,
): Field[] | undefined {
  if (!type) return;
  const tagged = ts.isUnionTypeNode(type);
  const arms = tagged ? type.types : [type];
  if (!arms.some(ts.isTypeLiteralNode)) return;
  if (tagged && arms.length !== 2) fail(type, 'Expected two record variants');
  const fields: Field[] = [];
  const tags = new Set<boolean>();
  for (const arm of arms) {
    if (!ts.isTypeLiteralNode(arm)) return fail(arm, 'Expected inline record type');
    let tag: boolean | undefined;
    for (const prop of arm.members) {
      if (
        !ts.isPropertySignature(prop) ||
        !ts.isIdentifier(prop.name) ||
        prop.name.text === '__proto__' ||
        !prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        prop.questionToken ||
        !prop.type
      )
        return fail(prop, 'Expected a required readonly data field');
      const name = prop.name.text;
      if (tagged && name === 'ok') {
        const literal = ts.isLiteralTypeNode(prop.type) && prop.type.literal.kind;
        if (literal !== ts.SyntaxKind.TrueKeyword && literal !== ts.SyntaxKind.FalseKeyword)
          return fail(prop, 'Expected a literal boolean ok tag');
        tag = literal === ts.SyntaxKind.TrueKeyword;
        tags.add(tag);
        continue;
      }
      const numericType = numericAnnotationName(prop.type, checker);
      const sort =
        prop.type.kind === ts.SyntaxKind.BigIntKeyword
          ? 'bigint'
          : prop.type.kind === ts.SyntaxKind.NumberKeyword
            ? numeric
            : prop.type.kind === ts.SyntaxKind.BooleanKeyword
              ? 'boolean'
              : (numericSort(numericType) ?? fail(prop, 'Expected a scalar field type'));
      if (fields.some((f) => f.name === name)) fail(prop, 'Duplicate record field');
      fields.push({ name, sort, ...refined(numericType), ...(tagged && { payload: true }) });
    }
    if (tagged && (tag === undefined || (!tag && arm.members.length !== 1)))
      fail(arm, 'Expected a success record and a bare false ok tag');
  }
  if (!fields.length || (tagged && tags.size !== 2)) fail(type, 'Invalid record result');
  if (tagged) fields.unshift({ name: 'ok', sort: 'boolean' });
  return fields;
}

export function recordValues(
  givenNode: ts.Expression,
  fields: Field[],
  expected: (e: ts.Expression, sort: Sort) => Expr,
  fail: Fail,
): Expr[] {
  let node = givenNode;
  // A concise arrow must put its literal in parentheses.
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (!ts.isObjectLiteralExpression(node)) return fail(node, 'Return a fresh object literal');
  const props = new Map<string, ts.Expression>();
  for (const p of node.properties) {
    if (
      (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) ||
      !ts.isIdentifier(p.name) ||
      props.has(p.name.text) ||
      !fields.some((f) => f.name === p.name.getText())
    )
      return fail(p, 'Expected unique declared record fields');
    props.set(p.name.text, ts.isPropertyAssignment(p) ? p.initializer : p.name);
  }
  const tag = props.get('ok');
  const ok = tag?.kind === ts.SyntaxKind.TrueKeyword;
  if (fields.some((f) => f.payload) && !ok && tag?.kind !== ts.SyntaxKind.FalseKeyword)
    fail(node, 'Return an explicit ok tag');
  return fields.map(({ name, sort, payload }) => {
    const value = props.get(name);
    if (payload && !ok) {
      if (value) fail(value, 'No payload on failure');
      // Padding for merging paths. A separate obligation guards every read.
      // Zero lies in every refined numeric type.
      return {
        kind: 'literal',
        loc: expected(tag!, 'boolean').loc,
        value: sort === 'bigint' ? 0n : sort === 'boolean' ? false : 0,
        floating: sort === 'float64' || sort === 'float32',
      };
    }
    if (!value) return fail(node, 'Missing field ' + name);
    return expected(value, sort);
  });
}

// Fields of a record parameter type: an inline type literal, or a named
// interface, type alias or JSDoc typedef of one. Every field must be a required
// readonly data property. Callers supply only own data properties, as checked
// exports enforce, so each read is a stable value.
function members(type: ts.TypeNode, checker: ts.TypeChecker, fail: Fail): ts.NodeArray<ts.TypeElement> | undefined {
  if (ts.isTypeLiteralNode(type)) return type.members;
  if (!ts.isTypeReferenceNode(type) || type.typeArguments) return;
  let symbol = checker.getSymbolAtLocation(type.typeName);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  // An unresolved name. TypeScript does not report one in a declaration file.
  if (!symbol?.declarations) return;
  const { declarations } = symbol;
  const declaration = declarations[0]!;
  if (ts.isInterfaceDeclaration(declaration)) {
    // A generic interface needs type arguments, which were rejected above.
    if (declarations.length !== 1 || declaration.heritageClauses)
      fail(
        type,
        symbol.name === 'Date' ? dateHint : 'Expected a record interface without extends or merged declarations',
      );
    return declaration.members;
  }
  // A generic alias needs type arguments, which were rejected above.
  if (ts.isTypeAliasDeclaration(declaration)) return members(declaration.type, checker, fail);
  if (
    ts.isJSDocTypedefTag(declaration) &&
    declaration.typeExpression &&
    ts.isJSDocTypeExpression(declaration.typeExpression)
  )
    return members(declaration.typeExpression.type, checker, fail);
}

export function recordShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  numeric: Sort,
  fail: Fail,
  open: ts.NodeArray<ts.TypeElement>[] = [],
): Shape | undefined {
  const list = type && members(type, checker, fail);
  return list && fieldsOf(list, type, checker, numeric, fail, open);
}

// A top-level interface or type alias that declares a valid record type runs
// no code and is accepted silently. Other type declarations are reported.
const reject = (): never => {
  throw new Error('Not a record');
};

export function recordDeclaration(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) return false;
  try {
    if (ts.isTypeAliasDeclaration(node)) return !!recordShape(node.type, checker, 'number', reject);
    return !node.heritageClauses && !!fieldsOf(node.members, node, checker, 'number', reject, []);
  } catch {
    return false;
  }
}

function fieldsOf(
  list: ts.NodeArray<ts.TypeElement>,
  type: ts.Node,
  checker: ts.TypeChecker,
  numeric: Sort,
  fail: Fail,
  open: ts.NodeArray<ts.TypeElement>[],
): Shape {
  if (open.includes(list)) return fail(type, 'Recursive record types are unsupported');
  if (!list.length) fail(type, 'Expected a record with at least one field');
  const shape: Shape = [];
  for (const prop of list) {
    if (ts.isIndexSignatureDeclaration(prop))
      fail(prop, 'Index signatures are unsupported. Declare each field by name');
    if (!ts.isPropertySignature(prop)) fail(prop, 'Expected a data field, not a method or signature');
    if (!ts.isIdentifier(prop.name) || prop.name.text === '__proto__')
      fail(prop, 'Expected a plain field name other than __proto__');
    if (prop.questionToken) fail(prop, 'Optional record fields are unsupported');
    if (!prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) || !prop.type)
      fail(prop, 'Expected a required readonly data field');
    const name = prop.name.text;
    const kind = prop.type.kind;
    refuseNil(prop.type, checker, 'Record fields');
    const numericType = numericAnnotationName(prop.type, checker);
    const sort =
      kind === ts.SyntaxKind.BigIntKeyword
        ? 'bigint'
        : kind === ts.SyntaxKind.NumberKeyword
          ? numeric
          : kind === ts.SyntaxKind.BooleanKeyword
            ? 'boolean'
            : kind === ts.SyntaxKind.StringKeyword
              ? 'string'
              : (numericSort(numericType) ??
                recordShape(prop.type, checker, numeric, fail, [...open, list]) ??
                fail(
                  prop.type,
                  'Record fields must be number, int, float64, float32, bigint, boolean, string or a nested readonly record',
                ));
    shape.push({ name, sort, ...refined(numericType) });
  }
  return shape;
}

export function leaves(prefix: string, shape: Shape): { name: string; sort: Sort; refinement?: string }[] {
  return shape.flatMap(({ name, sort, refinement }) =>
    typeof sort === 'string'
      ? [{ name: prefix + '.' + name, sort, ...(refinement && { refinement }) }]
      : leaves(prefix + '.' + name, sort),
  );
}
