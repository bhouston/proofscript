import { dirname, resolve } from 'node:path';
import ts from 'typescript';

// Dispatch in isolated mode is static. A class is identified by its declaration,
// not by its spelling in the importing module. Never execute imported modules.
export type ClassRef = { file: ts.SourceFile; name: string };

export function namedType(type: ts.TypeNode | undefined): ClassRef | undefined {
  if (type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName))
    return { file: type.getSourceFile(), name: type.typeName.text };
}

export function hasMethodCall(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression))
    if (!['Math', 'Object', 'Number'].includes(node.expression.expression.getText())) return true;
  return !!ts.forEachChild(node, hasMethodCall);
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

  resolve({ file, name }: ClassRef): ts.ClassDeclaration {
    const local = file.statements.filter(ts.isClassDeclaration).filter((c) => c.name?.text === name);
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
      const candidates = source.statements.filter(ts.isClassDeclaration).filter((c) => c.name?.text === exported);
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
    throw new Error('Cannot resolve isolated method receiver type ' + name);
  }

  method(type: ClassRef, name: string) {
    const cls = this.resolve(type);
    const matches = cls.members.filter((m) => m.name?.getText() === name);
    const m = matches[0];
    if (
      matches.length !== 1 ||
      !m ||
      !ts.isMethodDeclaration(m) ||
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
  // coordinates continue to use the ordinary stable-field model.
  field(type: ClassRef, key: string) {
    const cls = this.resolve(type);
    for (const m of cls.members) {
      if (ts.isPropertyDeclaration(m) && m.name.getText() === key) return namedType(ts.getJSDocType(m));
      if (!ts.isConstructorDeclaration(m)) continue;
      for (const s of m.body?.statements ?? []) {
        if (
          !ts.isExpressionStatement(s) ||
          !ts.isBinaryExpression(s.expression) ||
          s.expression.left.getText() !== 'this.' + key
        )
          continue;
        return namedType(ts.getJSDocType(s) ?? ts.getJSDocType(s.expression));
      }
    }
  }
}

// Omitting declarations must not turn a local binding into a built-in.
export function checkBindings(node: ts.Node): void {
  if (
    ts.isIdentifier(node) &&
    /^(Math|Number|Object|NaN|Infinity|undefined)$/.test(node.text) &&
    'name' in node.parent &&
    node.parent.name === node &&
    !ts.isPropertyAccessExpression(node.parent)
  )
    throw new Error('Shadowed intrinsics are unsupported in isolated mode');
  ts.forEachChild(node, checkBindings);
}
