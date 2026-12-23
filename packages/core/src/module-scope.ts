import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { compilesTo, typescriptFile } from './extensions.js';
import { knownNumericType } from './jsdoc-numeric.js';
import type { LibraryImports } from './library-imports.js';
import { recordDeclaration } from './records.js';
import { isNative, proofOnly } from './syntax.js';
import { fail } from './unsupported.js';

// Top-level constants and parameter defaults. Every operand is a literal,
// an earlier constant or a global Math or Number member, so evaluation is
// closed, has no effects and cannot throw. Uses inline the initializer, so
// each function interprets it in its own numeric mode with the usual checks.
export type Constants = Set<ts.Declaration>;

export function closed(node: ts.Expression, checker: ts.TypeChecker, constants: Constants): boolean {
  const global = (id: ts.Expression) =>
    ts.isIdentifier(id) && !!checker.getSymbolAtLocation(id)?.valueDeclaration?.getSourceFile().hasNoDefaultLib;
  const recurse = (child: ts.Expression) => closed(child, checker, constants);
  if (
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  )
    return true;
  if (ts.isParenthesizedExpression(node)) return recurse(node.expression);
  if (ts.isPrefixUnaryExpression(node))
    return (
      (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.ExclamationToken) &&
      recurse(node.operand)
    );
  if (ts.isConditionalExpression(node))
    return recurse(node.condition) && recurse(node.whenTrue) && recurse(node.whenFalse);
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    // bigint division and remainder by zero throw.
    if (
      (op === ts.SyntaxKind.SlashToken || op === ts.SyntaxKind.PercentToken) &&
      checker.getTypeAtLocation(node.left).flags & ts.TypeFlags.BigIntLike
    )
      return false;
    return (
      op !== ts.SyntaxKind.CommaToken &&
      (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) &&
      op !== ts.SyntaxKind.InKeyword &&
      op !== ts.SyntaxKind.InstanceOfKeyword &&
      recurse(node.left) &&
      recurse(node.right)
    );
  }
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
    return (
      !!declaration &&
      (constants.has(declaration) || ((node.text === 'NaN' || node.text === 'Infinity') && global(node)))
    );
  }
  if (ts.isPropertyAccessExpression(node))
    return !node.questionDotToken && ['Math', 'Number'].includes(node.expression.getText()) && global(node.expression);
  if (ts.isCallExpression(node))
    return (
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      node.expression.expression.getText() === 'Math' &&
      global(node.expression.expression) &&
      // Deterministic functions only: inlining repeats the call at every use.
      ['abs', 'sign', 'min', 'max', 'floor', 'ceil', 'round', 'trunc', 'fround', 'imul', 'clz32', 'sqrt'].includes(
        node.expression.name.text,
      ) &&
      node.arguments.every(recurse)
    );
  return false;
}

export type CheckedFunction = ts.FunctionDeclaration | ts.ArrowFunction;

// Creating a named const arrow does not execute its body or default parameters.
// Even arrows outside the checked subset can therefore be skipped individually.
export function inertArrowBinding(
  d: ts.Node,
): d is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.ArrowFunction } {
  return (
    ts.isVariableDeclaration(d) &&
    ts.isVariableDeclarationList(d.parent) &&
    (d.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
    ts.isIdentifier(d.name) &&
    !!d.initializer &&
    ts.isArrowFunction(d.initializer)
  );
}

// The arrow itself must supply the signature. A type on the binding could hide
// numeric names such as int, and with them an obligation.
export function arrowBinding(
  d: ts.Node,
): d is ts.VariableDeclaration & { name: ts.Identifier; initializer: ts.ArrowFunction } {
  return (
    inertArrowBinding(d) &&
    !d.type &&
    !ts.getJSDocTags(d).some((t) => ts.isJSDocTypeTag(t) || ts.isJSDocSatisfiesTag(t)) &&
    !isNative(d.getSourceFile())
  );
}

/** The arrow of `const f = (...) => ...` when it is the only declaration, so that a comment has one owner. */
export function constArrow(node: ts.Statement) {
  if (!ts.isVariableStatement(node) || node.declarationList.declarations.length !== 1) return;
  const d = node.declarationList.declarations[0]!;
  return inertArrowBinding(d) ? { name: d.name, fn: d.initializer } : undefined;
}

export function functionBinding(fn: CheckedFunction) {
  return ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) ? fn.parent : fn;
}

/**
 * The name of every top-level function in a report and in the solver, by declaration. It identifies the function:
 * functions that share a name also show the end of their path. Pass all the files of a run.
 */
export function functionNames(sources: Iterable<ts.SourceFile>, original = (file: string) => file) {
  const found = new Map<string, Map<ts.SourceFile, ts.Declaration[]>>();
  for (const source of sources)
    for (const node of declarations(source)) {
      const name = ts.isFunctionDeclaration(node) ? node.name : inertArrowBinding(node) ? node.name : undefined;
      if (!name) continue;
      const files = found.get(name.text) ?? new Map<ts.SourceFile, ts.Declaration[]>();
      found.set(name.text, files.set(source, [...(files.get(source) ?? []), node as ts.Declaration]));
    }
  const names = new Map<ts.Declaration, string>();
  for (const [name, files] of found) {
    const paths = [...files.keys()].map((source) => original(source.fileName).split(/[\\/]/));
    for (const [i, nodes] of [...files.values()].entries()) {
      const end = (path: string[], length: number) => path.slice(-length).join('/');
      let length = 1;
      while (
        length < paths[i]!.length &&
        paths.some((path, j) => j !== i && end(path, length) === end(paths[i]!, length))
      )
        length++;
      const unique = files.size > 1 ? `${name} (${end(paths[i]!, length)})` : name;
      for (const node of nodes) names.set(node, unique);
    }
  }
  return names;
}

export function* declarations(file: ts.SourceFile) {
  for (const node of file.statements) {
    if (!ts.isVariableStatement(node)) yield node;
    else for (const d of node.declarationList.declarations) if (inertArrowBinding(d)) yield d;
  }
}

export function constant(
  node: ts.VariableStatement,
  checker: ts.TypeChecker,
  constants: Constants,
  attempt: (action: () => void) => void,
) {
  // Mutable bindings are not modeled, but their initializers still run at
  // module load. Admit only inert initializers; reads and writes in functions
  // remain unsupported and the bindings must not enter the constants set.
  if ((node.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Let) {
    for (const d of node.declarationList.declarations)
      attempt(() => {
        if (!ts.isIdentifier(d.name) || (d.initializer && !closed(d.initializer, checker, constants)))
          fail(d, 'Top-level let bindings need an initializer without effects or exceptions');
      });
    return;
  }
  if (
    (node.declarationList.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const ||
    node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword)
  )
    fail(node, 'Only top-level const declarations are supported');
  for (const d of node.declarationList.declarations)
    attempt(() => {
      if (inertArrowBinding(d)) return;
      const type = d.type ?? ts.getJSDocType(d);
      if (
        !ts.isIdentifier(d.name) ||
        !d.initializer ||
        (type &&
          ![
            ts.SyntaxKind.NumberKeyword,
            ts.SyntaxKind.BigIntKeyword,
            ts.SyntaxKind.BooleanKeyword,
            ts.SyntaxKind.StringKeyword,
          ].includes(type.kind)) ||
        !closed(d.initializer, checker, constants)
      )
        fail(
          d,
          'Top-level constants need a closed initializer of literals, operators, earlier constants and Math or Number members',
        );
      constants.add(d);
    });
}

export function resolveSymbol(name: ts.Identifier, checker: ts.TypeChecker) {
  const symbol = checker.getSymbolAtLocation(name);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

export function checkImport(
  node: ts.ImportDeclaration,
  sources: ts.SourceFile[],
  checker: ts.TypeChecker,
  library?: LibraryImports,
): ts.ImportSpecifier[] {
  const clause = node.importClause;
  if (
    !ts.isStringLiteral(node.moduleSpecifier) ||
    !clause ||
    clause.name ||
    !clause.namedBindings ||
    !ts.isNamedImports(clause.namedBindings)
  )
    fail(node, 'Only named value imports are supported');
  const path = node.moduleSpecifier.text;
  const contracts = path === '@rattlescript/core';
  const source = node.getSourceFile();
  const target = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
  const relative = path.startsWith('./') || path.startsWith('../');
  // Its target is one of the sources only after `aliasProblem` accepted it.
  const alias =
    !contracts && !relative && !isNative(source) && !!target && !isNative(target) && sources.includes(target);
  const external = !contracts && !relative && !alias;
  if (external && (!library || path.startsWith('/')))
    fail(node, 'Only @rattlescript/core, packages and relative imports are supported');
  if (external) {
    const typeOnly = (specifier: ts.ImportSpecifier) => clause.isTypeOnly || specifier.isTypeOnly;
    for (const specifier of clause.namedBindings.elements.filter(typeOnly)) {
      let declaration;
      try {
        declaration = library!.declaration(specifier);
      } catch (e) {
        return fail(specifier, (e as Error).message);
      }
      if (!recordDeclaration(declaration, checker))
        fail(specifier, 'Type imports are unsupported, except readonly record types');
    }
    return clause.namedBindings.elements.filter((specifier) => !typeOnly(specifier));
  }
  if (relative) {
    const requested = resolve(dirname(source.fileName), path);
    // TypeScript can prefer foo.ts even when an explicit ./foo.js exists.
    // Only accept extension substitution when the JS is still to be built.
    const resolved = target && resolve(target.fileName);
    const tsBuild =
      typescriptFile.test(source.fileName) &&
      !!resolved &&
      !ts.sys.fileExists(requested) &&
      compilesTo(resolved, requested);
    if (isNative(source)) {
      if (!target || !isNative(target) || resolved !== requested + '.ts' || !clause.namedBindings.elements.length)
        fail(node, 'Expected a named native proof import');
    } else if ((target && isNative(target)) || !resolved || (!tsBuild && resolved !== requested))
      fail(node, 'Ambiguous relative import. Use the exact implementation path');
  }
  for (const specifier of clause.namedBindings.elements) {
    if (clause.isTypeOnly || specifier.isTypeOnly) {
      const imported = (specifier.propertyName ?? specifier.name).text;
      if (contracts && (knownNumericType(imported) || imported === 'IncreasingBigInt' || imported === 'GrowingStep'))
        continue;
      // A record type declared in a supplied module carries no runtime code.
      const declaration = resolveSymbol(specifier.name, checker)?.declarations?.[0];
      if (
        !contracts &&
        declaration &&
        sources.includes(declaration.getSourceFile()) &&
        recordDeclaration(declaration, checker)
      )
        continue;
      fail(specifier, 'Type imports are unsupported, except readonly record types from a supplied module');
    }
    if (contracts) continue;
    const declaration = resolveSymbol(specifier.name, checker)?.valueDeclaration;
    if (
      !declaration ||
      (!ts.isFunctionDeclaration(declaration) && !inertArrowBinding(declaration)) ||
      !sources.includes(declaration.getSourceFile())
    )
      fail(specifier, 'Import must resolve to a supplied function declaration');
    if (isNative(node.getSourceFile()) && !proofOnly(declaration))
      fail(specifier, 'Native imports require a specification or lemma');
  }
  return [];
}
