import ts from 'typescript';
import { isDate } from './declared-sorts.js';
import { setters } from './dates.js';
import type { Expr, Stmt } from './ir.js';
import type { Scope } from './loop-inference.js';
import { platformGlobal } from './lower-unknown.js';
import { convert, executable, type Lowering, type Mode } from './lowering.js';
import type { Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

// A Date has the sort unknown, and its time value is a function of the object, since no checked code changes one. The
// other getters depend on a time zone, also on that of a subclass, so only the ranges of the ES pack are known of them.
// A Date that the function makes itself is a local with the sort of its time value, which a setter assigns. That is
// enough because nothing else can reach the object.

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
  if (ts.isIdentifier(node) && lowering.dates.has(lowering.irName(node)))
    return { kind: 'date', of: 'own', operand: { kind: 'var', name: lowering.irName(node), loc }, loc };
  if (!isDate(checker.getTypeAtLocation(node))) return;
  const { sort, expr } = lowering.expression(node, scope, mode);
  return sort === 'unknown' ? { kind: 'date', of: 'time', operand: expr, loc } : undefined;
}

const isDateCall = (node: ts.Expression, checker: ts.TypeChecker): node is ts.NewExpression =>
  ts.isNewExpression(node) && platformGlobal(node.expression, checker) && node.expression.text === 'Date';

export const dateUse = (name: string) =>
  `The Date ${name} that this function makes can be used only through its methods, +${name}, a comparison such as ${name} < other, and new Date(${name}), and not in a nested function. It cannot be a result, an argument or part of another value. Use ${name}.getTime() there`;

/** Whether a use of a Date reads its time value or calls a method. */
function direct(use: ts.Identifier, checker: ts.TypeChecker): boolean {
  let node: ts.Expression = use;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent))
    return !parent.questionDotToken && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.PlusToken;
  if (ts.isBinaryExpression(parent)) return /^[<>]=?$/.test(parent.operatorToken.getText());
  return isDateCall(parent as ts.Expression, checker);
}

/** `const d = new Date(x)`: a Date that only this function can see. */
export function newDate(lowering: Lowering, d: ts.VariableDeclaration, name: string, scope: Scope): Stmt[] | undefined {
  const { checker, mixed, float64 } = lowering;
  const init = d.initializer!;
  if (!lowering.nullable || !isDateCall(init, checker)) return;
  if (!(d.parent.flags & ts.NodeFlags.Const) || !ts.isVariableStatement(d.parent.parent))
    fail(d, 'A local for new Date(x) must be a const in a statement of its own');
  if (!mixed && !float64) fail(d, 'A local for new Date(x) requires float64 mode');
  if (!isDate(checker.getTypeAtLocation(d.name))) fail(d, 'A local for new Date(x) must have the type Date');
  const own = ts.findAncestor(d, ts.isFunctionLike);
  const check = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node !== d.name && lowering.irName(node) === name)
      if (ts.findAncestor(node, ts.isFunctionLike) !== own || !direct(node, checker)) fail(node, dateUse(node.text));
    ts.forEachChild(node, check);
  };
  check(d.parent.parent.parent);
  const loc = location(d);
  const expr: Expr = { kind: 'date', of: 'own', operand: timeValue(lowering, init, scope, executable)!, loc };
  scope.set(name, 'float64');
  lowering.dates.add(name);
  return [{ loc, kind: 'const', name, expr }];
}

/** `d.setHours(0, 0, 0, 0)` as a statement, for a Date that the function makes. */
export function dateUpdate(lowering: Lowering, call: ts.CallExpression, scope: Scope): Stmt[] | undefined {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !callee.name.text.startsWith('set')) return;
  const operand = timeValue(lowering, callee.expression, scope, executable);
  if (operand?.kind !== 'date' || operand.of !== 'own' || operand.operand.kind !== 'var') return;
  const loc = location(call);
  const method = callee.name.text;
  const field = method.slice('set'.length);
  const unit = field.replace(/^UTC/, '');
  const most = method === 'setTime' ? 1 : Object.hasOwn(setters, unit) ? setters[unit]!.length : 0;
  if (!most) fail(call, `Date.${method} is unsupported. Use setTime, or a setter such as setMonth or setUTCHours`);
  if (!call.arguments.length || call.arguments.length > most || call.arguments.some(ts.isSpreadElement))
    fail(call, `Expected ${most > 1 ? `1 to ${most} arguments` : 'one argument'} for Date.${method}`);
  const args = call.arguments.map((arg) => lowering.expected(arg, scope, executable, 'float64'));
  const [first] = args;
  const clipped: Expr = {
    kind: 'date',
    of: 'new',
    operand: convert({ sort: 'float64', expr: first! }, 'unknown', call),
    loc,
  };
  const expr: Expr =
    method === 'setTime'
      ? { kind: 'date', of: 'own', operand: clipped, loc }
      : { kind: 'date', of: 'set', name: field, operand, args, loc };
  return [{ loc, kind: 'assign', name: operand.operand.name, expr }];
}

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
      'new Date(x) is supported only as the value of a const, or where its time value is used at once, as in +new Date(x), new Date(x).getTime() and new Date(x) < new Date(y)',
    );
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
  const { expression: receiver, name, questionDotToken } = node.expression;
  if (questionDotToken || node.questionDotToken || !isDate(checker.getTypeAtLocation(receiver))) return;
  const date = time(receiver);
  if (!date) return;
  const method = name.text;
  const own = date.kind === 'date' && date.of === 'own';
  if (method.startsWith('set'))
    fail(
      node,
      own
        ? `Call Date.${method} only as a statement, and read the new time with getTime()`
        : `Date.${method} is supported only for a Date that the function makes itself, as in const d = new Date(x)`,
    );
  const exact = method === 'getTime' || method === 'valueOf';
  const spec = libs.get('Date')?.external.get(method);
  if (!exact && !spec)
    fail(node, `Date.${method} is unsupported. Use getTime, or a getter such as getMonth or getUTCHours`);
  if (node.arguments.length) fail(node, `Expected no arguments for Date.${method}`);
  if (exact) return { sort: 'float64', expr: date };
  const utc = own && /^getUTC(.*)$/.exec(method)?.[1];
  if (utc && !mode.quantified)
    return { sort: 'float64', expr: { kind: 'date', of: 'get', name: utc, operand: date, args: [], loc } };
  if (mode.inContract || mode.inAssertion || mode.quantified || fn.spec || fn.lemma)
    fail(
      node,
      `Date.${method} is supported only in executable code, because two calls are unrelated here. Use getTime() in a contract`,
    );
  if (!mixed && !float64) fail(node, `Date.${method} requires float64 mode`);
  return { sort: 'float64', expr: { kind: 'external', receiver: 'Date', spec: spec!, args: [], date, loc } };
}
