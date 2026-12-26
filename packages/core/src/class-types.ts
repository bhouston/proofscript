import ts from 'typescript';
import { javascriptFile } from './extensions.js';
import { placeValue } from './field-types.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { classInvariants } from './methods.js';
import { memberKey } from './module-writes.js';
import { mayDerive, type MemberUse } from './patches.js';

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

/** An object literal where the type names a class, with the classes of that type. */
export interface ClassLiteral {
  node: ts.ObjectLiteralExpression;
  classes: ts.ClassLikeDeclaration[];
}

/**
 * The object literals of a file that stand where a class is declared. TypeScript compares types by shape and accepts
 * them. `Partial<C>` and a type parameter name no class, and neither does a union that has another place for the literal.
 */
export function classLiterals(file: ts.SourceFile, checker: ts.TypeChecker) {
  const found: ClassLiteral[] = [];
  // TypeScript gives every class a type parameter for `this`, so its type refers to a target.
  const classesOf = (type: ts.Type): ts.ClassLikeDeclaration[] =>
    type.isIntersection()
      ? type.types.flatMap(classesOf)
      : (type as ts.TypeReference).target?.isClass()
        ? [type.symbol.valueDeclaration as ts.ClassLikeDeclaration]
        : [];
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isObjectLiteralExpression(node)) return;
    const { parent } = node;
    // The type of an entry of `Object.defineProperties` describes its value.
    if (ts.isPropertyAssignment(parent) && placeValue({ node: parent, object: node }) !== node) return;
    const declared = checker.getContextualType(node);
    if (!declared) return;
    const members = declared.isUnion() ? declared.types : [declared];
    const classes = members.flatMap(classesOf);
    const own = classes.length && checker.getTypeAtLocation(node);
    if (own && !members.some((type) => !classesOf(type).length && checker.isTypeAssignableTo(own, type)))
      found.push({ node, classes });
  };
  visit(file);
  return found;
}

/**
 * The first literal that can stand for an object whose members a checked class uses, with a message. A plain value of a
 * field is what an object of the class would hold, unless the class has an invariant.
 */
export function literalForClass(literals: ClassLiteral[], members: MemberUse[], checker: ts.TypeChecker) {
  for (const { node, classes } of literals)
    for (const { cls, key, data, self } of members) {
      if (self) continue;
      const value = node.properties.find((p) => p.name && memberKey(p.name) === key);
      const accessor = value && !ts.isPropertyAssignment(value) && !ts.isShorthandPropertyAssignment(value);
      // What a contract reads is only known by name, so it can be of any class or no member at all.
      const replaces =
        !!checker.getTypeAtLocation(cls).getProperty(key) &&
        classes.some((c) => c === cls || mayDerive(c, cls, checker));
      if (data ? accessor || (replaces && classInvariants(cls).length) : replaces) {
        const name = classes[0]!.name?.text ?? 'The type';
        const message = `${name} is a class, and a checked method uses its member ${key}, so this must be an object made with new, not an object literal. If plain objects are meant, declare an interface`;
        return { node, message };
      }
    }
}
