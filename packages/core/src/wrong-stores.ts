import { basename, resolve } from 'node:path';
import ts from 'typescript';
import { javascriptFile } from './extensions.js';
import { fieldChanges, type FieldChange } from './field-types.js';
import { misfitsOf } from './method-source.js';
import { misfitOf } from './methods.js';
import { mayDerive } from './patches.js';
import type { Location } from './ir.js';

/** The problem of a field that some code gives a value of another type, for a class of the second pass. */
export type WrongStore = (cls: ts.ClassDeclaration, key: string) => string | undefined;

// For a store in a field or an array that is read-only, or a `delete` of such a field, TypeScript reports only that.
// The last code is for a derived class that declares a field with another type.
const otherCodes = new Set([2540, 2542, 2704, 2416]);
// A property that does not exist gives undefined, and a cast can be wrong. In JavaScript, TypeScript often does not know
// a property that is there.
const typescriptCodes = new Set([2339, 2352, 2551, 7053]);

/** The type errors of a file, also those that a comment such as `@ts-ignore` hides. */
function typeErrors(source: ts.SourceFile, checker: ts.TypeChecker) {
  const file = source as ts.SourceFile & { checkJsDirective?: object };
  const { checkJsDirective } = file;
  const codes = javascriptFile.test(source.fileName) ? otherCodes : new Set([...otherCodes, ...typescriptCodes]);
  file.checkJsDirective = undefined;
  try {
    return (checker as ts.TypeChecker & { getDiagnostics(file: ts.SourceFile): ts.Diagnostic[] })
      .getDiagnostics(file)
      .map((error) => (codes.has(error.code) ? { ...error, code: 2322 } : error));
  } finally {
    file.checkJsDirective = checkJsDirective;
  }
}

/** Whether a change can be one of a field. The type of a calculated key can list its names. */
function changes({ key, node }: FieldChange, name: string, checker: ts.TypeChecker) {
  if (key !== undefined || !ts.isElementAccessExpression(node)) return key === name;
  const given = checker.getTypeAtLocation(node.argumentExpression);
  const type = checker.getBaseConstraintOfType(given) ?? given;
  return (type.isUnion() ? type.types : [type]).some((t) => t.isStringLiteral() && t.value === name);
}

/** Whether the object of a store may be an instance of a class or share its fields. */
function mayHold(object: FieldChange['object'], cls: ts.ClassDeclaration, checker: ts.TypeChecker): boolean {
  const related = (other: ts.ClassLikeDeclaration) =>
    other === cls || mayDerive(other, cls, checker) || mayDerive(cls, other, checker);
  if (ts.isClassLike(object)) return related(object);
  const holds = (type: ts.Type): boolean => {
    if (type.isUnionOrIntersection()) return type.types.some(holds);
    // The class of an object of type `any` is unknown, and such a store is assumed to fit.
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const declarations = type.getSymbol()?.declarations ?? [];
    const other = declarations.find(ts.isClassLike);
    if (other) return related(other);
    // Any object of its shape may stand for an interface.
    return !!cls.typeParameters || checker.isTypeAssignableTo(checker.getTypeAtLocation(cls), type);
  };
  const type = checker.getTypeAtLocation(object);
  return holds(checker.getBaseConstraintOfType(type) ?? type);
}

/** Finds the stores of a value of another type in a field, in any code of the files. */
export function wrongStores(
  program: ts.Program,
  files: ts.SourceFile[],
  /** The path of the file that the user wrote. */
  written: (path: string) => string,
  /** The place in the file that the user wrote. */
  original: (loc: Location) => Location,
): WrongStore {
  const checker = program.getTypeChecker();
  const placeOf = (source: ts.SourceFile, offset: number) => {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    return original({ file: source.fileName, line: line + 1, column: character + 1 });
  };
  const find = () =>
    files.flatMap((source) => {
      const line = (offset: number) => placeOf(source, offset).line;
      const misfits = misfitsOf(source, checker, typeErrors(source, checker), line);
      return misfits.length ? [{ source, misfits, stores: fieldChanges(source) }] : [];
    });
  let wrong: ReturnType<typeof find> | undefined;
  return (given, key) => {
    const file = resolve(written(resolve(given.getSourceFile().fileName)));
    const cls = program
      .getSourceFile(file)
      ?.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === given.name?.text);
    if (!cls) return;
    for (const { source, misfits, stores } of (wrong ??= find()))
      for (const store of stores) {
        if (!changes(store, key, checker) || !mayHold(store.object, cls, checker)) continue;
        const misfit = misfitOf(store.node, misfits);
        if (!misfit) continue;
        const at = placeOf(source, store.node.getStart());
        return `Field ${key} is given a value of another type in line ${at.line} of ${basename(at.file)}: ${misfit.message}`;
      }
  };
}
