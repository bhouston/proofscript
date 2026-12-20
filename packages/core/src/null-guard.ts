import ts from 'typescript';

// This is a domain restriction on the entry receiver. A field declared null
// stays null throughout the expansion, including across inlined calls.
export function nullField(node: ts.Expression) {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    node.right.kind !== ts.SyntaxKind.NullKeyword ||
    !ts.isPropertyAccessExpression(node.left) ||
    node.left.questionDotToken ||
    node.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isIdentifier(node.left.name)
  )
    return;
  return node.left.name.text;
}

export function absentGuard(stmt: ts.IfStatement, fields: Set<string>, locals: Set<string>) {
  let test = stmt.expression;
  if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    test = test.left;
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    test.right.kind !== ts.SyntaxKind.NullKeyword
  )
    return false;
  const left = test.left;
  if (
    !(ts.isIdentifier(left)
      ? locals.has(left.text)
      : ts.isPropertyAccessExpression(left) &&
        !left.questionDotToken &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(left.name) &&
        fields.has(left.name.text))
  )
    return false;
  // Avoid hoisted declarations in the skipped arm.
  if (!ts.isBlock(stmt.thenStatement) || !stmt.thenStatement.statements.every(ts.isExpressionStatement))
    throw new Error('Expected only expressions behind an absent field guard');
  return true;
}
