import { unwrap } from './constant-tables.js';
import { builtIn } from './extensions.js';
import ts from 'typescript';
import { nullable, type Expr, type Sort, type Stmt, type StringMethod } from './ir.js';
import type { Scope } from './loop-inference.js';
import { convert, executable, type Lowering, type Mode } from './lowering.js';
import { namedConstant } from './module-scope.js';
import { coversSet, fixedText, parseMatch, parseRegex, type Match } from './regex.js';
import { maxRepeat } from './strings.js';
import { toText, type Typed } from './scalar.js';
import { fail, location } from './unsupported.js';

// Supported String.prototype methods and the sorts of their arguments. The
// trailing argument of the two-argument search and slice methods is optional.
const stringMethods: Partial<Record<StringMethod, { args: Sort[]; required: number; result: Sort }>> = {
  charAt: { args: ['number'], required: 1, result: 'string' },
  charCodeAt: { args: ['number'], required: 1, result: 'number' },
  indexOf: { args: ['string', 'number'], required: 1, result: 'number' },
  lastIndexOf: { args: ['string', 'number'], required: 1, result: 'number' },
  includes: { args: ['string', 'number'], required: 1, result: 'boolean' },
  startsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  endsWith: { args: ['string', 'number'], required: 1, result: 'boolean' },
  slice: { args: ['number', 'number'], required: 1, result: 'string' },
  substring: { args: ['number', 'number'], required: 1, result: 'string' },
  replace: { args: ['string', 'string'], required: 2, result: 'string' },
  replaceAll: { args: ['string', 'string'], required: 2, result: 'string' },
  repeat: { args: ['number'], required: 1, result: 'string' },
  padStart: { args: ['number', 'string'], required: 1, result: 'string' },
  padEnd: { args: ['number', 'string'], required: 1, result: 'string' },
  trim: { args: [], required: 0, result: 'string' },
  trimStart: { args: [], required: 0, result: 'string' },
  trimEnd: { args: [], required: 0, result: 'string' },
  toLowerCase: { args: [], required: 0, result: 'string' },
  toUpperCase: { args: [], required: 0, result: 'string' },
};

/** The value of a string literal in the source, or of a constant that is one. */
function written({ checker, constants }: Lowering, node: ts.Expression | undefined) {
  const value = node && unwrap(namedConstant(node, checker, constants)?.initializer ?? node);
  return value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) ? value.text : undefined;
}

// The array of `s.split(',')` is not modeled, only what is read from it. Each part before the one that is read costs
// a search.
const maxPart = 8;
const splitForm = `split is supported only with a string literal as the separator, and with [index], .length, .at(index), .pop() or .shift() on the result. The index is a literal from 0 to ${maxPart}, or -1 in .at(-1). A const can hold the result, without .pop() and .shift()`;

/** Whether a call is `s.split(...)` on a string. */
const isSplit = (node: ts.Expression, checker: ts.TypeChecker): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === 'split' &&
  stringType(checker.getTypeAtLocation(node.expression.expression));

/** A string literal, or a regular expression whose first match can be told exactly. */
type Pattern = { text: string; regex?: string; match?: Match };

/** The pattern of a split or a replacement. One that matches a single text is that text. */
function patternOf(lowering: Lowering, node: ts.Expression | undefined, global: boolean): Pattern | undefined {
  if (!node || !ts.isRegularExpressionLiteral(node)) {
    const value = written(lowering, node);
    return value === undefined ? undefined : { text: value };
  }
  // The g flag changes which matches a method uses, not what matches.
  const regex = global ? node.text.replace(/g(?=[a-z]*$)/, '') : node.text;
  try {
    const match = parseMatch(regex);
    const value = fixedText(match);
    return value === undefined ? { text: regex, regex, match } : { text: value };
  } catch (error) {
    return fail(node, (error as Error).message);
  }
}

/** The separator of a supported split. */
function separatorOf(lowering: Lowering, node: ts.CallExpression): Pattern {
  const [separator] = node.arguments;
  if (ts.isOptionalChain(node) || node.typeArguments || node.arguments.length !== 1) return fail(node, splitForm);
  const pattern = patternOf(lowering, separator, true) ?? fail(node, splitForm);
  if (pattern.match?.start || pattern.match?.end) fail(node, 'split needs a regular expression without ^ and $');
  return pattern;
}

/** The split that a const local holds, whose string is in a local of its own. */
function splitOfLocal({ checker }: Lowering, node: ts.Expression): ts.CallExpression | undefined {
  const d = ts.isIdentifier(node) && checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (!d || !ts.isVariableDeclaration(d) || !d.initializer) return;
  const value = unwrap(d.initializer);
  return isSplit(value, checker) ? value : undefined;
}
const splitSource = (name: string) => name + '#split';

/** `const parts = s.split(',')`. The local keeps the string, and each read of the array becomes a read of the string. */
export function splitLocal(
  lowering: Lowering,
  d: ts.VariableDeclaration,
  name: string,
  scope: Scope,
): Stmt[] | undefined {
  const split = splitOfLocal(lowering, d.name as ts.Identifier);
  if (!split) return;
  if (!(d.parent.flags & ts.NodeFlags.Const)) fail(d, 'Array locals must be const');
  separatorOf(lowering, split);
  const { expression: source } = split.expression as ts.PropertyAccessExpression;
  const expr = lowering.expected(source, scope, executable, 'string');
  scope.set(splitSource(name), 'string');
  return [{ loc: location(d), kind: 'const', name: splitSource(name), expr }];
}

/** The value of an integer literal from 0 to `max`. */
function literalIndex(node: ts.Expression, max: number): number | undefined {
  const value = ts.isNumericLiteral(node) ? Number(node.text) : NaN;
  return Number.isInteger(value) && value <= max ? value : undefined;
}

/** The index of the part that `node` reads from a split, or undefined for any other use. */
function partIndex(node: ts.Expression, local: boolean): number | undefined {
  const call = ts.isCallExpression(node) ? node : undefined;
  const access = (call?.expression ?? node) as ts.AccessExpression;
  const [index, extra] = call?.arguments ?? [];
  if (ts.isOptionalChain(node) || extra) return;
  if (ts.isElementAccessExpression(access)) return call ? undefined : literalIndex(access.argumentExpression, maxPart);
  const method = call && access.name.text;
  if (method === 'at') return index?.getText() === '-1' ? -1 : index && literalIndex(index, maxPart);
  // Both change the array, which nothing else can see unless it has a name.
  if (local || index) return;
  return method === 'pop' ? -1 : method === 'shift' ? 0 : undefined;
}

/** What code reads from the array of a split. A part or a code unit can be undefined. */
function splitRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const access = ts.isCallExpression(node) ? node.expression : node;
  if (!ts.isElementAccessExpression(access) && !ts.isPropertyAccessExpression(access)) return;
  const array = access.expression;
  const local = splitOfLocal(lowering, array);
  const split = local ?? (isSplit(array, lowering.checker) ? array : undefined);
  if (!split) return;
  const { text: separator, regex, match } = separatorOf(lowering, split);
  const loc = location(node);
  const { expression: source } = split.expression as ts.PropertyAccessExpression;
  const name = local && splitSource(lowering.irName(array as ts.Identifier));
  if (name && !scope.has(name)) return;
  const string: Expr = name ? { kind: 'var', loc, name } : lowering.expected(source, scope, mode, 'string');
  const operands = [string, ...(separator ? [{ kind: 'literal', loc, value: separator } as const] : [])];
  if (
    access === node &&
    ts.isPropertyAccessExpression(access) &&
    access.name.text === 'length' &&
    !ts.isOptionalChain(node)
  )
    return integer(lowering, {
      kind: 'string',
      loc,
      method: separator ? 'split().length' : 'length',
      args: operands,
      ...(regex && { regex }),
    });
  const part = partIndex(node, !!local) ?? fail(node, splitForm);
  if (part < 0 && match && !coversSet(match))
    fail(node, 'The last part of a split is supported only for a regular expression that is one set of characters');
  if (part < 0 && !match && overlaps(separator))
    fail(
      node,
      `The last part of a split is unsupported for the separator ${JSON.stringify(separator)}, because two of its matches could overlap`,
    );
  const index: Expr = { kind: 'literal', loc, value: part };
  // An empty separator gives the code units, and no part at all for an empty string.
  const expr: Expr = {
    kind: 'string',
    loc,
    method: separator ? 'split' : 'at',
    args: [...operands, index],
    ...(regex && { regex }),
  };
  if (!separator || part > 0) return { sort: optional, expr };
  // The array has at least one part.
  const value: Typed = { sort: 'string', expr };
  return access === node ? value : { sort: optional, expr: convert(value, optional, node) };
}

/** The text before, between and after the uses of the match in a callback such as `(match) => open + match + close`. */
function aroundMatch(lowering: Lowering, node: ts.SignatureDeclaration, scope: Scope, mode: Mode): Expr[] {
  const form =
    'A function as the replacement is supported only as (match) => open + match + close, where each other part is a string literal or a variable';
  const [param, extra] = node.parameters;
  if (!ts.isArrowFunction(node) || node.modifiers || !param || extra) return fail(node, form);
  if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer) return fail(node, form);
  const match = param.name.text;
  const texts: Expr[] = [{ kind: 'literal', loc: location(node), value: '' }];
  const add = (right: Expr) => texts.push({ kind: 'binary', op: '+', loc: right.loc, left: texts.pop()!, right });
  const read = (part: ts.Node): void => {
    const loc = location(part);
    if (ts.isTemplateExpression(part)) {
      add({ kind: 'literal', loc, value: part.head.text });
      for (const { expression, literal } of part.templateSpans) {
        read(expression);
        add({ kind: 'literal', loc, value: literal.text });
      }
    } else if (ts.isParenthesizedExpression(part)) read(part.expression);
    else if (ts.isBinaryExpression(part) && part.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      read(part.left);
      read(part.right);
    } else if (ts.isIdentifier(part) && part.text === match) texts.push({ kind: 'literal', loc, value: '' });
    else if (ts.isIdentifier(part) || ts.isStringLiteralLike(part)) add(lowering.expected(part, scope, mode, 'string'));
    else fail(part, form);
  };
  read(node.body);
  return texts.length > 1 ? texts : fail(node, form);
}

const optional = nullable('string', { null: false, undefined: true });

/** Whether a string can start inside another occurrence of itself, as in `aa` or `aba`. */
const overlaps = (text: string) =>
  Array.from({ length: text.length }, (_, k) => k).some((k) => k && text.startsWith(text.slice(k)));

/** A read that gives undefined where a string or the array of a split has nothing: `s.at(i)` and `s.split(',')[k]`. */
export function optionalRead(lowering: Lowering, node: ts.Expression, scope: Scope, mode: Mode): Typed | undefined {
  const read = splitRead(lowering, node, scope, mode);
  if (read || !ts.isCallExpression(node)) return read;
  const { expression: callee, arguments: args } = node;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'at') return;
  if (!stringType(lowering.checker.getTypeAtLocation(callee.expression))) return;
  if (ts.isOptionalChain(node)) fail(node, 'Optional chaining on strings is unsupported');
  if (args.length !== 1) fail(node, 'Invalid argument count for String method at');
  const operands = [
    lowering.expected(callee.expression, scope, mode, 'string'),
    lowering.expected(args[0]!, scope, mode, 'number'),
  ];
  return { sort: optional, expr: { kind: 'string', loc: location(node), method: 'at', args: operands } };
}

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
    return { sort: 'string', expr: toText(lowering.expression(receiver, scope, mode), receiver, fail) };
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
    const [first, replacement] = call.arguments as unknown as [ts.Expression, ts.Expression];
    const literal = ts.isRegularExpressionLiteral(first) ? first : undefined;
    const global = !!literal && /g[a-z]*$/.test(literal.text);
    const pattern = literal && patternOf(lowering, literal, global);
    if (literal && name === 'replaceAll' && !global) fail(first, 'replaceAll throws a TypeError without the g flag');
    if (global && pattern?.regex && written(lowering, replacement)?.includes('$') === false)
      fail(first, 'The g flag is supported only for a regular expression that matches a single text, such as /_/g');
    const around = ts.isFunctionLike(replacement) && aroundMatch(lowering, replacement, scope, mode);
    if (pattern || around) {
      const operands: Expr[] = [
        lowering.expected(access.expression, scope, mode, 'string'),
        pattern ? { kind: 'literal', loc, value: pattern.text } : lowering.expected(first, scope, mode, 'string'),
        ...(around || [lowering.expected(replacement, scope, mode, 'string')]),
      ];
      const regex = pattern?.regex;
      const method = global ? 'replaceAll' : (name as StringMethod);
      return { sort: 'string', expr: { kind: 'string', loc, method, args: operands, ...(regex && { regex }) } };
    }
  }
  if (name.startsWith('pad') && call.arguments[1] && written(lowering, call.arguments[1])?.length !== 1)
    fail(call.arguments[1], `String method ${name} needs a string literal of one code unit to pad with`);
  const count = name === 'repeat' ? literalIndex(call.arguments[0]!, maxRepeat) : undefined;
  if (name === 'repeat' && count === undefined && written(lowering, access.expression) === undefined)
    fail(node, `repeat needs a string literal to repeat, or a literal count of at most ${maxRepeat}`);
  const receiver = lowering.expected(access.expression, scope, mode, 'string');
  const args = call.arguments.map((arg, i): Expr =>
    count === undefined ? lowering.expected(arg, scope, mode, shape.args[i]!) : { kind: 'literal', loc, value: count },
  );
  const expr: Expr = { kind: 'string', loc, method: name as StringMethod, args: [receiver, ...args] };
  return shape.result === 'number' ? integer(lowering, expr) : { sort: shape.result, expr };
}
