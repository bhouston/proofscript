import ts from 'typescript';
import { javascriptFile } from './extensions.js';
import { placeValue } from './field-types.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { classInvariants } from './methods.js';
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

const optional = (property: ts.Symbol) => !!(property.flags & ts.SymbolFlags.Optional);

/**
 * The object literals of a file that stand where a class is declared. TypeScript compares types by shape and accepts
 * them. `Partial<C>` names no class, and neither does a union that has another place for the literal.
 */
export function classLiterals(file: ts.SourceFile, checker: ts.TypeChecker) {
  const found: ClassLiteral[] = [];
  const classesOf = (declared: ts.Type): ts.ClassLikeDeclaration[] => {
    const type = checker.getBaseConstraintOfType(declared) ?? declared;
    if (type.isIntersection()) return type.types.flatMap(classesOf);
    // TypeScript gives every class a type parameter for `this`, so its type refers to a target.
    if ((type as ts.TypeReference).target?.isClass()) return [type.symbol.valueDeclaration as ts.ClassLikeDeclaration];
    if (!(type.flags & ts.TypeFlags.Object)) return [];
    // `Readonly<C>` and an interface that extends `C` take their members from the class, and fit where it is declared.
    const from = type.getProperties().flatMap((p) => p.declarations?.map((d) => d.parent).filter(ts.isClassLike) ?? []);
    return [...new Set(from)].filter((cls) =>
      checker
        .getTypeAtLocation(cls)
        .getProperties()
        .every((p) => {
          const own = type.getProperty(p.name);
          return own && (optional(p) || !optional(own));
        }),
    );
  };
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

/** Whether a literal has a function that it does not write out, such as `read: cart.read`. It can be one of the class. */
const borrows = (own: ts.Type, checker: ts.TypeChecker) =>
  own.getProperties().some((p) => {
    const d = p.valueDeclaration;
    const written = d && ts.isPropertyAssignment(d) ? d.initializer : d;
    return !(written && ts.isFunctionLike(written)) && checker.getTypeOfSymbol(p).getCallSignatures().length;
  });

/**
 * The first literal that can stand for an object whose members a checked class uses, with a message. A plain value of a
 * field is what an object of the class would hold, unless the class has an invariant. What a method only uses of `this`
 * matters if the literal can hold that method.
 */
export function literalForClass(literals: ClassLiteral[], members: MemberUse[], checker: ts.TypeChecker) {
  for (const { node, classes } of literals) {
    const own = checker.getTypeAtLocation(node);
    const holdsMethod = borrows(own, checker);
    for (const { cls, key, data, self } of members) {
      if (self && !holdsMethod) continue;
      const value = own.getProperty(key);
      const accessor = value?.declarations?.some((d) => d.parent === node && ts.isAccessor(d));
      // What a contract reads is only known by name, so it can be of any class or no member at all.
      const member = checker.getTypeAtLocation(cls).getProperty(key);
      const replaces = member && classes.some((c) => c === cls || mayDerive(c, cls, checker));
      const missing = member && !value && !optional(member);
      if (data ? accessor || (replaces && (missing || classInvariants(cls).length)) : replaces) {
        const name = classes[0]!.name?.text ?? 'The type';
        const advice = data ? '. If plain objects are meant, declare an interface' : '';
        const message = `${name} is a class, and a checked method uses its member ${key}, so this must be an object made with new, not an object literal${advice}`;
        return { node, message };
      }
    }
  }
}
