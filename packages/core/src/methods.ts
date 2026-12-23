import { jsdocNumericName, lostSignature, rejectLostType } from './jsdoc-numeric.js';
import {
  bindingName,
  mayWrite,
  memberKey,
  moduleWrites,
  instanceClass,
  returnsOnly,
  storing,
  type Stored,
} from './module-writes.js';
import { declaredType, stringFields } from './string-tokens.js';
import { extensionOf, javascriptFile } from './extensions.js';
import { nullableDomain } from './null-guard.js';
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

export const hasContractTag = (node: ts.Node) =>
  /@(?:requires|ensures|invariant|snapshot|reads|writes|preserves)\b/.test(node.getFullText());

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
  // moduleWrites rejects local Symbol bindings. The well-known iterator
  // symbol cannot equal the string name of a method or accessor.
  const key = name.expression;
  return (
    ts.isPropertyAccessExpression(key) &&
    !key.questionDotToken &&
    ts.isIdentifier(key.expression) &&
    key.expression.text === 'Symbol' &&
    key.name.text === 'iterator'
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

function unwrapped(node: ts.Expression) {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

// Whether an expression is the member `key` of the receiver, however it is spelled.
function isOwnField(node: ts.Expression, key: string) {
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
  node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined');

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

// Where a file may state the type of a field: a class field, an assignment, a
// bare `this.key;` or an entry of a property list. `object` holds the field.
type TypedPlace = { node: ts.Node; object: ts.Expression | ts.ClassLikeDeclaration };
const typedPlaces = new WeakMap<ts.SourceFile, Map<string, TypedPlace[]>>();

function placesOf(file: ts.SourceFile) {
  const cached = typedPlaces.get(file);
  if (cached) return cached;
  const places = new Map<string, TypedPlace[]>();
  typedPlaces.set(file, places);
  const add = (name: string | undefined, node: ts.Node, object: TypedPlace['object']) => {
    if (name !== undefined) places.set(name, [...(places.get(name) ?? []), { node, object }]);
  };
  const access = (target: ts.Expression) => {
    const node = unwrapped(target);
    if (ts.isPropertyAccessExpression(node)) add(node.name.text, target, node.expression);
    else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      add(node.argumentExpression.text, target, node.expression);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && !isStaticMember(node)) add(memberKey(node.name), node, node.parent);
    if (modifies(node)) access(node.left);
    if (ts.isExpressionStatement(node)) access(node.expression);
    const call = ts.isCallExpression(node) && /^(?:Object|Reflect)\.(\w+)$/.exec(node.expression.getText())?.[1];
    if (ts.isCallExpression(node) && call) {
      const [object, ...rest] = node.arguments;
      if (call === 'defineProperty' && rest[0] && ts.isStringLiteralLike(rest[0])) add(rest[0].text, node, object!);
      if (call === 'defineProperties' || call === 'assign')
        for (const list of rest.filter(ts.isObjectLiteralExpression))
          for (const p of list.properties) if (p.name) add(memberKey(p.name), p, object!);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return places;
}

// The type that a comment gives the field at a place. The comment may precede
// any expression that starts there, or the whole statement.
function placeType(node: ts.Node): ts.TypeNode | undefined {
  const { parent } = node;
  // The comment before these is attached to the parent.
  const inner = ts.isExpressionStatement(parent) || (modifies(parent) && parent.left === node);
  const type = inner ? ts.getJSDocType(node) : declaredType(node);
  if (type) return type;
  if (inner || modifies(parent) || ts.isParenthesizedExpression(parent)) return placeType(parent);
}

// The members of a union, and the element type of an array type.
function unionMembers(type: ts.TypeNode): (ts.TypeNode | 'null')[] {
  if (ts.isParenthesizedTypeNode(type)) return unionMembers(type.type);
  if (ts.isUnionTypeNode(type)) return type.types.flatMap(unionMembers);
  if (ts.isJSDocNullableType(type)) return [...unionMembers(type.type), 'null'];
  return [type.getText() === 'null' ? 'null' : type];
}

function elementType(type: ts.TypeNode) {
  if (ts.isArrayTypeNode(type)) return type.elementType;
  if (ts.isTypeReferenceNode(type) && type.typeName.getText() === 'Array') return type.typeArguments?.[0];
}

// Any assignment, including one that computes the stored value, such as `+=`.
function modifies(node: ts.Node): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const { kind } = node.operatorToken;
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function assigns(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && storing.has(node.operatorToken.getText());
}

// The values an expression may produce: both arms of a conditional or a
// logical operator, and the value that an assignment stores.
function results(node: ts.Expression): ts.Expression[] {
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
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) return node.expression.text;
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ['from', 'of'].includes(node.expression.name.text) &&
    container.test(node.expression.expression.getText())
  )
    return node.expression.expression.getText();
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

const logical = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof']);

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

// Whether a name denotes a global or a member of a package wherever the file uses it.
function foreignName(file: ts.SourceFile, name: string) {
  const local = (node: ts.Node): boolean =>
    ts.isImportDeclaration(node) &&
    ts.isStringLiteral(node.moduleSpecifier) &&
    !node.moduleSpecifier.text.startsWith('.')
      ? false
      : (ts.isIdentifier(node) && node.text === name && bindingName(node)) || !!ts.forEachChild(node, local);
  return !local(file);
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

// `new source.constructor()` creates an object of the class of `source`.
const cloned = (node: ts.Expression) => ts.isPropertyAccessExpression(node) && node.name.text === 'constructor';

const declareClass = 'Declare the field with a class that can be found';

// Built-in containers whose length is data.
const container = /^(?:(?:Readonly)?Array|(?:Uint8Clamped|(?:Big)?(?:Ui|I)nt(?:8|16|32|64)|Float(?:32|64))Array)$/;

// The size of a built-in collection changes only when the collection does.
const holdsSize = (name: string, key: string) =>
  key === 'length' ? container.test(name) : key === 'size' && /^(?:Readonly)?(?:Map|Set)$/.test(name);

export class Methods {
  private files = new Map<string, ts.SourceFile>();

  constructor(private roots: ts.SourceFile[] = []) {}

  private load(path: string) {
    const cached = this.files.get(path);
    if (cached) return cached;
    const text = ts.sys.readFile(path);
    if (text === undefined) throw new Error('Cannot resolve method dependency ' + path);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    if ((source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length)
      throw new Error('Invalid JavaScript in ' + path);
    moduleWrites(source);
    this.files.set(path, source);
    return source;
  }

  // Every dependency file whose declarations may reach a projection.
  sources() {
    return this.files.values();
  }

  private declaration<T extends ts.ClassDeclaration | ts.FunctionDeclaration>(
    { file, name }: ClassRef,
    match: (s: ts.Statement) => s is T,
  ): T | undefined {
    const local = file.statements.filter(match).filter((c) => c.name?.text === name);
    if (local.length === 1) return stable(local[0]!);
    for (const node of file.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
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
  numericImport(id: ts.Identifier) {
    const file = id.getSourceFile();
    const binding = importedName(file, id.text);
    if (!binding) return;
    const method = ts.findAncestor(
      id,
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

  private classDeclaration(type: ClassRef) {
    if (type.record) return;
    let cls = this.declaration(type, ts.isClassDeclaration);
    if (!cls && /^\w+$/.test(type.name) && !this.bound(type)) {
      // A JSDoc-only type can name a class in a sibling module.
      const { fileName } = type.file;
      const path = [extensionOf(fileName), '.js', '.mjs', '.cjs', '.jsx']
        .map((extension) => resolve(dirname(fileName), type.name + extension))
        .find(ts.sys.fileExists);
      if (path) cls = this.declaration({ file: this.load(path), name: type.name }, ts.isClassDeclaration);
    }
    return cls;
  }

  invariants(type: ClassRef) {
    const cls = this.classDeclaration(type);
    if (!cls) return [];
    return ts
      .getJSDocTags(cls)
      .filter(
        (t) =>
          t.tagName.text === 'invariant' &&
          !(typeof t.comment === 'string' && t.comment.startsWith('boundedSequence(')),
      );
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

  // Whether the class itself declares the string field.
  ownString(type: ClassRef, field: string) {
    const cls = this.classDeclaration(type);
    return !!cls && stringFields(cls).has(field);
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
    rejectLostType(fn);
    return { fn, body: stmt.expression };
  }

  method(type: ClassRef, name: string) {
    const cls = this.resolve(type);
    const m = cls.members.find(
      (member) => member.name && ts.isIdentifier(member.name) && member.name.text === name && !isStaticMember(member),
    );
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
    this.checkMember(cls, m);
    return m;
  }

  // The classes an instance is built from, most derived first. The whole chain
  // must be known: a base class can add accessors and replace methods.
  private *chain(cls: ts.ClassDeclaration) {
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
    const visit = (other: ts.Node): ts.ClassLikeDeclaration | undefined => {
      if (
        ts.isClassLike(other) &&
        other !== cls &&
        other.heritageClauses?.some((c) => c.token === ts.SyntaxKind.ExtendsKeyword) &&
        other.members.some((m) => !isStaticMember(m) && match(m) && m.name && couldBe(m.name, key)) &&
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
      if (type && (type.generic || this.imported(type) || this.bound(type)))
        throw new Error('Cannot resolve ' + type.name + ', so ' + key + ' may be an accessor');
      this.undeclared(type, key);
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
          ? !this.accessor(type, key) && (!ts.isNewExpression(node) || !!this.classDeclaration(type))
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

  // A path that a projection reads by its spelling must be plain data. `sized`
  // says that a contract makes its last step the length of a container.
  plain(type: ClassRef | undefined, keys: readonly string[], strict = true, sized = false) {
    let holder: ClassRef | undefined;
    for (const [i, key] of keys.entries()) {
      if (this.accessor(type, key) && strict)
        throw new Error(
          'Accessor ' + (type?.name ?? '') + '.' + key + ' is unsupported in this specialized projection',
        );
      if (i && !(sized && i === keys.length - 1)) this.through(holder, keys[i - 1]!, key);
      const next: ClassRef | string | undefined = type && this.field(type, key);
      holder = type;
      type = typeof next === 'string' ? undefined : next;
    }
  }

  // The type of the object that a path of fields leads to, if it is known.
  holder(type: ClassRef | undefined, keys: readonly string[]) {
    for (const key of keys) {
      const next: ClassRef | string | undefined = type && this.field(type, key);
      type = typeof next === 'string' ? undefined : next;
    }
    return type;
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

  // A reference field is declared with a plain object type and holds whatever
  // object was last stored. A member of the same name on the class or a base
  // class could run code on a read or write, so the whole chain must be known.
  referenceField(type: ClassRef, key: string) {
    const node = this.fieldTypeNode(type, key);
    const declared = isNumberArray(node) ? undefined : fieldType(node);
    if (!declared || typeof declared === 'string' || declared.record || declared.element) return;
    if (this.accessor(type, key)) throw new Error('Reference field ' + key + ' may be an accessor');
    return declared;
  }

  // A field read as a number must not be declared as something else. A union
  // of names may list numeric constants, as in `@type {(Once|Repeat)}`. Such
  // names are taken to be numbers unless one of them is a class.
  checkNumber(type: ClassRef | undefined, key: string) {
    const node = type && this.fieldTypeNode(type, key);
    const names = (t: ts.TypeNode): boolean => {
      if (ts.isParenthesizedTypeNode(t)) return names(t.type);
      if (ts.isUnionTypeNode(t)) return t.types.every(names);
      const ref = namedType(t);
      return t.kind === ts.SyntaxKind.NumberKeyword || !!jsdocNumericName(t) || (!!ref && !this.classDeclaration(ref));
    };
    if (node && !names(node))
      throw new Error('Field ' + key + ' has the type ' + node.getText() + ', which is not modeled as a number');
    const cls = !node && type && this.classDeclaration(type);
    if (!cls) return;
    // Without a declared type, the values the class stores must not contradict it.
    const chain = [...this.chain(cls)];
    const values = chain.flatMap((c) => storedValues(c, key));
    for (const value of values) {
      const param = ts.isIdentifier(value) && enclosingParameter(value);
      const declared = param ? ts.getJSDocType(param) : undefined;
      if (notNumber(value) || (declared && !names(declared)))
        throw new Error('Field ' + key + ' holds ' + value.getText() + ', which is not a number. Declare its type');
    }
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

  // A layout contract states the container of a field. The class must not say
  // that the field holds another one: a store into it could round the value.
  checkContainer(type: ClassRef | undefined, key: string, expected: 'Array' | 'Float64Array' | 'typed') {
    if (!type || type.record || type.element) return;
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const declared = containerType(this.fieldTypeNode(type, key));
    const values = [...this.chain(cls)].flatMap((c) => storedValues(c, key)).flatMap(results);
    for (const found of [declared, ...values.map(containerOf)])
      if (found && (expected === 'typed' ? found === 'Array' : found !== expected))
        throw new Error(
          'Field ' +
            key +
            ' holds ' +
            found +
            ', but the contract needs ' +
            (expected === 'typed' ? 'a typed array' : expected),
        );
  }

  // Both names denote the same declaration, or the same undeclared host type.
  sameType(a: ClassRef, b: ClassRef) {
    const cls = this.classDeclaration(a);
    return cls === this.classDeclaration(b) && (!!cls || a.name === b.name);
  }

  // A field holds null or undefined only if its declaration says so.
  nullable(type: ClassRef, key: string) {
    return nullableDomain(this.fieldTypeNode(type, key));
  }

  // A field declared `@type {Array<number>}` is dense numeric storage.
  numberArray(type: ClassRef, key: string) {
    return isNumberArray(this.fieldTypeNode(type, key));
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
    for (const file of new Set([...this.lineage(cls).map((c) => c.getSourceFile()), ...this.roots]))
      for (const { node, object } of placesOf(file).get(key) ?? []) {
        const type = this.mayHold(object, cls) ? placeType(node) : undefined;
        if (!type) continue;
        if (declared && !this.covers(declared, type))
          return `Field ${key} is declared as ${declared.getText()} and also as ${type.getText()}. Declare one type`;
        // A plain number is what a field without a type holds.
        if (!declared && type.kind !== ts.SyntaxKind.NumberKeyword)
          return (
            `Field ${key} is declared as ${type.getText()} outside the top level of the constructor of its class. ` +
            'Declare the type there or on a class field'
          );
      }
  }

  // Whether an object may be an instance of `cls` or share its fields. A class
  // stands for its instances.
  private mayHold(object: TypedPlace['object'], cls: ts.ClassDeclaration) {
    const owner = ts.isClassLike(object) ? object : instanceClass(object);
    if (!owner) return true;
    const member = ts.isClassLike(object) ? undefined : ts.findAncestor(object, ts.isClassElement);
    if (member && (isStaticMember(member) || ts.isClassStaticBlockDeclaration(member))) return false;
    return this.lineage(cls).includes(owner) || this.mayDerive(owner, cls);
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
      const next = base && this.classDeclaration(base);
      if (!next || classes.includes(next)) return classes;
      classes.push(next);
    }
  }

  // Whether every value of `type` is also a value of `declared`.
  private covers(declared: ts.TypeNode, type: ts.TypeNode): boolean {
    const same = (a: ts.TypeNode | 'null', b: ts.TypeNode | 'null'): boolean => {
      if (a === 'null' || b === 'null') return a === b;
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

function hasNumericType(child: ts.Node): boolean {
  return (ts.isTypeNode(child) && !!jsdocNumericName(child)) || !!ts.forEachChild(child, hasNumericType);
}

function isFieldDeclaration(owner: ts.Node) {
  if (ts.isPropertyDeclaration(owner)) return true;
  const expr = ts.isExpressionStatement(owner) ? owner.expression : owner;
  if (
    !ts.isExpressionStatement(expr.parent) ||
    !ts.isBlock(expr.parent.parent) ||
    !ts.isConstructorDeclaration(expr.parent.parent.parent)
  )
    return false;
  if (ts.isCallExpression(expr))
    return (
      expr.expression.getText() === 'Object.defineProperty' &&
      expr.arguments[0]?.kind === ts.SyntaxKind.ThisKeyword &&
      expr.arguments.length === 3 &&
      ts.isStringLiteral(expr.arguments[1])
    );
  return (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(expr.left) &&
    expr.left.expression.kind === ts.SyntaxKind.ThisKeyword
  );
}

// Specialized projections replace ordinary JavaScript numeric values with
// other representations. Reject annotations they cannot carry through.
export function rejectNumericProjection(
  node: ts.Node,
  { allowParams, allowFloat64 }: { allowParams?: boolean; allowFloat64?: boolean } = {},
) {
  function visit(child: ts.Node): void {
    for (const tag of ts.getJSDocTags(child)) {
      if (allowParams && ts.isJSDocParameterTag(tag)) continue;
      // In a binary64 projection, spelling the default explicitly is exact.
      // Do not exempt nested annotations or other refinements.
      if (
        allowFloat64 &&
        ((ts.isJSDocTypeTag(tag) && isFieldDeclaration(tag.parent.parent)) ||
          (ts.isJSDocReturnTag(tag) && tag.parent.parent === node)) &&
        jsdocNumericName(tag.typeExpression?.type) === 'float64'
      )
        continue;
      if (hasNumericType(tag)) throw new Error('Numeric annotations are unsupported in this specialized projection');
    }
    ts.forEachChild(child, visit);
  }
  visit(node);
  if (ts.isMethodDeclaration(node) && ts.isClassDeclaration(node.parent))
    for (const member of node.parent.members) {
      if (ts.isPropertyDeclaration(member)) visit(member);
      if (ts.isConstructorDeclaration(member) && member.body) visit(member.body);
    }
}
