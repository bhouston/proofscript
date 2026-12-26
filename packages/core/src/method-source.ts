import { resolve } from 'node:path';
import ts from 'typescript';
import { javascriptFile, methodFile } from './extensions.js';
import { methodContracts } from './jsdoc.js';
import { withNumericTypes } from './jsdoc-numeric.js';
import type { ClassInputs } from './load-program.js';
import { libraryTypes, type Libraries } from './library.js';
import { undoneChecks } from './undone-checks.js';
import { locate } from './unsupported.js';
import type { UnsetField } from './early-reads.js';
import type { WrongStore } from './wrong-stores.js';

const core = '@rattlescript/core';

/** A file with the contract of each method in its body, and a checker that knows only this file. */
interface MethodSource {
  source: ts.SourceFile;
  /**
   * It resolves the names of the file, of the standard library and of `@rattlescript/core`. Every other
   * import has the type `any`, and nobody reports the type errors, so no proof may rely on a type.
   */
  checker: ts.TypeChecker;
  /**
   * What does not fit where the code stores it, in the order of the file. Unlike `checker`, this knows the types of
   * what the file imports.
   */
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

// Errors about an unknown name or module do not count, because the program does not have every file.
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

/** What does not fit where the code of a file stores it: its type errors that say so, and each {@link undoneChecks}. */
export function misfitsOf(
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  diagnostics: readonly ts.Diagnostic[],
  /** The line of an offset, as the user wrote it. */
  lineOf: (offset: number) => number,
): Misfit[] {
  const errors = diagnostics.flatMap(({ code, start, length, messageText }) => {
    if (!misfitCodes.has(code) || start === undefined) return [];
    const end = start + length!;
    const message = typeof messageText === 'string' ? messageText : messageText.messageText;
    return { start, end, message, provable: provable(source, start, end, checker) };
  });
  const undone = undoneChecks(source, checker).map(({ store, by, message, nullable }): Misfit => {
    const line = lineOf(by.getStart());
    return {
      start: store.getStart(),
      end: store.end,
      message: `${message}, and the code that line ${line} runs can change it after a check. Copy it to a constant and check that`,
      provable: nullable,
    };
  });
  return [...errors, ...undone];
}

// TypeScript reads `Array<number, string>` as an array of numbers, and does not check a store in a `@readonly` field.
const forTypeScript = (text: string) =>
  text.replace(/\/\*\*[^]*?\*\//g, (comment) =>
    comment
      .replace(/\bArray<[^<>{}]*,[^<>{}]*>/g, (type) => '*'.padEnd(type.length))
      .replace(/@readonly\b/g, '@readOnly'),
  );

const parseScript = (path: string, text: string) =>
  withNumericTypes(ts.createSourceFile(path, forTypeScript(text), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS));

/** The files of the classes, read before the program of the run exists. */
export class MethodSources {
  private readonly files = new WeakMap<ts.SourceFile, MethodSource>();
  /** Library types that the rejected methods use. */
  readonly unmodeled = new Set<string>();
  /** Paths of the files that the checked methods depend on. */
  readonly used = new Set<string>();
  private readonly copies = new WeakMap<ts.SourceFile, MethodSource>();
  private readonly shared = new Map<string, ts.SourceFile | undefined>();

  constructor(
    private readonly options: ts.CompilerOptions,
    /** Resolves `@rattlescript/core`. */
    private readonly host: ts.CompilerHost,
    /** Reads a file as it was written. */
    private readonly declarations: (path: string) => ts.SourceFile | undefined,
    readonly libs: () => Libraries,
    /**
     * The JavaScript forms of TypeScript files, which exist only in memory. An ordinary run has this map, also if it is
     * empty, and TypeScript has found every type there. An isolated run has none, and a type that nothing declares can be
     * a class in a file of that name.
     */
    readonly generated?: ClassInputs['generated'],
    /** Why a field of a class can hold a value of another type, from the {@link wrongStores} of an ordinary run. */
    readonly wrongStore?: WrongStore,
    /** Why a field of a class can have no value in a new object. */
    readonly unsetField?: UnsetField,
  ) {}

  /** The line in the file that the user wrote, also for the JavaScript form of a TypeScript file. */
  line(file: ts.SourceFile, position: number) {
    const form = this.generated?.get(resolve(file.fileName));
    const [source, at] = form ? [form.source, form.origin(position)] : [file, position];
    return source.getLineAndCharacterOfPosition(at).line + 1;
  }

  /** Record the library types that rejected code uses. */
  reject(node: ts.Node) {
    const file = node.getSourceFile();
    const own = this.copies.get(file);
    if (own) for (const type of libraryTypes(node, own.checker)) this.unmodeled.add(type);
  }

  private load(path: string) {
    const { shared } = this;
    if (!shared.has(path)) {
      const file = this.declarations(path);
      shared.set(path, file && javascriptFile.test(path) ? parseScript(path, file.text) : file);
    }
    return shared.get(path);
  }

  read(file: ts.SourceFile): MethodSource {
    const known = this.files.get(file);
    if (known) return known;
    const { host, options } = this;
    const { text: contracts, origin } = methodContracts(file);
    const source = parseScript(file.fileName, contracts);
    // A comment such as `@ts-ignore` must not hide an error from `misfits`.
    Object.assign(source, { commentDirectives: undefined, checkJsDirective: undefined });
    const { parseDiagnostics } = source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    if (parseDiagnostics.length) throw new Error('Cannot read the methods of ' + file.fileName);
    locate(source, (offset) => {
      const { line, character } = file.getLineAndCharacterOfPosition(Math.min(file.end, origin(offset)));
      return { file: methodFile(file.fileName), line: line + 1, column: character + 1 };
    });
    const own = resolve(file.fileName);
    const programOf = (linked: boolean) =>
      ts.createProgram([file.fileName], options, {
        ...host,
        getSourceFile: (givenPath) => {
          const path = resolve(givenPath);
          return path === own ? source : this.load(path);
        },
        resolveModuleNameLiterals: (literals, ...from) =>
          literals.map((literal) =>
            linked || literal.text === core
              ? host.resolveModuleNameLiterals!([literal], ...from)[0]!
              : { resolvedModule: undefined },
          ),
        resolveTypeReferenceDirectiveReferences: (references) =>
          references.map(() => ({ resolvedTypeReferenceDirective: undefined })),
      });
    const program = programOf(false);
    const checker = program.getTypeChecker();
    const findMisfits = () => {
      const { imports: modules } = source as ts.SourceFile & { imports: readonly ts.StringLiteralLike[] };
      const linked = modules.some(({ text }) => text !== core) ? programOf(true) : program;
      const types = linked.getTypeChecker();
      const line = (offset: number) => this.line(file, origin(offset));
      return misfitsOf(source, types, linked.getSemanticDiagnostics(source), line).map((misfit) => ({
        ...misfit,
        start: origin(misfit.start),
        end: origin(misfit.end),
      }));
    };
    let misfits: Misfit[] | undefined;
    const found = { source, checker, misfits: () => (misfits ??= findMisfits()) };
    this.files.set(file, found);
    this.copies.set(source, found);
    return found;
  }
}
