import { validArrayLength } from './verified-es.js';
import ts from 'typescript';
import type { ClassRef } from './methods.js';

// A length precondition not claimed as matrix storage describes an ordinary
// dense array of stable object references. No coercions or element replacement are modeled.
export class ObjectArrays {
  private widths = new Map<string, number>();

  declare(givenPredicate: ts.Expression, objects: Set<string>) {
    let predicate = givenPredicate;
    while (ts.isParenthesizedExpression(predicate)) predicate = predicate.expression;
    if (!ts.isBinaryExpression(predicate) || predicate.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken)
      return;
    const { left, right } = predicate;
    if (
      !ts.isPropertyAccessExpression(left) ||
      left.questionDotToken ||
      left.name.text !== 'length' ||
      !ts.isNumericLiteral(right)
    )
      return;
    const base = left.expression;
    if (!ts.isPropertyAccessExpression(base) || base.questionDotToken) return;
    const owner = objectPath(base.expression, objects);
    if (!owner) return;
    const width = Number(right.text);
    const root = owner + '$' + base.name.text;
    if (!validArrayLength(width, true)) throw new Error('Invalid object array length');
    if (this.widths.has(root) && this.widths.get(root) !== width) throw new Error('Conflicting object array lengths');
    this.widths.set(root, width);
  }

  has(root: string) {
    return this.widths.has(root);
  }

  width(root: string) {
    const width = this.widths.get(root);
    if (width === undefined) throw new Error('Expected @requires ' + root.replaceAll('$', '.') + '.length === N');
    return width;
  }

  read(root: string, element: ClassRef, index: string, optional: boolean) {
    if (optional || !/^(0|[1-9][0-9]*)$/.test(index)) throw new Error('Expected a constant object array index');
    if (Number(index) >= this.width(root)) throw new Error('Object array index out of bounds');
    return { root: root + '$' + index, type: element };
  }
}

// Keep the same path encoding as readField for shapes such as
// this.views[0].planes.length. Reject computed or optional paths.
function objectPath(node: ts.Expression, objects: Set<string>): string | undefined {
  if (objects.has(node.getText())) return node.getText();
  if (ts.isElementAccessExpression(node) && !node.questionDotToken && ts.isNumericLiteral(node.argumentExpression)) {
    const owner = objectPath(node.expression, objects);
    if (owner) return owner + '$' + node.argumentExpression.text;
  }
  if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && ts.isIdentifier(node.name)) {
    const owner = objectPath(node.expression, objects);
    if (owner) return owner + '$' + node.name.text;
  }
}
