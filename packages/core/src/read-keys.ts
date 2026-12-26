import ts from 'typescript';
import { implementation, resolveSymbol } from './module-scope.js';
import { namesOf } from './scopes.js';

/** The names that code reads from an object by a literal key, and those that it reads from the value of each. */
export interface Keys extends Map<string, Keys> {}

/** The literal key of `p.x` or `p['x']`. */
export function literalKey(node: ts.AccessExpression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

/** The binding that a name reads, also in the shorthand `{ name }`. */
export const valueSymbol = (node: ts.Identifier, checker: ts.TypeChecker) =>
  ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);

/** The function of the project that a call runs. */
function called({ expression }: ts.CallExpression, checker: ts.TypeChecker) {
  const declaration = resolveSymbol(
    ts.isPropertyAccessExpression(expression) ? expression.name : expression,
    checker,
  )?.valueDeclaration;
  const node = declaration && (implementation(declaration) ?? declaration);
  if (node && ts.isFunctionDeclaration(node)) return node;
  const value = node && ts.isVariableDeclaration(node) ? node.initializer : undefined;
  return value && ts.isArrowFunction(value) ? value : undefined;
}

/**
 * The keys that a function reads from a parameter, also in its contracts, by other names and in the functions that it
 * passes the object to. A read that this leaves out is an error, because it has no input.
 */
export function readKeys(parameter: ts.BindingName, checker: ts.TypeChecker): Keys {
  // Functions can call each other in a cycle. The keys of each name grow until a pass adds none.
  const known = new Map<ts.Symbol, Keys>();
  let seen = new Set<ts.Symbol>();
  let grown: boolean;
  // A recursive type has keys without end, and no shape.
  let left = 10_000;
  const add = (into: Keys, from: Keys, depth = 0): boolean => {
    let added = false;
    if (depth > 50) return added;
    for (const [key, inner] of from) {
      if (!into.has(key)) {
        if (--left < 0) return added;
        into.set(key, new Map());
        added = true;
      }
      if (add(into.get(key)!, inner, depth + 1)) added = true;
    }
    return added;
  };
  const ofName = (name: ts.BindingName): Keys => {
    if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name)!;
      const keys: Keys = known.get(symbol) ?? new Map();
      known.set(symbol, keys);
      if (seen.has(symbol)) return keys;
      seen.add(symbol);
      for (const use of namesOf(name.getSourceFile()).get(name.text) ?? [])
        if (use !== name && valueSymbol(use, checker) === symbol && add(keys, ofValue(use))) grown = true;
      return keys;
    }
    const keys: Keys = new Map();
    if (ts.isObjectBindingPattern(name))
      for (const { propertyName, name: inner } of name.elements) {
        const key = propertyName ?? inner;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) add(keys, new Map([[key.text, ofName(inner)]]));
      }
    return keys;
  };
  /** What the code around an expression reads from its value. */
  const ofValue = (node: ts.Expression): Keys => {
    const { parent } = node;
    if (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent)) return ofValue(parent);
    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node) {
      const key = literalKey(parent);
      return new Map(key === undefined ? [] : [[key, ofValue(parent)]]);
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) return ofName(parent.name);
    if ((ts.isPropertyAssignment(parent) && parent.initializer === node) || ts.isShorthandPropertyAssignment(parent))
      return (ts.isIdentifier(parent.name) && ofValue(parent.parent).get(parent.name.text)) || new Map();
    const target = ts.isCallExpression(parent) ? called(parent, checker) : undefined;
    const taken = target?.parameters[(parent as ts.CallExpression).arguments.indexOf(node)];
    return taken ? ofName(taken.name) : new Map();
  };
  do {
    grown = false;
    seen = new Set();
    ofName(parameter);
  } while (grown && left > 0);
  return ofName(parameter);
}
