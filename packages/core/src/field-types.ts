import ts from 'typescript';
import { bindingName, lostSignature, lostStatementType } from './jsdoc-numeric.js';
import { memberKey, moduleWrites, storing } from './module-writes.js';
import { declaredType } from './string-tokens.js';

export function unwrapped(givenNode: ts.Expression) {
  let node = givenNode;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

// Where a file may state the type of a field: a class field, an assignment, a
// bare `this.key;` or an entry of a property list. `object` holds the field.
export type TypedPlace = { node: ts.Node; object: ts.Expression | ts.ClassLikeDeclaration };
const typedPlaces = new WeakMap<ts.SourceFile, Map<string, TypedPlace[]>>();

export function placesOf(file: ts.SourceFile) {
  const cached = typedPlaces.get(file);
  if (cached) return cached;
  const places = new Map<string, TypedPlace[]>();
  typedPlaces.set(file, places);
  const add = (name: string | undefined, node: ts.Node, object: TypedPlace['object']) => {
    if (name === undefined) return;
    const list = places.get(name);
    if (list) list.push({ node, object });
    else places.set(name, [{ node, object }]);
  };
  const access = (target: ts.Expression) => {
    const node = unwrapped(target);
    if (ts.isPropertyAccessExpression(node)) add(node.name.text, target, node.expression);
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      add(node.argumentExpression.text, target, node.expression);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Static))
      add(memberKey(node.name), node, node.parent);
    if (modifies(node)) access(node.left);
    if (ts.isExpressionStatement(node)) access(node.expression);
    const call = ts.isCallExpression(node) && /^(?:Object|Reflect)\.(\w+)$/.exec(node.expression.getText())?.[1];
    if (ts.isCallExpression(node) && call) {
      const [object, ...rest] = node.arguments;
      if (call === 'defineProperty' && rest[0] && ts.isStringLiteralLike(rest[0])) add(rest[0].text, node, object!);
      if (call === 'defineProperties' || call === 'assign')
        for (const list of rest.filter(ts.isObjectLiteralExpression))
          for (const p of list.properties) if (p.name) add(memberKey(p.name), p, object!);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return places;
}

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
  return [type.getText() === 'null' ? 'null' : type];
}

/** A type that says nothing about a value. */
export const anyType = (type: ts.TypeNode) =>
  type.kind === ts.SyntaxKind.AnyKeyword ||
  type.kind === ts.SyntaxKind.UnknownKeyword ||
  ts.isJSDocAllType(type) ||
  ts.isJSDocUnknownType(type);

export function elementType(type: ts.TypeNode) {
  if (ts.isArrayTypeNode(type)) return type.elementType;
  if (ts.isTypeReferenceNode(type) && type.typeName.getText() === 'Array')
    return type.typeArguments?.length === 1 ? type.typeArguments[0] : undefined;
}

// Any assignment, including one that computes the stored value, such as `+=`.
function modifies(node: ts.Node): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const { kind } = node.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

// The expression that a place stores in its field, if it is written there.
export function placeValue({ node }: TypedPlace): ts.Expression | undefined {
  if (ts.isPropertyDeclaration(node)) return node.initializer;
  if (ts.isCallExpression(node)) return node.arguments[2] && describedValue(node.arguments[2]);
  if (ts.isPropertyAssignment(node)) {
    const call = node.parent.parent;
    const described = ts.isCallExpression(call) && call.expression.getText().endsWith('defineProperties');
    return described ? describedValue(node.initializer) : node.initializer;
  }
  if (ts.isShorthandPropertyAssignment(node)) return node.name;
  const { parent } = node;
  if (!modifies(parent) || parent.left !== node) return;
  // Every other operator stores a number.
  const operator = parent.operatorToken.getText();
  return storing.has(operator) || operator === '+=' ? parent.right : undefined;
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

// The node in which a declared name is visible.
function scopeOf(name: ts.Identifier): ts.Node {
  let node: ts.Node = name.parent;
  while (ts.isBindingElement(node) || ts.isBindingName(node)) node = node.parent;
  if (ts.isParameter(node) || ts.isFunctionExpression(node) || ts.isClassExpression(node))
    return ts.isParameter(node) ? node.parent : node;
  const hoisted =
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    !(node.parent.flags & ts.NodeFlags.BlockScoped);
  return ts.findAncestor(
    node.parent,
    (n) =>
      ts.isSourceFile(n) ||
      ts.isFunctionLike(n) ||
      ts.isClassStaticBlockDeclaration(n) ||
      (!hoisted &&
        (ts.isBlock(n) ||
          ts.isCaseBlock(n) ||
          ts.isCatchClause(n) ||
          ts.isForStatement(n) ||
          ts.isForInStatement(n) ||
          ts.isForOfStatement(n))),
  )!;
}

const names = new WeakMap<ts.SourceFile, Map<string, ts.Identifier[]>>();
function namesOf(file: ts.SourceFile) {
  const cached = names.get(file);
  if (cached) return cached;
  const found = new Map<string, ts.Identifier[]>();
  names.set(file, found);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const list = found.get(node.text);
      if (list) list.push(node);
      else found.set(node.text, [node]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

// The declaration that a use of a name refers to, or undefined for a global or
// a name that is declared twice in one scope.
export function bindingOf(use: ts.Identifier): ts.Identifier | undefined {
  const here = bindingsOf(use);
  return here.length === 1 ? here[0] : undefined;
}

function bindingsOf(use: ts.Identifier): ts.Identifier[] {
  const declared = namesOf(use.getSourceFile()).get(use.text)!.filter(bindingName);
  for (let node: ts.Node = use; node; node = node.parent) {
    const here = declared.filter((name) => scopeOf(name) === node);
    if (here.length) return here;
  }
  return [];
}

/** Whether a name denotes a global where it is used. */
export const isGlobal = (use: ts.Identifier) => !bindingsOf(use).length;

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
      bindingOf(parent.left) === name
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
