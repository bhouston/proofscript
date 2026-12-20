import ts from 'typescript';
import type { ClassRef } from './methods.js';

// A length precondition describes an ordinary dense array of stable object
// references. No coercions or element replacement are modeled.
export class ObjectArrays {
  private widths = new Map<string, number>();

  declare(predicate: ts.Expression, objects: Set<string>) {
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
    if (!ts.isPropertyAccessExpression(base) || base.questionDotToken || base.name.text === 'elements') return;
    const owner = base.expression.getText();
    if (!objects.has(owner)) return;
    const width = Number(right.text);
    const root = owner + '$' + base.name.text;
    if (!Number.isInteger(width) || width < 0 || width > 0xffffffff) throw new Error('Invalid object array length');
    if (this.widths.has(root) && this.widths.get(root) !== width) throw new Error('Conflicting object array lengths');
    this.widths.set(root, width);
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
