import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';

export type Accessor = ts.GetAccessorDeclaration | ts.SetAccessorDeclaration;

// Accessors are verified as separate entry points. Calls through another
// accessor could run arbitrary code, so only plain numeric data may be used.
export function accessorParameters(member: Accessor) {
  const setter = ts.isSetAccessorDeclaration(member);
  const line = member.body?.statements.at(-1);
  if (
    !line ||
    member.modifiers?.length ||
    !ts.isIdentifier(member.name) ||
    !ts.isClassDeclaration(member.parent) ||
    /[$\\]/.test(member.getFullText()) ||
    member.parameters.length !== Number(setter)
  )
    throw new Error('Expected a simple numeric instance accessor');
  for (const other of member.parent.members) {
    if (!other.name || other === member) continue;
    if (ts.isComputedPropertyName(other.name)) {
      // checkBindings rejects local Symbol bindings. The well-known iterator
      // symbol cannot equal the string name of a numeric accessor.
      const key = other.name.expression;
      if (
        ts.isPropertyAccessExpression(key) &&
        !key.questionDotToken &&
        ts.isIdentifier(key.expression) &&
        key.expression.text === 'Symbol' &&
        key.name.text === 'iterator'
      )
        continue;
      throw new Error('Computed class members may shadow an accessor');
    }
    if (
      (ts.isIdentifier(other.name) || ts.isStringLiteral(other.name)) &&
      other.name.text === member.name.text &&
      !(setter ? ts.isGetAccessorDeclaration(other) : ts.isSetAccessorDeclaration(other))
    )
      throw new Error('Duplicate accessor');
  }
  const p = member.parameters[0];
  const params = new Map<string, string>();
  if (p) {
    if (
      !ts.isIdentifier(p.name) ||
      p.initializer ||
      p.dotDotDotToken ||
      (ts.getJSDocType(p)?.kind !== ts.SyntaxKind.NumberKeyword && !jsdocNumericName(ts.getJSDocType(p)))
    )
      throw new Error('Expected one numeric setter parameter');
    params.set(p.name.text, jsdocNumericName(ts.getJSDocType(p)) ?? 'number');
  }
  const locals = new Set(params.keys());
  function arithmetic(node: ts.Expression): boolean {
    if (ts.isNumericLiteral(node) || node.getText() === 'Math.PI') return true;
    if (ts.isIdentifier(node)) return locals.has(node.text);
    if (ts.isPropertyAccessExpression(node))
      return !node.questionDotToken && node.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isIdentifier(node.name);
    if (ts.isConditionalExpression(node))
      return condition(node.condition) && arithmetic(node.whenTrue) && arithmetic(node.whenFalse);
    if (ts.isParenthesizedExpression(node)) return arithmetic(node.expression);
    if (ts.isPrefixUnaryExpression(node)) return node.operator === ts.SyntaxKind.MinusToken && arithmetic(node.operand);
    return (
      ts.isBinaryExpression(node) &&
      ['+', '-', '*', '/'].includes(node.operatorToken.getText()) &&
      arithmetic(node.left) &&
      arithmetic(node.right)
    );
  }
  function condition(node: ts.Expression): boolean {
    if (ts.isBinaryExpression(node) && ['&&', '||'].includes(node.operatorToken.getText()))
      return condition(node.left) && condition(node.right);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      return condition(node.operand);
    return (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      node.expression.getText() === 'Number.isFinite' &&
      node.arguments.length === 1 &&
      arithmetic(node.arguments[0]!)
    );
  }
  for (const stmt of member.body!.statements.slice(0, -1)) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const))
      throw new Error('Expected a numeric accessor constant');
    for (const d of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || locals.has(d.name.text) || !d.initializer || !arithmetic(d.initializer))
        throw new Error('Expected a fresh numeric accessor constant');
      locals.add(d.name.text);
    }
  }
  if (setter) {
    if (
      !ts.isExpressionStatement(line) ||
      !ts.isBinaryExpression(line.expression) ||
      line.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(line.expression.left) ||
      line.expression.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      !arithmetic(line.expression.left) ||
      !arithmetic(line.expression.right)
    )
      throw new Error('Expected a single numeric setter assignment');
  } else if (!ts.isReturnStatement(line) || !line.expression || !arithmetic(line.expression))
    throw new Error('Expected a single numeric getter return');
  return params;
}
