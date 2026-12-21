import { jsdocNumericName } from './jsdoc-numeric.js';
import { stringFields } from './string-tokens.js';
import { nullableDomain } from './null-guard.js';
import { dirname, resolve } from 'node:path';
import ts from 'typescript';

// Dispatch in isolated mode is static. A class is identified by its declaration,
// not by its spelling in the importing module. Never execute imported modules.
export type ClassRef = { file: ts.SourceFile; name: string; element?: ClassRef; record?: ReadonlySet<string> };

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
    return { file: type.getSourceFile(), name: type.typeName.text };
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
  return (
    ts.isClassDeclaration(node) &&
    inert(node) &&
    /@(?:requires|ensures|invariant|snapshot|reads|writes|preserves)\b/.test(node.getFullText())
  );
}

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
  // checkBindings rejects local Symbol bindings. The well-known iterator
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

function isStaticMember(member: ts.ClassElement) {
  return ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
}

// A computed key can replace a method even if its spelling differs. Only
// disjoint literal keys and the well-known iterator symbol are safe to skip.
export function methodConflict(cls: ts.ClassDeclaration, method: ts.MethodDeclaration) {
  return cls.members.find((other) => {
    const key = other.name;
    if (!key || other === method || isStaticMember(other)) return false;
    if (!ts.isComputedPropertyName(key)) return key.text === method.name.getText();
    if (ts.isStringLiteralLike(key.expression)) return key.expression.text === method.name.getText();
    return !iteratorKey(key);
  });
}

const relativeModule = /^\.\.?\/.*\.js$/;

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

export class Methods {
  private files = new Map<string, ts.SourceFile>();

  private load(path: string) {
    const cached = this.files.get(path);
    if (cached) return cached;
    const text = ts.sys.readFile(path);
    if (text === undefined) throw new Error('Cannot resolve method dependency ' + path);
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    if ((source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length)
      throw new Error('Invalid JavaScript in ' + path);
    checkBindings(source);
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
    if (local.length === 1) return local[0]!;
    for (const node of file.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      const path = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings) || !/^\.\.?\/.*\.js$/.test(path)) continue;
      const binding = bindings.elements.find((item) => item.name.text === name);
      if (!binding) continue;
      const source = this.load(resolve(dirname(file.fileName), path));
      const exported = (binding.propertyName ?? binding.name).text;
      const candidates = source.statements.filter(match).filter((c) => c.name?.text === exported);
      const cls = candidates[0];
      const direct =
        cls?.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        !cls.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
      const listed = source.statements.some(
        (s) =>
          ts.isExportDeclaration(s) &&
          !s.moduleSpecifier &&
          s.exportClause &&
          ts.isNamedExports(s.exportClause) &&
          s.exportClause.elements.some((e) => !e.propertyName && e.name.text === exported),
      );
      if (cls && candidates.length === 1 && (direct || listed)) return cls;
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
    if (!cls && /^\w+$/.test(type.name)) {
      // A JSDoc-only type can name a class in a sibling module.
      const path = resolve(dirname(type.file.fileName), type.name + '.js');
      if (ts.sys.fileExists(path))
        cls = this.declaration({ file: this.load(path), name: type.name }, ts.isClassDeclaration);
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
  stringFields(type: ClassRef) {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    const fields = this.tokens.get(cls) ?? stringFields(cls);
    this.tokens.set(cls, fields);
    return fields;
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
      methodConflict(cls, m) ||
      !m.body ||
      m.modifiers?.length ||
      m.asteriskToken ||
      /[$\\]/.test(m.getText()) ||
      ts.getJSDocTags(m).some((t) => t.tagName.text === 'numeric')
    )
      throw new Error('Expected a unique synchronous instance method ' + type.name + '.' + name);
    return m;
  }

  // Only explicitly typed object fields can be receivers. Bare numeric
  // coordinates continue to use the ordinary stable-field model. A string
  // result names a scalar: a numeric type or `boolean`.
  field(type: ClassRef, key: string) {
    return fieldType(this.fieldTypeNode(type, key));
  }

  // A reference field is declared with a plain object type and holds whatever
  // object was last stored. A member of the same name on the class or a base
  // class could run code on a read or write, so the whole chain must be known.
  referenceField(type: ClassRef, key: string) {
    const node = this.fieldTypeNode(type, key);
    const declared = isNumberArray(node) ? undefined : fieldType(node);
    if (!declared || typeof declared === 'string' || declared.record || declared.element) return;
    for (let cls = this.classDeclaration(type); cls;) {
      if (
        cls.members.some(
          (m) =>
            m.name &&
            !ts.isPropertyDeclaration(m) &&
            (ts.isComputedPropertyName(m.name) ? !iteratorKey(m.name) : m.name.text === key),
        )
      )
        throw new Error('Reference field ' + key + ' may be an accessor');
      const base = cls.heritageClauses?.[0]?.types[0]?.expression;
      if (!base) break;
      const parent = ts.isIdentifier(base)
        ? this.declaration({ file: cls.getSourceFile(), name: base.text }, ts.isClassDeclaration)
        : undefined;
      if (!parent) throw new Error('Reference field ' + key + ' may be an accessor of an unresolved base class');
      cls = parent;
    }
    return declared;
  }

  // Both names denote the same declaration, or the same undeclared host type.
  sameType(a: ClassRef, b: ClassRef) {
    return a.name === b.name && this.classDeclaration(a) === this.classDeclaration(b);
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
          s.expression.left.getText() === 'this.' + key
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
      !!this.fieldDeclaration(cls, key)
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

  fieldTypeNode(type: ClassRef, key: string): ts.TypeNode | undefined {
    const cls = this.classDeclaration(type);
    if (!cls) return;
    for (const m of cls.members) {
      if (
        ts.isPropertyDeclaration(m) &&
        !m.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword) &&
        m.name.getText() === key
      )
        return ts.getJSDocType(m);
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
          return ts.getJSDocType(entry);
        }
        if (
          !ts.isExpressionStatement(s) ||
          !ts.isBinaryExpression(s.expression) ||
          s.expression.left.getText() !== 'this.' + key
        )
          continue;
        return ts.getJSDocType(s) ?? ts.getJSDocType(s.expression);
      }
    }
  }
}

// Omitting declarations must not turn a local binding into a built-in.
export function checkBindings(node: ts.Node): void {
  if (
    ts.isIdentifier(node) &&
    /^(Math|Number|Object|Symbol|NaN|Infinity|undefined)$/.test(node.text) &&
    'name' in node.parent &&
    node.parent.name === node &&
    !ts.isPropertyAccessExpression(node.parent)
  )
    throw new Error('Shadowed intrinsics are unsupported in isolated mode');
  ts.forEachChild(node, checkBindings);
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
