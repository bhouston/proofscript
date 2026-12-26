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
   * import has the type `any`, and nobody reports the type errors, so no verdict may rely on a type.
   */
  checker: ts.TypeChecker;
}

/** The files of the classes, read before the program of the run exists. */
export class MethodSources {
  private readonly files = new WeakMap<ts.SourceFile, MethodSource>();
  /** Library types that the rejected methods use. */
  readonly unmodeled = new Set<string>();
  /** Why objects may inherit more than the language says, if other code of the program changes a prototype. */
  inherited?: string;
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
    const { text, origin } = methodContracts(file);
    const source = withNumericTypes(
      ts.createSourceFile(file.fileName, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS),
    );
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
    const found = { source, checker: program.getTypeChecker() };
    this.files.set(file, found);
    this.copies.set(source, found);
    return found;
  }
}
