import ts from 'typescript';
import { javascriptFile } from './extensions.js';
import { castType, placeValue } from './field-types.js';
import type { Diagnostic } from './ir.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { storing } from './module-writes.js';

/**
 * A program of the files as they are written, with their imports. An isolated run checks a projection of them
 * instead. Nobody reports the type errors of this program, and a name that it cannot resolve has the type `any`.
 */
export const sourceProgram = (files: string[], options: ts.CompilerOptions, host: ts.CompilerHost) =>
  ts.createProgram(files, options, {
    ...host,
    getSourceFile(path, format, ...rest) {
      const source = host.getSourceFile(path, format, ...rest);
      return source && javascriptFile.test(path) ? withNumericTypes(source, format) : source;
    },
  });

/**
 * The first value in a file that stands where an instance of a class is declared but is certainly none. TypeScript
 * compares types by shape, so an object literal or an instance of another class can replace a method of the class.
 * Here a class is its declaration, also as the element type of an array.
 */
export function foreignInstance(program: ts.Program, source: ts.SourceFile): Diagnostic | undefined {
  const checker = program.getTypeChecker();
  // TypeScript gives every class a type parameter for `this`, so its type refers to a target.
  const isClass = (type: ts.Type) => !!(type as ts.TypeReference).target?.isClass();
  const isObject = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Object);
  const isList = (type: ts.Type) => checker.isArrayType(type) || checker.isTupleType(type);
  const inner = (type: ts.Type) =>
    (type as ts.TypeReference).target ? checker.getTypeArguments(type as ts.TypeReference) : [];
  const members = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
  // The class that a type or its type arguments name. A type can contain itself, which the depth bounds.
  const classIn = (type: ts.Type, depth = 0): ts.Type | undefined => {
    const all = members(type);
    const found = all.find(isClass);
    if (found || depth > 3) return found;
    for (const argument of all.flatMap(inner)) {
      const nested = classIn(argument, depth + 1);
      if (nested) return nested;
    }
  };
  const derives = (type: ts.Type, base: ts.Type): boolean => {
    if (type.symbol === base.symbol || type.flags & ts.TypeFlags.Any) return true;
    if (type.isIntersection()) return type.types.some((t) => derives(t, base));
    if (!isClass(type)) return false;
    const bases = checker.getBaseTypes((type as ts.TypeReference).target);
    // A base class that cannot be resolved may be any class.
    const { heritageClauses } = type.symbol.valueDeclaration as ts.ClassLikeDeclaration;
    return bases.length
      ? bases.some((t) => derives(t, base))
      : !!heritageClauses?.some(({ token }) => token === ts.SyntaxKind.ExtendsKeyword);
  };

  // Whether a value of type `from` may be what `to` declares. An instance of a base class may be one of the
  // class, but an array of the base class holds others.
  const fits = (from: ts.Type, to: ts.Type, cast: boolean, element: boolean): boolean => {
    if (from.isIntersection()) return from.types.some((type) => fits(type, to, cast, element));
    if (from.aliasSymbol?.name === 'Readonly') return mayBe(from.aliasTypeArguments![0]!, to, cast, element);
    if (!isObject(from) || !isObject(to)) return isObject(from) === isObject(to);
    if (isClass(to)) {
      if (isClass(from)) return derives(from, to) || ((cast || !element) && derives(to, from));
      return cast && !from.symbol?.declarations?.some(ts.isObjectLiteralExpression);
    }
    if (isList(to)) return isList(from) && inner(from).every((type) => mayBe(type, inner(to)[0]!, cast, true));
    const types = inner(from);
    return inner(to).every((type, i) => !types[i] || mayBe(types[i], type, cast, true));
  };
  const open =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Never |
    ts.TypeFlags.NonPrimitive |
    // Also the type of `this`.
    ts.TypeFlags.TypeParameter;
  const absent = ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  const mayBe = (from: ts.Type, to: ts.Type, cast: boolean, element: boolean): boolean => {
    if (!classIn(to)) return true;
    const present = members(from).filter(({ flags }) => !(flags & absent));
    return (
      !present.length ||
      present.some((type) => type.flags & open || members(to).some((t) => fits(type, t, cast, element)))
    );
  };

  const visit = (node: ts.Node): Diagnostic | undefined => {
    const found = ts.forEachChild(node, visit);
    if (found || !ts.isExpression(node)) return found;
    const { parent } = node;
    let declared = checker.getContextualType(node);
    if (ts.isBinaryExpression(parent) && parent.right === node && storing.has(parent.operatorToken.getText()))
      declared ??= checker.getTypeAtLocation(parent.left);
    if (!declared) return;
    // The type of an entry of `Object.defineProperties` describes its value.
    const value = ts.isPropertyAssignment(parent) ? placeValue({ node: parent, object: node }) : node;
    const cast = ts.isParenthesizedExpression(parent) && !!castType(parent);
    if (!value || mayBe(checker.getTypeAtLocation(value), declared, cast, false)) return;
    const { line, character } = source.getLineAndCharacterOfPosition(value.getStart());
    const { name } = classIn(declared)!.symbol;
    return {
      file: source.fileName,
      line: line + 1,
      column: character + 1,
      message:
        `Expected ${checker.typeToString(declared)}, but ${value.getText()} is not or does not hold an instance ` +
        `of ${name}. Use an instance of ${name} or of a subclass`,
    };
  };
  return visit(source);
}
