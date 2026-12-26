import ts from 'typescript';
import { bindingName, lostSignature, lostStatementType } from './jsdoc-numeric.js';
import { memberKey, moduleWrites, reflected, storing } from './module-writes.js';
import { bindingsOf, namesOf } from './scopes.js';
import { declaredType } from './string-tokens.js';

export function unwrapped(givenNode: ts.Expression) {
  let node = givenNode;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

// Where a file may state the type of a field: a class field, an assignment, a
// bare `this.key;` or an entry of a property list. `object` holds the field.
export type TypedPlace = {
  node: ts.Node;
  object: ts.Expression | ts.ClassLikeDeclaration;
  /** A target in a pattern or of a loop. */
  pattern?: true;
  /** The value, if it is an argument of a method such as `push`. */
  value?: ts.Expression;
};
/** The name under which the places of a field have the stores in its elements, as in `this.a[0] = v`. */
export const elementsOf = (key: string) => key + '[]';

const typedPlaces = new WeakMap<ts.SourceFile, Map<string, TypedPlace[]>>();

export function placesOf(file: ts.SourceFile) {
  const cached = typedPlaces.get(file);
  if (cached) return cached;
  const places = new Map<string, TypedPlace[]>();
  typedPlaces.set(file, places);
  const add = (name: string | undefined, node: ts.Node, object: TypedPlace['object'], more?: Partial<TypedPlace>) => {
    if (name === undefined) return;
    const place = { node, object, ...more };
    const list = places.get(name);
    if (list) list.push(place);
    else places.set(name, [place]);
  };
  const access = (target: ts.Expression, more?: Partial<TypedPlace>) => {
    const node = unwrapped(target);
    const own = field(node);
    if (own) return add(own.name, target, own.object, more);
    const array = ts.isElementAccessExpression(node) && field(unwrapped(node.expression));
    if (array) add(elementsOf(array.name), target, array.object, more);
  };
  const assigned = (target: ts.Expression): void => {
    const node = unwrapped(target);
    if (ts.isArrayLiteralExpression(node)) node.elements.forEach(assigned);
    else if (ts.isObjectLiteralExpression(node))
      for (const p of node.properties) if (ts.isPropertyAssignment(p)) assigned(p.initializer);
    // The value of a default is a place of its own.
    if (modifies(node)) assigned(node.left);
    else access(node, { pattern: true });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static))
      add(memberKey(node.name), node, node.parent);
    if (modifies(node)) (isPattern(node.left) ? assigned : access)(node.left);
    if (updates(node)) access(node.operand);
    if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer))
      assigned(node.initializer);
    if (ts.isExpressionStatement(node)) access(node.expression);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression, name } = node.expression;
      const array = ['push', 'unshift'].includes(name.text) && field(unwrapped(expression));
      if (array) for (const value of node.arguments) add(elementsOf(array.name), value, array.object, { value });
    }
    const call = reflected(node);
    if (ts.isCallExpression(node) && call) {
      const [object, ...rest] = node.arguments;
      if (call === 'defineProperty' && rest[0] && ts.isStringLiteralLike(rest[0])) add(rest[0].text, node, object!);
      if (call === 'set' && rest[0] && ts.isStringLiteralLike(rest[0])) add(rest[0].text, node, rest[2] ?? object!);
      if (call === 'defineProperties' || call === 'assign')
        for (const list of rest.filter(ts.isObjectLiteralExpression))
          for (const p of list.properties) if (p.name) add(memberKey(p.name), p, object!);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return places;
}

const field = (node: ts.Expression) =>
  ts.isPropertyAccessExpression(node)
    ? { name: node.name.text, object: node.expression }
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      ? { name: node.argumentExpression.text, object: node.expression }
      : undefined;

const isPattern = (node: ts.Expression) => ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);

// The type that a comment gives the field at a place. The comment may precede
// any expression that starts there, or the whole statement.
export function placeType(node: ts.Node): ts.TypeNode | undefined {
  const { parent } = node;
  // The comment before these is attached to the parent.
  const inner = ts.isExpressionStatement(parent) || (modifies(parent) && parent.left === node);
  const type = inner ? ts.getJSDocType(node) : declaredType(node);
  if (type) return type;
  if (inner || modifies(parent) || ts.isParenthesizedExpression(parent)) return placeType(parent);
}

/** A member of a union type. A contract can say that a field holds an array. */
export type Member = ts.TypeNode | 'null' | 'undefined' | 'Array' | 'Float64Array';

export function unionMembers(type: ts.TypeNode): Member[] {
  if (ts.isParenthesizedTypeNode(type)) return unionMembers(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.flatMap(unionMembers);
  if (ts.isJSDocNullableType(type)) return [...unionMembers(type.type), 'null'];
  if (ts.isJSDocOptionalType(type)) return [...unionMembers(type.type), 'undefined'];
  if (ts.isJSDocNonNullableType(type)) return unionMembers(type.type);
  if (type.kind === ts.SyntaxKind.UndefinedKeyword || type.kind === ts.SyntaxKind.VoidKeyword) return ['undefined'];
  return [ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword ? 'null' : type];
}

/** A type that says nothing about a value. */
export const anyType = (type: ts.TypeNode) =>
  type.kind === ts.SyntaxKind.AnyKeyword ||
  type.kind === ts.SyntaxKind.UnknownKeyword ||
  ts.isJSDocAllType(type) ||
  ts.isJSDocUnknownType(type);

export function elementType(type: ts.TypeNode) {
  if (ts.isArrayTypeNode(type)) return type.elementType;
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === 'Array')
    return type.typeArguments?.length === 1 ? type.typeArguments[0] : undefined;
}

// Any assignment, including one that computes the stored value, such as `+=`.
function modifies(node: ts.Node): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const { kind } = node.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function updates(node: ts.Node): node is ts.PrefixUnaryExpression | ts.PostfixUnaryExpression {
  const { PlusPlusToken, MinusMinusToken } = ts.SyntaxKind;
  return (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    [PlusPlusToken, MinusMinusToken].includes(node.operator)
  );
}

// The expression that a place stores in its field, if it is written there. An operator such as `+=` or `++` stores its
// own result.
export function placeValue({ node, pattern, value: argument }: TypedPlace): ts.Expression | undefined {
  if (pattern || argument) return argument;
  if (ts.isPropertyDeclaration(node)) return node.initializer;
  if (ts.isCallExpression(node)) {
    const value = node.arguments[2];
    return value && reflected(node) !== 'set' ? describedValue(value) : value;
  }
  if (ts.isPropertyAssignment(node)) {
    return reflected(node.parent.parent) === 'defineProperties' ? describedValue(node.initializer) : node.initializer;
  }
  if (ts.isShorthandPropertyAssignment(node)) return node.name;
  const { parent } = node;
  if (updates(parent)) return parent;
  if (!modifies(parent) || parent.left !== node) return;
  return storing.has(parent.operatorToken.getText()) ? parent.right : parent;
}

function describedValue(descriptor: ts.Expression): ts.Expression | undefined {
  if (!ts.isObjectLiteralExpression(descriptor)) return;
  const value = descriptor.properties.find((p) => p.name && memberKey(p.name) === 'value');
  if (!value) return;
  return ts.isPropertyAssignment(value)
    ? value.initializer
    : ts.isShorthandPropertyAssignment(value)
      ? value.name
      : undefined;
}

// The type of a cast, as in `/** @type {T} */ (value)`.
export function castType(node: ts.Expression) {
  const tag = ts.isParenthesizedExpression(node) ? ts.getJSDocTypeTag(node) : undefined;
  return tag?.parent.parent === node ? tag.typeExpression.type : undefined;
}

// What a variable is assigned after its declaration, or undefined if no
// variable of its name is written again.
export function reassigned(name: ts.Identifier): ts.Expression[] | undefined {
  const file = name.getSourceFile();
  if (!moduleWrites(file).bindings.has(name.text)) return;
  return namesOf(file)
    .get(name.text)!
    .flatMap(({ parent }) =>
      ts.isBinaryExpression(parent) &&
      storing.has(parent.operatorToken.getText()) &&
      ts.isIdentifier(parent.left) &&
      bindingsOf(parent.left).includes(name)
        ? parent.right
        : [],
    );
}

// Reject a type comment that TypeScript drops from the declaration of a value.
export function rejectLostValueType(name: ts.Identifier) {
  const { parent } = name;
  const lost = ts.isParameter(parent)
    ? lostSignature(parent.parent)
    : ts.isVariableDeclaration(parent) && ts.isVariableStatement(parent.parent.parent)
      ? lostStatementType(parent.parent.parent)
      : undefined;
  if (lost) throw new Error(lost);
}

// Whether a name denotes a global or a member of a package wherever the file uses it.
export function foreignName(file: ts.SourceFile, name: string) {
  return namesOf(file)
    .get(name)!
    .filter(bindingName)
    .every((id) => {
      const imported = ts.findAncestor(id, ts.isImportDeclaration);
      return (
        !!imported && ts.isStringLiteral(imported.moduleSpecifier) && !imported.moduleSpecifier.text.startsWith('.')
      );
    });
}
