import { builtIn } from './extensions.js';
import { basename } from 'node:path';
import ts from 'typescript';
import { intrinsics, memberKey, readsGlobal, reflected, returnsReceiver, wrapper } from './module-writes.js';
import { constantTable, resolveSymbol, type Constants } from './module-scope.js';
import { location, type Unsupported } from './unsupported.js';
import { assigned } from './untrusted.js';

// Code that no check reads can replace a built-in object or method, or a method of a checked class. The names that
// it writes are found by `moduleWrites`. This finds the objects that it writes them to.

/**
 * The first use of a built-in object or method, of the iterator of an array or of a default, all of which other code can
 * replace.
 * The value of a constant can depend on one too. Operators, the length of an array or string and its elements are fixed.
 */
export function builtinUse(
  node: ts.Node,
  checker: ts.TypeChecker,
  constants: Constants,
  /** The names that are written, if only those can be replaced. */
  names?: ReadonlySet<string>,
  /** Whether that can be a member of a constructor or of Math. */
  statics = true,
): ts.Node | undefined {
  if (ts.isTypeNode(node)) return;
  // A read of a missing field reaches Object.prototype, and code that only reads a table calls built-in methods.
  if (!names && constantTable(node, checker, constants)) return node;
  if (ts.isIdentifier(node) && !['undefined', 'NaN', 'Infinity'].includes(node.text)) {
    const declarations = checker.getSymbolAtLocation(node)?.declarations;
    if (declarations?.some((d) => d.getSourceFile().isDeclarationFile))
      return declarations.every(ownLength) || (names && !names.has(node.text)) || (!statics && isStatic(node))
        ? undefined
        : node;
    const value = resolveSymbol(node, checker)?.valueDeclaration;
    if (value && value !== node.parent && ts.isVariableDeclaration(value) && constants.has(value) && value.initializer)
      return builtinUse(value.initializer, checker, constants, names, statics) && node;
  }
  if (!names) {
    if (ts.isSpreadElement(node) || ts.isForOfStatement(node) || ts.isArrayBindingPattern(node)) return node;
    const field = inheritedField(node, checker);
    if (field) return field;
  }
  return ts.forEachChild(node, (child) => builtinUse(child, checker, constants, names, statics));
}

const isStatic = ({ parent }: ts.Node) =>
  ts.isPropertyAccessExpression(parent) && ['Math', 'Number', 'Object'].includes(parent.expression.getText());

// The length of a typed array comes from an accessor of its prototype.
const ownLength = (d: ts.Declaration) =>
  ts.isPropertySignature(d) &&
  d.name.getText() === 'length' &&
  ts.isInterfaceDeclaration(d.parent) &&
  ['Array', 'ReadonlyArray', 'String'].includes(d.parent.name.text);

/** The name of a field that can be absent. An object without the field has the one of Object.prototype. */
function inheritedField(node: ts.Node, checker: ts.TypeChecker) {
  const optional = (symbol: ts.Symbol | undefined) => !!symbol && !!(symbol.flags & ts.SymbolFlags.Optional);
  if (ts.isBindingElement(node)) {
    const name = node.propertyName ?? node.name;
    if (node.initializer) return name;
    const key = ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name) ? undefined : memberKey(name);
    return key && optional(checker.getTypeAtLocation(node.parent).getProperty(key)) ? name : undefined;
  }
  if (!ts.isPropertyAccessExpression(node)) return;
  return optional(checker.getSymbolAtLocation(node.name)) ? node.name : undefined;
}

/** A field that can be absent and has one of these names, or a lookup table, whose keys are only known at run time. */
export function inheritedUse(
  node: ts.Node,
  checker: ts.TypeChecker,
  names: ReadonlySet<string>,
  constants: Constants,
): ts.Node | undefined {
  if (names.size && constantTable(node, checker, constants)?.kind === 'object') return node;
  const field = inheritedField(node, checker);
  if (field && (names.has(field.getText()) || names.has('*'))) return field;
  return ts.forEachChild(node, (child) => inheritedUse(child, checker, names, constants));
}

export function mayReplace({ node, message }: Unsupported) {
  const { file, line } = location(node);
  return `may be replaced by code that is not checked, at ${basename(file)}:${line}. ${message}`;
}

/**
 * Calls `found` for each name that code gives a value. TypeScript allows `(f as any) = g` for a function. In a script
 * a function in a block gives its value to the one of the file with the same name. A module is not told apart, since a
 * file with contracts can have an import that this package adds.
 */
export function assignments(node: ts.Node, found: (name: ts.Identifier) => void): void {
  if (ts.isIdentifier(node) && assigned(node)) found(node);
  if (
    ts.isFunctionDeclaration(node) &&
    node.name &&
    !ts.isSourceFile(node.parent) &&
    !ts.findAncestor(node.parent, ts.isFunctionLike)
  )
    found(node.name);
  ts.forEachChild(node, (child) => assignments(child, found));
}

// What leads from an object to the one that all objects of its class share.
const shared = ['prototype', '__proto__', 'constructor'];

/** The members of the built-in objects. Most of them are used by others too, as `exec` is by `test`. */
const builtinMembers = new Set(
  [
    ...[...intrinsics].flatMap((name) => {
      const value = (globalThis as Record<string, unknown>)[name] as { prototype?: object } | undefined;
      return value && name !== 'globalThis' ? [value, value.prototype] : [];
    }),
    Object.getPrototypeOf([].values()) as object,
    Object.getPrototypeOf(Uint8Array.prototype) as object,
  ].flatMap((value) => (value ? Object.getOwnPropertyNames(value) : [])),
);

/** Whether writes of these names, to an object that is not known, may change how built-in objects work. */
export function changesBuiltins(file: ts.SourceFile, names: ReadonlySet<string>) {
  // An assignment gives an object its own `length` or `name`. Only a definition can replace that of a prototype.
  const defines = /define/i.test(file.text);
  return [...names].some(
    (name) => name === '*' || (builtinMembers.has(name) && (defines || !['length', 'name'].includes(name))),
  );
}

const memberName = (node: ts.Node) =>
  ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined;

const comparisons = [
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
];
// Their first argument is changed or returned. The other functions of Object and Reflect only read it.
const mutators = ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'set', 'deleteProperty'];
const returnsArgument = ['freeze', 'seal', 'preventExtensions'];
// Built-in methods that only call their first argument, or compare it.
const callbacks = /^(map|filter|every|some|find\w*|flatMap|forEach|then|includes|indexOf)$/;
const reads = /\bprototype\.(hasOwnProperty|isPrototypeOf|propertyIsEnumerable|toString)\.call$/;

const isWritten = (node: ts.Node) => assigned(node) || ts.isDeleteExpression(node.parent);

/**
 * Whether code could write a member of the object `node` under another name, or under one that is only known at
 * run time, because the value is stored, returned or passed on.
 */
function escapes(node: ts.Node, checker: ts.TypeChecker, cls: boolean, seen = new Set<ts.Node>()): boolean {
  const { parent } = node;
  const follow = (next: ts.Node) => escapes(next, checker, cls, seen);
  // A variable of a function or module, if no other module can see it.
  const local = (name: ts.Node): boolean => {
    if (!ts.isIdentifier(name)) return true;
    const symbol = checker.getSymbolAtLocation(name);
    const d = symbol?.valueDeclaration;
    if (!d || !ts.isVariableDeclaration(d) || !ts.isVariableDeclarationList(d.parent)) return true;
    if (seen.has(d)) return false;
    seen.add(d);
    const statement = d.parent.parent;
    if (ts.isVariableStatement(statement) && (statement.modifiers || !ts.isExternalModule(d.getSourceFile())))
      return true;
    const visit = (child: ts.Node): boolean | undefined =>
      (ts.isIdentifier(child) &&
        child !== d.name &&
        (ts.isShorthandPropertyAssignment(child.parent)
          ? checker.getShorthandAssignmentValueSymbol(child.parent)
          : checker.getSymbolAtLocation(child)) === symbol &&
        (ts.isExportSpecifier(child.parent) || (!isWritten(child) && follow(child)))) ||
      ts.forEachChild(child, visit);
    return !!visit(d.getSourceFile());
  };
  if (wrapper(parent)) return follow(parent);
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    if (comparisons.includes(op)) return false;
    if (parent.left === node && op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) return false;
    if (op === ts.SyntaxKind.EqualsToken) return local(parent.left) || follow(parent);
    if (op === ts.SyntaxKind.CommaToken && parent.left === node) return false;
    return follow(parent);
  }
  if (ts.isConditionalExpression(parent)) return parent.condition !== node && follow(parent);
  if (ts.isVariableDeclaration(parent)) return parent.initializer === node && local(parent.name);
  if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
    if (parent.expression !== node) return false;
    const name = memberName(parent);
    if (name && shared.includes(name)) return follow(parent);
    const call = parent.parent;
    if (name && returnsReceiver.includes(name) && ts.isCallExpression(call) && call.expression === parent)
      return follow(call);
    // The names that a file writes are compared with those of a class.
    return (isWritten(parent) || /^__define[GS]etter__$/.test(name ?? '')) && !(cls && name);
  }
  if (ts.isCallExpression(parent) && parent.expression !== node) {
    const { expression } = parent;
    const callee = ts.isPropertyAccessExpression(expression) ? expression : undefined;
    const index = parent.arguments.indexOf(node as ts.Expression);
    const method = reflected(parent);
    if (method) {
      if (index === 0 && returnsArgument.includes(method)) return follow(parent);
      return method === 'apply' || (index === 0 && !cls && mutators.includes(method));
    }
    if (!callee || !checker.getSymbolAtLocation(callee.name)?.declarations?.every(builtIn)) return true;
    return !(
      reads.test(callee.getText()) ||
      (callbacks.test(callee.name.text) && index === 0) ||
      (callee.name.text === 'from' && index === 1)
    );
  }
  return !(
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) ||
    ts.isPartOfTypeNode(node) ||
    ts.isTypeOfExpression(parent) ||
    ts.isExpressionWithTypeArguments(parent) ||
    ts.isTypeNode(parent) ||
    ts.isQualifiedName(parent) ||
    ts.isPrefixUnaryExpression(parent) ||
    ts.isVoidExpression(parent) ||
    ts.isExpressionStatement(parent) ||
    ts.isIfStatement(parent) ||
    ts.isTemplateSpan(parent) ||
    // Another module that uses the name leads to the same declaration.
    (ts.isExportAssignment(parent) && cls && ts.isIdentifier(node)) ||
    ts.isExportSpecifier(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isJsxOpeningLikeElement(parent) ||
    ts.isJsxClosingElement(parent)
  );
}

/** What code may write to without naming it. */
export interface Reached {
  /** The checked class, or undefined for a built-in object or whatever a value leads to. */
  cls?: ts.Declaration;
  node: ts.Node;
}

/**
 * Find the classes and built-in constructors that a file passes on, and the prototypes and constructors that it takes
 * from a value.
 * ponytail: a value of type `any` can be a constructor too, such as one from a list. Following every such value would
 * reject most programs, so the documentation names this gap.
 */
export function reached(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  classes: ReadonlySet<ts.Node>,
  found: (reach: Reached) => void,
): void {
  const check = (node: ts.Node, cls?: ts.Declaration) => {
    if (escapes(node, checker, !!cls)) found({ cls, node });
  };
  function visit(node: ts.Node): void {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (readsGlobal(node)) check(node);
    const name = memberName(node);
    if (name === '__proto__' || name === 'constructor') {
      const { expression } = node as ts.PropertyAccessExpression;
      if (name !== 'constructor' || expression.kind !== ts.SyntaxKind.SuperKeyword) check(node);
    } else if (ts.isCallExpression(node) && memberName(node.expression) === 'getPrototypeOf') check(node);
    else if (ts.isBindingElement(node)) {
      const key = node.propertyName ? memberKey(node.propertyName) : node.name.getText();
      if (key && shared.includes(key)) found({ node });
    } else if (ts.isStringLiteralLike(node) && shared.includes(node.text)) {
      const { parent } = node;
      const read =
        ts.isElementAccessExpression(parent) ||
        ts.isCaseClause(parent) ||
        (ts.isBinaryExpression(parent) && comparisons.includes(parent.operatorToken.kind));
      if (!read) found({ node });
    } else if (node.kind === ts.SyntaxKind.ThisKeyword) {
      const member = ts.findAncestor(
        node,
        (n) => ts.isClassElement(n) || (ts.isFunctionLike(n) && !ts.isArrowFunction(n)),
      );
      if (
        member &&
        classes.has(member.parent) &&
        ts.getCombinedModifierFlags(member as ts.Declaration) & ts.ModifierFlags.Static
      )
        check(node, member.parent as ts.ClassDeclaration);
    } else if (ts.isIdentifier(node)) {
      const { parent } = node;
      const symbol = ts.isShorthandPropertyAssignment(parent)
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(node);
      const d = symbol && resolved(symbol, checker);
      const value = d?.valueDeclaration;
      const use = ts.isPropertyAccessExpression(parent) && parent.name === node ? parent : node;
      if (value && classes.has(value)) {
        if (value !== parent) check(use, value);
      } else if (d && d.flags & ts.SymbolFlags.ValueModule && ts.isSourceFile(value ?? file)) {
        // The object of a module leads to each of its classes. `(m as any).Counter` has no symbol of its own.
        let object: ts.Node = use;
        while (wrapper(object.parent)) object = object.parent;
        const access = object.parent;
        const key = memberName(access);
        for (const item of checker.getExportsOfModule(d)) {
          const cls = resolved(item, checker)?.valueDeclaration;
          if (!cls || !classes.has(cls)) continue;
          if (key === item.name) check(access, cls);
          else if (key === undefined && ts.isElementAccessExpression(access)) found({ cls, node: access });
          else if (key === undefined) check(object, cls);
        }
      } else if (
        value &&
        symbol === d &&
        // A function such as `decodeURI` leads to nothing that others use.
        (ts.isVariableDeclaration(value) || ts.isClassDeclaration(value)) &&
        d.declarations?.some((item) => item.getSourceFile().isDeclarationFile) &&
        checker.getTypeOfSymbolAtLocation(d, node).getProperty('prototype')
      )
        check(use);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

const resolved = (symbol: ts.Symbol, checker: ts.TypeChecker): ts.Symbol | undefined =>
  symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;

/** A member of a class that a checked class uses, with the place in the checked class to report. */
export interface MemberUse {
  cls: ts.ClassDeclaration;
  key: string;
  /** A field. Only an accessor of a derived class changes how it is read. */
  data: boolean;
  /** Whether it is only used of the object that the method is called on. */
  self: boolean;
  at: ts.Node;
}

/**
 * The other classes whose methods and accessors a checked class uses, also through another class, each with a place in
 * the checked class to report, and the members that it uses. A contract can only read a getter or a field. Comments have
 * no symbols, so that goes by name.
 */
export function usedClasses(user: ts.ClassDeclaration, checker: ts.TypeChecker, files: Iterable<ts.SourceFile>) {
  const found = new Map<ts.ClassDeclaration, ts.Node>();
  const members: MemberUse[] = [];
  const add = (d: ts.Declaration, key: string, self: boolean, at: ts.Node) => {
    const data = !ts.isMethodDeclaration(d) && !ts.isAccessor(d);
    // In JavaScript an assignment in the constructor declares a field.
    const cls = data ? ts.findAncestor(d, ts.isClassDeclaration) : d.parent;
    if (!cls || !ts.isClassDeclaration(cls) || cls.getSourceFile().isDeclarationFile) return;
    members.push({ cls, key, data, self, at });
    if (data || cls === user || found.has(cls)) return;
    found.set(cls, at);
    search(cls, at);
  };
  function search(cls: ts.ClassDeclaration, at?: ts.Node) {
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAccessExpression(node)) {
        const self = [ts.SyntaxKind.ThisKeyword, ts.SyntaxKind.SuperKeyword].includes(node.expression.kind);
        for (const d of checker.getSymbolAtLocation(node.name)?.declarations ?? [])
          add(d, node.name.text, self, at ?? node);
      }
      ts.forEachChild(node, visit);
    };
    visit(cls);
    const comments = cls.getFullText().match(/\/\*\*[\s\S]*?\*\//g) ?? [];
    const read = new Map<string, boolean>();
    for (const [, self, key] of comments.join('\n').matchAll(/(\bthis\s*)?\.\s*([\w$]+)/g))
      read.set(key!, !!self && read.get(key!) !== false);
    for (const [key, self] of read) members.push({ cls, key, data: true, self, at: at ?? cls });
    for (const file of read.size ? files : [])
      for (const other of file.statements)
        for (const member of ts.isClassDeclaration(other) ? other.members : [])
          if (ts.isGetAccessor(member) && read.has(member.name.getText()))
            add(member, member.name.getText(), read.get(member.name.getText())!, at ?? cls);
  }
  search(user);
  return { found, members };
}

const baseOf = (cls: ts.ClassLikeDeclaration) =>
  cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];

/** Every class of a file with a base class, also one in a function or an expression. */
export function derivedClasses(file: ts.SourceFile) {
  const found: ts.ClassLikeDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassLike(node) && baseOf(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Whether a class derives from another one. A base class that cannot be told, such as a parameter, may be any class. */
export function mayDerive(cls: ts.ClassLikeDeclaration, from: ts.ClassDeclaration, checker: ts.TypeChecker): boolean {
  const base = baseOf(cls);
  if (!base) return false;
  // `extends (Counter as any)` says nothing about the class.
  let expression: ts.Expression = base.expression;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (wrapper(expression)) return true;
  const type = checker.getTypeAtLocation(base);
  return (type.isIntersection() ? type.types : [type]).some(({ symbol }) => {
    const d = (symbol as ts.Symbol | undefined)?.valueDeclaration;
    if (!d) return true;
    // The classes of the language and of packages do not derive from those of the program.
    if (d.getSourceFile().isDeclarationFile) return false;
    return !ts.isClassLike(d) || d === from || mayDerive(d, from, checker);
  });
}

/** Whether a derived class declares another member in place of one that a checked class uses. */
export const overrides = (cls: ts.ClassLikeDeclaration, { key, data }: MemberUse) =>
  cls.members.some(
    (m) =>
      m.name &&
      !(ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) &&
      !(data && ts.isPropertyDeclaration(m)) &&
      (memberKey(m.name) ?? key) === key,
  );

/** Whether a file names a class, or a value of it. */
export function refersTo(file: ts.SourceFile, cls: ts.ClassDeclaration, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(cls).symbol;
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) {
      if (resolveSymbol(node, checker)?.valueDeclaration === cls) return true;
      const found = checker.getTypeAtLocation(node);
      if ((found.isUnionOrIntersection() ? found.types : [found]).some((t) => t.symbol === type)) return true;
    }
    return !!ts.forEachChild(node, (child) => visit(child) || undefined);
  };
  return visit(file);
}
