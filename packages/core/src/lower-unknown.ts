import ts from 'typescript';
import { knownSort, plain } from './declared-sorts.js';
import { isGeneric, sortParts, type Expr } from './ir.js';
import { platformFile } from './library.js';
import type { Scope } from './loop-inference.js';
import { convert, type Lowering, type Mode } from './lowering.js';
import { opaque, type Typed } from './scalar.js';
import { tags } from './terms.js';
import { fail, location } from './unsupported.js';

const inner = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) ? inner(node.expression) : node;

/** A variable that the platform declares and no code of the project does. */
function platformGlobal(node: ts.Node, checker: ts.TypeChecker): node is ts.Identifier {
  if (!ts.isIdentifier(node)) return false;
  const values = checker
    .getSymbolAtLocation(node)
    ?.declarations?.filter((d) => !ts.isInterfaceDeclaration(d) && !ts.isTypeAliasDeclaration(d));
  return !!values?.length && values.every((d) => platformFile(d.getSourceFile()));
}

/**
 * The value of an expression where TypeScript knows more than that it can be anything. The engine has to prove that it
 * has that type. A type without a sort, such as `Date` or `string | number`, leaves it unknown.
 */
export function known(lowering: Lowering, node: ts.Expression, value: Typed): Typed {
  const sort = knownSort(lowering.checker.getTypeAtLocation(node));
  if (!sort) return value;
  const { loc } = value.expr;
  return { sort, expr: { kind: 'convert', target: sort, operand: value.expr, loc } };
}

/** `typeof x === 'number'`, `x instanceof Date`, `Array.isArray(x)`, `x as number` and a cast in a comment. */
export function typeTest(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker } = lowering;
  const loc = location(node);
  const test = (kind: Extract<Expr, { kind: 'test' }>['test'], of: string, value?: ts.Expression): Typed => {
    if (!value) return { sort: 'boolean', expr: { kind: 'test', test: kind, of, loc } };
    const given = lowering.expression(value, scope, mode);
    if (isGeneric(sortParts(given.sort).base)) fail(node, opaque(kind, given.sort));
    return { sort: 'boolean', expr: { kind: 'test', test: kind, of, operand: convert(given, 'unknown', value), loc } };
  };
  if (ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText())) {
    const [left, right] = [inner(node.left), inner(node.right)];
    const [question, answer] = ts.isTypeOfExpression(left) ? [left, right] : [right, left];
    if (!ts.isTypeOfExpression(question)) return;
    if (!ts.isStringLiteral(answer) || answer.text === 'null' || !tags.includes(answer.text)) fail(node, typeofHint);
    const value = inner(question.expression);
    if (platformGlobal(value, checker) && value.text !== 'NaN' && value.text !== 'Infinity') {
      if (answer.text !== 'undefined')
        fail(node, `The only test of a global is whether it exists, as in typeof ${value.text} === 'undefined'`);
      const exists = test('defined', value.text);
      if (node.operatorToken.getText()[0] === '!') return exists;
      return { ...exists, expr: { kind: 'unary', op: '!', operand: exists.expr, loc } };
    }
    const { sort, expr } = test('typeof', answer.text, value);
    return {
      sort,
      expr: node.operatorToken.getText()[0] === '!' ? { kind: 'unary', op: '!', operand: expr, loc } : expr,
    };
  }
  if (ts.isTypeOfExpression(node)) fail(node, typeofHint);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) {
    if (!platformGlobal(node.right, checker))
      fail(
        node.right,
        'instanceof is supported only with a class of the platform, such as Date, because other classes can decide the answer with code',
      );
    return test('instanceof', node.right.text, node.left);
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'isArray' &&
    platformGlobal(node.expression.expression, checker) &&
    node.expression.expression.text === 'Array' &&
    !node.questionDotToken &&
    !node.expression.questionDotToken
  ) {
    const [value] = node.arguments;
    if (!value || node.arguments.length !== 1 || ts.isSpreadElement(value))
      return fail(node, 'Expected one argument to Array.isArray');
    return test('isArray', 'Array', value);
  }
  // A cast in a comment, which checkClaims has seen.
  if (ts.isParenthesizedExpression(node) && ts.getJSDocTypeTag(node)) {
    const value = lowering.expression(node.expression, scope, mode);
    return value.sort === 'unknown' ? known(lowering, node, value) : value;
  }
  if (ts.isAsExpression(node)) {
    const value = lowering.expression(node.expression, scope, mode);
    // It only keeps the type of a literal.
    if (ts.isConstTypeReference(node.type)) return value;
    const type = checker.getTypeAtLocation(node);
    // After a test, `x as number` states what the checker knows already.
    const same = value.sort === knownSort(type);
    if (value.sort !== 'unknown' && !same) fail(node, 'as is supported only on a value of type unknown or any');
    if (!plain(type, true))
      fail(node.type, 'The checker cannot prove that the value has this type. Test the value instead');
    return same ? value : known(lowering, node, value);
  }
}
const typeofHint =
  "typeof is supported only in a comparison with one of its results, as in typeof x === 'number' or typeof x !== 'undefined'";
