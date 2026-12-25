import ts from 'typescript';
import { javascriptFile, relativePath } from './extensions.js';
import { isNative } from './syntax.js';
import { fail, findJsx } from './unsupported.js';
import { assigned } from './untrusted.js';

// `var` is hoisted: it belongs to the whole function or module, and it holds `undefined` until its declaration runs.
// A `var` for which that makes no difference is lowered like `let`, or like a constant at the top level.

/** The declarations of the variable or function that a name means. */
function declarationsOf(name: ts.Identifier, checker: ts.TypeChecker) {
  const symbol = ts.isShorthandPropertyAssignment(name.parent)
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : checker.getSymbolAtLocation(name);
  return symbol?.declarations ?? [];
}

/** The uses of a variable in a node, without its declaration. */
function uses(within: ts.Node, name: ts.Identifier, checker: ts.TypeChecker): ts.Identifier[] {
  const d = name.parent as ts.VariableDeclaration;
  const found: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node !== name && node.text === name.text && declarationsOf(node, checker).includes(d))
      found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(within);
  return found;
}

const repeated = (name: string) =>
  `The var ${name} is declared again, or has the name of a parameter or a function. Give each variable a name of its own`;

/**
 * Reject a local `var` that could differ from `let`. With an initializer, which lowering requires, its declaration
 * runs before every use that follows it in its own block, and again in each iteration of a loop around that block.
 */
function checkVar(d: ts.VariableDeclaration, within: ts.Node, checker: ts.TypeChecker) {
  const list = d.parent as ts.VariableDeclarationList;
  if (isNative(d.getSourceFile())) fail(list, 'Only let and const declarations are supported');
  // Lowering rejects a pattern.
  if (!ts.isIdentifier(d.name)) return;
  const name = d.name.text;
  if (name === 'arguments' || declarationsOf(d.name, checker).length !== 1) fail(d, repeated(name));
  const scope = ts.isVariableStatement(list.parent) ? list.parent.parent : list.parent;
  if (!ts.isBlock(scope) && !ts.isForStatement(scope))
    fail(d, `The declaration of the var ${name} might not run. Put it directly in a block`);
  for (const use of uses(within, d.name, checker)) {
    if (use.pos < scope.pos || use.end > scope.end)
      fail(
        use,
        `The var ${name} is used outside the block that declares it, where it can be undefined. Declare it with let`,
      );
    if (use.pos < d.end)
      fail(use, `The var ${name} is used before its declaration, when it can be undefined. Declare it first`);
  }
}

/** Check each `var` of a function, so that lowering can treat it like `let`. */
export function checkVars(fn: ts.FunctionLikeDeclaration, checker: ts.TypeChecker) {
  const visit = (node: ts.Node): void => {
    // Lowering allows only const in for...of, and no var in a nested function.
    if (
      ts.isVariableDeclarationList(node) &&
      !(node.flags & ts.NodeFlags.BlockScoped) &&
      !ts.isForOfStatement(node.parent) &&
      !ts.isForInStatement(node.parent)
    )
      for (const d of node.declarations) checkVar(d, fn, checker);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  if (fn.body) visit(fn.body);
}

const contracts = '@rattlescript/core';

const contains = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || !!ts.forEachChild(node, (child) => contains(child, test));

/** Whether the code of a declaration stays in the JavaScript. Any other kind of declaration can be left out. */
const emitted = (d: ts.Declaration) =>
  !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Ambient) &&
  (ts.isVariableDeclaration(d) || ts.isClassDeclaration(d) || (ts.isFunctionDeclaration(d) && !!d.body));

/**
 * Whether a file is an ES module in every environment. The checker reads each file as one, so TypeScript does not
 * say, and the rewritten contracts import `@rattlescript/core`. In TypeScript, this counts only imports and exports
 * that no compiler leaves out.
 */
function isModule(file: ts.SourceFile, checker: ts.TypeChecker) {
  if (/\.m[jt]s$/.test(file.fileName)) return true;
  const typed = !javascriptFile.test(file.fileName);
  const value = (name: ts.Node) => ts.isIdentifier(name) && declarationsOf(name, checker).some(emitted);
  return file.statements.some((node) => {
    if (ts.isImportDeclaration(node))
      return (node.moduleSpecifier as ts.StringLiteral).text !== contracts && !(typed && node.importClause);
    if (ts.isExportDeclaration(node)) {
      if (!typed) return true;
      const names = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : [];
      const own = !node.isTypeOnly && !node.moduleSpecifier;
      return (
        own &&
        names.some(
          (name) => !name.isTypeOnly && checker.getExportSpecifierLocalTargetSymbol(name)?.declarations?.some(emitted),
        )
      );
    }
    if (ts.isExportAssignment(node)) return !node.isExportEquals && (!typed || value(node.expression));
    if (!ts.canHaveModifiers(node) || !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
      return false;
    return (
      !typed ||
      (ts.isVariableStatement(node) ? [...node.declarationList.declarations] : [node]).some((d) =>
        emitted(d as ts.Declaration),
      )
    );
  });
}

/** The files that a file imports or re-exports from. Undefined for one whose code is not read. */
function imports(file: ts.SourceFile, checker: ts.TypeChecker) {
  // Compiled JSX imports a package, and `require` can load any file, also under another name.
  if (findJsx(file) || contains(file, (node) => ts.isIdentifier(node) && /^(require|createRequire)$/.test(node.text)))
    return [undefined];
  return file.statements.flatMap((node): (ts.SourceFile | undefined)[] => {
    const module = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
    if (!module || !ts.isStringLiteral(module)) return [];
    if (module.text === contracts || module.text.startsWith('node:')) return [];
    const target = checker.getSymbolAtLocation(module)?.declarations?.find(ts.isSourceFile);
    // A package can have other code than the file that describes it.
    return [relativePath(module.text) && !target?.isDeclarationFile ? target : undefined];
  });
}

/**
 * Whether a module that a file imports can import the file back. Then its functions can run before its variables have
 * values.
 */
function importsItself(file: ts.SourceFile, checker: ts.TypeChecker) {
  const seen = new Set<ts.SourceFile>();
  const pending = imports(file, checker);
  while (pending.length) {
    const next = pending.pop();
    if (!next || next === file) return true;
    if (!seen.has(next)) pending.push(...imports(next, checker));
    seen.add(next);
  }
  return false;
}

/**
 * Why a top-level `var` is no constant. In a module, only the code of its file can assign to it. It has its value
 * before any function runs if no earlier statement can call one and no module that the file imports needs the file.
 */
export function varProblem(d: ts.VariableDeclaration, checker: ts.TypeChecker): string | undefined {
  const file = d.getSourceFile();
  const constant = 'Declare it with const';
  if (isNative(file)) return 'Only top-level const declarations are supported';
  if (!ts.isIdentifier(d.name)) return `Destructuring with a top-level var is unsupported. ${constant}`;
  const name = d.name.text;
  if (!isModule(file, checker))
    return `A file whose JavaScript has no import or export can run as a script, where other code can change the top-level var ${name}. ${constant}`;
  if (declarationsOf(d.name, checker).length !== 1) return repeated(name);
  if (uses(file, d.name, checker).some(assigned))
    return `The top-level var ${name} is assigned again, so it is no constant`;
  if (contains(file, (node) => ts.isIdentifier(node) && node.text === 'eval'))
    return `eval could assign to the top-level var ${name}. ${constant}`;
  if (importsItself(file, checker))
    return `This file imports a package, or a module that imports it back. That code could call a function before the top-level var ${name} has a value. ${constant}`;
  // Only a function declaration can be reached before the code that declares it.
  const early = (node: ts.Node) =>
    ts.isImportEqualsDeclaration(node) ||
    (ts.isIdentifier(node) &&
      (node.text === 'require' ||
        declarationsOf(node, checker).some(
          (other) => other === d || (ts.isFunctionDeclaration(other) && other.getSourceFile() === file),
        )));
  const runs = (node: ts.Node) =>
    !ts.isFunctionDeclaration(node) &&
    !ts.isImportDeclaration(node) &&
    !ts.isExportDeclaration(node) &&
    !(ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) &&
    contains(node, early);
  const list = d.parent as ts.VariableDeclarationList;
  if (
    file.statements.some((node) => node.pos < list.parent.pos && runs(node)) ||
    list.declarations.some((other) => other.pos < d.pos && runs(other))
  )
    return `Code before the top-level var ${name} could read it, when it is undefined. Move the var up, or declare it with const`;
  return undefined;
}
