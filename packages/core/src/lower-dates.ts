import ts from 'typescript';
import { isDate } from './declared-sorts.js';
import type { Expr } from './ir.js';
import type { Scope } from './loop-inference.js';
import { platformGlobal } from './lower-unknown.js';
import { convert, type Lowering, type Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

// A Date has the sort unknown, and its time value is a function of the object, since no checked code changes one. The
// other getters depend on a time zone, also on that of a subclass, so only the ranges of the ES pack are known of them.

/** The time value of a Date, or of a `new Date(x)`, which has no value of its own. Undefined for anything else. */
function timeValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Expr | undefined {
  if (ts.isParenthesizedExpression(node)) return timeValue(lowering, node.expression, scope, mode);
  const { checker, fn } = lowering;
  const loc = location(node);
  if (isDateCall(node, checker)) {
    const [value, ...others] = node.arguments ?? [];
    if (!value || others.length || ts.isSpreadElement(value))
      return fail(node, 'new Date is supported only with one argument, which is a number, a string or a Date');
    const copied = timeValue(lowering, value, scope, mode);
    if (copied) return copied;
    const given = lowering.expression(value, scope, mode);
    // The engine makes a new value for each parse, which would be the same one for every index or argument here.
    if ((given.sort === 'string' || given.sort === 'unknown') && (mode.quantified || fn.spec))
      fail(node, 'new Date(x) is supported here only for a number or a Date. Two parses of a string are unrelated');
    return { kind: 'date', of: 'new', operand: convert(given, 'unknown', value), loc };
  }
  if (!isDate(checker.getTypeAtLocation(node))) return;
  const { sort, expr } = lowering.expression(node, scope, mode);
  return sort === 'unknown' ? { kind: 'date', of: 'time', operand: expr, loc } : undefined;
}

const isDateCall = (node: ts.Expression, checker: ts.TypeChecker): node is ts.NewExpression =>
  ts.isNewExpression(node) && platformGlobal(node.expression, checker) && node.expression.text === 'Date';

/** `+d`, `d1 < d2`, a call of a method of a Date, and `new Date(x)` where it cannot be. */
export function dateValue(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker, libs, fn, mixed, float64 } = lowering;
  const loc = location(node);
  const time = (value: ts.Expression) => timeValue(lowering, value, scope, mode);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.PlusToken) {
    const expr = time(node.operand);
    return expr && { sort: 'float64', expr };
  }
  if (ts.isBinaryExpression(node) && /^[<>]=?$/.test(node.operatorToken.getText())) {
    const left = time(node.left);
    const right = left && time(node.right);
    return right && { sort: 'boolean', expr: { kind: 'binary', op: node.operatorToken.getText(), left, right, loc } };
  }
  if (isDateCall(node, checker))
    fail(
      node,
      'new Date(x) is supported only where its time value is used at once, as in +new Date(x), new Date(x).getTime() and new Date(x) < new Date(y)',
    );
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name, questionDotToken } = node.expression;
  if (questionDotToken || node.questionDotToken || !isDate(checker.getTypeAtLocation(receiver))) return;
  const date = time(receiver);
  if (!date) return;
  const method = name.text;
  if (method.startsWith('set'))
    fail(node, `Date.${method} is unsupported, because a checked function cannot change a Date`);
  const exact = method === 'getTime' || method === 'valueOf';
  const spec = libs.get('Date')?.external.get(method);
  if (!exact && !spec)
    fail(node, `Date.${method} is unsupported. Use getTime, or a getter such as getMonth or getUTCHours`);
  if (node.arguments.length) fail(node, `Expected no arguments for Date.${method}`);
  if (exact) return { sort: 'float64', expr: date };
  if (mode.inContract || mode.inAssertion || mode.quantified || fn.spec || fn.lemma)
    fail(
      node,
      `Date.${method} is supported only in executable code, because two calls are unrelated here. Use getTime() in a contract`,
    );
  if (!mixed && !float64) fail(node, `Date.${method} requires float64 mode`);
  return { sort: 'float64', expr: { kind: 'external', receiver: 'Date', spec: spec!, args: [], date, loc } };
}
