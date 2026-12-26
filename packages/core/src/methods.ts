import type { MethodSources } from './method-source.js';
import { jsdocNumericName, lostSignature, rejectLostType } from './jsdoc-numeric.js';
import {
  intrinsics,
  mayWrite,
  memberKey,
  moduleWrites,
  instanceClass,
  returnsOnly,
  shadowed,
  shadows,
  storing,
  type Stored,
} from './module-writes.js';
import { hasContractTag } from './contract-expression.js';
import { declaredType, stringFields } from './string-tokens.js';
import {
  anyType,
  elementsOf,
  type Member,
  castType,
  elementType,
  foreignName,
  placesOf,
  placeType,
  placeValue,
  reassigned,
  rejectLostValueType,
  unionMembers,
  unwrapped,
  type TypedPlace,
} from './field-types.js';
import { bindingOf, bindingsOf, isGlobal } from './scopes.js';
import { extensionOf, javascriptFile } from './extensions.js';
import { nullableDomain } from './null-guard.js';
import { integerDomain } from './numeric-refinement.js';
import { isEnumValue } from './refused-features.js';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

// Dispatch in isolated mode is static. A class is identified by its declaration,
// not by its spelling in the importing module. Never execute imported modules.
// `generic` marks a type with arguments, such as `Readonly<Box>`. `field` is
// where the type was declared, if that is a field of a class.
export type ClassRef = {
  file: ts.SourceFile;
  name: string;
  element?: ClassRef;
  record?: ReadonlySet<string>;
  generic?: boolean;
  field?: { owner: ClassRef; key: string };
};

export function namedType(type: ts.TypeNode | undefined): ClassRef | undefined {
  if (
    type &&
    ts.isTypeReferenceNode(type) &&
    ts.isIdentifier(type.typeName) &&
    type.typeName.text === 'Array' &&
    type.typeArguments?.length === 1
  ) {
    const element = namedType(type.typeArguments[0]);
    if (element) return { file: type.getSourceFile(), name: 'Array', element };
  }
  if (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName))
    return { file: type.getSourceFile(), name: type.typeName.text, generic: !!type.typeArguments };
}

// Inline numeric record types describe stable storage, not class instances.
function fieldType(type: ts.TypeNode | undefined): ClassRef | string | undefined {
  // A declared boolean is a scalar field with its own sort, never a number.
  if (type?.kind === ts.SyntaxKind.BooleanKeyword) return 'boolean';
  if (!type || !ts.isTypeLiteralNode(type)) return jsdocNumericName(type) ?? namedType(type);
  const record = new Set<string>();
  for (const field of type.members) {
    if (
      !ts.isPropertySignature(field) ||
      !ts.isIdentifier(field.name) ||
      field.questionToken ||
      field.modifiers?.length ||
      field.type?.kind !== ts.SyntaxKind.NumberKeyword ||
      record.has(field.name.text) ||
      field.name.text === '__proto__'
    )
      return;
    record.add(field.name.text);
  }
  return { file: type.getSourceFile(), name: '<record>', record };
}

// A top-level inert class whose JSDoc carries contract tags. Ordinary checks
// hand such a class to the isolated method checker.
export function contractClass(node: ts.Node): node is ts.ClassDeclaration {
  return ts.isClassDeclaration(node) && inert(node) && hasContractTag(node);
}

/** The invariants that every method of a class assumes. */
export const classInvariants = (cls: ts.ClassDeclaration) =>
  ts.getJSDocTags(cls).filter(({ tagName }) => tagName.text === 'invariant');

// Declarations that run no code when the module loads, so no proof can
// depend on them. They are reported but do not stop other functions.
export function inert(node: ts.Node) {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return true;
  return (
    ts.isClassDeclaration(node) &&
    !node.heritageClauses &&
    !ts.getDecorators(node) &&
    node.members.every(
      (m) =>
        (ts.isMethodDeclaration(m) ||
          ts.isConstructorDeclaration(m) ||
          ts.isGetAccessorDeclaration(m) ||
          ts.isSetAccessorDeclaration(m) ||
          (ts.isPropertyDeclaration(m) &&
            !(m.initializer && ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static))) &&
        !(m.name && ts.isComputedPropertyName(m.name)) &&
        !(ts.canHaveDecorators(m) && ts.getDecorators(m)),
    )
  );
}

export function isNumberArray(type: ts.TypeNode | undefined) {
  return (
    !!type &&
    ts.isTypeReferenceNode(type) &&
    type.typeName.getText() === 'Array' &&
    type.typeArguments?.length === 1 &&
    type.typeArguments[0]?.kind === ts.SyntaxKind.NumberKeyword
  );
}

export function hasMethodCall(node: ts.Node): boolean {
  if (ts.isNewExpression(node)) return true;
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text !== 'old') return true;
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression))
    if (!['Math', 'Object', 'Number'].includes(node.expression.expression.getText())) return true;
  return !!ts.forEachChild(node, hasMethodCall);
}

export function iteratorKey(name: ts.ComputedPropertyName) {
  // The well-known iterator symbol cannot equal the string name of a method or accessor.
  const key = name.expression;
  return (
    ts.isPropertyAccessExpression(key) &&
    !key.questionDotToken &&
    ts.isIdentifier(key.expression) &&
    key.expression.text === 'Symbol' &&
    key.name.text === 'iterator' &&
    isGlobal(key.expression)
  );
}

// A computed key may equal any name, except for the well-known iterator symbol.
function couldBe(name: ts.PropertyName, key: string) {
  const own = memberKey(name);
  return own === undefined ? !iteratorKey(name as ts.ComputedPropertyName) : own === key;
}

// Another member that could take the place of `member` when the class is
// created. A getter and a setter of one name belong together.
function duplicate(cls: ts.ClassDeclaration, member: ts.MethodDeclaration | ts.AccessorDeclaration) {
  return cls.members.some(
    (m) =>
      m !== member &&
      m.name &&
      !isStaticMember(m) &&
      couldBe(m.name, memberKey(member.name)!) &&
      !(ts.isAccessor(member) && ts.isAccessor(m) && m.kind !== member.kind),
  );
}

function describeWrite(source: ts.SourceFile, names: ReadonlySet<string>, key: string) {
  const file = source.fileName
    .split('/')
    .at(-1)!
    .replace(/(\.(?:[cm]?ts|tsx))\.js$/, '$1');
  return file + ' writes ' + (names.has(key) ? 'a property ' + key : 'a property whose name is known only at run time');
}

// Whether an expression is the member `key` of the receiver, however it is spelled.
function isOwnField(givenNode: ts.Expression, key: string) {
  let node = givenNode;
  node = unwrapped(node);
  return isMember(node, key) && unwrapped(node.expression).kind === ts.SyntaxKind.ThisKeyword;
}

function isMember(node: ts.Node, key: string): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return (
    (ts.isPropertyAccessExpression(node) && node.name.text === key) ||
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === key)
  );
}

const isAbsent = (node: ts.Expression) =>
  node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined' && isGlobal(node));

/** Whether a name is that of a built-in, but denotes something else. */
const renames = (name: ts.Identifier) => intrinsics.has(name.text) && !isGlobal(name);

// Whether the code around a value uses the same expression elsewhere, so that it may compare it with null.
function usedElsewhere(node: ts.Expression) {
  const text = node.getText();
  const uses = (other: ts.Node): boolean =>
    (other !== node && other.kind === node.kind && other.getText() === text) || !!ts.forEachChild(other, uses);
  const { body } = (ts.findAncestor(node, ts.isFunctionLike) ?? {}) as { body?: ts.Node };
  return !!body && uses(body);
}

// Every value that a class gives its own field `key`.
function storedValues(cls: ts.ClassDeclaration, key: string) {
  const values: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && node.initializer && !isStaticMember(node) && memberKey(node.name) === key)
      values.push(node.initializer);
    if (assigns(node) && isOwnField(node.left, key)) values.push(node.right);
    ts.forEachChild(node, visit);
  };
  visit(cls);
  return values;
}

function assigns(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && storing.has(node.operatorToken.getText());
}

// The values an expression may produce: both arms of a conditional or a
// logical operator, and the value that an assignment stores.
function results(givenNode: ts.Expression): ts.Expression[] {
  let node = givenNode;
  node = unwrapped(node);
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].flatMap(results);
  if (ts.isBinaryExpression(node)) {
    if (['=', ','].includes(node.operatorToken.getText())) return results(node.right);
    if (['??', '||', '&&'].includes(node.operatorToken.getText())) return [node.left, node.right].flatMap(results);
  }
  return [node];
}

// The built-in container that a value certainly is, or undefined if its
// spelling does not tell.
function containerOf(node: ts.Expression): string | undefined {
  if (ts.isArrayLiteralExpression(node)) return 'Array';
  const made = ts.isNewExpression(node)
    ? node.expression
    : ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ['from', 'of'].includes(node.expression.name.text) &&
      container.test(node.expression.expression.getText()) &&
      node.expression.expression;
  if (made && ts.isIdentifier(made)) return renames(made) ? undefined : made.text;
  const param = ts.isIdentifier(node) && enclosingParameter(node);
  return param ? containerType(ts.getJSDocType(param)) : undefined;
}

function containerType(type: ts.TypeNode | undefined) {
  if (type && ts.isArrayTypeNode(type)) return 'Array';
  const name = type && ts.isTypeReferenceNode(type) ? type.typeName.getText() : '';
  return container.test(name) ? name.replace('Readonly', '') : undefined;
}

function enclosingParameter(name: ts.Identifier) {
  let node: ts.Node = name;
  while (!ts.isFunctionLike(node) && !ts.isSourceFile(node)) node = node.parent;
  const param = ts.isFunctionLike(node) ? node.parameters.find((p) => p.name.getText() === name.text) : undefined;
  const lost = param && lostSignature(param.parent);
  if (lost) throw new Error(lost);
  return param;
}

// Where a value comes from. `type` is what a comment declares, `cls` the class
// of an instance and `literal` an expression that shows its own kind. A source without any of these is unknown. If only
// TypeScript knows the type, it is `inferred`, and the value may still be an object that other code puts there.
type Origin = { types?: Member[]; cls?: ts.ClassLikeDeclaration; literal?: ts.Expression; inferred?: true };

const isLiteralType = (type: Member) => typeof type !== 'string' && ts.isLiteralTypeNode(type);

// A value that is certainly null or undefined.
const absentOnly = ({ types, literal }: Origin) =>
  types ? types.length > 0 && types.every((type) => typeof type === 'string') : !!literal && isAbsent(literal);

const typed = (type: ts.TypeNode): Origin => (anyType(type) ? {} : { types: unionMembers(type) });

const logical = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof']);

// The arms of a conditional or a logical operator, or the value of an assignment.
function arms(node: ts.Expression): ts.Expression[] | undefined {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (!ts.isBinaryExpression(node)) return;
  const operator = node.operatorToken.getText();
  if (['=', ','].includes(operator)) return [node.right];
  if (['??', '||', '&&'].includes(operator)) return [node.left, node.right];
}

const syntax = ts.SyntaxKind;
const keyword = (kind: ts.KeywordTypeSyntaxKind) => ts.factory.createKeywordTypeNode(kind);
const literalKinds = new Map<ts.SyntaxKind, string>([
  [syntax.NumberKeyword, 'number'],
  [syntax.NumericLiteral, 'number'],
  [syntax.PrefixUnaryExpression, 'number'],
  [syntax.StringKeyword, 'string'],
  [syntax.StringLiteral, 'string'],
  [syntax.NoSubstitutionTemplateLiteral, 'string'],
  [syntax.TemplateExpression, 'string'],
  [syntax.TypeOfExpression, 'string'],
  [syntax.BooleanKeyword, 'boolean'],
  [syntax.TrueKeyword, 'boolean'],
  [syntax.FalseKeyword, 'boolean'],
  [syntax.BigIntKeyword, 'bigint'],
  [syntax.BigIntLiteral, 'bigint'],
  [syntax.NullKeyword, 'null'],
  [syntax.VoidExpression, 'undefined'],
  [syntax.ArrayLiteralExpression, 'Array'],
]);

// The name of a built-in type, or undefined for one that any object may have.
function builtin(name: string) {
  if (['Object', 'Proxy', 'Function', 'globalThis'].includes(name) || !intrinsics.has(name)) return;
  if (['Number', 'String', 'Boolean'].includes(name)) return name.toLowerCase();
  return name.replace(/^Readonly/, '').replace(/^\w+Error$/, 'Error');
}

const divides = (node: ts.Expression) => ts.isBinaryExpression(node) && /^\/=?$/.test(node.operatorToken.getText());

// The members of a declared type that need no check before a store. One without null or undefined may precede it.
const certain = (types: Member[]) => types.filter((type) => typeof type !== 'string' || types.length === 1);

// Whether a type admits a string or a number, as far as the literal or the numeric type of the value tells.
function admits(declared: Member, value: Member | ts.Expression): boolean {
  if (typeof declared === 'string' || typeof value === 'string') return true;
  const literal = ts.isLiteralTypeNode(value) ? value.literal : value;
  if (ts.isLiteralTypeNode(declared) && ts.isStringLiteral(declared.literal))
    return ts.isStringLiteralLike(literal) && literal.text === declared.literal.text;
  const domain = integerDomain(jsdocNumericName(declared));
  if (!domain) return true;
  const own = ts.isTypeNode(value) ? jsdocNumericName(value) : undefined;
  if (own) {
    const inner = integerDomain(own);
    return !!inner && domain.min <= inner.min && inner.max <= domain.max;
  }
  // Only a quotient is a number that need not be an integer.
  if (!ts.isTypeNode(literal) && divides(literal)) return false;
  const negative = ts.isPrefixUnaryExpression(literal) && literal.operator === syntax.MinusToken;
  const digits = negative ? literal.operand : literal;
  if (!ts.isNumericLiteral(digits)) return true;
  const number = Number(digits.text) * (negative ? -1 : 1);
  return Number.isInteger(number) && domain.min <= number && number <= domain.max;
}

// The kind of value that a literal is, in the words of `kindOf`.
function literalKind(node: ts.Expression) {
  if (ts.isIdentifier(node)) return node.text === 'undefined' ? 'undefined' : undefined;
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) return builtin(node.expression.text);
  if (ts.isBinaryExpression(node)) return divides(node) ? 'number' : 'boolean';
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return 'boolean';
  return literalKinds.get(node.kind);
}

const isNumeric = (literal: ts.Expression) => literalKind(literal) === 'number';
const primitive = new Set(['number', 'string', 'boolean', 'bigint', 'null', 'undefined']);

// Expressions whose spelling alone shows that they are not numbers.
function notNumber(value: ts.Expression): boolean {
  const [node, ...more] = results(value) as [ts.Expression, ...ts.Expression[]];
  if (more.length) return notNumber(node) || more.some(notNumber);
  return (
    (ts.isBinaryExpression(node) && logical.has(node.operatorToken.getText())) ||
    (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) ||
    ts.isTypeOfExpression(node) ||
    ts.isVoidExpression(node) ||
    ts.isStringLiteralLike(node) ||
    ts.isTemplateExpression(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isClassExpression(node) ||
    [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind) ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  );
}

// A constructor may end with `return this` or with a call to a method of its
// class that only returns `this`. Any other result replaces the instance.
function returnsInstance(cls: ts.ClassDeclaration, constructor: ts.ConstructorDeclaration) {
  const isThis = (value: ts.Expression) => value.kind === ts.SyntaxKind.ThisKeyword;
  return returnsOnly(constructor.body!, (value) => {
    if (isThis(value)) return true;
    if (!ts.isCallExpression(value) || !ts.isPropertyAccessExpression(value.expression)) return false;
    const { expression, name } = value.expression;
    const targets = cls.members.filter((m) => m.name && !isStaticMember(m) && couldBe(m.name, name.text));
    const target = targets[0];
    return (
      isThis(expression) &&
      targets.length === 1 &&
      !!target &&
      ts.isMethodDeclaration(target) &&
      !target.modifiers?.length &&
      !target.asteriskToken &&
      !!target.body &&
      !mayWrite(moduleWrites(cls.getSourceFile()).properties, name.text) &&
      returnsOnly(target.body, isThis)
    );
  });
}

export function isStaticMember(member: ts.ClassElement) {
  return ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
}

// A property `key` that a file only ever sets to something else than a number,
// on any receiver, as in `Point.prototype.isPoint = true`.
function contradiction(file: ts.SourceFile, key: string) {
  const values: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (assigns(node) && isMember(unwrapped(node.left), key)) values.push(node.right);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return values.every(notNumber) ? values[0] : undefined;
}

const relativeModule = { test: (path: string) => /^\.\.?\//.test(path) && javascriptFile.test(path) };

// The module and exported name behind a named import from a relative file.
function importedName(file: ts.SourceFile, name: string) {
  for (const node of file.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings) || !relativeModule.test(node.moduleSpecifier.text)) continue;
    const binding = bindings.elements.find((item) => item.name.text === name);
    if (binding)
      return {
        path: resolve(dirname(file.fileName), node.moduleSpecifier.text),
        name: (binding.propertyName ?? binding.name).text,
      };
  }
}

// The one declaration that a module exports under a name, or by default.
function exportedDeclaration<T extends ts.ClassDeclaration | ts.FunctionDeclaration>(
  source: ts.SourceFile,
  exported: string,
  match: (s: ts.Statement) => s is T,
): T | undefined {
  const has = (s: T, kind: ts.SyntaxKind) => !!s.modifiers?.some((m) => m.kind === kind);
  let name = exported;
  if (exported === 'default') {
    const inline = source.statements.filter(match).find((s) => has(s, ts.SyntaxKind.DefaultKeyword));
    if (inline) return inline;
    const assignment = source.statements.find((s) => ts.isExportAssignment(s) && !s.isExportEquals);
    if (!assignment || !ts.isExportAssignment(assignment) || !ts.isIdentifier(assignment.expression)) return;
    name = assignment.expression.text;
  }
  const candidates = source.statements.filter(match).filter((c) => c.name?.text === name);
  const found = candidates[0];
  if (!found || candidates.length !== 1) return;
  if (exported === 'default') return found;
  const direct = has(found, ts.SyntaxKind.ExportKeyword) && !has(found, ts.SyntaxKind.DefaultKeyword);
  const listed = source.statements.some(
    (s) =>
      ts.isExportDeclaration(s) &&
      !s.moduleSpecifier &&
      s.exportClause &&
      ts.isNamedExports(s.exportClause) &&
      s.exportClause.elements.some((e) => !e.propertyName && e.name.text === exported),
  );
  return direct || listed ? found : undefined;
}

// The declaration a name denotes only if the module never binds it again.
export function stable<T extends ts.ClassDeclaration | ts.FunctionDeclaration>(node: T): T {
  if (node.name && moduleWrites(node.getSourceFile()).bindings.has(node.name.text))
    throw new Error(node.name.text + ' is assigned or declared again in this file, so its declaration may not run');
  return node;
}

// Names every object inherits. Reading one yields a function or runs an
// accessor, unless the object has a field of the same name.
const inherited = new Set(Object.getOwnPropertyNames(Object.prototype));

// The JSDoc alias that a file declares under a name.
function typedef({ file, name }: ClassRef) {
  for (const node of [...file.statements, file.endOfFileToken])
    for (const doc of node.getChildren(file).filter(ts.isJSDoc))
      for (const tag of doc.tags ?? [])
        if ((ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) && tag.name?.getText() === name) return tag;
}

// The `@import` tags at the top level of a file.
const importTags = (file: ts.SourceFile) =>
  [...file.statements, file.endOfFileToken].flatMap((node) =>
    node
      .getChildren(file)
      .filter(ts.isJSDoc)
      .flatMap((doc) => [...(doc.tags ?? [])].filter((tag) => ts.isJSDocImportTag(tag))),
  );

// `new source.constructor()` creates an object of the class of `source`.
const cloned = (node: ts.Expression) => ts.isPropertyAccessExpression(node) && node.name.text === 'constructor';

const declareClass = 'Declare the field with a class that can be found';

// Built-in containers whose length is data.
const container = /^(?:(?:Readonly)?Array|(?:Uint8Clamped|(?:Big)?(?:Ui|I)nt(?:8|16|32|64)|Float(?:32|64))Array)$/;

// The size of a built-in collection changes only when the collection does.
const holdsSize = (name: string, key: string) =>
  key === 'length' ? container.test(name) : key === 'size' && /^(?:Readonly)?(?:Map|Set)$/.test(name);

// The interfaces of the browser. A file can name them without an import.
let browser: Map<string, ts.InterfaceDeclaration[]> | undefined;
function browserInterfaces(name: string) {
  if (!browser) {
    browser = new Map();
    const path = resolve(dirname(ts.getDefaultLibFilePath({})), 'lib.dom.d.ts');
    for (const node of ts.createSourceFile(path, ts.sys.readFile(path) ?? '', ts.ScriptTarget.ES2022).statements)
      if (ts.isInterfaceDeclaration(node)) browser.set(node.name.text, [...(browser.get(node.name.text) ?? []), node]);
  }
  return browser.get(name) ?? [];
}

// Whether a browser interface or one that it extends declares a property.
const browserProperty = (name: string, key: string): boolean =>
  browserInterfaces(name).some(
    (node) =>
      node.members.some((m) => (ts.isPropertySignature(m) || ts.isAccessor(m)) && memberKey(m.name) === key) ||
      node.heritageClauses?.some(({ types }) =>
        types.some(({ expression }) => ts.isIdentifier(expression) && browserProperty(expression.text, key)),
      ),
  );

// Whether a type that is not imported and no class still says that `key` is data:
// a list of properties in its file, or a built-in or browser type. JavaScript has
// no global `TypedArray`, but its specification gives all typed arrays that name.
const declaresData = (type: ClassRef, key: string) =>
  ['Object', key === 'length' && 'TypedArray'].includes(type.name) ||
  !!builtin(type.name) ||
  !!typedef(type) ||
  browserProperty(type.name, key);

export class Methods {
  private files = new Map<string, ts.SourceFile>();

  constructor(
    private roots: ts.SourceFile[] = [],
    private checked?: MethodSources,
  ) {}

  private load(path: string) {
    const cached = this.files.get(path) ?? this.consulted.get(path);
    if (cached && !this.consulting) this.files.set(path, cached);
    if (cached) return cached;
    const text = ts.sys.readFile(path);
    if (text === undefined) throw new Error('Cannot resolve method dependency ' + path);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    if ((source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length)
      throw new Error('Invalid JavaScript in ' + path);
    moduleWrites(source);
    (this.consulting ? this.consulted : this.files).set(path, source);
    return source;
  }

  // Finding where a stored value comes from may read modules that the checked
  // method does not depend on. They must not affect any other check.
  private consulted = new Map<string, ts.SourceFile>();
  private consulting = false;
  private consult<T>(find: () => T): T {
    const outer = this.consulting;
    this.consulting = true;
    try {
      return find();
    } finally {
      this.consulting = outer;
    }
  }

  // Every dependency file whose declarations may reach a projection.
  sources() {
    return this.files.values();
  }

  private declaration<T extends ts.ClassDeclaration | ts.FunctionDeclaration>(
    { file, name }: ClassRef,
    match: (s: ts.Statement) => s is T,
    imports: readonly (ts.Statement | ts.JSDocImportTag)[] = file.statements,
  ): T | undefined {
    const local = file.statements.filter(match).filter((c) => c.name?.text === name);
    if (local.length === 1) return stable(local[0]!);
    for (const node of imports) {
      if (!(ts.isImportDeclaration(node) || ts.isJSDocImportTag(node)) || !ts.isStringLiteral(node.moduleSpecifier))
        continue;
      const path = node.moduleSpecifier.text;
      if (!relativeModule.test(path)) continue;
      const bindings = node.importClause?.namedBindings;
      const binding =
        bindings && ts.isNamedImports(bindings) ? bindings.elements.find((item) => item.name.text === name) : undefined;
      const exported = binding
        ? (binding.propertyName ?? binding.name).text
        : node.importClause?.name?.text === name
          ? 'default'
          : undefined;
      if (!exported) continue;
      const found = exportedDeclaration(this.load(resolve(dirname(file.fileName), path)), exported, match);
      if (found) return stable(found);
    }
  }

  // Expand a closed, exported const without running the imported module.
  /** The value of an imported constant. Set `at` for a name in a comment, to the node with the comment. */
  numericImport(id: ts.Identifier, at: ts.Node = id) {
    const file = at.getSourceFile();
    const binding = importedName(file, id.text);
    if (!binding) return;
    const method = ts.findAncestor(
      at,
      (n) => ts.isMethodDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isAccessor(n),
    );
    if (!method) return;
    const shadows = (n: ts.Node): boolean =>
      (ts.isVariableDeclaration(n) && (!ts.isIdentifier(n.name) || n.name.text === id.text)) ||
      !!ts.forEachChild(n, shadows);
    if (shadows(method)) throw new Error('Shadowed numeric import ' + id.text);
    return this.exportedNumber(binding.path, binding.name, new Set([file.fileName]));
  }

  // Follow an export through aliases and named re-exports. `modules` holds the
  // files on the current import path, so a module reached twice is a cycle.
  private exportedNumber(path: string, name: string, modules: Set<string>): string | undefined {
    if (modules.has(path)) throw new Error('Circular numeric import ' + name);
    const source = this.load(path);
    const inner = new Set(modules).add(path);
    for (const s of source.statements) {
      if (ts.isVariableStatement(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name))
          return this.moduleNumber(source, name, inner, new Set());
      }
      if (!ts.isExportDeclaration(s) || !s.exportClause || !ts.isNamedExports(s.exportClause)) continue;
      const item = s.exportClause.elements.find((e) => e.name.text === name);
      if (!item) continue;
      const local = (item.propertyName ?? item.name).text;
      if (!s.moduleSpecifier) return this.moduleNumber(source, local, inner, new Set());
      if (!ts.isStringLiteral(s.moduleSpecifier) || !relativeModule.test(s.moduleSpecifier.text)) return;
      return this.exportedNumber(resolve(dirname(path), s.moduleSpecifier.text), local, inner);
    }
  }

  // The value of a module-level name. Only a const can be trusted to keep its
  // initial value, and only a closed initializer is known without running code.
  private moduleNumber(
    source: ts.SourceFile,
    name: string,
    modules: Set<string>,
    aliases: Set<string>,
  ): string | undefined {
    if (aliases.has(name)) throw new Error('Circular numeric import ' + name);
    aliases.add(name);
    for (const stmt of source.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      const decl = stmt.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
      if (!decl) continue;
      if (!(stmt.declarationList.flags & ts.NodeFlags.Const)) throw new Error('Mutable numeric import ' + name);
      if (!decl.initializer || !ts.isIdentifier(decl.initializer)) return numericExpression(decl.initializer);
      const value = this.moduleNumber(source, decl.initializer.text, modules, aliases);
      if (value === undefined) throw new Error('Expected a closed numeric import');
      return value;
    }
    const binding = importedName(source, name);
    if (binding) return this.exportedNumber(binding.path, binding.name, modules);
  }

  classDeclaration(type: ClassRef) {
    if (type.record) return;
    // `@import` names a type only, so `new` and `extends` do not use it.
    let cls =
      this.declaration(type, ts.isClassDeclaration) ??
      this.declaration(type, ts.isClassDeclaration, importTags(type.file));
    if (!cls && /^\w+$/.test(type.name) && !this.bound(type)) {
      // A JSDoc-only type can name a class in a sibling module.
      const { fileName } = type.file;
      const path = [extensionOf(fileName), '.js', '.mjs', '.cjs', '.jsx']
        .map((extension) => resolve(dirname(fileName), type.name + extension))
        .find((candidate) => ts.sys.fileExists(candidate));
      if (path) cls = this.declaration({ file: this.load(path), name: type.name }, ts.isClassDeclaration);
    }
    return cls;
  }

  invariants(type: ClassRef) {
    const cls = this.classDeclaration(type);
    return cls ? classInvariants(cls) : [];
  }

  private tokens = new Map<ts.ClassDeclaration, Set<string>>();
  stringFields(type: ClassRef): Set<string> | undefined {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const cached = this.tokens.get(cls);
    if (cached) return cached;
    const fields = stringFields(cls);
    this.tokens.set(cls, fields);
    const base = this.base(cls);
    for (const field of (base && this.stringFields(base)) ?? []) fields.add(field);
    // Reading a field whose types disagree is an error, so it is no string either.
    for (const field of fields) {
      const declared = this.lineage(cls).map((c) => this.ownTypeNode(c, field));
      if (this.disagreement(cls, field, declared.find(Boolean))) fields.delete(field);
    }
    return fields;
  }

  // The named base class of a declaration, whether or not it can be resolved.
  private base(cls: ts.ClassLikeDeclaration): ClassRef | undefined {
    const base = cls.heritageClauses?.[0]?.types[0]?.expression;
    return base && ts.isIdentifier(base) ? { file: cls.getSourceFile(), name: base.text } : undefined;
  }

  resolve(type: ClassRef, requireBinding = false) {
    const cls = requireBinding ? this.declaration(type, ts.isClassDeclaration) : this.classDeclaration(type);
    if (!cls) throw new Error('Cannot resolve isolated method receiver type ' + type.name);
    return cls;
  }

  helper(type: ClassRef) {
    const fn = this.declaration(type, ts.isFunctionDeclaration);
    const stmt = fn?.body?.statements[0];
    if (
      !fn ||
      fn.asteriskToken ||
      fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      fn.body?.statements.length !== 1 ||
      !stmt ||
      !ts.isReturnStatement(stmt) ||
      !stmt.expression ||
      hasMethodCall(stmt.expression) ||
      /[$\\]/.test(fn.getText()) ||
      ts.getJSDocTags(fn).some((t) => t.tagName.text === 'numeric')
    )
      throw new Error('Expected a pure single-return helper: ' + type.name);
    const shadowing = (node: ts.Node): void => {
      if (shadows(node)) throw new Error(shadowed(node.text));
      ts.forEachChild(node, shadowing);
    };
    shadowing(fn);
    rejectLostType(fn);
    return { fn, body: stmt.expression };
  }

  /** Set `inherited` to look in the base classes too. */
  method(type: ClassRef, name: string, inherited = false) {
    const own = this.resolve(type);
    const find = (cls: ts.ClassDeclaration) =>
      cls.members.find(
        (member) => member.name && ts.isIdentifier(member.name) && member.name.text === name && !isStaticMember(member),
      );
    const cls = (inherited && [...this.chain(own)].find(find)) || own;
    const m = find(cls);
    if (
      !m ||
      !ts.isMethodDeclaration(m) ||
      duplicate(cls, m) ||
      !m.body ||
      m.modifiers?.length ||
      m.asteriskToken ||
      /[$\\]/.test(m.getText()) ||
      ts.getJSDocTags(m).some((t) => t.tagName.text === 'numeric')
    )
      throw new Error('Expected a unique synchronous instance method ' + type.name + '.' + name);
    this.checkMember(cls, m, own);
    return m;
  }

  // The constructor that `new C(...)` runs. `new this.constructor(...)` can also run that of a derived class.
  // ponytail: a class without a constructor has no node to lower. Add an empty one to its copy if methods need it.
  creator(type: ClassRef, inherited: boolean) {
    const cls = this.resolve(type, !inherited);
    const [found, ...more] = cls.members.filter(ts.isConstructorDeclaration);
    if (cls.heritageClauses || !found?.body || more.length)
      throw new Error('Expected a class with one constructor and no base class: ' + type.name);
    const key = 'constructor';
    if (
      inherited &&
      (this.derived(cls, () => true) ||
        cls.members.some((m) => m.name && couldBe(m.name, key)) ||
        [...this.writers(this.chain(cls))].some(({ properties }) => mayWrite(properties, key)))
    )
      throw new Error('Cannot tell which class ' + type.name + '.' + key + ' is');
    return found;
  }

  // The classes an instance is built from, most derived first. The whole chain
  // must be known: a base class can add accessors and replace methods.
  private *chain(givenCls: ts.ClassDeclaration) {
    let cls = givenCls;
    const seen = new Set<ts.ClassDeclaration>();
    for (;;) {
      const name = cls.name?.text ?? 'class';
      if (ts.getDecorators(cls)) throw new Error('Decorated class ' + name + ' is unsupported in isolated mode');
      const constructor = cls.members.find(ts.isConstructorDeclaration);
      if (constructor?.body && !returnsInstance(cls, constructor))
        throw new Error('The constructor of ' + name + ' returns a value, so its instances are unknown');
      yield cls;
      seen.add(cls);
      const base = cls.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (!base) return;
      const parent = ts.isIdentifier(base)
        ? this.declaration({ file: cls.getSourceFile(), name: base.text }, ts.isClassDeclaration)
        : undefined;
      if (!parent || seen.has(parent))
        throw new Error(
          'Cannot resolve ' + base.getText() + ', the base class of ' + name + ', which may redefine its members',
        );
      cls = parent;
    }
  }

  // The checked file may also patch or derive from a class that it imports.
  private *writers(chain: Iterable<ts.ClassDeclaration>) {
    const own = new Set([...chain].map((c) => c.getSourceFile()));
    for (const file of own) yield { file, ...moduleWrites(file) };
    for (const file of this.roots)
      if (!own.has(file))
        yield { file, accessors: moduleWrites(file).accessors, properties: moduleWrites(file).foreign };
  }

  // Whether a class in the same file or a checked file derives from `cls` and
  // declares `key`.
  private override(cls: ts.ClassDeclaration, key: string, match: (m: ts.ClassElement) => boolean) {
    return this.derived(cls, ({ members }) =>
      members.some((m) => !isStaticMember(m) && match(m) && m.name && couldBe(m.name, key)),
    );
  }

  private derived(cls: ts.ClassDeclaration, match: (other: ts.ClassLikeDeclaration) => boolean) {
    const visit = (other: ts.Node): ts.ClassLikeDeclaration | undefined => {
      if (
        ts.isClassLike(other) &&
        other !== cls &&
        other.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword) &&
        match(other) &&
        // The base of a nested class or a class expression can be a parameter
        // or a local alias, so it is assumed to be this class.
        (!ts.isClassDeclaration(other) || !ts.isSourceFile(other.parent) || [...this.chain(other)].includes(cls))
      )
        return other;
      return ts.forEachChild(other, visit);
    };
    for (const file of new Set([cls.getSourceFile(), ...this.roots])) {
      const found = visit(file);
      if (found) return found;
    }
  }

  // A method or accessor runs as declared only if nothing in the file, the
  // class or its base classes can replace it.
  // `receiver` is the class whose instance runs it, if that is a derived class.
  checkMember(cls: ts.ClassDeclaration, member: ts.MethodDeclaration | ts.AccessorDeclaration, receiver = cls) {
    rejectLostType(member);
    const key = memberKey(member.name)!;
    const label = (cls.name?.text ?? 'class') + '.' + key;
    const accessor = !ts.isMethodDeclaration(member);
    if (duplicate(cls, member)) throw new Error('Duplicate or potentially shadowed method in isolated class');
    for (const { file, ...writes } of this.writers(this.chain(receiver))) {
      // Assigning to an accessor calls its setter and does not replace it.
      const names = accessor ? writes.accessors : writes.properties;
      if (mayWrite(names, key)) throw new Error(label + ' may be replaced: ' + describeWrite(file, names, key));
    }
    let inherited = receiver !== cls;
    for (const c of this.chain(receiver)) {
      if (c === cls) inherited = false;
      if (inherited && c.members.some((m) => m.name && !isStaticMember(m) && couldBe(m.name, key)))
        throw new Error(label + ' is overridden in ' + c.name?.text);
      if (c.members.some((m) => ts.isPropertyDeclaration(m) && !isStaticMember(m) && couldBe(m.name, key)))
        throw new Error(label + ' is replaced by a field of ' + c.name?.text);
    }
    const derived = this.override(cls, key, () => true);
    if (derived)
      throw new Error(label + ' is overridden in ' + (derived.name?.text.replace(/\$$/, '') ?? 'a class expression'));
  }

  // What reading or writing `key` on an instance of `type` does. Plain data
  // yields undefined. A getter is returned so that a caller can expand its
  // body. Anything else that could run code or hold a function is refused.
  accessor(type: ClassRef | undefined, key: string): ts.GetAccessorDeclaration | undefined {
    if (type?.element) return;
    // A declaration without a class says nothing about accessors, but the
    // objects that the enclosing class stores may.
    if (type?.field && (type.record || !this.classDeclaration(type)))
      for (const value of this.stored(type.field.owner, type.field.key))
        if (value !== 'unseen') this.plainValue(value, key, false);
    if (type?.record) return;
    if (inherited.has(key)) throw new Error('Expected a data field, but every object inherits ' + key);
    if (type && holdsSize(type.name, key)) return;
    const cls = type && this.classDeclaration(type);
    if (!cls) {
      const problem = type && `Cannot resolve ${type.name}, so ${key} may be an accessor`;
      if (type && (type.generic || this.imported(type) || this.bound(type))) throw new Error(problem);
      this.undeclared(type, key);
      if (type && !declaresData(type, key))
        throw new Error(problem + '. Import the class with `import` or `@import`, or list the fields in a `@typedef`');
      return;
    }
    if (ts.getJSDocTags(cls).some((t) => t.tagName.text === 'structural')) this.undeclared(type, key);
    const label = type.name + '.' + key;
    let field = false;
    const accessors: ts.AccessorDeclaration[] = [];
    for (const { file, ...writes } of this.writers(this.chain(cls)))
      if (mayWrite(writes.accessors, key))
        throw new Error(label + ' may be redefined as an accessor: ' + describeWrite(file, writes.accessors, key));
    for (const c of this.chain(cls)) {
      for (const m of c.members) {
        if (!m.name || isStaticMember(m) || !couldBe(m.name, key)) continue;
        if (ts.isPropertyDeclaration(m) && memberKey(m.name) === key) field = true;
        else if (ts.isAccessor(m) && memberKey(m.name) === key) accessors.push(m);
        else throw new Error(label + ' may be a method or a computed member of ' + c.name?.text + ', not a data field');
      }
    }
    const derived = this.override(cls, key, (m) => !ts.isPropertyDeclaration(m));
    if (derived)
      throw new Error(label + ' is overridden in ' + (derived.name?.text.replace(/\$$/, '') ?? 'a class expression'));
    if (!accessors.length) return;
    const first = accessors.filter((m) => m.parent === accessors[0]!.parent);
    const getters = first.filter(ts.isGetAccessorDeclaration);
    if (field || getters.length !== 1 || first.length > 2)
      throw new Error('Expected a data field, but ' + label + ' is an accessor without a single getter');
    return getters[0]!;
  }

  // Whether reading `key` from a stored value yields plain data. Null and
  // undefined have no fields, so no read of one completes. Unless `strict`, a
  // value of unknown origin is taken to match the declared type of its field.
  private plainValue(value: ts.Expression, key: string, strict: boolean): void {
    for (const node of results(value)) {
      const text = node.getText();
      if (isAbsent(node) || holdsSize(containerOf(node) ?? '', key)) continue;
      const param = ts.isIdentifier(node) ? enclosingParameter(node) : undefined;
      const declared = param && ts.getJSDocType(param);
      const type =
        ts.isNewExpression(node) && ts.isIdentifier(node.expression)
          ? { file: node.getSourceFile(), name: node.expression.text }
          : namedType(declared);
      const plain = ts.isObjectLiteralExpression(node)
        ? // A spread copies values. A computed key or a prototype may add an accessor.
          node.properties.every(
            (p) =>
              ts.isSpreadAssignment(p) ||
              ts.isShorthandPropertyAssignment(p) ||
              (ts.isPropertyAssignment(p)
                ? memberKey(p.name) !== '__proto__' && !(memberKey(p.name) === key && notNumber(p.initializer))
                : (memberKey(p.name) ?? key) !== key),
          )
        : type
          ? !this.accessor(type, key) && (!ts.isNewExpression(node) || !!this.declaration(type, ts.isClassDeclaration))
          : !strict && !declared && (!ts.isNewExpression(node) || cloned(node.expression));
      if (!plain) throw new Error('Cannot tell whether ' + key + ' is a data field of ' + text + '. ' + declareClass);
    }
  }

  // The object in a field that has no modeled type must be known to hold `key`
  // as data. A field that the module never stores is an input that the caller
  // supplies, as is an object whose class cannot be found.
  through(type: ClassRef | undefined, field: string, key: string) {
    if (type && (type.record || type.element || this.field(type, field))) return;
    const declared = type && this.fieldTypeNode(type, field);
    if (declared) {
      if (key === 'length' && containerType(declared)) return;
      throw new Error(
        'Cannot tell whether ' + key + ' is a data field of ' + field + ': ' + declared.getText() + '. ' + declareClass,
      );
    }
    const values = this.stored(type, field);
    if (values.includes('unseen'))
      throw new Error(
        `Cannot tell whether ${key} is a data field of ${field}, which this file also stores. ${declareClass}`,
      );
    const seen = values.filter((value) => value !== 'unseen');
    for (const value of seen) this.plainValue(value, key, true);
    // A field declared without a value holds undefined.
    const cls = type && this.classDeclaration(type);
    const mentioned = seen.length > 0 || (!!cls && [...this.chain(cls)].some((c) => this.fieldDeclaration(c, field)));
    if (mentioned && seen.flatMap(results).every(isAbsent))
      throw new Error(
        `Cannot tell whether ${key} is a data field of ${field}, which only holds null or undefined. ${declareClass}`,
      );
  }

  // Every value that a class and its base classes give the field `key`, and
  // every value that their files or a checked file store under that name.
  private stored(type: ClassRef | undefined, key: string): Stored[] {
    const cls = type && this.classDeclaration(type);
    const chain = cls ? [...this.chain(cls)] : [];
    const files = new Set([...chain.map((c) => c.getSourceFile()), ...this.roots]);
    return [
      ...chain.flatMap((c) => storedValues(c, key)),
      ...[...files]
        .flatMap((file) => moduleWrites(file).stores.get(key) ?? [])
        .filter((value) => value === 'unseen' || !type || this.mayStore(value, type)),
    ];
  }

  // Whether a module-wide store may reach an instance of `type`. In a class,
  // `this.key = value` only reaches instances of that class and of `type` if
  // the class derives from it.
  private mayStore(value: ts.Expression, type: ClassRef) {
    const { left } = value.parent as Partial<ts.BinaryExpression>;
    let cls: ts.ClassLikeDeclaration | undefined =
      left && (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left))
        ? instanceClass(left.expression)
        : undefined;
    const target = this.classDeclaration(type);
    const seen = new Set<ts.ClassLikeDeclaration>();
    while (cls && !seen.has(cls)) {
      seen.add(cls);
      if (cls === target || !cls.heritageClauses) return cls === target;
      const base = this.base(cls);
      if (!base || (!target && base.name === type.name)) return true;
      cls = this.classDeclaration(base);
    }
    return true;
  }

  // The name denotes a class expression, or another type, in its own file.
  private bound({ file, name }: ClassRef) {
    const aliases = (tag: ts.JSDocTag) => {
      if (!ts.isJSDocTypedefTag(tag) || tag.name?.getText() !== name) return false;
      const type = tag.typeExpression;
      // Only a list of properties, or an object type, declares data. `imported`
      // answers for an import.
      return (
        !!type &&
        !ts.isJSDocTypeLiteral(type) &&
        !ts.isTypeLiteralNode(type.type) &&
        !/^Object$|^import\s*\(/.test(type.type.getText())
      );
    };
    return [...file.statements, file.endOfFileToken].some(
      (node) =>
        (ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => d.name.getText() === name)) ||
        node
          .getChildren(file)
          .filter(ts.isJSDoc)
          .some((doc) => doc.tags?.some(aliases)),
    );
  }

  // The name comes from another module, through an import or a JSDoc typedef.
  private imported({ file, name }: ClassRef) {
    const binds = (clause: ts.ImportClause | undefined) => {
      const bindings = clause?.namedBindings;
      if (clause?.name?.text === name) return true;
      if (!bindings) return false;
      return ts.isNamespaceImport(bindings)
        ? bindings.name.text === name
        : bindings.elements.some((e) => e.name.text === name);
    };
    return [...file.statements, file.endOfFileToken].some(
      (node) =>
        (ts.isImportDeclaration(node) && binds(node.importClause)) ||
        node
          .getChildren(file)
          .filter(ts.isJSDoc)
          .flatMap((doc) => [...(doc.tags ?? [])])
          .some(
            (tag) =>
              (ts.isJSDocImportTag(tag) && binds(tag.importClause)) ||
              (ts.isJSDocTypedefTag(tag) && tag.name?.getText() === name && /\bimport\s*\(/.test(tag.getText())),
          ),
    );
  }

  // Without a class, or for an interface, a field is data by assumption. Do
  // not assume it when a class at hand says otherwise.
  private undeclared(type: ClassRef | undefined, key: string) {
    for (const file of new Set([...(type ? [type.file] : []), ...this.roots, ...this.files.values()]))
      for (const cls of file.statements)
        if (ts.isClassDeclaration(cls) && cls.members.some((m) => ts.isAccessor(m) && memberKey(m.name) === key))
          throw new Error(
            key +
              ' is an accessor of ' +
              (cls.name?.text ?? 'a class') +
              '. Declare the class of the object it is read from',
          );
  }

  // Only explicitly typed object fields can be receivers. Bare numeric
  // coordinates continue to use the ordinary stable-field model. A string
  // result names a scalar: a numeric type or `boolean`.
  field(type: ClassRef, key: string) {
    const declared = fieldType(this.fieldTypeNode(type, key));
    return typeof declared === 'object' ? { ...declared, field: { owner: type, key } } : declared;
  }

  // A field read as a number must not be declared as something else. A union
  // of names may list numeric constants, as in `@type {(Once|Repeat)}`. Such
  // names are taken to be numbers unless one of them is a class.
  checkNumber(type: ClassRef | undefined, key: string) {
    const node = type && this.fieldTypeNode(type, key);
    const cls = type && this.classDeclaration(type);
    if (node && !unionMembers(node).every((t) => this.numeric(t)))
      throw new Error(
        `Field ${key} has the type ${node.getText()}, which is not modeled as a number. ` +
          'If it lists numeric constants, import their names with `import` or `@import`',
      );
    if (!cls) return;
    this.consult(() => this.checkStored(cls, key, node));
    if (node) return;
    // Without a declared type, the field must hold some value.
    const chain = [...this.chain(cls)];
    const values = chain.flatMap((c) => storedValues(c, key));
    const bare = (m: ts.ClassElement) => ts.isPropertyDeclaration(m) && !isStaticMember(m) && memberKey(m.name) === key;
    if (values.length) return;
    if (chain.some((c) => c.members.some(bare)))
      throw new Error('Field ' + key + ' is undefined until something assigns it. Declare its type');
    for (const c of chain) {
      const value = contradiction(c.getSourceFile(), key);
      if (value)
        throw new Error('Field ' + key + ' holds ' + value.getText() + ', which is not a number. Declare its type');
    }
  }

  // The values that a class stores must not contradict that a field is a number.
  // Without a declared type, a value that looks like something else counts too.
  private checkStored(cls: ts.ClassDeclaration, key: string, node: ts.TypeNode | undefined) {
    const own = node ? [] : [...this.chain(cls)].flatMap((c) => storedValues(c, key));
    const held = this.held(cls, key);
    const wrong = ({ types, cls: instance, literal }: Origin) =>
      types ? !certain(types).every((t) => this.numeric(t)) : !!instance || (!!literal && !isNumeric(literal));
    const value =
      own.find((v) => notNumber(v) || this.origins(v).some(wrong))?.getText() ??
      held.find(({ value, origins }) => (!node && value && notNumber(value)) || origins.some(wrong))?.text;
    if (value)
      throw new Error(
        node
          ? `Field ${key} is declared as ${node.getText()} but holds ${value}, which has another type. Declare one type`
          : `Field ${key} holds ${value}, which is not a number. Declare its type`,
      );
  }

  // A layout contract states the container of a field. The class must not say
  // that the field holds another one: a store into it could round the value.
  // Set `numbers` if its elements are read as numbers.
  checkContainer(type: ClassRef | undefined, key: string, expected: 'Array' | 'Float64Array', numbers = false) {
    if (!type || type.record || type.element) return;
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const declared = containerType(this.fieldTypeNode(type, key));
    const values = [...this.chain(cls)].flatMap((c) => storedValues(c, key)).flatMap(results);
    for (const found of [declared, ...values.map(containerOf)])
      if (found && found !== expected)
        throw new Error('Field ' + key + ' holds ' + found + ', but the contract needs ' + expected);
    // The declared type of a field is compared with every store where the field is found.
    const member = numbers ? ts.factory.createArrayTypeNode(keyword(syntax.NumberKeyword)) : expected;
    const problem = !declared && this.consult(() => this.findDisagreement(cls, key, undefined, [member]));
    if (problem) throw new Error(problem);
  }

  // Both names denote the same declaration, or the same undeclared host type.
  // The checked file is read again if another module leads back to it.
  sameType(a: ClassRef, b: ClassRef) {
    if (a.record || b.record) return false;
    const [x, y] = [this.classDeclaration(a), this.classDeclaration(b)];
    if (!x || !y) return x === y && a.name === b.name;
    return (
      x === y ||
      (x.name?.text === y.name?.text && resolve(x.getSourceFile().fileName) === resolve(y.getSourceFile().fileName))
    );
  }

  // A field holds null or undefined only if its declaration says so.
  nullable(type: ClassRef, key: string) {
    return nullableDomain(this.fieldTypeNode(type, key));
  }

  // Where a class creates one of its own fields: a property declaration or a
  // top-level constructor assignment. `value` is the initial value, if any.
  private fieldDeclaration(cls: ts.ClassDeclaration, key: string): { value?: ts.Expression } | undefined {
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && !isStaticMember(m) && ts.isIdentifier(m.name) && m.name.text === key)
        return { value: m.initializer };
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const s of m.body?.statements ?? [])
        if (
          ts.isExpressionStatement(s) &&
          ts.isBinaryExpression(s.expression) &&
          s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          isOwnField(s.expression.left, key)
        )
          return { value: s.expression.right };
    }
  }

  // Whether reading `key` from an instance of a known class yields plain data.
  // A base class could supply an accessor, and so could any other member of
  // that name, so both are refused. Instances are assumed not to be redefined.
  dataField(type: ClassRef, key: string) {
    const cls = this.classDeclaration(type);
    return (
      !!cls &&
      !cls.heritageClauses &&
      key !== '__proto__' &&
      cls.members.every(
        (m) =>
          !m.name ||
          (!ts.isComputedPropertyName(m.name) &&
            (m.name.text !== key || (ts.isPropertyDeclaration(m) && !isStaticMember(m)))),
      ) &&
      !!this.fieldDeclaration(cls, key) &&
      !this.accessor(type, key)
    );
  }

  // A field holds an ordinary array if its declared type says so. Without a
  // declared type, a declaration that creates an array literal says the same.
  arrayField(type: ClassRef, key: string) {
    const declared = this.fieldTypeNode(type, key);
    if (declared)
      return (
        ts.isArrayTypeNode(declared) || (ts.isTypeReferenceNode(declared) && declared.typeName.getText() === 'Array')
      );
    const cls = this.classDeclaration(type);
    const value = cls && this.fieldDeclaration(cls, key)?.value;
    return !!value && ts.isArrayLiteralExpression(value);
  }

  // The declared type of a field. It must cover every other type that the
  // checked code gives the field, since the field may hold any of them.
  fieldTypeNode(type: ClassRef, key: string): ts.TypeNode | undefined {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const declared = this.initialTypeNode(type, key);
    const problem = this.disagreement(cls, key, declared);
    if (problem) throw new Error(problem);
    return declared;
  }

  private disagreement(cls: ts.ClassDeclaration, key: string, declared: ts.TypeNode | undefined) {
    const id = cls.getSourceFile().fileName + ' ' + cls.pos + ' ' + key;
    if (this.problems.has(id)) return this.problems.get(id);
    const problem = this.consult(() => this.findDisagreement(cls, key, declared));
    if (!this.resolving.size) this.problems.set(id, problem);
    return problem;
  }

  // `members` are the types that the field may hold, if a contract or an array literal says it instead of a comment.
  private findDisagreement(
    cls: ts.ClassDeclaration,
    key: string,
    declared: ts.TypeNode | undefined,
    members = declared && unionMembers(declared),
  ) {
    for (const place of this.places(cls, key)) {
      const { node, object } = place;
      const held = this.mayHold(object, cls);
      // A contract can state the container of a field whose type the analysis does not know, such as TypedArray.
      const type = held === false || (members && !declared) ? undefined : placeType(node);
      const at = held === 'unknown' ? this.resolveReceiver(node, object as ts.Expression) : '';
      if (type) {
        if (declared && !this.covers(declared, type))
          return (
            `Field ${key} is declared as ${declared.getText()} and also as ${type.getText()}. ` +
            (at || 'Declare one type')
          );
        // A plain number is what a field without a type holds.
        if (!declared && type.kind !== ts.SyntaxKind.NumberKeyword)
          return (
            `Field ${key} is declared as ${type.getText()} outside the top level of the constructor of its class. ` +
            (at || 'Declare the type there or on a class field')
          );
      }
    }
    if (!members) return;
    const field = `Field ${key} is ${declared ? 'declared as ' + declared.getText() : 'an array'} but`;
    const elements = members.flatMap((type) => (typeof type === 'string' ? [] : (elementType(type) ?? [])));
    for (const { text, origins } of this.held(cls, key)) {
      // Without a declared type, null says that there is no array yet.
      const clash = origins.find((origin) => this.clashes(members, origin) && (declared ?? !absentOnly(origin)));
      if (clash)
        return (
          `${field} holds ${text}, which ` +
          (clash.types || absentOnly(clash) || !this.namesClass(members)
            ? 'has another type. Declare one type'
            : 'is not an instance of that class. Store one made with new. If plain objects are meant, declare an interface')
        );
    }
    for (const { text, origins } of elements.length ? this.held(cls, elementsOf(key)) : [])
      if (origins.some((origin) => elements.every((type) => this.clashes(unionMembers(type), origin))))
        return `${field} has the element ${text}, which has another type. Declare one type`;
  }

  // The values that the checked code stores in a field of a class. A store through an unknown receiver is assumed to
  // fit, since `data.color = this.color.getHex()` commonly fills a plain object.
  private held(cls: ts.ClassDeclaration, key: string) {
    return this.places(cls, key)
      .filter(({ object }) => this.mayHold(object, cls) === true)
      .map((place) => {
        const value = placeValue(place);
        const target = place.pattern ? this.evident(place.node as ts.Expression, true) : [];
        const origins = value ? this.origins(value) : target;
        if (value) origins.push(...this.absent(value, origins));
        return { value, origins, text: value?.getText() ?? 'what a pattern or a loop assigns' };
      });
  }

  private places(cls: ts.ClassDeclaration, key: string) {
    const files = new Set([...this.lineage(cls).map((c) => c.getSourceFile()), ...this.roots]);
    return [...files].flatMap((file) => placesOf(file).get(key) ?? []);
  }

  // How to settle that the class of a receiver is unknown.
  private resolveReceiver(node: ts.Node, object: ts.Expression) {
    const file = node.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    const name = object.getText();
    return (
      `The assignment to ${node.getText()} in line ${line + 1} may reach this field, because the class of ${name} is unknown. ` +
      (name === 'this' ? 'Use an arrow function here' : `Declare the type of ${name} with a class that can be found`)
    );
  }

  // Whether an object may be an instance of `cls` or share its fields. A class
  // stands for its instances.
  private mayHold(object: TypedPlace['object'], cls: ts.ClassDeclaration): boolean | 'unknown' {
    if (ts.isClassLike(object)) return this.related(object, cls);
    const classes = this.classesOf(object);
    return classes ? classes.some((c) => this.related(c, cls)) : 'unknown';
  }

  private related(other: ts.ClassLikeDeclaration, cls: ts.ClassDeclaration) {
    return this.lineage(cls).includes(other) || this.mayDerive(other, cls);
  }

  // The classes of which an object may be an instance, without their derived
  // classes, or undefined if they are unknown.
  private classesOf(object: ts.Expression): ts.ClassLikeDeclaration[] | undefined {
    const all: ts.ClassLikeDeclaration[] = [];
    for (const { types, cls, literal, inferred } of this.origins(object)) {
      const found = inferred ? undefined : cls ? [cls] : types ? this.typeClasses(types) : literal && [];
      if (!found) return;
      all.push(...found);
    }
    return all;
  }

  private typeClasses(types: Member[]): ts.ClassLikeDeclaration[] | undefined {
    const all: ts.ClassLikeDeclaration[] = [];
    for (const member of types) {
      const kind = this.kindOf(member);
      if (!kind) return;
      if (typeof kind !== 'string') all.push(kind);
    }
    return all;
  }

  // The class that a type names, or the kind of value it holds, if it is known.
  private kindOf(type: Member): ts.ClassDeclaration | string | undefined {
    if (typeof type === 'string') return type;
    if (jsdocNumericName(type)) return 'number';
    const kind = literalKinds.get(ts.isLiteralTypeNode(type) ? type.literal.kind : type.kind);
    if (kind) return kind;
    if (elementType(type)) return 'Array';
    // A type that TypeScript inferred has no parent, and the file need not know its name.
    if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) || !type.parent) return;
    return this.kindOfName({ file: type.getSourceFile(), name: type.typeName.text });
  }

  private kindOfName(ref: ClassRef): ts.ClassDeclaration | string | undefined {
    if (this.bound(ref) || typedef(ref)) return;
    const cls = this.known(() => this.classDeclaration(ref));
    // Any object of its shape may stand for an interface.
    if (cls) return ts.getJSDocTags(cls).some((t) => t.tagName.text === 'structural') ? undefined : cls;
    return this.imported(ref) ? undefined : builtin(ref.name);
  }

  // The class or function that a name denotes, or undefined if its module
  // cannot be read or may replace it.
  private known<T>(find: () => T): T | undefined {
    try {
      return find();
    } catch {
      return;
    }
  }

  private namesClass(types: Member[]) {
    return types.some((type) => typeof this.kindOf(type) === 'object');
  }

  // Whether the declared type or the class of a value is certainly outside the
  // declared type of its field. A literal is no instance of a class, even if it
  // has the same members.
  private clashes(declared: Member[], { types, cls, literal }: Origin): boolean {
    const kinds = declared.map((m) => this.kindOf(m));
    if (!kinds.every(Boolean)) return false;
    const outside = (kind: ts.ClassLikeDeclaration | string | undefined) =>
      !!kind &&
      !kinds.some((k) =>
        typeof k === 'string' || typeof kind === 'string' ? k === kind : this.related(kind, k as ts.ClassDeclaration),
      );
    if (cls) return outside(cls);
    const refused = (kind: ts.ClassDeclaration | string | undefined, value: Member | ts.Expression) =>
      outside(kind) || (kinds.includes(kind) && !declared.some((m, i) => kinds[i] === kind && admits(m, value)));
    const element = (type: Member) => (typeof type === 'string' ? undefined : elementType(type));
    const elements = declared.map(element).filter((type) => !!type);
    const misplaced = (items: Origin[]) =>
      elements.length > 0 && items.some((item) => elements.every((e) => this.clashes(unionMembers(e), item)));
    if (literal)
      return (
        refused(literalKind(literal) ?? 'object', literal) ||
        (ts.isArrayLiteralExpression(literal) && literal.elements.some((e) => misplaced(this.origins(e))))
      );
    return certain(types ?? []).some((type) => {
      const own = element(type);
      return refused(this.kindOf(type), type) || (!!own && misplaced([{ types: unionMembers(own) }]));
    });
  }

  // Whether a type names a number.
  private numeric(type: Member, members?: 'every' | 'some', seen?: readonly ts.Node[]): boolean {
    if (typeof type === 'string') return false;
    const kind = this.kindOf(type);
    if (kind) return kind === 'number';
    if (!ts.isTypeReferenceNode(type) || type.typeArguments) return false;
    const ref = namedType(type);
    return !!ref && this.numericName(ref, members, seen);
  }

  // Whether a value of a named type may be a number.
  mayBeNumber(ref: ClassRef) {
    if (ref.record || ref.element) return false;
    const kind = this.kindOfName(ref);
    return kind ? kind === 'number' : !ref.generic && this.numericName(ref, 'some');
  }

  private numericName(ref: ClassRef, members: 'every' | 'some' = 'every', seen: readonly ts.Node[] = []): boolean {
    if ((ref.name === 'Object' && !this.bound(ref)) || ref.name === 'Function' || this.classDeclaration(ref))
      return false;
    const alias = typedef(ref);
    if (
      !alias ||
      (ts.isJSDocTypedefTag(alias) && alias.typeExpression && !ts.isJSDocTypeLiteral(alias.typeExpression))
    ) {
      const target = alias && (alias as ts.JSDocTypedefTag).typeExpression;
      const inner = target && !ts.isJSDocTypeLiteral(target) ? target.type : undefined;
      if (!inner || /\bimport\s*\(/.test(inner.getText()))
        return members === 'some' || this.shownNumber(ref, inner, seen);
      return !seen.includes(inner) && unionMembers(inner)[members]((m) => this.numeric(m, members, [...seen, inner]));
    }
    return false;
  }

  // Whether a name that is no class and no type of its file is a numeric constant or a numeric type. A module that the
  // file imports can show that, also if it is another name that the file imports from there.
  private shownNumber({ file, name }: ClassRef, type: ts.TypeNode | undefined, seen: readonly ts.Node[]): boolean {
    const shows = (module: ts.Expression, exported: string) => {
      if (!ts.isStringLiteral(module) || !relativeModule.test(module.text)) return false;
      const path = resolve(dirname(file.fileName), module.text);
      if (this.known(() => this.exportedNumber(path, exported, new Set([file.fileName])))) return true;
      const target = this.known(() => this.load(path));
      return (
        !!target &&
        !!typedef({ file: target, name: exported }) &&
        this.numericName({ file: target, name: exported }, 'every', seen)
      );
    };
    return this.consult(() => {
      if (type) {
        const { argument, qualifier } = ts.isImportTypeNode(type) ? type : {};
        const module = argument && ts.isLiteralTypeNode(argument) ? argument.literal : undefined;
        return !!module && !!qualifier && shows(module as ts.Expression, qualifier.getText());
      }
      if (this.known(() => this.moduleNumber(file, name, new Set([file.fileName]), new Set()))) return true;
      if (file.statements.some((s) => isEnumValue(s) && (s as ts.ModuleDeclaration).name.text === name)) return true;
      const imports = [...file.statements.filter(ts.isImportDeclaration), ...importTags(file)].map((node) => {
        const bindings = node.importClause?.namedBindings;
        const names = bindings && ts.isNamedImports(bindings) ? [...bindings.elements] : [];
        return { module: node.moduleSpecifier, item: names.find((item) => item.name.text === name) };
      });
      const own = imports.find(({ item }) => item);
      if (own) return shows(own.module, (own.item!.propertyName ?? own.item!.name).text);
      return (
        !this.imported({ file, name }) &&
        !this.bound({ file, name }) &&
        imports.some(({ module }) => shows(module, name))
      );
    });
  }

  // What TypeScript finds out about a value, or about the one that a pattern or a loop assigns to a target. It knows
  // the names of the file, so this says nothing about an object with a named type.
  private evident(node: ts.Expression, target = false): Origin[] {
    const type = this.checked?.typeOf(node, target);
    if (!type) return [{}];
    return unionMembers(type).map((member) => {
      if (typeof member !== 'string' && ts.isTypeLiteralNode(member) && member.members.length)
        return { literal: ts.factory.createObjectLiteralExpression() };
      return this.kindOf(member) ? { types: [member] } : {};
    });
  }

  // Where the values that an expression may produce come from.
  private origins(node: ts.Expression, seen?: ReadonlySet<ts.Node>): Origin[] {
    const sources = this.sourcesOf(node, seen);
    if (ts.isIdentifier(node) && sources.some(({ types }) => types)) {
      // A check of a variable may leave only literals, as in `if (mode === 'a') this.mode = mode`.
      const shown = this.evident(node);
      if (shown.every(({ types }) => types?.every(isLiteralType))) return shown;
    }
    return sources.flatMap((origin) => {
      const { types, cls, literal } = origin;
      if (!types) {
        if (cls || literal) return origin;
        // A field without a declared type may be set elsewhere before it is read.
        const field = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
        return this.evident(node).map((own) => ({ ...(field && absentOnly(own) ? {} : own), inferred: true }));
      }
      if (types.every((type) => this.kindOf(type))) return origin;
      return [origin, ...this.evident(node).filter((own) => own.types ?? own.literal)];
    });
  }

  // The null and undefined of a declared type that a stored value may still be. A check may have excluded them, which
  // TypeScript knows, unless the type has a name of another file.
  private absent(value: ts.Expression, origins: Origin[]): Origin[] {
    const nothing = origins.flatMap(({ types }) => types?.filter((type) => typeof type === 'string') ?? []);
    if (!nothing.length) return [];
    const found = this.evident(value);
    if (found.every((own) => own.types ?? own.literal)) return found.filter(absentOnly);
    const parent = ts.isIdentifier(value) ? bindingOf(value)?.parent : undefined;
    const direct = !arms(value) && (!parent || ts.isParameter(parent)) && !usedElsewhere(value);
    return direct ? nothing.map((type) => ({ types: [type] })) : [];
  }

  // `seen` stops at a value that depends on itself.
  private sourcesOf(node: ts.Expression, givenSeen: ReadonlySet<ts.Node> = new Set()): Origin[] {
    let seen = givenSeen;
    const cast = castType(node);
    if (cast && !anyType(cast)) return [typed(cast)];
    if (seen.has(node)) return [{}];
    seen = new Set([...seen, node]);
    if (ts.isParenthesizedExpression(node)) return this.origins(node.expression, seen);
    const [first, ...more] = arms(node) ?? [];
    if (first) {
      const sources = this.origins(first, seen);
      const operator = ts.isBinaryExpression(node) && more.length ? node.operatorToken.getText() : '';
      return [...(operator ? this.passed(sources, operator) : sources), ...more.flatMap((n) => this.origins(n, seen))];
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      const cls = instanceClass(node);
      const member = cls && ts.findAncestor(node, ts.isClassElement);
      if (!member) return [{}];
      // In a static member, `this` is the class itself.
      return isStaticMember(member) || ts.isClassStaticBlockDeclaration(member) ? [{ literal: node }] : [{ cls }];
    }
    if (ts.isIdentifier(node)) return this.nameOrigins(node, seen);
    if (ts.isNewExpression(node)) return [this.created(node)];
    if (ts.isCallExpression(node)) return this.callOrigins(node, seen);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return this.fieldOrigins(node, seen);
    if (ts.isBinaryExpression(node) && /^\+=?$/.test(node.operatorToken.getText())) {
      const kinds = [node.left, node.right]
        .flatMap((side) => this.origins(side, seen))
        .flatMap(({ types, literal }) =>
          types ? types.map((type) => this.kindOf(type)) : [literal && literalKind(literal)],
        );
      const sum = kinds.includes('string')
        ? syntax.StringKeyword
        : kinds.every((kind) => ['number', 'boolean', 'null', 'undefined'].includes(kind as string)) &&
          syntax.NumberKeyword;
      if (sum) return [{ types: [keyword(sum)] }];
    }
    return [notNumber(node) || ts.isNumericLiteral(node) || divides(node) ? { literal: node } : {}];
  }

  // The values of the left side that a logical operator lets through.
  private passed(sources: Origin[], operator: string): Origin[] {
    const passes = (kind: ts.ClassLikeDeclaration | string | undefined) =>
      operator === '&&'
        ? !kind || (typeof kind === 'string' && primitive.has(kind))
        : kind !== 'null' && kind !== 'undefined';
    return sources.flatMap((source) => {
      if (source.cls) return operator === '&&' ? [] : source;
      if (source.literal) return passes(literalKind(source.literal)) ? source : [];
      const types = source.types?.filter((type) => passes(this.kindOf(type)));
      return types && !types.length ? [] : { ...source, types };
    });
  }

  // Values that a name or a field held at some time, in no known order. Only a
  // declared type or a class tells what it may still hold.
  private earlier(values: ts.Expression[], seen: ReadonlySet<ts.Node>) {
    return this.unordered(values.flatMap((value) => this.origins(value, seen)));
  }

  private unordered(sources: Origin[]) {
    return sources
      .filter(({ literal }) => !literal || !isAbsent(literal))
      .map((source) => (source.literal && !ts.isNewExpression(source.literal) ? {} : source));
  }

  private nameOrigins(node: ts.Identifier, seen: ReadonlySet<ts.Node>): Origin[] {
    const names = bindingsOf(node);
    if (!names.length) return [isAbsent(node) ? { literal: node } : {}];
    const sources = names.flatMap((name) => this.declarationOrigins(name, node, seen));
    // A `var` that is declared again holds the value of either declaration.
    return names.length > 1 ? [{}, ...this.unordered(sources)] : sources;
  }

  private declarationOrigins(name: ts.Identifier, node: ts.Identifier, seen: ReadonlySet<ts.Node>): Origin[] {
    const { parent } = name;
    if (ts.isClassLike(parent) && !moduleWrites(name.getSourceFile()).bindings.has(name.text))
      return [{ literal: node }];
    if (!(ts.isParameter(parent) || ts.isVariableDeclaration(parent)) || parent.name !== name) return [{}];
    const type = ts.getJSDocType(parent);
    if (type) {
      // A default takes the place of undefined.
      const types = unionMembers(type).filter((member) => member !== 'undefined' || !parent.initializer);
      const optional = ts.isParameter(parent) && ts.getJSDocParameterTags(parent).some((tag) => tag.isBracketed);
      if (optional && !parent.initializer) types.push('undefined');
      return [ts.isVariableDeclaration(parent) ? typed(type) : { types }];
    }
    rejectLostValueType(name);
    const initial = parent.initializer ? [parent.initializer] : [];
    const later = reassigned(name);
    if (later) return [{}, ...this.earlier([...initial, ...later], seen)];
    const sources = initial.flatMap((value) => this.origins(value, seen));
    // An argument may take the place of a default.
    return ts.isParameter(parent) || !initial.length ? [{}, ...sources] : sources;
  }

  private created(node: ts.NewExpression): Origin {
    const expression = unwrapped(node.expression);
    let cls: ts.ClassLikeDeclaration | undefined;
    if (ts.isClassExpression(expression)) cls = expression;
    else if (ts.isIdentifier(expression)) {
      const { text } = expression;
      if (renames(expression)) return {};
      const binding = bindingOf(expression);
      if (!binding) return builtin(text) ? { literal: node } : {};
      const file = node.getSourceFile();
      const { parent } = binding;
      const value = ts.isVariableDeclaration(parent) && parent.initializer ? unwrapped(parent.initializer) : parent;
      if (ts.isClassLike(value) && !moduleWrites(file).bindings.has(text)) cls = value;
      else if (ts.findAncestor(binding, (n) => ts.isFunctionLike(n) || ts.isBlock(n))) return {};
      else cls = this.known(() => this.declaration({ file, name: text }, ts.isClassDeclaration));
    }
    const itself = (c: ts.ClassLikeDeclaration) => {
      const constructor = c.members.find(ts.isConstructorDeclaration);
      return !constructor?.body || returnsInstance(c as ts.ClassDeclaration, constructor);
    };
    return cls && this.lineage(cls).every(itself) ? { cls } : {};
  }

  // The declared result of a function of the module or of a method.
  private callOrigins(node: ts.CallExpression, seen: ReadonlySet<ts.Node>): Origin[] {
    const callee = unwrapped(node.expression);
    let found: ts.SignatureDeclaration[] | undefined;
    if (ts.isIdentifier(callee)) {
      const name = bindingOf(callee);
      const parent = name?.parent;
      if (parent && ts.isFunctionDeclaration(parent)) found = [parent];
      else if (
        parent &&
        ts.isVariableDeclaration(parent) &&
        parent.initializer &&
        ts.isFunctionLike(parent.initializer)
      )
        found = [parent.initializer];
      else if (parent && (ts.isImportSpecifier(parent) || ts.isImportClause(parent))) {
        const fn = this.known(() =>
          this.declaration({ file: node.getSourceFile(), name: callee.text }, ts.isFunctionDeclaration),
        );
        found = fn && [fn];
      }
    } else if (ts.isPropertyAccessExpression(callee)) found = this.members(callee.expression, callee.name.text, seen);
    if (!found?.length) return [{}];
    return found.map((fn) => this.resultOrigin(fn));
  }

  private resultOrigin(fn: ts.SignatureDeclaration): Origin {
    // The result is a promise or a generator.
    if (
      ts.getCombinedModifierFlags(fn as ts.Declaration) & ts.ModifierFlags.Async ||
      (fn as ts.MethodDeclaration).asteriskToken
    )
      return {};
    const type = ts.getJSDocReturnType(fn) ?? ts.getJSDocType(fn);
    const lost = type ? undefined : lostSignature(fn);
    if (lost) throw new Error(lost);
    return type ? typed(type) : {};
  }

  // The methods or getters of a name that an object may have.
  private members(object: ts.Expression, key: string, seen: ReadonlySet<ts.Node>) {
    const owners = this.owners(object, seen);
    return owners?.flatMap((owner) => {
      for (const cls of this.lineage(owner))
        for (const m of cls.members)
          if (m.name && !isStaticMember(m) && memberKey(m.name) === key)
            return ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) ? [m] : [];
      return [];
    });
  }

  private owners(object: ts.Expression, seen: ReadonlySet<ts.Node>) {
    const all: ts.ClassLikeDeclaration[] = [];
    for (const { types, cls, inferred } of this.origins(object, seen)) {
      const found = inferred ? undefined : cls ? [cls] : types && this.typeClasses(types);
      if (!found) return;
      all.push(...found);
    }
    return all;
  }

  // The fields whose types are being found, and what is known without them.
  private resolving = new Set<string>();
  private fields = new Map<string, Origin[]>();
  private problems = new Map<string, string | undefined>();
  private fieldOrigins(
    node: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    seen: ReadonlySet<ts.Node>,
  ): Origin[] {
    const key = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
    if (key === undefined)
      return this.origins(node.expression, seen).flatMap(({ types }) =>
        (types ?? ['null' as const]).map((type) => {
          const element = typeof type === 'string' ? undefined : elementType(type);
          // TypeScript reads `Array<number, string>` as an array of numbers.
          const tuple =
            typeof type !== 'string' && ts.isTypeReferenceNode(type) && (type.typeArguments?.length ?? 0) > 1;
          if (tuple && this.kindOf(type) === 'Array') return { types: [], inferred: true };
          return element ? typed(element) : {};
        }),
      );
    const owners = this.owners(node.expression, seen);
    if (!owners?.length) return [{}];
    const getters = this.members(node.expression, key, seen)!.filter(ts.isGetAccessorDeclaration);
    if (getters.length) return getters.map((getter) => this.resultOrigin(getter));
    return owners.flatMap((owner) => this.declaredOrigins(owner, key));
  }

  private declaredOrigins(owner: ts.ClassLikeDeclaration, key: string): Origin[] {
    if (!ts.isClassDeclaration(owner) || !owner.name || owner.parent !== owner.getSourceFile()) return [{}];
    const ref = { file: owner.getSourceFile(), name: owner.name.text };
    const id = ref.file.fileName + ' ' + ref.name + ' ' + key;
    const cached = this.fields.get(id);
    if (cached) return cached;
    // A field that is needed to find itself is unknown.
    // ponytail: so is one behind more than two others, which bounds the search. Declare its type to go further.
    if (this.resolving.has(id) || this.resolving.size > 2) return [{}];
    this.resolving.add(id);
    try {
      const found = this.findOrigins(owner, ref, key);
      if (this.resolving.size === 1) this.fields.set(id, found);
      return found;
    } finally {
      this.resolving.delete(id);
    }
  }

  private findOrigins(owner: ts.ClassDeclaration, ref: ClassRef, key: string): Origin[] {
    const type = this.initialTypeNode(ref, key);
    if (type) return [this.disagreement(owner, key, type) ? {} : typed(type)];
    const places = this.places(owner, key).filter(({ object }) => this.mayHold(object, owner) !== false);
    const values = places.filter(({ node }) => !ts.isPropertyDeclaration(node) || node.initializer).map(placeValue);
    const known = values.filter((value) => !!value);
    const unseen = !known.length || known.length < values.length || this.stored(ref, key).includes('unseen');
    return [...(unseen ? [{}] : []), ...this.earlier(known, new Set())];
  }

  private mayDerive(from: ts.ClassLikeDeclaration, cls: ts.ClassDeclaration) {
    const classes = this.lineage(from);
    if (classes.includes(cls)) return true;
    const last = classes.at(-1)!;
    const base = last.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
    // A parameter or a local alias may denote this class. A global or a class of a package does not.
    let root = base;
    while (root && ts.isPropertyAccessExpression(root)) root = root.expression;
    return !!root && !(ts.isIdentifier(root) && foreignName(last.getSourceFile(), root.text));
  }

  // A class and those of its base classes that can be found, most derived first.
  private lineage(cls: ts.ClassLikeDeclaration) {
    const classes: ts.ClassLikeDeclaration[] = [cls];
    for (;;) {
      const base = this.base(classes.at(-1)!);
      const next = base && this.known(() => this.classDeclaration(base));
      if (!next || classes.includes(next)) return classes;
      classes.push(next);
    }
  }

  // Whether every value of `type` is also a value of `declared`.
  private covers(declared: ts.TypeNode, type: ts.TypeNode): boolean {
    const same = (a: Member, b: Member): boolean => {
      if (typeof a === 'string' || typeof b === 'string') return a === b;
      // One spelling means one thing in a file, also if its module cannot be loaded.
      if (a.getSourceFile() === b.getSourceFile() && a.getText() === b.getText()) return true;
      const [x, y] = [elementType(a), elementType(b)];
      return x && y ? this.covers(x, y) && this.covers(y, x) : this.sameDeclaredType(a, b);
    };
    const members = unionMembers(declared);
    return unionMembers(type).every((t) => members.some((d) => same(d, t)));
  }

  // The type that a class field or the top level of a constructor declares. It
  // holds for every class derived from the one that declares it, also where a
  // derived class assigns the field without a type.
  private initialTypeNode(type: ClassRef, key: string): ts.TypeNode | undefined {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const own = this.ownTypeNode(cls, key);
    const base = this.base(cls);
    const inherited = base && this.initialTypeNode(base, key);
    if (own && inherited && !this.sameDeclaredType(own, inherited))
      throw new Error(
        `Field ${key} is declared as ${own.getText()} in ${type.name} and as ${inherited.getText()} in a base class. ` +
          'Declare one type',
      );
    return own ?? inherited;
  }

  private sameDeclaredType(a: ts.TypeNode, b: ts.TypeNode) {
    const [x, y] = [namedType(a), namedType(b)];
    if (x && y && !x.element && !x.generic && !y.element && !y.generic) return this.sameType(x, y);
    const spelling = (type: ts.TypeNode) => type.getText().replaceAll(/\s/g, '').replaceAll('"', "'");
    return spelling(a) === spelling(b);
  }

  private ownTypeNode(cls: ts.ClassLikeDeclaration, key: string): ts.TypeNode | undefined {
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && !isStaticMember(m) && memberKey(m.name) === key) {
        const type = declaredType(m);
        if (type) return type;
      }
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const s of m.body?.statements ?? []) {
        if (
          ts.isExpressionStatement(s) &&
          ts.isCallExpression(s.expression) &&
          s.expression.expression.getText() === 'Object.defineProperties' &&
          !s.expression.questionDotToken &&
          s.expression.arguments.length === 2 &&
          s.expression.arguments[0]?.kind === ts.SyntaxKind.ThisKeyword
        ) {
          const fields = s.expression.arguments[1]!;
          if (!ts.isObjectLiteralExpression(fields)) continue;
          const descriptors = fields.properties.filter((p) => p.name && ts.isIdentifier(p.name) && p.name.text === key);
          if (!descriptors.length) continue;
          const entry = descriptors[0]!;
          if (
            !ts.isPropertyAssignment(entry) ||
            !ts.isObjectLiteralExpression(entry.initializer) ||
            descriptors.length !== 1 ||
            fields.properties.some((p) => !p.name || !ts.isIdentifier(p.name)) ||
            !entry.initializer.properties.every(
              (p) =>
                ts.isPropertyAssignment(p) &&
                ts.isIdentifier(p.name) &&
                ['value', 'configurable', 'enumerable', 'writable'].includes(p.name.text),
            ) ||
            entry.initializer.properties.filter((p) => p.name?.getText() === 'value').length !== 1
          )
            throw new Error('Expected an unambiguous data descriptor for ' + key);
          return declaredType(entry);
        }
        if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression) || !isOwnField(s.expression.left, key))
          continue;
        const type = declaredType(s);
        if (type) return type;
      }
    }
  }
}

function numericExpression(node: ts.Expression | undefined): string {
  if (!node) throw new Error('Expected a closed numeric import');
  if (ts.isNumericLiteral(node)) return node.getText();
  if (ts.isPropertyAccessExpression(node) && node.getText() === 'Math.PI') return String(Math.PI);
  if (ts.isParenthesizedExpression(node)) return numericExpression(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
    return '(-' + numericExpression(node.operand) + ')';
  if (ts.isBinaryExpression(node) && ['+', '-', '*', '/'].includes(node.operatorToken.getText()))
    return (
      '(' +
      numericExpression(node.left) +
      ' ' +
      node.operatorToken.getText() +
      ' ' +
      numericExpression(node.right) +
      ')'
    );
  throw new Error('Expected a closed numeric import');
}

// Entry contracts observe parameters after default evaluation. Restrict
// defaults to effect-free values: literals, or arithmetic over literals and
// numeric parameters to the left. Parameters bind left to right, so a later
// one is still uninitialized when the default runs.
export function scalarDefault(p: ts.ParameterDeclaration) {
  const value = p.initializer;
  if (!value) return false;
  const numeric = (q: ts.ParameterDeclaration) =>
    ts.getJSDocType(q)?.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(ts.getJSDocType(q));
  if (!numeric(p))
    return (
      ts.getJSDocType(p)?.kind === ts.SyntaxKind.BooleanKeyword &&
      (value.kind === ts.SyntaxKind.TrueKeyword || value.kind === ts.SyntaxKind.FalseKeyword)
    );
  const all = p.parent.parameters;
  const earlier = all.slice(0, all.indexOf(p));
  const arithmetic = (n: ts.Expression): boolean =>
    ts.isNumericLiteral(n) ||
    (ts.isIdentifier(n) && earlier.some((q) => !q.dotDotDotToken && q.name.getText() === n.text && numeric(q))) ||
    (ts.isParenthesizedExpression(n) && arithmetic(n.expression)) ||
    (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && arithmetic(n.operand)) ||
    (ts.isBinaryExpression(n) &&
      ['+', '-', '*', '/'].includes(n.operatorToken.getText()) &&
      arithmetic(n.left) &&
      arithmetic(n.right));
  return arithmetic(value);
}

// Recognize a setter whose trailing argument falls back to a field when
// omitted: `if (z === undefined) z = this.z;`. Only fold the guard for
// missing arguments when the fallback is a stable field.
export function overloadDefault(target: ts.MethodDeclaration, id: string) {
  const first = target.body?.statements[0];
  if (!first || !ts.isIfStatement(first) || first.elseStatement) return;
  const test = first.expression,
    stmt = first.thenStatement;
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    test.left.getText() !== id ||
    test.right.getText() !== 'undefined' ||
    !ts.isExpressionStatement(stmt)
  )
    return;
  const assign = stmt.expression;
  if (
    ts.isBinaryExpression(assign) &&
    assign.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    assign.left.getText() === id &&
    ts.isPropertyAccessExpression(assign.right) &&
    assign.right.expression.kind === ts.SyntaxKind.ThisKeyword &&
    !assign.right.questionDotToken &&
    !ts.getJSDocTags(target).some((t) => t.tagName.text === 'requires')
  )
    return assign.right;
}
