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
  /** A node by its kind and its place in the file, without the contracts. */
  nodes: () => ReadonlyMap<string, ts.Node>;
}

const place = (kind: ts.SyntaxKind, start: number, end: number) => [kind, start, end].join(' ');

/** The type of what a pattern or a loop assigns to a target. */
function assignedType(target: ts.Node, checker: ts.TypeChecker): ts.Type | undefined {
  const { parent } = target;
  if (ts.isForInStatement(parent)) return checker.getStringType();
  if (ts.isForOfStatement(parent)) return checker.getTypeAtLocation(parent.expression).getNumberIndexType();
  if (ts.isBinaryExpression(parent) && (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)))
    return checker.getTypeAtLocation(parent.right);
  // In parentheses, or with a default.
  if (ts.isParenthesizedExpression(parent) || ts.isBinaryExpression(parent)) return assignedType(parent, checker);
  const pattern = ts.isPropertyAssignment(parent) ? parent.parent : parent;
  const type = assignedType(pattern, checker);
  if (ts.isArrayLiteralExpression(pattern)) {
    const element = type?.getProperty(String(pattern.elements.indexOf(target as ts.Expression)));
    return element ? checker.getTypeOfSymbol(element) : type?.getNumberIndexType();
  }
  if (!ts.isPropertyAssignment(parent) || ts.isComputedPropertyName(parent.name)) return;
  const property = type?.getProperty(parent.name.text);
  return property && checker.getTypeOfSymbol(property);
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

  /**
   * The type that TypeScript finds for an expression, or for what a pattern or a loop assigns to a target. It shows that
   * a value does not fit, and never that it does.
   */
  typeOf(node: ts.Expression, target: boolean): ts.TypeNode | undefined {
    const { checker, nodes } = this.read(node.getSourceFile());
    const copy = nodes().get(place(node.kind, node.getStart(), node.end));
    const type = copy && (target ? assignedType(copy, checker) : checker.getTypeAtLocation(copy));
    return type && checker.typeToTypeNode(type, undefined, ts.NodeBuilderFlags.NoTruncation);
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
    let nodes: Map<string, ts.Node> | undefined;
    const collect = (node: ts.Node) => {
      nodes!.set(place(node.kind, origin(node.getStart()), origin(node.end)), node);
      ts.forEachChild(node, collect);
    };
    const found: MethodSource = {
      source,
      checker: program.getTypeChecker(),
      nodes() {
        if (!nodes) {
          nodes = new Map();
          collect(source);
        }
        return nodes;
      },
    };
    this.files.set(file, found);
    this.copies.set(source, found);
    return found;
  }
}
