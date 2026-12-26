import { relative } from 'node:path';
import ts from 'typescript';
import { typescriptFile } from './extensions.js';
import type { Diagnostic } from './ir.js';
import { platformFile } from './library.js';
import { hasContractTag } from './contract-expression.js';
import { location } from './unsupported.js';

// A comment such as `@ts-ignore` hides a type error, so a declared type can be
// wrong. So can an overload that a project adds to a built-in method. A proof relies on types, so nothing that depends on such code can be
// checked. Dependencies are followed between top-level statements, by symbol.

/** Why a top-level statement cannot be relied on. `name` is the declaration to report. */
export type Distrust = (name: string) => Diagnostic;
export type Untrusted = ReadonlyMap<ts.Node, Distrust>;

/** The top-level statement that contains a node. */
export function topLevel(givenNode: ts.Node): ts.Node {
  let node = givenNode;
  while (node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
  return node;
}

/** The position of `@ts-nocheck`, which switches off every check of a file, or -1. */
export const uncheckedFile = (source: ts.SourceFile) => source.text.search(/@ts-nocheck/i);

function suppression(source: ts.SourceFile, pos: number, where = ''): Diagnostic {
  const { line, character } = source.getLineAndCharacterOfPosition(pos);
  const message = 'TypeScript diagnostic suppressions are unsupported' + where;
  return { file: source.fileName, line: line + 1, column: character + 1, message };
}
/** The problem to report for a whole file with `@ts-nocheck`. */
export const fileSuppression = (source: ts.SourceFile) => suppression(source, uncheckedFile(source));

const advice = '. Fix the error and remove this comment';
const within =
  (source: ts.SourceFile, pos: number): Distrust =>
  (name) =>
    suppression(source, pos, ` in ${name}${advice}`);
const usedBy =
  (source: ts.SourceFile, pos: number): Distrust =>
  (name) =>
    suppression(source, pos, ` in code that ${name} uses${advice}`);

// TypeScript's own list of the comments that hide an error on the next line of code.
const directives = (source: ts.SourceFile) =>
  (source as ts.SourceFile & { commentDirectives?: { range: ts.TextRange }[] }).commentDirectives ?? [];

/** Whether a file contains a comment that hides a type error. */
export const suppresses = (source: ts.SourceFile) => directives(source).length > 0 || uncheckedFile(source) >= 0;

// The lines on which TypeScript hides errors, with the position of the comment.
function suppressedLines(source: ts.SourceFile): Map<number, number> {
  const lines = new Map<number, number>();
  const starts = source.getLineStarts();
  for (const { range } of directives(source)) {
    let line = source.getLineAndCharacterOfPosition(range.end).line;
    do lines.set(++line, range.pos);
    while (line < starts.length && /^\s*(?:\/\/.*)?$/.test(source.text.slice(starts[line], starts[line + 1]).trim()));
  }
  return lines;
}

/** The top-level statements that can contain a hidden error, with the position of the comment. */
function suppressedStatements(source: ts.SourceFile): Map<ts.Node, number> {
  const found = new Map<ts.Node, number>();
  const unchecked = uncheckedFile(source);
  const lines = suppressedLines(source);
  if (!lines.size && unchecked < 0) return found;
  const line = (pos: number) => source.getLineAndCharacterOfPosition(pos).line;
  for (const node of [...source.statements, source.endOfFileToken]) {
    if (unchecked >= 0) found.set(node, unchecked);
    for (const [at, pos] of lines)
      if (!found.has(node) && line(node.getStart(source, true)) <= at && at <= line(node.end)) found.set(node, pos);
  }
  return found;
}

// The body or value of a declaration if TypeScript takes the type from the declaration alone.
function typedCode(d: ts.Node, checker: ts.TypeChecker): ts.Node | undefined {
  if (ts.isFunctionLike(d) && 'body' in d)
    return d.type || ts.isSetAccessorDeclaration(d) || ts.isConstructorDeclaration(d) ? d.body : undefined;
  if (!ts.isPropertyDeclaration(d) && !ts.isVariableDeclaration(d)) return;
  if (!d.type) return d.initializer && typedCode(d.initializer, checker);
  // With `const x: A | B = value`, `typeof x` can be the member that the value has.
  const fixed =
    ts.isPropertyDeclaration(d) || (ts.isIdentifier(d.name) && !checker.getTypeAtLocation(d.name).isUnion());
  return fixed ? d.initializer : undefined;
}

/**
 * The code of a statement that cannot change the types that it declares: each body and value with a declared type.
 * TypeScript infers types from other code, and in JavaScript from every body.
 */
function privateCode(node: ts.Node, checker: ts.TypeChecker): ts.Node[] {
  if (!typescriptFile.test(node.getSourceFile().fileName)) return [];
  if (ts.isVariableStatement(node))
    return node.declarationList.declarations.flatMap((d) => typedCode(d, checker) ?? []);
  if (!ts.isClassDeclaration(node)) return [typedCode(node, checker) ?? []].flat();
  // TypeScript finds the type of such a field in the constructor.
  const inferred = node.members.some((m) => ts.isPropertyDeclaration(m) && !m.type && !m.initializer);
  return node.members.flatMap((m) => (inferred && ts.isConstructorDeclaration(m) ? [] : (typedCode(m, checker) ?? [])));
}

/** Whether a hidden error in a statement can make its type wrong, and not only what its code does. */
function hidesType(node: ts.Node, checker: ts.TypeChecker) {
  const source = node.getSourceFile();
  if (uncheckedFile(source) >= 0) return true;
  const code = privateCode(node, checker);
  const starts = [...source.getLineStarts(), source.end];
  // The whole line must be inside the code, because the comment hides every error of the line.
  return [...suppressedLines(source).keys()].some(
    (line) =>
      starts[line]! < node.end &&
      starts[line + 1]! > node.getStart(source, true) &&
      !code.some((c) => c.getStart(source) < starts[line]! && starts[line + 1]! < c.end),
  );
}

/** The functions and classes that an isolated check of this file must leave out, by name. */
export function untrustedNames(source: ts.SourceFile): Map<string, { node: ts.Node; problem: Diagnostic }> {
  const found = new Map<string, { node: ts.Node; problem: Diagnostic }>();
  const direct = suppressedStatements(source);
  if (!direct.size) return found;
  const named = source.statements.flatMap((node): { node: ts.Node; name: string }[] =>
    ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((d) => ({ node, name: d.name.getText(source) }))
      : (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name
        ? [{ node, name: node.name.text }]
        : [],
  );
  const origin = new Map<string, number>();
  const add = (node: ts.Node, name: string, pos: number, distrust: Distrust) => {
    if (found.has(name)) return;
    found.set(name, { node, problem: distrust(name) });
    origin.set(name, pos);
  };
  for (const { node, name } of named) {
    const pos = direct.get(node);
    if (pos !== undefined) add(node, name, pos, within(source, pos));
  }
  // An isolated check reads declarations by name, so any mention can be a use.
  for (const [used, pos] of origin)
    for (const { node, name } of named)
      if (
        node
          .getFullText(source)
          .match(/[\w$]+/g)
          ?.includes(used)
      )
        add(node, name, pos, usedBy(source, pos));
  return found;
}

/** Whether code gives a name a new value, directly or through a pattern. */
export function assigned(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    return parent.left === node && op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
  }
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.initializer === node;
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
  return (
    (ts.isParenthesizedExpression(parent) ||
      ts.isAssertionExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isObjectLiteralElement(parent) ||
      ts.isSpreadElement(parent)) &&
    assigned(parent)
  );
}

/** Whether loading a declaration cannot throw, even if the types of other declarations are wrong. */
export function literalDeclaration(d: ts.VariableDeclaration): boolean {
  let value = d.initializer;
  if (value && ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken) value = value.operand;
  return (
    !value ||
    ts.isArrowFunction(value) ||
    ts.isLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword
  );
}

function visitAll(node: ts.Node, visit: (node: ts.Node) => void) {
  // No code depends on a link or on `@see`, and TypeScript reports an error if it resolves `{@link Type.member}`.
  if (ts.isJSDocLinkLike(node) || ts.isJSDocSeeTag(node)) return;
  visit(node);
  // JSDoc types are not children of the node that they describe.
  for (const doc of (node as ts.Node & { jsDoc?: ts.Node[] }).jsDoc ?? []) visitAll(doc, visit);
  ts.forEachChild(node, (child) => visitAll(child, visit));
}

// `m` in `m.f`, where `f` has a symbol of its own.
function namesMember({ parent }: ts.Node) {
  return (
    ts.isPropertyAccessExpression(parent) ||
    ts.isQualifiedName(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent) && !!parent.parent.qualifier)
  );
}

// `x` and `y` in the type `typeof x.y`.
function inTypeQuery({ parent }: ts.Node): boolean {
  return ts.isTypeQueryNode(parent) || (ts.isQualifiedName(parent) && inTypeQuery(parent));
}

/** The property that a name in an object pattern reads, as in `const { width } = view`. */
function patternProperty(node: ts.Identifier | ts.StringLiteralLike, checker: ts.TypeChecker) {
  const { parent } = node;
  const read = ts.isBindingElement(parent)
    ? ts.isObjectBindingPattern(parent.parent) && parent.initializer !== node
    : ts.isObjectLiteralElement(parent) && parent.name === node && assigned(parent.parent);
  return read ? checker.getTypeAtLocation(parent.parent).getProperty(node.text) : undefined;
}

export const noReplacement = 'Declarations cannot replace a member of the standard library or @rattlescript/core';

/**
 * Whether a name refers to a built-in method in a way that one of the added overloads can affect.
 * A direct call that TypeScript resolves to a built-in declaration is not affected.
 */
function usesOverload(
  node: ts.Identifier | ts.StringLiteralLike,
  symbol: ts.Symbol | undefined,
  checker: ts.TypeChecker,
  overloads: ReadonlySet<ts.Declaration>,
): boolean {
  const added = (s: ts.Symbol | undefined) => !!s?.declarations?.some((d) => overloads.has(d));
  const { parent } = node;
  if (overloads.has(parent as ts.Declaration)) return false;
  // `const { filter } = xs`
  if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent) && parent.initializer !== node)
    return added(checker.getTypeAtLocation(parent.parent).getProperty(node.text));
  if (ts.isObjectLiteralElement(parent) && parent.name === node && assigned(parent.parent)) return true;
  // An array is assignable to a type with such a member, which then has the added overload.
  if (ts.isTypeElement(parent) && parent.name === node)
    return !!symbol && checker.getTypeOfSymbol(symbol).getCallSignatures().length > 0;
  // `number[]['filter']` and `Pick<number[], 'filter'>`
  if (ts.isLiteralTypeNode(parent))
    return ts.isIndexedAccessTypeNode(parent.parent) || ts.isTypeReferenceNode(parent.parent);
  if (!added(symbol)) return false;
  const access = parent;
  const call = access.parent;
  if (!ts.isPropertyAccessExpression(access) || !ts.isCallExpression(call) || call.expression !== access) return true;
  const signature = checker.getResolvedSignature(call) as ts.Signature & { compositeSignatures?: unknown };
  if (!signature?.declaration || signature.compositeSignatures || !platformFile(signature.declaration.getSourceFile()))
    return true;
  // While TypeScript tries an overload, it can give a callback parameter a type that it then keeps.
  const callbacks = (arg: ts.Node, expected?: ts.Type): boolean => {
    if (!ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg))
      return !!ts.forEachChild(arg, (child) => callbacks(child));
    const [wanted] = expected?.getCallSignatures() ?? [];
    return arg.parameters.some((p, i) => {
      const parameter = wanted?.parameters[i];
      return (
        !p.type && !(parameter && checker.getTypeAtLocation(p) === checker.getTypeOfSymbolAtLocation(parameter, call))
      );
    });
  };
  return call.arguments.some((arg, i) => {
    const parameter = signature.parameters[i];
    return callbacks(arg, parameter && checker.getTypeOfSymbolAtLocation(parameter, call));
  });
}

/**
 * Every top-level statement that no proof may rely on, because it can contain a hidden type error, uses one
 * of the overloads that the project adds to built-in methods, or uses such a statement through any name.
 */
export function untrustedStatements(program: ts.Program, overloads: ReadonlySet<ts.Declaration>): Untrusted {
  const checker = program.getTypeChecker();
  // What can be wrong: the statement itself, the types that it declares, or anything that its names lead to.
  // An error in a body with a declared result makes the function or class wrong, but not the types.
  type Part = ts.Node | { types: ts.Node } | { reach: ts.Node };
  const parts = new Map<ts.Node, { types: Part; reach: Part }>();
  const partsOf = (node: ts.Node) => {
    const known = parts.get(node) ?? { types: { types: node }, reach: { reach: node } };
    parts.set(node, known);
    return known;
  };
  const found = new Map<Part, Distrust>();
  const pending: { part: Part; indirect: Distrust }[] = [];
  const mark = (part: Part, distrust: Distrust, indirect: Distrust) => {
    if (found.has(part)) return;
    found.set(part, distrust);
    pending.push({ part, indirect });
  };
  const add = (node: ts.Node, distrust: Distrust, indirect: Distrust, inTypes = true) => {
    const { types, reach } = partsOf(node);
    for (const part of inTypes ? [node, types, reach] : [node, reach]) mark(part, distrust, indirect);
  };
  const files = program
    .getSourceFiles()
    .filter(
      (file) => !platformFile(file) && !(file.isDeclarationFile && program.isSourceFileFromExternalLibrary(file)),
    );
  const symbolOf = (node: ts.Node) =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  for (const source of files) {
    for (const [node, pos] of suppressedStatements(source))
      add(node, within(source, pos), usedBy(source, pos), hidesType(node, checker));
    // TypeScript allows no assignment to a function and no conflicting field in a derived class, but a
    // hidden line may contain one. Then the function or the base class is not what its declaration says.
    const lines = suppressedLines(source);
    const hidden = (node: ts.Node) => {
      const [from, to] = [node.getStart(), node.end].map((at) => source.getLineAndCharacterOfPosition(at).line);
      const line = [...lines.keys()].find((at) => from! <= at && at <= to!);
      return line === undefined ? uncheckedFile(source) : lines.get(line)!;
    };
    if (suppresses(source))
      visitAll(source, (id) => {
        if (!ts.isIdentifier(id)) return;
        const base = ts.isPropertyAccessExpression(id.parent) && id.parent.name === id ? id.parent : id;
        const derived = ts.isExpressionWithTypeArguments(base.parent) && base.parent.parent.parent;
        const pos = derived ? hidden(derived) : assigned(id) ? hidden(id) : -1;
        if (pos < 0) return;
        const symbol = symbolOf(id);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        for (const d of target?.declarations ?? [])
          if (derived ? ts.isClassDeclaration(d) && files.includes(d.getSourceFile()) : ts.isFunctionDeclaration(d))
            add(topLevel(d), usedBy(source, pos), usedBy(source, pos), !derived || hidesType(derived, checker));
      });
  }
  const names = new Set([...overloads].map((d) => (d as ts.MethodSignature).name.getText()));
  for (const source of overloads.size ? files : [])
    for (const statement of [...source.statements, source.endOfFileToken])
      visitAll(statement, (node) => {
        if ((!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) || !names.has(node.text)) return;
        if (!usesOverload(node, symbolOf(node), checker, overloads)) return;
        const place = [...overloads].find((d) => (d as ts.MethodSignature).name.getText() === node.text)!;
        const why = `the overload of ${node.text} in ${relative(process.cwd(), place.getSourceFile().fileName)}. ${noReplacement}`;
        const report =
          (text: string): Distrust =>
          (name) => ({ ...location(node), message: name + text + why });
        add(statement, report(' depends on '), report(' uses code that depends on '));
      });
  if (!found.size) return new Map();
  const users = new Map<Part, Set<Part>>();
  for (const source of files)
    for (const user of [...source.statements, source.endOfFileToken]) {
      // Each imported or exported name leads to its own declaration.
      if (ts.isImportDeclaration(user) || ts.isExportDeclaration(user)) continue;
      const code = privateCode(user, checker);
      const own = partsOf(user);
      // The class checker follows types to the code of other classes, also from contracts, which are still comments here.
      const follows = ts.isClassDeclaration(user) && hasContractTag(user);
      visitAll(user, (node) => {
        if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return;
        const inTypes = !code.some((c) => c.pos <= node.pos && node.end <= c.end);
        // A value has its declared type by assumption, so naming the type does not run the code behind it.
        const onlyType = ts.isPartOfTypeNode(node) || inTypeQuery(node);
        const use = (statement: ts.Node) => {
          if (statement === user) return;
          const { types, reach } = partsOf(statement);
          const edge = (from: Part, to: Part) => users.set(from, (users.get(from) ?? new Set()).add(to));
          edge(reach, own.reach);
          edge(follows ? reach : onlyType ? types : statement, user);
          if (inTypes) edge(onlyType ? types : statement, own.types);
        };
        const symbol = symbolOf(node);
        const target = symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : undefined;
        for (const d of [symbol, target, patternProperty(node, checker)].flatMap((s) => s?.declarations ?? [])) {
          if (!ts.isSourceFile(d)) use(topLevel(d));
          else if (!namesMember(node)) for (const statement of d.statements) use(statement);
        }
      });
    }
  for (const { part, indirect } of pending) for (const user of users.get(part) ?? []) mark(user, indirect, indirect);
  return new Map([...found].flatMap(([part, distrust]) => ('kind' in part ? [[part, distrust] as const] : [])));
}
