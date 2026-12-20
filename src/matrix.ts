import ts from 'typescript';
import type { Aliases } from './alias.js';

// A top-level width precondition describes a stable, dense, writable ordinary
// number array. Represent its cells as fields of the array, not of its owner:
// distinct input objects can share the very same array.
export class MatrixStorage {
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
    if (!ts.isPropertyAccessExpression(base) || base.questionDotToken || base.name.text !== 'elements') return;
    const owner = base.expression.getText();
    if (!objects.has(owner)) return;
    const width = Number(right.text);
    if (!Number.isInteger(width) || width < 1 || width > 0xffffffff)
      throw new Error('Expected a positive JavaScript array length');
    if (this.widths.has(owner) && this.widths.get(owner) !== width) throw new Error('Conflicting elements lengths');
    this.widths.set(owner, width);
  }

  storage(owner: string) {
    const width = this.widths.get(owner);
    if (!width) throw new Error('Expected @requires ' + owner + '.elements.length === N');
    return { root: owner + '$elements', width };
  }

  index(access: ts.ElementAccessExpression, width: number | undefined) {
    const node = access.argumentExpression;
    if (!width || access.questionDotToken || !ts.isNumericLiteral(node))
      throw new Error('Expected a constant matrix element index');
    const index = Number(node.text);
    if (!Number.isInteger(index) || index < 0 || index >= width) throw new Error('Matrix element index out of bounds');
    return String(index);
  }

  constraints(roots: Set<string>, aliases: Aliases) {
    const result: string[] = [];
    const owners = [...this.widths.keys()];
    for (const [i, a] of owners.entries())
      for (const b of owners.slice(i + 1)) {
        const x = this.storage(a),
          y = this.storage(b);
        const arrays = roots.has(x.root) && roots.has(y.root);
        const parents = roots.has(a) && roots.has(b);
        if (x.width !== y.width) {
          if (arrays) result.push('!' + aliases.identity(x.root, y.root));
          if (parents) result.push('!' + aliases.identity(a, b));
        } else if (arrays && parents) {
          result.push('!' + aliases.identity(a, b) + ' || ' + aliases.identity(x.root, y.root));
        }
      }
    return result;
  }
}
