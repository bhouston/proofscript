import ts from 'typescript';
import { declared, primitive, refuseNil, type Policy } from './declared-sorts.js';
import type { Expr, Field, Shape, Sort } from './ir.js';
import { numericAnnotationName } from './jsdoc-numeric.js';
import { platformFile } from './library.js';
import { dateHint, fail as unsupported, Unsupported } from './unsupported.js';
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

// The members of an object type: an inline type literal, or a named interface,
// type alias or JSDoc typedef of one. A checked function only reads the object,
// and nothing else runs while it does, so each field is one stable value. This
// assumes own data properties, as checked exports enforce.
function members(type: ts.TypeNode, checker: ts.TypeChecker): ts.NodeArray<ts.TypeElement> | undefined {
  if (ts.isTypeLiteralNode(type)) return type.members;
  if (ts.isJSDocTypeLiteral(type))
    unsupported(
      type,
      'Nested @param and @property tags are unsupported. Write the fields in the type, as in {{ x: number }}',
    );
  if (!ts.isTypeReferenceNode(type) || type.typeArguments) return;
  let symbol = checker.getSymbolAtLocation(type.typeName);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  // An unresolved name. TypeScript does not report one in a declaration file.
  if (!symbol?.declarations) return;
  const { declarations } = symbol;
  const declaration = declarations[0]!;
  if (ts.isInterfaceDeclaration(declaration)) {
    // Its properties can be getters whose value changes, such as History.length.
    if (declarations.every((d) => platformFile(d.getSourceFile())))
      unsupported(
        type,
        symbol.name === 'Date'
          ? dateHint
          : `${symbol.name} is a built-in object. Pass the values that the function needs instead`,
      );
    // A generic interface needs type arguments, which were rejected above.
    if (declarations.length !== 1 || declaration.heritageClauses)
      unsupported(type, 'Expected a record interface without extends or merged declarations');
    return declaration.members;
  }
  // A generic alias needs type arguments, which were rejected above.
  if (ts.isTypeAliasDeclaration(declaration)) return members(declaration.type, checker);
  if (ts.isJSDocTypedefTag(declaration) && declaration.typeExpression)
    return members(
      ts.isJSDocTypeExpression(declaration.typeExpression)
        ? declaration.typeExpression.type
        : declaration.typeExpression,
      checker,
    );
}

/** The object types around a field, and how many fields may still be read. */
interface Reading {
  open: ts.NodeArray<ts.TypeElement>[];
  budget: { left: number };
  /** Reject a type with a field that cannot be read. */
  all?: boolean;
}

export function recordShape(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
  { open, budget, all }: Reading = { open: [], budget: { left: 1000 } },
): Shape | undefined {
  const list = type && members(type, checker);
  if (!list) return;
  if (open.includes(list)) unsupported(type, 'Recursive record types are unsupported');
  if (!list.length) unsupported(type, 'Expected a record with at least one field');
  const shape: Shape = [];
  let problem: Unsupported | undefined;
  for (const member of list)
    try {
      // A call has to give a package function its optional fields too. See `recordArgument`.
      shape.push(recordField(member, checker, policy, { open: [...open, list], budget, all }, all));
    } catch (e) {
      // Only a function that uses the field has to know why it is missing. See `missingField`.
      if (!(e instanceof Unsupported) || budget.left < 0 || all) throw e;
      problem ??= e;
    }
  if (!shape.length) throw problem!;
  return shape;
}

/** The field that a member of an object type declares. `optional` admits one that a default replaces. */
function recordField(
  prop: ts.TypeElement,
  checker: ts.TypeChecker,
  policy: Policy,
  reading?: Reading,
  optional = false,
): Shape[number] {
  if (reading && --reading.budget.left < 0)
    unsupported(
      prop,
      'The type has too many nested fields. Declare a type with only the fields that the function reads',
    );
  if (ts.isIndexSignatureDeclaration(prop))
    unsupported(prop, 'Index signatures are unsupported. Declare each field by name');
  if (!ts.isPropertySignature(prop)) unsupported(prop, 'Expected a data field, not a method or signature');
  if (!ts.isIdentifier(prop.name) || prop.name.text === '__proto__')
    unsupported(prop, 'Expected a plain field name other than __proto__');
  if (!prop.type) unsupported(prop, 'Expected a field with a type');
  if (prop.questionToken && !optional)
    unsupported(
      prop,
      'Optional record fields are unsupported. Destructure the parameter and give the field a constant default, as in { x = 0 }',
    );
  refuseNil(prop.type, checker, 'Record fields');
  const numericType = numericAnnotationName(prop.type, checker);
  const sort = numericSort(numericType) ?? recordShape(prop.type, checker, policy, reading);
  if (sort) return { name: prop.name.text, sort, ...refined(numericType) };
  let base: Sort;
  try {
    base = primitive(checker.getTypeFromTypeNode(prop.type), prop.type);
  } catch {
    return unsupported(
      prop.type,
      'Record fields must be number, int, float64, float32, bigint, boolean, string or a nested record',
    );
  }
  return { name: prop.name.text, sort: declared(base, prop.type, checker, policy) };
}

/** Say at a use why a declared field is not in the shape of its record. */
export function missingField(node: ts.Node, declaration: ts.Node | undefined, checker: ts.TypeChecker): never {
  if (declaration && ts.isTypeElement(declaration))
    try {
      recordField(declaration, checker, { mixed: false, floating: true, defaultSort: 'float64' });
    } catch (e) {
      if (e instanceof Unsupported) unsupported(node, e.message);
      throw e;
    }
  return unsupported(
    node,
    declaration ? 'Recursive record types are unsupported' : 'Expected a field that the type of the parameter declares',
  );
}

/** Whether a function can read the field or a part of it, so that the names in its type matter. */
export function readableField(prop: ts.PropertySignature, checker: ts.TypeChecker): boolean {
  try {
    // A pattern can read an object in which every field is optional.
    if (prop.type && members(prop.type, checker)) return true;
    return !!recordField(prop, checker, { mixed: false, floating: true, defaultSort: 'float64' }, undefined, true);
  } catch {
    return false;
  }
}

/**
 * The fields of an object that a package function takes. Its body is not checked, so it can read every field
 * and rely on the range of each, and only `readonly` says that it writes to none.
 */
export function packageRecord(
  param: ts.ParameterDeclaration,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape | undefined {
  const shape = recordShape(type, checker, policy, { open: [], budget: { left: 1000 }, all: true });
  const written = writableField(type, checker);
  if (!written) return shape;
  const path = ts.isIdentifier(param.name) ? `${param.name.text}.${written}` : written;
  unsupported(param, `it can change the field ${path}. Only readonly fields are supported`);
}

/** The path of a field that a function which gets the record could write to. */
function writableField(
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  open: ts.NodeArray<ts.TypeElement>[] = [],
): string | undefined {
  let list: ts.NodeArray<ts.TypeElement> | undefined;
  try {
    list = type && members(type, checker);
  } catch {
    // No function can read such a field.
  }
  if (!list || open.includes(list)) return;
  for (const prop of list) {
    if (!ts.isPropertySignature(prop)) continue;
    const name = prop.name.getText();
    if (!prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword)) return name;
    const nested = writableField(prop.type, checker, [...open, list]);
    if (nested) return name + '.' + nested;
  }
}

/** The name of the property that an element of an object pattern reads. */
export const propertyKey = (element: ts.BindingElement) => (element.propertyName ?? element.name).getText();

/** The fields that a destructured parameter binds, in the order of the pattern. */
export function patternShape(
  pattern: ts.ObjectBindingPattern,
  type: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  policy: Policy,
): Shape {
  const list = type && members(type, checker);
  if (!list)
    return unsupported(
      pattern,
      'A destructured parameter needs an inline object type, an interface or a type alias, without type parameters',
    );
  const keys = new Set<string>();
  return pattern.elements.flatMap((element): Shape => {
    const { name, propertyName, initializer } = element;
    if (element.dotDotDotToken)
      unsupported(element, 'Rest elements are unsupported. Name each field, or take the whole object as a parameter');
    if (propertyName && !ts.isIdentifier(propertyName))
      unsupported(propertyName, 'Destructure fields by a plain name. Computed and quoted keys are unsupported');
    if (ts.isArrayBindingPattern(name))
      unsupported(name, 'Array patterns are unsupported. Name the array and read its elements by index');
    const key = propertyKey(element);
    if (keys.has(key)) unsupported(element, `The pattern reads ${key} twice. Bind it once`);
    keys.add(key);
    const prop = list.find((m) => m.name && ts.isIdentifier(m.name) && m.name.text === key);
    if (ts.isObjectBindingPattern(name)) {
      if (initializer) unsupported(initializer, 'A nested pattern cannot have a default. Give its fields defaults');
      if (!prop || !ts.isPropertySignature(prop) || prop.questionToken) return missingField(element, prop, checker);
      return [{ name: key, sort: patternShape(name, prop.type, checker, policy) }];
    }
    // The pattern reads the field, whether the function uses the name or not.
    if (!prop || ts.isAccessor(prop)) return missingField(element, prop, checker);
    let field: Shape[number];
    try {
      field = recordField(prop, checker, policy, { open: [list], budget: { left: 1000 } }, !!initializer);
    } catch (e) {
      // Like a field of a record, it is an error only where the function uses it.
      if (e instanceof Unsupported && !initializer) return [];
      throw e;
    }
    if (initializer && typeof field.sort !== 'string')
      unsupported(initializer, 'Only number, bigint, boolean and string fields can have a default');
    // An argument without the field would inherit it.
    if (initializer && key in Object.prototype)
      unsupported(element, `Every object has a member ${key}, so its default is never used`);
    return [field];
  });
}

/** The names that a destructured parameter binds, with the field of each. Those without a readable field are left out. */
export function bindings(pattern: ts.ObjectBindingPattern, shape: Shape): [id: ts.Identifier, field: Shape[number]][] {
  return pattern.elements.flatMap((element) => {
    const field = shape.find((f) => f.name === propertyKey(element));
    if (!field) return [];
    if (ts.isIdentifier(element.name)) return [[element.name, field] as [ts.Identifier, Shape[number]]];
    return bindings(element.name as ts.ObjectBindingPattern, field.sort as Shape);
  });
}

/**
 * The inputs of a destructured parameter, in the order of the shape. A field without a name in the pattern, which only
 * a package function has, takes its path.
 */
export function patternInputs(
  pattern: ts.ObjectBindingPattern,
  shape: Shape,
  path = pattern.getText(),
): ReturnType<typeof leaves> {
  return shape.flatMap((field) => {
    const name = pattern.elements.find((element) => propertyKey(element) === field.name)?.name;
    const inner = path + '.' + field.name;
    if (name && ts.isObjectBindingPattern(name)) return patternInputs(name, field.sort as Shape, inner);
    const id = name ? name.getText() : inner;
    const { sort, refinement } = field;
    return typeof sort === 'string' ? [{ name: id, sort, ...(refinement && { refinement }) }] : leaves(id, sort);
  });
}

// A top-level interface or type alias of an object type runs no code and is
// accepted silently. Other type declarations are reported.
export function recordDeclaration(node: ts.Node, checker: ts.TypeChecker): boolean {
  if (ts.isInterfaceDeclaration(node)) return !node.heritageClauses && node.members.length > 0;
  try {
    return ts.isTypeAliasDeclaration(node) && !!members(node.type, checker)?.length;
  } catch {
    return false;
  }
}

export function leaves(prefix: string, shape: Shape): { name: string; sort: Sort; refinement?: string }[] {
  return shape.flatMap(({ name, sort, refinement }) =>
    typeof sort === 'string'
      ? [{ name: prefix + '.' + name, sort, ...(refinement && { refinement }) }]
      : leaves(prefix + '.' + name, sort),
  );
}
