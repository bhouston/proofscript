import { validArrayLength, validMatrixIndex, validLoopCount } from './verified-es.js';
import ts from 'typescript';
import type { Aliases } from './alias.js';
import { isNumberArray } from './methods.js';

// A top-level width precondition describes a stable, dense, writable ordinary
// number array: an `Array<number>` parameter, or an owner's field not declared
// as anything but `Array<number>` (the caller decides via `isStorage`). The
// field name itself carries no meaning. Represent its cells as fields of the array, not of its owner:
// distinct input objects can share the very same array.
export class MatrixStorage {
  private widths = new Map<string, number>();
  private arrayParams = new Set<string>();
  private offsets = new Map<string, number>();
  private fields = new Map<string, string>();

  constructor(params: ts.NodeArray<ts.ParameterDeclaration>) {
    for (const param of params) if (isNumberArray(ts.getJSDocType(param))) this.arrayParams.add(param.name.getText());
  }

  isArray(root: string) {
    return this.arrayParams.has(root);
  }

  // Returns whether the predicate declared matrix storage.
  declare(predicate: ts.Expression, objects: Set<string>, isStorage: (owner: string, field: string) => boolean) {
    while (ts.isParenthesizedExpression(predicate)) predicate = predicate.expression;
    if (!ts.isBinaryExpression(predicate) || predicate.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken)
      return false;
    const { left, right } = predicate;
    if (ts.isIdentifier(left) && ts.isNumericLiteral(right) && Number.isSafeInteger(Number(right.text))) {
      this.offsets.set(left.text, Number(right.text));
      return false;
    }
    if (
      !ts.isPropertyAccessExpression(left) ||
      left.questionDotToken ||
      left.name.text !== 'length' ||
      !ts.isNumericLiteral(right)
    )
      return false;
    const base = left.expression;
    let owner: string;
    if (ts.isIdentifier(base) && this.arrayParams.has(base.text)) owner = base.text;
    else if (
      ts.isPropertyAccessExpression(base) &&
      !base.questionDotToken &&
      objects.has(base.expression.getText()) &&
      isStorage(base.expression.getText(), base.name.text)
    ) {
      owner = base.expression.getText();
      if (this.fields.has(owner) && this.fields.get(owner) !== base.name.text)
        throw new Error('Conflicting matrix storage fields');
      this.fields.set(owner, base.name.text);
    } else return false;
    if (!objects.has(owner)) return false;
    const width = Number(right.text);
    if (!validArrayLength(width, false)) throw new Error('Expected a positive JavaScript array length');
    if (this.widths.has(owner) && this.widths.get(owner) !== width) throw new Error('Conflicting elements lengths');
    this.widths.set(owner, width);
    return true;
  }

  // The declared storage field of an owner, if any.
  field(owner: string) {
    return this.fields.get(owner);
  }

  storage(owner: string, field = this.fields.get(owner)) {
    const width = this.widths.get(owner);
    const root = this.arrayParams.has(owner) ? owner : owner + '$' + field;
    if (!width || (!this.arrayParams.has(owner) && field !== this.fields.get(owner)))
      throw new Error('Expected @requires ' + root.replaceAll('$', '.') + '.length === N');
    return { root, width };
  }

  // Record the exact value of a constant argument under the local that
  // carries it into an inlined callee.
  fix(binding: string, value: number | undefined) {
    if (value !== undefined && Number.isSafeInteger(value) && value >= 0) this.offsets.set(binding, value);
  }

  // Fold only literals, unrolled counters, parameters fixed by a top-level
  // equality and constant arguments of inlined calls. Preserve the actual
  // binary64 order of additions. Only an argument may also scale a constant
  // by a stride, which must be exact integer arithmetic.
  constant(node: ts.Expression, env: ReadonlyMap<string, unknown>, products = false): number | undefined {
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isBinaryExpression(node)) {
      const plus = node.operatorToken.kind === ts.SyntaxKind.PlusToken;
      if (!plus && !(products && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken)) return;
      const left = this.constant(node.left, env, products),
        right = this.constant(node.right, env, products);
      if (left === undefined || right === undefined) return;
      if (plus) return left + right;
      const product = left * right;
      return [left, right, product].every(Number.isSafeInteger) ? product : undefined;
    }
    if (ts.isIdentifier(node)) {
      const binding = env.get(node.text);
      if (typeof binding === 'string') return /^\d+$/.test(binding) ? Number(binding) : this.offsets.get(binding);
    }
  }

  index(access: ts.ElementAccessExpression, width: number | undefined, env: ReadonlyMap<string, unknown>) {
    if (!width || access.questionDotToken) throw new Error('Expected a fixed numeric array');
    const index = this.constant(access.argumentExpression, env);
    if (index === undefined) throw new Error('Expected a fixed numeric index');
    if (!validMatrixIndex(index, width)) throw new Error('Matrix element index out of bounds');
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
  if (!validLoopCount(count)) throw new Error('Expected a loop bound from 1 to 64');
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
