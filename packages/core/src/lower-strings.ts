import { builtIn } from './extensions.js';
import ts from 'typescript';
import { nullable, type Expr, type Sort, type StringMethod } from './ir.js';
import type { Scope } from './loop-inference.js';
import type { Lowering, Mode } from './lowering.js';
import { parseRegex } from './regex.js';
import { toText, untested, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

// Supported String.prototype methods and the sorts of their arguments. The
// trailing argument of the two-argument search and slice methods is optional.
const stringMethods: Partial<Record<StringMethod, { args: Sort[]; required: number; result: Sort }>> = {
  charAt: { args: ['number'], required: 1, result: 'string' },
  charCodeAt: { args: ['number'], required: 1, result: 'number' },
  indexOf: { args: ['string', 'number'], required: 1, result: 'number' },
  includes: { args: ['string', 'number'], required: 1, result: 'boolean' },
  startsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  endsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  slice: { args: ['number', 'number'], required: 1, result: 'string' },
  substring: { args: ['number', 'number'], required: 1, result: 'string' },
  replace: { args: ['string', 'string'], required: 2, result: 'string' },
  replaceAll: { args: ['string', 'string'], required: 2, result: 'string' },
  padStart: { args: ['number', 'string'], required: 1, result: 'string' },
  padEnd: { args: ['number', 'string'], required: 1, result: 'string' },
  trim: { args: [], required: 0, result: 'string' },
  trimStart: { args: [], required: 0, result: 'string' },
  trimEnd: { args: [], required: 0, result: 'string' },
  toLowerCase: { args: [], required: 0, result: 'string' },
  toUpperCase: { args: [], required: 0, result: 'string' },
};

/** The value of a string literal in the source. */
const written = (node: ts.Expression | undefined) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;

// `s.split(',')[k]`. The array itself is not modeled. Each part before the one that is read costs a search.
const maxPart = 8;
export function splitPart(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  if (!ts.isElementAccessExpression(node) || !ts.isCallExpression(node.expression)) return;
  const { expression: callee, arguments: args, typeArguments, questionDotToken } = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'split') return;
  if (!stringType(lowering.checker.getTypeAtLocation(callee.expression))) return;
  const index = node.argumentExpression;
  const part = ts.isNumericLiteral(index) ? Number(index.text) : NaN;
  if (
    node.questionDotToken ||
    callee.questionDotToken ||
    questionDotToken ||
    typeArguments ||
    args.length !== 1 ||
    !written(args[0]) ||
    !(Number.isInteger(part) && part <= maxPart)
  )
    return fail(node, splitForm);
  const loc = location(node);
  const operands = [callee.expression, args[0]!].map((x) => lowering.expected(x, scope, mode, 'string'));
  return {
    // There is always a first part.
    sort: part ? nullable('string', { null: false, undefined: true }) : 'string',
    expr: { kind: 'string', loc, method: 'split', args: [...operands, { kind: 'literal', loc, value: part }] },
  };
}
const splitForm = `split is supported only as s.split(separator)[index] with a nonempty string literal and a literal index from 0 to ${maxPart}`;

function stringType(type: ts.Type): boolean {
  const constraint = type.flags & ts.TypeFlags.TypeParameter && type.getConstraint();
  if (constraint) return stringType(constraint);
  return type.isUnion() ? type.types.every(stringType) : !!(type.flags & ts.TypeFlags.StringLike);
}

/**
 * Whether a call is `x.toString()` with a method that only the default library declares. A scalar then has the text
 * of `String(x)`.
 */
export function builtInText({ expression: callee, arguments: args }: ts.CallExpression, checker: ts.TypeChecker) {
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'toString' || args.length) return false;
  const found = checker.getSymbolAtLocation(callee.name)?.declarations;
  return !!found?.length && found.every(builtIn);
}

// Integer results of string operations and Number(x) keep the numeric sort of the mode.
export function integer(lowering: Lowering, expr: Expr): Typed {
  const { mixed, float64 } = lowering;
  if (!float64 || mixed) return { sort: 'number', expr };
  return { sort: 'float64', expr: { kind: 'convert', target: 'float64', operand: expr, loc: expr.loc } };
}

export function text(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const { checker } = lowering;
  const loc = location(node);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return { sort: 'string', expr: { kind: 'literal', loc, value: node.text } };
  if (ts.isTemplateExpression(node)) {
    let expr: Expr = { kind: 'literal', loc, value: node.head.text };
    for (const span of node.templateSpans) {
      const part = toText(lowering.expression(span.expression, scope, mode), span.expression, fail);
      expr = { kind: 'binary', op: '+', loc, left: expr, right: part };
      expr = { kind: 'binary', op: '+', loc, left: expr, right: { kind: 'literal', loc, value: span.literal.text } };
    }
    return { sort: 'string', expr };
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'String' &&
    !lowering.signatureOf(node.expression)
  ) {
    const [arg] = node.arguments;
    if (
      !builtIn(checker.getSymbolAtLocation(node.expression)?.valueDeclaration) ||
      node.questionDotToken ||
      node.typeArguments ||
      node.arguments.length !== 1 ||
      ts.isSpreadElement(arg!)
    )
      fail(node, 'Expected String(x) with the global String and one argument');
    return { sort: 'string', expr: toText(lowering.expression(arg!, scope, mode), arg!, fail) };
  }
  const access =
    ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)
      ? node
      : ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        ? node.expression
        : undefined;
  if (!access) return;
  const call = access === node ? undefined : (node as ts.CallExpression);
  if (ts.isRegularExpressionLiteral(access.expression)) {
    if (
      !call ||
      !ts.isPropertyAccessExpression(access) ||
      access.name.text !== 'test' ||
      access.questionDotToken ||
      call.questionDotToken ||
      call.typeArguments ||
      call.arguments.length !== 1
    )
      fail(node, 'Only regex.test(s) with a regular expression literal and a string argument is supported');
    const regex = access.expression.text;
    try {
      parseRegex(regex);
    } catch (error) {
      fail(access.expression, (error as Error).message);
    }
    const args = [lowering.expected(call.arguments[0]!, scope, mode, 'string')];
    return { sort: 'boolean', expr: { kind: 'string', loc, method: 'test', regex, args } };
  }
  if (call && ts.isPropertyAccessExpression(access) && access.name.text === 'toString') {
    if (ts.isOptionalChain(call))
      fail(node, 'Optional chaining on toString() is unsupported. Compare the value with null or undefined first');
    if (!builtInText(call, checker))
      fail(node, 'Only toString() of a number, bigint, boolean or string is supported, without a radix');
    const { expression: receiver } = access;
    const value = lowering.expression(receiver, scope, mode);
    if (value.sort === 'unknown') fail(node, untested('toString()'));
    return { sort: 'string', expr: toText(value, receiver, fail) };
  }
  if (!stringType(checker.getTypeAtLocation(access.expression))) {
    // Report the unsupported method in `s.split(',')[0]`, not the outer access.
    const inner = access.expression;
    if (
      ts.isCallExpression(inner) &&
      ts.isPropertyAccessExpression(inner.expression) &&
      stringType(checker.getTypeAtLocation(inner.expression.expression))
    )
      lowering.expression(inner, scope, mode);
    return;
  }
  if (access.questionDotToken || call?.questionDotToken) fail(node, 'Optional chaining on strings is unsupported');
  if (ts.isElementAccessExpression(access)) {
    const args = [
      lowering.expected(access.expression, scope, mode, 'string'),
      lowering.expected(access.argumentExpression, scope, mode, 'number'),
    ];
    return { sort: 'string', expr: { kind: 'string', loc, method: 'index', args } };
  }
  const name = access.name.text;
  if (!call) {
    if (name !== 'length') fail(node, `String property ${name} is unsupported`);
    return integer(lowering, {
      kind: 'string',
      loc,
      method: 'length',
      args: [lowering.expected(access.expression, scope, mode, 'string')],
    });
  }
  if (name === 'split') return fail(node, splitForm);
  const shape = Object.hasOwn(stringMethods, name) ? stringMethods[name as StringMethod] : undefined;
  if (!shape) return fail(node, `String method ${name} is unsupported`);
  if (call.typeArguments || call.arguments.length < shape.required || call.arguments.length > shape.args.length)
    fail(node, `Invalid argument count for String method ${name}`);
  if (name === 'replace' || name === 'replaceAll') {
    // A `$` in the replacement selects a GetSubstitution pattern, which is not modeled.
    const replacement = call.arguments[1]!;
    if (written(replacement)?.includes('$') ?? true)
      fail(replacement, `String method ${name} needs a string literal replacement without $`);
  }
  // An empty pattern matches between all code units.
  if (name === 'replaceAll' && !written(call.arguments[0]))
    fail(call.arguments[0]!, 'String method replaceAll needs a nonempty string literal pattern');
  if (name.startsWith('pad') && call.arguments[1] && written(call.arguments[1])?.length !== 1)
    fail(call.arguments[1], `String method ${name} needs a string literal of one code unit to pad with`);
  const receiver = lowering.expected(access.expression, scope, mode, 'string');
  const args = call.arguments.map((arg, i) => lowering.expected(arg, scope, mode, shape.args[i]!));
  const expr: Expr = { kind: 'string', loc, method: name as StringMethod, args: [receiver, ...args] };
  return shape.result === 'number' ? integer(lowering, expr) : { sort: shape.result, expr };
}
