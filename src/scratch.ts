import ts from 'typescript';
import type { ClassRef, Methods } from './methods.js';

// @scratch is a module-level privacy assertion. Its object must stay
// unreachable by callers, and calls may not reenter the module. Unchecked
// code is outside isolated verification, so these are integration obligations.
export class Scratch {
  private objects = new Map<string, { root: string; type: ClassRef }>();
  private values = new Map<string, Map<string, string>>();

  owns(root: string) {
    return this.values.has(root);
  }

  resolve(node: ts.Identifier, methods: Methods) {
    const file = node.getSourceFile();
    const name = node.text;
    // Do not accidentally resolve a read in a local temporal dead zone
    // to a module declaration with the same spelling.
    for (let scope: ts.Node = node.parent; scope !== file; scope = scope.parent) {
      if (
        ts.isBlock(scope) &&
        scope.statements.some(
          (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText() === name),
        )
      )
        return;
    }
    const id = file.fileName + '#' + name;
    const cached = this.objects.get(id);
    if (cached) return cached;
    for (const stmt of file.statements) {
      if (!ts.isVariableStatement(stmt) || !ts.getJSDocTags(stmt).some((tag) => tag.tagName.text === 'scratch'))
        continue;
      const declarations = stmt.declarationList.declarations;
      const decl = declarations[0];
      if (!decl || decl.name.getText() !== name) continue;
      const value = decl.initializer;
      if (
        stmt.modifiers?.length ||
        !(stmt.declarationList.flags & ts.NodeFlags.Const) ||
        declarations.length !== 1 ||
        !value ||
        !ts.isNewExpression(value) ||
        !ts.isIdentifier(value.expression) ||
        value.arguments?.length
      )
        throw new Error('Expected a private @scratch const initialized with new Class()');
      for (const s of file.statements) {
        if (
          (ts.isExportAssignment(s) && s.expression.getText() === name) ||
          (ts.isExportDeclaration(s) &&
            !s.moduleSpecifier &&
            s.exportClause &&
            ts.isNamedExports(s.exportClause) &&
            s.exportClause.elements.some((e) => (e.propertyName ?? e.name).text === name))
        )
          throw new Error('Cannot export a scratch object');
      }
      const escapes = (n: ts.Node): boolean => {
        if (ts.isReturnStatement(n) && n.expression?.getText() === name) return true;
        if (ts.isVariableDeclaration(n) && n.initializer?.getText() === name && ts.isSourceFile(n.parent.parent.parent))
          return true;
        return !!ts.forEachChild(n, escapes);
      };
      if (escapes(file)) throw new Error('Scratch objects cannot escape through a return or module alias');
      const type = { file, name: value.expression.text };
      methods.resolve(type);
      const root = 'scratch$$' + this.objects.size;
      const ref = { root, type };
      this.objects.set(id, ref);
      this.values.set(root, new Map());
      return ref;
    }
  }

  // Keep only snapshots created during this invocation. A field must be
  // initialized before it can be read, even if an earlier invocation set it.
  read(root: string, key: string) {
    const value = this.values.get(root)?.get(key);
    if (!value) throw new Error('Scratch field read before initialization: ' + key);
    return value;
  }

  write(root: string, key: string, value: string, guard: string) {
    if (guard) throw new Error('Conditional scratch writes are unsupported');
    this.values.get(root)!.set(key, value);
  }
}
