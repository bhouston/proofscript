import ts from 'typescript';
import { bodyTags, confusedLimit, limitName } from './contract-expression.js';
import { errorChecks } from './error-budget.js';
import { bindingName, jsdocNumericName, unnamedType } from './jsdoc-numeric.js';
import { bindingOf, isFileVar, isGlobal, namesOf } from './scopes.js';
import { fail, replacesNames } from './unsupported.js';
import { suppresses } from './untrusted.js';

// Isolated checks read declarations and ignore the rest of the module. This is
// only correct while the rest of the module leaves those declarations alone.
// Collect, by name and regardless of receiver, everything a module may replace
// after declaring it. A name that is written somewhere is never trusted.
/** A stored value, or `unseen` for one that a pattern, a loop or a call supplies. */
export type Stored = ts.Expression | 'unseen';

export type ModuleWrites = {
  /** Functions, classes and other bindings assigned or declared again. */
  bindings: Set<string>;
  /**
   * Property names assigned, deleted or redefined. `*` is a key known only at run time.
   * `patchedBuiltins` is added if such a key may be on the prototype of a built-in.
   */
  properties: Set<string>;
  /** The part of `properties` that may reach an instance of a class from another file. */
  foreign: Set<string>;
  /** What the module stores under a name, on any object. */
  stores: Map<string, Stored[]>;
  /** Property names that may be defined as accessors. `*` is a key known only at run time. */
  accessors: Set<string>;
  /** Whether a write may add a member to Object.prototype under any of the names. */
  prototype?: boolean;
};

// Global values of ES2022. Projections and the solver give several of them a
// fixed meaning, and a file copied without its imports would find them all.
export const intrinsics = new Set(
  (
    'globalThis Infinity NaN undefined eval isFinite isNaN parseFloat parseInt decodeURI decodeURIComponent encodeURI ' +
    'encodeURIComponent escape unescape Object Function Boolean Symbol Error AggregateError EvalError RangeError ' +
    'ReferenceError SyntaxError TypeError URIError Number BigInt Math Date String RegExp Array Int8Array Uint8Array ' +
    'Uint8ClampedArray Int16Array Uint16Array Int32Array Uint32Array BigInt64Array BigUint64Array Float32Array ' +
    'Float64Array Map Set WeakMap WeakSet WeakRef FinalizationRegistry ArrayBuffer SharedArrayBuffer DataView Atomics ' +
    'JSON Promise Reflect Proxy Intl Iterator ReadonlyArray ReadonlyMap ReadonlySet'
  ).split(' '),
);

// Objects whose members have a fixed meaning. A module that holds one under
// another name could replace a member, or a method of a class, unseen.
const namespaces = new Set(['Object', 'Reflect', 'Math', 'Number', 'globalThis']);

/** Whether a use of a namespace is anything but a direct `Object.member(...)` or a read of a constant. */
function indirect(node: ts.Identifier) {
  const { parent } = node;
  // `const p = Array.prototype` is another name for the object to patch.
  if (
    ts.isPropertyAccessExpression(parent) &&
    parent.expression === node &&
    parent.name.text === 'prototype' &&
    intrinsics.has(node.text)
  ) {
    const use = parent.parent;
    if (ts.isBinaryExpression(use)) return !comparisons.has(use.operatorToken.kind);
    return !ts.isPropertyAccessExpression(use) && !ts.isElementAccessExpression(use);
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === node)
    // `window.Math` and `globalThis.Object` are other names for the same objects.
    return namespaces.has(node.text) && node.text !== 'Number';
  if (!namespaces.has(node.text)) return false;
  if (ts.isPropertyAccessExpression(parent)) {
    const called = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
    return ['Object', 'Reflect'].includes(node.text) && !called && parent.name.text !== 'prototype';
  }
  if (ts.isElementAccessExpression(parent)) return parent.expression !== node || node.text !== 'Math';
  if (ts.isBinaryExpression(parent)) return !comparisons.has(parent.operatorToken.kind);
  // ponytail: `texts.map(Number)` is judged by the method's name, so a module's
  // own `map` could still patch Number. Resolve the receiver if that matters.
  if (node.text === 'Number' && ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression))
    return parent.expression.name.text !== 'map';
  return !(
    ts.isTypeNode(parent) ||
    ts.isQualifiedName(parent) ||
    ts.isTypeOfExpression(parent) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isTypeElement(parent)) && parent.name === node)
  );
}
// `global['Math']` and `const { 'Math': m } = global` are other names for the same object too.
const namedMember = (node: ts.StringLiteralLike) =>
  namespaces.has(node.text) &&
  node.text !== 'Number' &&
  ((ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) ||
    (ts.isBindingElement(node.parent) && node.parent.propertyName === node) ||
    (ts.isComputedPropertyName(node.parent) && ts.isBindingElement(node.parent.parent)));
const comparisons = new Set([
  ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

export const wrapper = (
  node: ts.Node,
): node is ts.ParenthesizedExpression | ts.AssertionExpression | ts.SatisfiesExpression | ts.NonNullExpression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node);

function unwrap(givenNode: ts.Expression): ts.Expression {
  let node = givenNode;
  while (wrapper(node)) node = node.expression;
  return node;
}

function literalKey(node: ts.Expression) {
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? node.text : undefined;
}

/** The name of a member, or undefined for a key known only at run time. */
export function memberKey(name: ts.PropertyName) {
  return ts.isComputedPropertyName(name) ? literalKey(name.expression) : name.text;
}

// The class whose instance `this` denotes, or undefined for any other object.
export function instanceClass(node: ts.Expression) {
  if (unwrap(node).kind !== ts.SyntaxKind.ThisKeyword) return;
  let member: ts.Node = node;
  while (ts.isArrowFunction(member) || !(ts.isFunctionLike(member) || ts.isClassElement(member))) {
    if (ts.isSourceFile(member)) return;
    member = member.parent;
  }
  return ts.isClassElement(member) && ts.isClassLike(member.parent) ? member.parent : undefined;
}

// Whether an object is the instance of a class without a base class, which
// cannot be an instance of a class from another file. In a static member `this`
// is the class itself.
function ownInstance(node: ts.Expression) {
  const cls = instanceClass(node);
  if (!cls || cls.heritageClauses) return false;
  const member = ts.findAncestor(node, ts.isClassElement)!;
  return !ts.isClassStaticBlockDeclaration(member) && !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static);
}

// `this.a = this.a.bind(this)` keeps the method that the class declares.
function bindsItself(node: ts.BinaryExpression) {
  const call = node.right;
  return (
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isCallExpression(call) &&
    call.arguments.length === 1 &&
    call.arguments[0]!.kind === ts.SyntaxKind.ThisKeyword &&
    call.expression.getText() === 'this.' + node.left.name.text + '.bind'
  );
}

/** The member of `Object` or `Reflect` that a node calls. */
export function reflected(node: ts.Node) {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression, name } = node.expression;
  return ts.isIdentifier(expression) && ['Object', 'Reflect'].includes(expression.text) ? name.text : undefined;
}

// A data descriptor written out in full cannot run code on a read.
function dataDescriptor(node: ts.Expression | undefined) {
  return (
    !!node &&
    ts.isObjectLiteralExpression(node) &&
    node.properties.every(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
        ['value', 'writable', 'enumerable', 'configurable'].includes(memberKey(p.name) ?? ''),
    )
  );
}

// The value that a descriptor gives a property.
function describedValue(node: ts.Expression | undefined): Stored {
  const value =
    node && ts.isObjectLiteralExpression(node)
      ? node.properties.filter(ts.isPropertyAssignment).find((p) => memberKey(p.name) === 'value')
      : undefined;
  return value?.initializer ?? 'unseen';
}

// Other assignment operators store a number or a string.
export const storing: ReadonlySet<string> = new Set(['=', '??=', '||=', '&&=']);

// Contract functions that projections expand by name.
const contractFunctions = new Set(['old', 'implies', ...errorChecks]);

const confused = (name: string) => `The name ${name} would be confused with the contract function ${name}`;

/** A top-level function, variable or import that a contract would mistake for its own function. */
function contractName(file: ts.SourceFile) {
  for (const node of file.statements) {
    const declared: (ts.Node | undefined)[] = ts.isVariableStatement(node)
      ? node.declarationList.declarations.map((d) => d.name)
      : ts.isFunctionDeclaration(node)
        ? [node.name]
        : ts.isImportDeclaration(node) && (node.moduleSpecifier as ts.StringLiteral).text !== '@rattlescript/core'
          ? [node.importClause?.name, ...importNames(node)]
          : [];
    for (const name of declared)
      if (name && ts.isIdentifier(name) && contractFunctions.has(name.text)) return name.text;
  }
}

/**
 * A binding in any scope, or a property of the global object, that has the name of a contract limit, in a file whose contracts may use limits.
 * Limits are replaced by name, so a contract would read the user's own `Int32` as the limit.
 */
export function ownLimit(file: ts.SourceFile, text = file.text): ts.Identifier | undefined {
  if (!text.includes('_VALUE')) return;
  const visit = (node: ts.Node): ts.Identifier | undefined =>
    ts.isIdentifier(node) && limitName.test(node.text) && (bindingName(node) || globalMember(node))
      ? node
      : ts.forEachChild(node, visit);
  return visit(file);
}

// Another way to write a global that a contract would read by its bare name.
const globalObjects = new Set(['globalThis', 'window', 'self', 'global']);
function globalMember(node: ts.Identifier) {
  const { parent } = node;
  return (
    ts.isPropertyAccessExpression(parent) &&
    parent.name === node &&
    ts.isIdentifier(parent.expression) &&
    globalObjects.has(parent.expression.text)
  );
}

// An import that keeps the name which this package gives to a contract function.
function coreImport(node: ts.Node) {
  const parent = node.parent;
  if (!ts.isImportSpecifier(parent) || parent.propertyName) return false;
  const { moduleSpecifier } = parent.parent.parent.parent as ts.ImportDeclaration;
  return ts.isStringLiteral(moduleSpecifier) && moduleSpecifier.text === '@rattlescript/core';
}

/**
 * The functions that the contracts of a file call by their bare name. The checker resolves the calls in a
 * contract on a top-level function, except for `implies`. A projection, like a class contract, reads every call by name.
 */
export function contractCalls(file: ts.SourceFile, byName: boolean) {
  const calls: { name: string; tag: ts.JSDocTag; host: ts.Node }[] = [];
  for (const statement of file.statements) {
    const members = ts.isClassDeclaration(statement) ? statement.members : [];
    for (const host of [statement, ...members])
      for (const tag of [...ts.getJSDocTags(host), ...bodyTags(host)]) {
        if (!['requires', 'ensures', 'invariant', 'decreases', 'assert'].includes(tag.tagName.text)) continue;
        const text = file.text.slice(tag.tagName.end, tag.end);
        for (const [name] of text.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?=\s*\()/g))
          if (byName || ts.isClassDeclaration(statement) || name === 'implies') calls.push({ name, tag, host });
      }
  }
  return calls;
}

export const ownCall = (name: string) =>
  `Contracts cannot call ${name}, because the program declares or imports a value with that name`;

/**
 * A contract call whose name is bound at the top level or by a parameter. No contract in JavaScript or
 * TypeScript can call the program's own functions, so the call would be read as a contract function.
 */
export function ownFunction(file: ts.SourceFile, byName: boolean) {
  const calls = contractCalls(file, byName);
  if (!calls.length) return;
  function collect(names: Set<string>, node: ts.Node, nested = false) {
    if (ts.isIdentifier(node) && (globalMember(node) || (!nested && bindingName(node) && !coreImport(node))))
      names.add(node.text);
    const scope = ts.isFunctionLike(node) || ts.isClassLike(node);
    // A truthy result would stop the walk at the first child.
    ts.forEachChild(node, (child) => void collect(names, child, nested || (scope && child !== node.name)));
    return names;
  }
  const module = collect(new Set(), file);
  return calls.find(({ name, host }) => {
    if (module.has(name)) return true;
    const fn = ts.isVariableStatement(host) ? host.declarationList.declarations[0]?.initializer : host;
    return !!fn && ts.isFunctionLike(fn) && fn.parameters.some((p) => collect(new Set(), p).has(name));
  });
}

/** Values that a file declares for every other file. */
export function globalValues(file: ts.SourceFile): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  const add = (name: ts.Node | undefined) => {
    if (name && ts.isIdentifier(name) && bindingName(name)) found.push(name);
  };
  const scan = (statements: readonly ts.Statement[], global: boolean) => {
    for (const node of statements) {
      if (ts.isModuleDeclaration(node) && node.flags & ts.NodeFlags.GlobalAugmentation && node.body)
        scan((node.body as ts.ModuleBlock).statements, true);
      else if (global && ts.isVariableStatement(node)) for (const d of node.declarationList.declarations) add(d.name);
      else if (global) add((node as ts.DeclarationStatement).name);
    }
  };
  scan(file.statements, !ts.isExternalModule(file));
  return found;
}

function importNames(node: ts.ImportDeclaration) {
  const bindings = node.importClause?.namedBindings;
  return bindings ? (ts.isNamedImports(bindings) ? bindings.elements.map((e) => e.name) : [bindings.name]) : [];
}

// An array or object literal on the left of an assignment or of `for ... of`.
export function isPattern(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent) && parent.left === node)
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.initializer === node;
  return (
    (ts.isArrayLiteralExpression(parent) ||
      ts.isObjectLiteralExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isSpreadElement(parent)) &&
    isPattern(parent)
  );
}

// Whether a type only allows built-in arrays, null and undefined. `rejectOwnType` rejects a file that gives `Array` another meaning.
function arrayType(type: ts.TypeNode | undefined): boolean {
  if (!type) return false;
  if (ts.isUnionTypeNode(type)) return type.types.every((t) => arrayType(t) || t.getText() === 'null');
  if (
    ts.isParenthesizedTypeNode(type) ||
    ts.isTypeOperatorNode(type) ||
    ts.isJSDocNullableType(type) ||
    ts.isJSDocNonNullableType(type) ||
    ts.isJSDocOptionalType(type)
  )
    return arrayType(type.type);
  const name = ts.isTypeReferenceNode(type) ? type.typeName.getText() : '';
  if (name) return name.endsWith('Array') && intrinsics.has(name);
  return ts.isArrayTypeNode(type) || type.kind === ts.SyntaxKind.UndefinedKeyword;
}

/**
 * Reject a file in which the type name of a built-in may mean something else. The analysis reads type names as text, so
 * a file cannot declare such a type, or use the name for a type next to a local value: TypeScript also takes a type
 * from an `@enum` or a `require`.
 */
function rejectOwnType(file: ts.SourceFile) {
  const declares = (node: ts.Node) =>
    ts.isJSDocTypedefTag(node) ||
    ts.isJSDocCallbackTag(node) ||
    ts.isTypeParameterDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    !!ts.findAncestor(node, ts.isJSDocImportTag);
  for (const statement of [...file.statements, file.endOfFileToken]) {
    const bound = new Set<string>();
    const named: ts.Identifier[] = [];
    const visit = (node: ts.Node): void => {
      // The members of `declare global` add to the built-in.
      if (ts.isModuleDeclaration(node) && node.flags & ts.NodeFlags.GlobalAugmentation) return;
      const unnamed = unnamedType(node);
      if (unnamed && intrinsics.has(unnamed.text)) fail(unnamed, shadowed(unnamed.text));
      if (ts.isIdentifier(node) && intrinsics.has(node.text)) {
        if (declares(node.parent) && (node.parent as ts.NamedDeclaration).name === node)
          fail(node, shadowed(node.text));
        if (bindingName(node)) bound.add(node.text);
        if (ts.isTypeReferenceNode(node.parent)) named.push(node);
      }
      node.getChildren(file).forEach(visit);
    };
    visit(statement);
    const use = named.find((name) => bound.has(name.text));
    if (use) fail(use, shadowed(use.text));
  }
}

// Where the values of a name come from, to tell when a write such as
// `target[key] = value` cannot replace a method. Scopes are not distinguished:
// a question about a name is answered for every variable and property that has
// it, and any use that is not understood gives the answer no.
function origins(file: ts.SourceFile) {
  // A hidden type error can make a declared type wrong.
  const typed = !suppresses(file);
  const uses = new Map<string, ts.MemberName[]>();
  // A property can also be written by its quoted name.
  const quoted = new Set<string>();
  const index = (node: ts.Node): void => {
    if (ts.isMemberName(node)) {
      const list = uses.get(node.text);
      if (list) list.push(node);
      else uses.set(node.text, [node]);
    }
    if (ts.isStringLiteralLike(node)) quoted.add(node.text);
    ts.forEachChild(node, index);
  };
  index(file);
  const rebound = (name: string) => !!uses.get(name)?.some((name) => ts.isIdentifier(name) && bindingName(name));

  type Test = { value(node: ts.Expression): boolean; type(node: ts.TypeNode | undefined): boolean };
  // Whether every value given to `name` passes the test, and there is one.
  function every(name: string, test: Test) {
    // A private name is no identifier.
    if (quoted.has(name) || !uses.has(name)) return false;
    let found = false;
    const value = (node: ts.Expression) => {
      found = true;
      return test.value(node);
    };
    const ok = uses.get(name)!.every((id) => {
      const parent = id.parent;
      let place: ts.Node = ts.isPropertyAccessExpression(parent) && parent.name === id ? parent : id;
      while (wrapper(place.parent)) place = place.parent;
      const user = place.parent;
      if (
        ts.isBinaryExpression(user) &&
        user.left === place &&
        ['=', '+=', '??=', '||=', '&&='].includes(user.operatorToken.getText())
      )
        return !isPattern(user) && value(user.right);
      if (isPattern(place)) return false;
      if (place !== id) return true;
      if (ts.isPropertyAssignment(parent) && parent.name === id) return !isPattern(parent) && value(parent.initializer);
      if (ts.isShorthandPropertyAssignment(parent)) return !isPattern(parent);
      if (ts.isPropertyDeclaration(parent) && parent.name === id)
        return !parent.initializer || value(parent.initializer);
      if (ts.isVariableDeclaration(parent) && parent.name === id) {
        if (parent.initializer) return value(parent.initializer);
        const statement = parent.parent.parent;
        return ts.isVariableStatement(statement) || ts.isForStatement(statement);
      }
      if (ts.isParameter(parent) && parent.name === id) {
        if (parent.initializer && !value(parent.initializer)) return false;
        if (typed && test.type(parent.type ?? ts.getJSDocType(parent))) return (found = true);
        return received(parent)?.every(value) ?? false;
      }
      return !(
        ts.isBindingElement(parent) ||
        ts.isImportClause(parent) ||
        ts.isImportSpecifier(parent) ||
        ts.isNamespaceImport(parent) ||
        ts.isEnumDeclaration(parent) ||
        ((ts.isFunctionLike(parent) || ts.isClassLike(parent)) && parent.name === id)
      );
    });
    return ok && found;
  }
  // The arguments for a parameter of a function that is only ever called by
  // name in this file, or undefined if other callers are possible.
  function received(param: ts.ParameterDeclaration): ts.Expression[] | undefined {
    const fn = param.parent;
    if (!ts.isFunctionDeclaration(fn) || !fn.name || fn.modifiers || param.dotDotDotToken) return;
    const values: ts.Expression[] = [];
    for (const id of uses.get(fn.name.text)!) {
      if (id === fn.name) continue;
      const call = id.parent;
      if (!ts.isCallExpression(call) || call.expression !== id || call.arguments.some(ts.isSpreadElement)) return;
      const value = call.arguments[fn.parameters.indexOf(param)];
      if (value) values.push(value);
    }
    return values;
  }

  // A key that is certainly a number, which cannot name a method.
  function numericKey(givenNode: ts.Expression, seen: ReadonlySet<string> = new Set()): boolean {
    let node = givenNode;
    node = unwrap(node);
    if (ts.isNumericLiteral(node) || ts.isPostfixUnaryExpression(node)) return true;
    if (ts.isPrefixUnaryExpression(node)) return node.operator !== ts.SyntaxKind.ExclamationToken;
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText();
      if (['-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>'].includes(op)) return true;
      // Whatever follows it, text that starts with a number is not the name of
      // a method, short of one that starts with NaN or Infinity.
      return op === '+' && numericKey(node.left, seen);
    }
    if (ts.isCallExpression(node)) return /^Math\.\w+$/.test(node.expression.getText()) && !rebound('Math');
    // An object can come from code that is not in this file, except for an instance of a class of this file. A write
    // to `this` under a key known only at run time counts as one to every method.
    const field = ts.isPropertyAccessExpression(node) && ownInstance(node.expression) ? node.name : undefined;
    const name = ts.isIdentifier(node) ? node : field;
    if (!name) return false;
    // A cycle adds no value of its own.
    if (seen.has(name.text)) return true;
    const next = new Set([...seen, name.text]);
    return every(name.text, {
      value: (value) => numericKey(value, next),
      type: (type) =>
        type?.kind === ts.SyntaxKind.NumberKeyword || (!!jsdocNumericName(type) && !rebound(type!.getText())),
    });
  }

  /** Whether a method is that of an array, because this file only calls it and defines no member of that name. */
  const arrayMethod = (name: string) =>
    !quoted.has(name) &&
    !uses.has('Proxy') &&
    uses
      .get(name)!
      .every(
        ({ parent }) =>
          ts.isPropertyAccessExpression(parent) &&
          ts.isCallExpression(parent.parent) &&
          parent.parent.expression === parent,
      );

  // An object that is certainly not an instance or prototype of a class in
  // this file: a literal, an array, or a name that only ever holds those.
  function separate(givenNode: ts.Expression, seen: ReadonlySet<string> = new Set()): boolean {
    let node = givenNode;
    node = unwrap(node);
    if (ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node)) return true;
    if (ts.isNewExpression(node))
      return (
        ts.isIdentifier(node.expression) &&
        intrinsics.has(node.expression.text) &&
        node.expression.text !== 'Proxy' &&
        // `new Object(value)` is the value itself.
        (node.expression.text !== 'Object' || !node.arguments?.length) &&
        !rebound(node.expression.text)
      );
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      return (
        ['slice', 'filter', 'map', 'concat'].includes(name.text) && arrayMethod(name.text) && separate(expression, seen)
      );
    }
    // A function of this file that only returns such objects.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const { text } = node.expression;
      const [fn, ...more] = uses.get(text)!.filter((id) => !ts.isCallExpression(id.parent));
      if (seen.has(text + '()')) return true;
      return (
        !!fn &&
        !more.length &&
        ts.isFunctionDeclaration(fn.parent) &&
        !fn.parent.asteriskToken &&
        returnsOnly(fn.parent.body!, (value) => separate(value, new Set([...seen, text + '()'])))
      );
    }
    const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
    // The values below are those of every variable and property of the name.
    if (globalObject(node)) return false;
    if (!name || ['prototype', '__proto__', 'constructor'].includes(name.text)) return false;
    if (seen.has(name.text)) return true;
    const next = new Set([...seen, name.text]);
    return every(name.text, { value: (value) => separate(value, next), type: arrayType });
  }
  return { numericKey, separate, arrayMethod, rebound };
}

// Whether every value a body returns satisfies `test`.
export function returnsOnly(node: ts.Node, test: (value: ts.Expression) => boolean): boolean {
  if (ts.isReturnStatement(node)) return !node.expression || test(node.expression);
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return true;
  return !ts.forEachChild(node, (child) => !returnsOnly(child, test));
}

/** Not a name that source text can write, so it cannot be the name of a property. */
export const patchedBuiltins = '* of a built-in';

/** Methods that return the object that they are called on. */
export const returnsReceiver = ['valueOf', 'sort', 'reverse', 'fill', 'copyWithin'];

// Whether a node may lead to the prototype of a built-in in a way that `builtin` and `indirect` do not reject:
// from an instance, from a subclass, or from a constructor under another name.
// ponytail: names built at run time are not found, such as `[][a][b] = f`. Rejecting them would reject every
// write to a nested record.
function reachesPrototype(node: ts.Node, arrayMethod: (name: string) => boolean) {
  if (!ts.isIdentifier(node) && !ts.isStringLiteralLike(node)) return false;
  const { parent } = node;
  if (compared(node)) return false;
  if (['__proto__', 'getPrototypeOf'].includes(node.text)) return true;
  if (node.text === 'constructor') {
    // `new this.constructor()`, `a.constructor === b.constructor` and `a.constructor.name`
    const use = parent.parent;
    return !(
      ts.isPropertyAccessExpression(parent) &&
      (/^new this\.constructor\b/.test(use.getText()) ||
        compared(parent) ||
        (ts.isPropertyAccessExpression(use) && use.name.text === 'name'))
    );
  }
  if (node.text === 'prototype') return /^super\b/.test(parent.getText());
  // `Object.prototype.valueOf()` is the prototype itself.
  if (returnsReceiver.includes(node.text))
    return (
      /\bprototype\b/.test(parent.getText()) &&
      ts.isCallExpression(parent.parent) &&
      parent.parent.expression === parent
    );
  if (!ts.isIdentifier(node) || !/^[A-Z][a-z]/.test(node.text) || !intrinsics.has(node.text)) return false;
  // `xs.filter(Boolean)` calls the built-in, if the method is that of an array. Nothing else receives it.
  const callback =
    ts.isCallExpression(parent) &&
    parent.arguments.length === 1 &&
    parent.arguments[0] === node &&
    ['Boolean', 'Number', 'String'].includes(node.text) &&
    ts.isPropertyAccessExpression(parent.expression) &&
    ['map', 'filter'].includes(parent.expression.name.text) &&
    arrayMethod(parent.expression.name.text);
  return !callback && valueUse(node);
}
const compared = ({ parent }: ts.Node) =>
  ts.isCaseClause(parent) || (ts.isBinaryExpression(parent) && comparisons.has(parent.operatorToken.kind));

// Whether `this` may be the global object: in a script, outside a class or in a function that is called without an
// object. A function that is a property or a constructor is taken to have one.
function globalThisValue(node: ts.Node) {
  if (node.kind !== ts.SyntaxKind.ThisKeyword || ts.isExternalModule(node.getSourceFile())) return false;
  const owner = ts.findAncestor(node, (n) => (ts.isFunctionLike(n) && !ts.isArrowFunction(n)) || ts.isClassElement(n));
  if (!owner) return true;
  if (ts.isFunctionExpression(owner))
    return !(ts.isPropertyAssignment(owner.parent) || ts.isBinaryExpression(owner.parent));
  return ts.isFunctionDeclaration(owner) && !/^[A-Z]/.test(owner.name?.text ?? '');
}

const globalNames = new Set([...globalObjects, 'frames', 'top', 'parent']);
// In a script, a `var` of the file keeps the value of the global with its name, as in
// `if (typeof window === 'undefined') var window = {};`. Common names such as `parent` count only if the initializer
// reads them, as in `var parent = parent || {}`.
const keepsGlobal = (node: ts.Identifier) =>
  (globalObjects.has(node.text) || node.text === 'frames') &&
  !ts.isExternalModule(node.getSourceFile()) &&
  isFileVar(node);
const ownValue = (node: ts.Identifier) =>
  !!ts.findAncestor(
    node,
    (n) => ts.isVariableDeclaration(n) && n.name !== node && ts.isIdentifier(n.name) && n.name.text === node.text,
  );
// Whether a node denotes the global object, such as `window` or `window.self`.
const globalObject = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node)
    ? globalNames.has(node.name.text) && globalObject(unwrap(node.expression))
    : ts.isIdentifier(node)
      ? globalNames.has(node.text) && (isGlobal(node) || keepsGlobal(node) || ownValue(node))
      : globalThisValue(node);
// Whether a node may give the global object another name, or a run-time key of it a value.
export function readsGlobal(node: ts.Node) {
  if (!globalObject(node)) return false;
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return false;
  // `{ parent: p }` and `<Row parent={p}>` only name a property.
  if (parent.kind === ts.SyntaxKind.JsxAttribute || (ts.isBindingElement(parent) && parent.propertyName === node))
    return false;
  // A function that receives it as `this` is judged by its own code.
  const passed =
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    ts.isPropertyAccessExpression(parent.expression) &&
    ['call', 'apply', 'bind'].includes(parent.expression.name.text);
  return node.kind === ts.SyntaxKind.ThisKeyword ? !passed && !compared(node) : valueUse(node);
}

// `const N = w.Number` could be another name for the built-in. Only direct uses of `Number` are checked by name.
function memberNumber(node: ts.Node) {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'Number') return false;
  const { parent } = node;
  return !(
    ts.isPropertyAccessExpression(parent) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) ||
    compared(node)
  );
}

// Whether an identifier is used as a value: not called, not the object of a member access, and not only a name.
function valueUse(node: ts.Node) {
  const { parent } = node;
  if (ts.isBinaryExpression(parent)) return !comparisons.has(parent.operatorToken.kind);
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node && ts.isIdentifier(node) && globalMember(node);
  return !(
    ts.isTypeNode(parent) ||
    ts.isQualifiedName(parent) ||
    ts.isTypeOfExpression(parent) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent) ||
    // An export can only name a declaration of a module.
    ts.isExportSpecifier(parent) ||
    // The name of an export of another module.
    (ts.isImportSpecifier(parent) && parent.propertyName === node) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node) ||
    ((ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isTypeElement(parent)) && parent.name === node)
  );
}

// The members of `Object`, `Function` and the other built-in constructors.
const constructorMembers = new Set(
  [...intrinsics]
    .filter((name) => name !== 'globalThis')
    .flatMap((name) => (globalThis as Record<string, unknown>)[name] ?? [])
    .concat(Function.prototype, Object.prototype)
    .flatMap((value) => Object.getOwnPropertyNames(value)),
);

// Whether code may call `Function`, which runs text, or a function of `Object`, because it takes a constructor from a
// value. Writes through one are found by `reachesPrototype`.
function unknownConstructor(node: ts.Node) {
  if (ts.isBindingElement(node))
    return node.propertyName ? memberKey(node.propertyName) === 'constructor' : node.name.getText() === 'constructor';
  const key = ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node) && literalKey(node.argumentExpression);
  if (key !== 'constructor' || ownInstance((node as ts.PropertyAccessExpression).expression)) return false;
  const { parent } = outer(node);
  return ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
    ? localUses(parent).some(runsUnknown)
    : runsUnknown(node);
}

const outer = (node: ts.Node): ts.Node => (wrapper(node.parent) ? outer(node.parent) : node);

// Whether a use of a constructor that is not known may run text or call a function of `Object`.
// ponytail: `new x.constructor(text)` can create a function too. Only literal text is found, since copies such as
// `new list.constructor(list)` are common.
function runsUnknown(node: ts.Node) {
  const use = outer(node);
  const { parent } = use;
  if (compared(use) || ts.isSwitchStatement(parent)) return false;
  if (ts.isBinaryExpression(parent) && parent.left === use)
    return parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken;
  if (ts.isPropertyAccessExpression(parent))
    return !['name', 'prototype'].includes(parent.name.text) && constructorMembers.has(parent.name.text);
  if (!ts.isNewExpression(parent) || parent.expression !== use) return true;
  const created = outer(parent);
  return (
    (ts.isCallExpression(created.parent) && created.parent.expression === created) ||
    !!parent.arguments?.some((value) => ts.isStringLiteralLike(value) || ts.isTemplateExpression(value))
  );
}

// The uses of a constant in a block. The declaration itself stands for the uses of any other variable, which other
// files or a later value can change.
function localUses({ name, parent: list }: ts.VariableDeclaration): ts.Node[] {
  const statement = list.parent;
  if (!(list.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(statement) || !ts.isBlock(statement.parent))
    return [list];
  return namesOf(name.getSourceFile())
    .get((name as ts.Identifier).text)!
    .filter(
      (use) =>
        use !== name &&
        // A name without a single declaration may be this one.
        (bindingOf(use) ?? name) === name &&
        !ts.isTypeReferenceNode(use.parent) &&
        !(
          (ts.isPropertyAccessExpression(use.parent) || ts.isPropertyAssignment(use.parent)) &&
          use.parent.name === use
        ),
    );
}

/** A use of `eval`, which can also give a function or a constant of the module another value. */
export const usesEval = (node: ts.Node): ts.Node | undefined =>
  ts.isIdentifier(node) && node.text === 'eval' && runsText(node) ? node : ts.forEachChild(node, usesEval);

/**
 * Code that can give a function or a constant of the module another value. The text that `Function` runs does not see
 * the names of a module, but it sees those of a script.
 */
export const replacesDeclarations = (node: ts.Node, script: boolean): ts.Identifier | ts.WithStatement | undefined =>
  ts.isWithStatement(node) || (ts.isIdentifier(node) && (script || node.text === 'eval') && runsText(node))
    ? node
    : ts.forEachChild(node, (child) => replacesDeclarations(child, script));

// `eval` and `Function` run text that this package does not read.
export function runsText(node: ts.Identifier) {
  if (node.text === 'eval')
    return valueUse(node) || (ts.isCallExpression(node.parent) && node.parent.expression === node);
  return (
    node.text === 'Function' &&
    (valueUse(node) ||
      ts.isCallExpression(node.parent) ||
      ts.isNewExpression(node.parent) ||
      (ts.isExpressionWithTypeArguments(node.parent) && ts.isClassLike(node.parent.parent.parent)))
  );
}

const cache = new WeakMap<ts.SourceFile, ModuleWrites>();
export const shadowed = (name: string) => `Shadowed intrinsics are unsupported. Rename the variable ${name}`;
const replaced = (name: string) =>
  `Shadowed intrinsics are unsupported. This may replace ${name} or one of its members`;

/** Whether a node binds the name of a built-in. */
export const shadows = (node: ts.Node): node is ts.Identifier =>
  ts.isIdentifier(node) && intrinsics.has(node.text) && bindingName(node);

// Any code with one of these is checked, or stops the check of its file.
const contractTag = /@(?:requires|ensures|decreases|invariant|assert|snapshot|reads|writes|preserves)\b/;

// Whether only unchecked code can see a name: a parameter or a variable in a function without a contract. The
// members of a top-level class are out, because a checked method can expand them. `helper` rejects such a function.
function unchecked(name: ts.Identifier) {
  let node: ts.Node = name.parent;
  while (ts.isBindingElement(node) || ts.isBindingName(node)) node = node.parent;
  if (!ts.isParameter(node) && !ts.isVariableDeclaration(node)) return false;
  let local = false;
  for (; !ts.isSourceFile(node); node = node.parent) {
    local ||= ts.isFunctionLike(node);
    if (ts.isSourceFile(node.parent) && (ts.isClassDeclaration(node) || contractTag.test(node.getFullText())))
      return false;
  }
  return local;
}

export function moduleWrites(file: ts.SourceFile): ModuleWrites {
  const cached = cache.get(file);
  if (cached) return cached;
  const writes: ModuleWrites = {
    bindings: new Set(),
    properties: new Set(),
    foreign: new Set(),
    stores: new Map(),
    accessors: new Set(),
  };
  const declared = new Set<string>();
  const { numericKey, separate, arrayMethod, rebound } = origins(file);

  function builtin(node: ts.Expression) {
    let root = unwrap(node);
    while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
      globalValue(
        root.expression,
        ts.isPropertyAccessExpression(root) ? root.name.text : literalKey(root.argumentExpression),
      );
      root = unwrap(root.expression);
    }
    if (ts.isIdentifier(root) && root.text !== 'globalThis' && intrinsics.has(root.text))
      fail(root, replaced(root.text));
  }
  // Any object may be the global one, except for an instance of a class, a new object and the exports of a module.
  function globalValue(object: ts.Expression | undefined, key: string | undefined) {
    if (!object || !key || !intrinsics.has(key)) return;
    const exported =
      /^(?:module\.)?exports$/.test(unwrap(object).getText()) && !rebound('exports') && !rebound('module');
    if (!exported && !instanceClass(object) && !separate(object)) fail(object, replaced(key));
  }
  function property(key: string, object?: ts.Expression, value?: Stored) {
    globalValue(object, key);
    writes.properties.add(key);
    if (value) writes.stores.set(key, [...(writes.stores.get(key) ?? []), value]);
    if (!object || !ownInstance(object)) writes.foreign.add(key);
  }
  function target(givenNode: ts.Expression, value?: Stored): void {
    let node = givenNode;
    node = unwrap(node);
    if (ts.isIdentifier(node)) {
      if (intrinsics.has(node.text)) fail(node, replaced(node.text));
      writes.bindings.add(node.text);
    } else if (ts.isPropertyAccessExpression(node)) {
      builtin(node.expression);
      property(node.name.text, node.expression, value);
      if (node.name.text === '__proto__') define(undefined, undefined);
    } else if (ts.isElementAccessExpression(node)) {
      builtin(node.expression);
      const key = literalKey(node.argumentExpression);
      if (key === '__proto__') define(undefined, undefined);
      else if (key !== undefined) property(key, node.expression, value);
      else if (!numericKey(node.argumentExpression) && !separate(node.expression)) property('*', node.expression);
    } else if (ts.isArrayLiteralExpression(node)) node.elements.forEach((item) => target(item, 'unseen'));
    else if (ts.isSpreadElement(node)) target(node.expression, 'unseen');
    else if (ts.isBinaryExpression(node)) target(node.left, 'unseen');
    else if (ts.isObjectLiteralExpression(node))
      for (const p of node.properties) {
        if (ts.isPropertyAssignment(p)) target(p.initializer, 'unseen');
        else if (ts.isShorthandPropertyAssignment(p)) target(p.name);
        else if (ts.isSpreadAssignment(p)) target(p.expression, 'unseen');
      }
  }
  function define(key: string | undefined, descriptor: ts.Expression | undefined) {
    property(key ?? '*', undefined, describedValue(descriptor));
    if (!dataDescriptor(descriptor)) writes.accessors.add(key ?? '*');
  }
  // Object.defineProperty and its relatives, whichever object they receive.
  function reflective(call: ts.CallExpression) {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee)) return;
    const [object, key, value] = call.arguments;
    const name = callee.name.text;
    if (name === '__defineGetter__' || name === '__defineSetter__') {
      builtin(callee.expression);
      globalValue(callee.expression, object && literalKey(object));
      return define(object && literalKey(object), undefined);
    }
    if (!object || !reflected(call)) return;
    if (['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'set', 'deleteProperty'].includes(name))
      builtin(object);
    if (name === 'defineProperty') {
      globalValue(object, key && literalKey(key));
      define(key && literalKey(key), value);
    } else if (name === 'setPrototypeOf') define(undefined, undefined);
    else if (name === 'set' || name === 'deleteProperty')
      property((key && literalKey(key)) ?? '*', object, name === 'set' ? 'unseen' : undefined);
    else if (name === 'defineProperties') {
      if (!key || !ts.isObjectLiteralExpression(key)) return define(undefined, undefined);
      for (const p of key.properties) {
        globalValue(object, p.name && memberKey(p.name));
        define(p.name && memberKey(p.name), ts.isPropertyAssignment(p) ? p.initializer : undefined);
      }
    } else if (name === 'assign' && !separate(object))
      for (const source of call.arguments.slice(1)) {
        // A clone receives the fields that its original already has.
        if (source.kind === ts.SyntaxKind.ThisKeyword && /^new this\.constructor\b/.test(object.getText())) continue;
        if (!ts.isObjectLiteralExpression(source)) property('*', object);
        else
          for (const p of source.properties)
            property(
              (p.name && memberKey(p.name)) ?? '*',
              object,
              ts.isPropertyAssignment(p) ? p.initializer : 'unseen',
            );
      }
  }
  function variable(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) writes.bindings.add(name.text);
    else for (const item of name.elements) if (ts.isBindingElement(item)) variable(item.name);
  }
  let prototypes = false;
  let globals: ts.Node | undefined;
  let numbers = false;
  function visit(node: ts.Node): void {
    // Any name in it may be a property: `with (Q.prototype) { a = f; }`.
    if (ts.isWithStatement(node)) fail(node, replacesNames(node));
    // The checks below go by name, so they also apply to every use of a local name.
    if (shadows(node) && unchecked(node)) return;
    prototypes ||= reachesPrototype(node, arrayMethod);
    if (readsGlobal(node)) globals ??= node;
    numbers ||= memberNumber(node);
    if (shadows(node)) fail(node, shadowed(node.text));
    if (ts.isIdentifier(node) && runsText(node)) fail(node, replacesNames(node));
    if (unknownConstructor(node))
      fail(node, 'A constructor that is taken from a value may be Function or Object. Name the constructor');
    if ((ts.isIdentifier(node) && indirect(node)) || (ts.isStringLiteralLike(node) && namedMember(node)))
      fail(node, `Using ${node.text} indirectly is unsupported. Call its members directly`);
    if (
      (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
      /^__define[GS]etter__$/.test(node.text) &&
      !(ts.isPropertyAccessExpression(node.parent) && ts.isCallExpression(node.parent.parent))
    ) {
      if (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent))
        builtin(node.parent.expression);
      define(undefined, undefined);
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment && !bindsItself(node))
        target(node.left, storing.has(node.operatorToken.getText()) ? node.right : undefined);
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      target(node.operand);
    if (ts.isDeleteExpression(node)) target(node.expression);
    if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer))
      target(node.initializer, 'unseen');
    if (ts.isCallExpression(node)) {
      reflective(node);
    }
    // Scripts allow a second declaration of a function, and a nested one can
    // be hoisted over it.
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
      if (declared.has(node.name.text)) writes.bindings.add(node.name.text);
      declared.add(node.name.text);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isVariableDeclarationList(node.parent) &&
      !(node.parent.flags & ts.NodeFlags.BlockScoped)
    )
      variable(node.name);
    ts.forEachChild(node, visit);
  }
  const taken = contractName(file);
  if (taken) fail(file, confused(taken));
  const limit = ownLimit(file);
  if (limit) fail(limit, confusedLimit(limit.text));
  const call = ownFunction(file, false);
  if (call) fail(call.tag, ownCall(call.name));
  rejectOwnType(file);
  visit(file);
  // An array is read through its iterator and its constructor, and an accessor can stand in for an absent element.
  const patches =
    ['*', 'next', 'constructor'].some((key) => writes.properties.has(key)) ||
    [...writes.accessors].some((key) => /^\d+$/.test(key));
  if (globals && (numbers || writes.properties.has('*')))
    fail(globals, 'A built-in may be replaced through another name of the global object');
  if (prototypes && patches) writes.properties.add(patchedBuiltins);
  writes.prototype = prototypes && writes.properties.size > 0;
  cache.set(file, writes);
  return writes;
}

/** Whether a set of written names includes `name`, or a key known only at run time. */
export function mayWrite(names: ReadonlySet<string>, name: string) {
  return names.has(name) || names.has('*');
}
