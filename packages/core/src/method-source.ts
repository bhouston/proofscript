import { resolve } from 'node:path';
import ts from 'typescript';
import { methodFile } from './extensions.js';
import { methodContracts } from './jsdoc.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import { libraryTypes, type Libraries } from './library.js';
import { locate } from './unsupported.js';

/** A file with the contract of each method in its body, and a checker that knows only this file. */
interface MethodSource {
  source: ts.SourceFile;
  /**
   * It resolves the names of the file, of the standard library and of `@rattlescript/core`. Every other
   * import has the type `any`, and nobody reports the type errors, so no proof may rely on a type.
   */
  checker: ts.TypeChecker;
  /** What does not fit where the code stores it, in the order of the file. */
  misfits: () => readonly Misfit[];
}

/** A type error that says that a value does not fit, at a place in the file without the contracts. */
export interface Misfit {
  start: number;
  end: number;
  message: string;
  /** The value of an assignment fits if it is not null, or if it is one of the literals of the type. */
  provable: boolean;
}

// Errors about an unknown name or module do not count, because the program has only one file.
const misfitCodes = new Set([2322, 2345, 2356, 2362, 2363, 2365, 2405, 2447, 2559, 2739, 2740, 2741, 2769, 2790, 2820]);

/** Whether the solver can prove that the value of an assignment to the node at a place fits. */
function provable(source: ts.SourceFile, start: number, end: number, checker: ts.TypeChecker): boolean {
  const visit = (node: ts.Node): boolean => {
    if (node.pos > start || node.end < end) return false;
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      node.left.getStart() !== start ||
      node.left.end !== end
    )
      return !!ts.forEachChild(node, visit);
    const type = checker.getTypeAtLocation(node.right);
    const rest = (type.isUnion() ? type.types : [type]).filter(({ flags }) => !(flags & ts.TypeFlags.Null));
    const target = checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(node.left));
    return rest.length > 0 && rest.every((member) => checker.isTypeAssignableTo(member, target));
  };
  return visit(source);
}

/** The files of the classes, read before the program of the run exists. */
export class MethodSources {
  private readonly files = new WeakMap<ts.SourceFile, MethodSource>();
  /** Library types that the rejected methods use. */
  readonly unmodeled = new Set<string>();
  private readonly copies = new WeakMap<ts.SourceFile, MethodSource>();
  private readonly shared = new Map<string, ts.SourceFile | undefined>();

  constructor(
    private readonly options: ts.CompilerOptions,
    /** Resolves `@rattlescript/core`. */
    private readonly host: ts.CompilerHost,
    /** Reads a declaration file. */
    private readonly declarations: (path: string) => ts.SourceFile | undefined,
    readonly libs: () => Libraries,
  ) {}

  /** Record the library types that rejected code uses. */
  reject(node: ts.Node) {
    const file = node.getSourceFile();
    const own = this.copies.get(file);
    if (own) for (const type of libraryTypes(node, own.checker)) this.unmodeled.add(type);
  }

  read(file: ts.SourceFile): MethodSource {
    const known = this.files.get(file);
    if (known) return known;
    const { host, options, shared } = this;
    const { text: contracts, origin } = methodContracts(file);
    // TypeScript reads `Array<number, string>` as an array of numbers, and does not check a store in a `@readonly` field.
    const text = contracts.replace(/\/\*\*[^]*?\*\//g, (comment) =>
      comment
        .replace(/\bArray<[^<>{}]*,[^<>{}]*>/g, (type) => '*'.padEnd(type.length))
        .replace(/@readonly\b/g, '@readOnly'),
    );
    const source = withNumericTypes(
      ts.createSourceFile(file.fileName, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS),
    );
    // A comment such as `@ts-ignore` must not hide an error from `misfits`.
    Object.assign(source, { commentDirectives: undefined, checkJsDirective: undefined });
    const { parseDiagnostics } = source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    if (parseDiagnostics.length) throw new Error('Cannot read the methods of ' + file.fileName);
    locate(source, (offset) => {
      const { line, character } = file.getLineAndCharacterOfPosition(Math.min(file.end, origin(offset)));
      return { file: methodFile(file.fileName), line: line + 1, column: character + 1 };
    });
    const own = resolve(file.fileName);
    const program = ts.createProgram([file.fileName], options, {
      ...host,
      getSourceFile: (givenPath) => {
        let path = givenPath;
        path = resolve(path);
        if (path === own) return source;
        if (!shared.has(path)) shared.set(path, this.declarations(path));
        return shared.get(path);
      },
      resolveModuleNameLiterals: (literals, ...from) =>
        literals.map((literal) =>
          literal.text === '@rattlescript/core'
            ? host.resolveModuleNameLiterals!([literal], ...from)[0]!
            : { resolvedModule: undefined },
        ),
      resolveTypeReferenceDirectiveReferences: (references) =>
        references.map(() => ({ resolvedTypeReferenceDirective: undefined })),
    });
    const checker = program.getTypeChecker();
    let misfits: Misfit[] | undefined;
    const found = {
      source,
      checker,
      misfits: () =>
        (misfits ??= program.getSemanticDiagnostics(source).flatMap(({ code, start, length, messageText }) => {
          if (!misfitCodes.has(code) || start === undefined) return [];
          const end = start + length!;
          const message = typeof messageText === 'string' ? messageText : messageText.messageText;
          return { start: origin(start), end: origin(end), message, provable: provable(source, start, end, checker) };
        })),
    };
    this.files.set(file, found);
    this.copies.set(source, found);
    return found;
  }
}
