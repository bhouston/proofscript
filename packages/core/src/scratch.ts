import ts from 'typescript';
import type { ClassRef, Methods } from './methods.js';

// @scratch is a module-level privacy assertion. Its object must stay
// unreachable by callers, and calls may not reenter the module. Unchecked
// code is outside isolated verification, so these are integration obligations.
export class Scratch {
  private fixed = new Set<string>();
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
      if (!ts.isVariableStatement(stmt)) continue;
      const jsdoc = ts.getJSDocTags(stmt);
      const tags = jsdoc.map((t) => t.tagName.text);
      // `@fixed a b c` names the fields that keep the constructor arguments.
      // `@fixedXYZ` is the legacy spelling of `@fixed x y z`.
      const fixedTag = jsdoc.find((t) => t.tagName.text === 'fixed' || t.tagName.text === 'fixedXYZ');
      const fixed =
        fixedTag &&
        (fixedTag.tagName.text === 'fixedXYZ'
          ? ['x', 'y', 'z']
          : (ts.getTextOfJSDocComment(fixedTag.comment) ?? '').split(/[\s,]+/).filter(Boolean));
      if (!fixed && !tags.includes('scratch')) continue;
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
        (fixed
          ? !fixed.length ||
            new Set(fixed).size !== fixed.length ||
            fixed.some((f) => !/^[A-Za-z_]\w*$/.test(f)) ||
            value.arguments?.length !== fixed.length ||
            tags.filter((t) => t === 'fixed' || t === 'fixedXYZ').length !== 1 ||
            tags.includes('scratch')
          : value.arguments?.length)
      )
        throw new Error(
          fixed
            ? 'Expected a private @fixed const initialized with one literal argument per named field'
            : 'Expected a private @scratch const initialized with new Class()',
        );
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
      const cells = new Map<string, string>();
      // @fixed asserts that these private fields retain the constructor arguments.
      if (fixed) {
        value.arguments!.forEach((n, i) => {
          if (!ts.isNumericLiteral(n)) throw new Error('Expected literal @fixed arguments');
          cells.set(fixed[i]!, n.getText());
        });
        this.fixed.add(root);
      }
      this.values.set(root, cells);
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
    if (this.fixed.has(root)) throw new Error('Cannot mutate a @fixed object');
    if (guard) throw new Error('Conditional scratch writes are unsupported');
    this.values.get(root)!.set(key, value);
  }
}
