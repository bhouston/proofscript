import ts from 'typescript';
import type { Aliases } from './alias.js';

// A top-level width precondition describes a stable, dense, writable ordinary
// number array. Represent its cells as fields of the array, not of its owner:
// distinct input objects can share the very same array.
export class MatrixStorage {
  private widths = new Map<string, number>();
  private arrayParams = new Set<string>();
  private offsets = new Map<string, number>();

  constructor(params: ts.NodeArray<ts.ParameterDeclaration>) {
    for (const param of params) {
      const type = ts.getJSDocType(param);
      if (
        type &&
        ts.isTypeReferenceNode(type) &&
        type.typeName.getText() === 'Array' &&
        type.typeArguments?.length === 1 &&
        type.typeArguments[0]?.kind === ts.SyntaxKind.NumberKeyword
      )
        this.arrayParams.add(param.name.getText());
    }
  }

  isArray(root: string) {
    return this.arrayParams.has(root);
  }

  declare(predicate: ts.Expression, objects: Set<string>) {
    while (ts.isParenthesizedExpression(predicate)) predicate = predicate.expression;
    if (!ts.isBinaryExpression(predicate) || predicate.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken)
      return;
    const { left, right } = predicate;
    if (ts.isIdentifier(left) && ts.isNumericLiteral(right) && Number.isSafeInteger(Number(right.text))) {
      this.offsets.set(left.text, Number(right.text));
      return;
    }
    if (
      !ts.isPropertyAccessExpression(left) ||
      left.questionDotToken ||
      left.name.text !== 'length' ||
      !ts.isNumericLiteral(right)
    )
      return;
    const base = left.expression;
    let owner: string;
    if (ts.isIdentifier(base) && this.arrayParams.has(base.text)) owner = base.text;
    else if (ts.isPropertyAccessExpression(base) && !base.questionDotToken && base.name.text === 'elements')
      owner = base.expression.getText();
    else return;
    if (!objects.has(owner)) return;
    const width = Number(right.text);
    if (!Number.isInteger(width) || width < 1 || width > 0xffffffff)
      throw new Error('Expected a positive JavaScript array length');
    if (this.widths.has(owner) && this.widths.get(owner) !== width) throw new Error('Conflicting elements lengths');
    this.widths.set(owner, width);
  }

  storage(owner: string) {
    const width = this.widths.get(owner);
    const root = this.arrayParams.has(owner) ? owner : owner + '$elements';
    if (!width) throw new Error('Expected @requires ' + root.replaceAll('$', '.') + '.length === N');
    return { root, width };
  }

  index(access: ts.ElementAccessExpression, width: number | undefined, env: ReadonlyMap<string, unknown>) {
    // Fold only literals, unrolled counters and parameters fixed by a
    // top-level equality. Preserve the actual binary64 order of additions.
    const value = (node: ts.Expression): number => {
      if (ts.isNumericLiteral(node)) return Number(node.text);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
        return value(node.left) + value(node.right);
      if (ts.isIdentifier(node)) {
        const binding = env.get(node.text);
        if (typeof binding === 'string') {
          if (/^\d+$/.test(binding)) return Number(binding);
          if (this.offsets.has(binding)) return this.offsets.get(binding)!;
        }
      }
      throw new Error('Expected a fixed numeric index');
    };
    if (!width || access.questionDotToken) throw new Error('Expected a fixed numeric array');
    const index = value(access.argumentExpression);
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
        const parents = !this.arrayParams.has(a) && !this.arrayParams.has(b) && roots.has(a) && roots.has(b);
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

// Recognize forward unit-stride loops with a fixed bound. A copy has one
// ordered cell assignment. A search is a conjunction of negated predicates,
// with a single early exit and no writes allowed by the caller.
export function unrollLoop(loop: ts.ForStatement, bound: (target: ts.Expression) => { count: number; limit: string }) {
  const { initializer, condition, incrementor, statement } = loop;
  if (
    !initializer ||
    !ts.isVariableDeclarationList(initializer) ||
    !(initializer.flags & ts.NodeFlags.Let) ||
    initializer.declarations.length !== 1 ||
    !ts.isBlock(statement)
  )
    throw new Error('Expected a single loop counter');
  const decl = initializer.declarations[0]!;
  if (!ts.isIdentifier(decl.name) || decl.initializer?.getText() !== '0')
    throw new Error('Expected a zero-based loop counter');
  const index = decl.name.text;
  if (
    !condition ||
    !ts.isBinaryExpression(condition) ||
    condition.left.getText() !== index ||
    condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken ||
    !incrementor ||
    !ts.isPostfixUnaryExpression(incrementor) ||
    incrementor.operator !== ts.SyntaxKind.PlusPlusToken ||
    incrementor.operand.getText() !== index
  )
    throw new Error('Expected a constant upper bound and unit stride');
  const { count, limit } = ts.isNumericLiteral(condition.right)
    ? { count: Number(condition.right.text), limit: undefined }
    : bound(condition.right);
  if (!Number.isInteger(count) || count < 1 || count > 64) throw new Error('Expected a loop bound from 1 to 64');
  const test = statement.statements.at(-1);
  if (
    statement.statements.length === 1 &&
    test &&
    ts.isExpressionStatement(test) &&
    ts.isBinaryExpression(test.expression) &&
    test.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isElementAccessExpression(test.expression.left)
  ) {
    if (limit) throw new Error('Variable loop bounds require a read-only search');
    return { index, count, copy: { left: test.expression.left, right: test.expression.right } };
  }
  if (
    !limit &&
    statement.statements.length === 1 &&
    test &&
    ts.isExpressionStatement(test) &&
    ts.isCallExpression(test.expression)
  )
    return { index, count, call: test.expression };
  if (!test || !ts.isIfStatement(test) || test.elseStatement) throw new Error('Expected a final conditional exit');
  const exits = ts.isBlock(test.thenStatement) ? test.thenStatement.statements : [test.thenStatement];
  const exit = exits[0];
  if (
    exits.length !== 1 ||
    !exit ||
    !ts.isReturnStatement(exit) ||
    (exit.expression?.kind !== ts.SyntaxKind.FalseKeyword && exit.expression?.kind !== ts.SyntaxKind.TrueKeyword)
  )
    throw new Error('Expected a Boolean literal on search exit');
  const locals = statement.statements.slice(0, -1).flatMap((line) => {
    if (!ts.isVariableStatement(line) || !(line.declarationList.flags & ts.NodeFlags.Const))
      throw new Error('Expected only constants before the loop predicate');
    return [...line.declarationList.declarations];
  });
  return {
    index,
    count,
    limit,
    locals,
    predicate: test.expression,
    some: exit.expression.kind === ts.SyntaxKind.TrueKeyword,
  };
}
