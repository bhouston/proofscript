import ts from 'typescript';

// Equality is the only observation on a string. An arbitrary symbolic ID
// represents its equality class, not its length, lexical order or contents.
// Keep the ID wrapped so it never enters a numeric expression.
export class StringToken {
  constructor(readonly id: string) {}
}

export function stringFields(cls: ts.ClassDeclaration) {
  const fields = new Set<string>();
  const other = new Set<string>();
  function declare(name: string, type: ts.TypeNode | undefined) {
    if (!type) return;
    const string = type.kind === ts.SyntaxKind.StringKeyword;
    if (
      !string &&
      (ts.isUnionTypeNode(type) ? type.types : [type]).some(
        (t) => t.kind === ts.SyntaxKind.StringKeyword || (ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)),
      )
    )
      throw new Error('Only plain string fields are supported');
    if ((string ? other : fields).has(name)) throw new Error('Conflicting field types for ' + name);
    (string ? fields : other).add(name);
  }
  for (const m of cls.members) {
    if (ts.isPropertyDeclaration(m)) declare(m.name.getText(), ts.getJSDocType(m));
    if (!ts.isConstructorDeclaration(m)) continue;
    for (const s of m.body?.statements ?? []) {
      if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression)) continue;
      const target = s.expression.left;
      if (!ts.isPropertyAccessExpression(target) || target.expression.kind !== ts.SyntaxKind.ThisKeyword) continue;
      const type = ts.getJSDocType(s) ?? ts.getJSDocType(s.expression);
      declare(target.name.text, type);
    }
  }
  return fields;
}

// Contracts describe arguments after defaults have been applied. An omitted
// string gets an existing, stable string field, without new side effects.
export function stringDefault(param: ts.ParameterDeclaration, fields: ReadonlySet<string>) {
  const value = param.initializer;
  return (
    value &&
    ts.getJSDocType(param)?.kind === ts.SyntaxKind.StringKeyword &&
    ts.isPropertyAccessExpression(value) &&
    !value.questionDotToken &&
    value.expression.kind === ts.SyntaxKind.ThisKeyword &&
    fields.has(value.name.text)
  );
}
