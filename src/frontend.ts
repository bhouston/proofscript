import type { Diagnostic, Expr, Fn, Location, Sort, Stmt } from './ir.js';
import ts from 'typescript';

// Recognize the local binding (including import aliases), never the spelling
// of a call. A shadowing parameter called "requires" is not a contract.
function marker(checker: ts.TypeChecker, call: ts.CallExpression) {
  if (!ts.isIdentifier(call.expression)) return;
  const binding = checker.getSymbolAtLocation(call.expression)?.declarations?.[0];
  if (!binding || !ts.isImportSpecifier(binding) || binding.isTypeOnly) return;
  const clause = binding.parent.parent;
  const source = clause.parent.moduleSpecifier;
  if (clause.isTypeOnly || !ts.isStringLiteral(source) || source.text !== 'proofscript') return;
  return (binding.propertyName ?? binding.name).text;
}

const binaryOperators = {
  [ts.SyntaxKind.PlusToken]: '+',
  [ts.SyntaxKind.MinusToken]: '-',
  [ts.SyntaxKind.AsteriskToken]: '*',
  [ts.SyntaxKind.LessThanToken]: '<',
  [ts.SyntaxKind.LessThanEqualsToken]: '<=',
  [ts.SyntaxKind.GreaterThanToken]: '>',
  [ts.SyntaxKind.GreaterThanEqualsToken]: '>=',
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: '===',
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: '!==',
  [ts.SyntaxKind.AmpersandAmpersandToken]: '&&',
  [ts.SyntaxKind.BarBarToken]: '||',
} as const;

function location(node: ts.Node): Location {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart());
  return { file: source.fileName, line: line + 1, column: character + 1 };
}

class Unsupported extends Error {
  constructor(
    readonly node: ts.Node,
    message: string,
  ) {
    super(message);
  }
}

function fail(node: ts.Node, message: string): never {
  throw new Unsupported(node, message);
}

function primitive(type: ts.Type, node: ts.Node): Sort {
  if (type.isUnion()) {
    const sorts = new Set(type.types.map((t) => primitive(t, node)));
    if (sorts.size === 1) return [...sorts][0]!;
  }
  if (type.flags & ts.TypeFlags.BigIntLike) return 'bigint';
  if (type.flags & ts.TypeFlags.NumberLike) return 'number';
  if (type.flags & ts.TypeFlags.BooleanLike) return 'boolean';
  return fail(node, 'Expected bigint, number or boolean');
}

function parameterName(param: ts.ParameterDeclaration) {
  if (
    !ts.isIdentifier(param.name) ||
    param.dotDotDotToken ||
    param.questionToken ||
    param.initializer ||
    param.modifiers?.length ||
    param.name.text === 'this'
  ) {
    return fail(param, 'Only simple required parameters are supported');
  }
  return param.name;
}

type Scope = Map<string, Sort>;
interface Typed {
  expr: Expr;
  sort: Sort;
}
interface Signature {
  declaration: ts.FunctionDeclaration;
  fn: Fn;
}

function lowerBody({ declaration, fn }: Signature, signatures: Map<string, Signature>, checker: ts.TypeChecker) {
  const params: Scope = new Map(fn.params.map((p) => [p.name, p.sort]));
  let inContract = true;

  function expected(node: ts.Expression, scope: Scope, sort: Sort): Expr {
    const value = expression(node, scope);
    if (value.sort !== sort) fail(node, `Expected ${sort}, got ${value.sort}`);
    return value.expr;
  }

  function expression(node: ts.Expression, scope: Scope): Typed {
    const loc = location(node);
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, scope);
    if (ts.isIdentifier(node)) {
      const sort = scope.get(node.text);
      if (!sort) return fail(node, `Unknown or unsupported variable '${node.text}'`);
      return { sort, expr: { loc, kind: 'var', name: node.text } };
    }
    if (ts.isBigIntLiteral(node)) {
      return {
        sort: 'bigint',
        expr: { loc, kind: 'literal', value: BigInt(node.text.slice(0, -1)) },
      };
    }
    if (ts.isNumericLiteral(node)) {
      const value = Number(node.text);
      if (!Number.isSafeInteger(value)) fail(node, 'Only safe integer literals are supported');
      return { sort: 'number', expr: { loc, kind: 'literal', value } };
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      return {
        sort: 'boolean',
        expr: { loc, kind: 'literal', value: node.kind === ts.SyntaxKind.TrueKeyword },
      };
    }
    if (ts.isPrefixUnaryExpression(node)) {
      const { sort, expr: operand } = expression(node.operand, scope);
      const op = ts.tokenToString(node.operator);
      if (sort === 'boolean' ? op !== '!' : op !== '-') fail(node, 'Unsupported unary operation');
      return { sort, expr: { loc, kind: 'unary', op: op!, operand } };
    }
    if (ts.isBinaryExpression(node)) {
      const op = binaryOperators[node.operatorToken.kind as keyof typeof binaryOperators];
      if (!op) fail(node.operatorToken, 'Unsupported binary operator');
      const { sort, expr: left } = expression(node.left, scope);
      const right = expected(node.right, scope, sort);
      if (op !== '===' && op !== '!==' && (op === '&&' || op === '||') !== (sort === 'boolean')) {
        fail(node, `Invalid operands for ${op}`);
      }
      return {
        sort: op === '+' || op === '-' || op === '*' ? sort : 'boolean',
        expr: { loc, kind: 'binary', op, left, right },
      };
    }
    if (ts.isConditionalExpression(node)) {
      const test = expected(node.condition, scope, 'boolean');
      const { sort, expr: yes } = expression(node.whenTrue, scope);
      const other = expected(node.whenFalse, scope, sort);
      return { sort, expr: { loc, kind: 'conditional', test, yes, else: other } };
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !node.questionDotToken) {
      if (inContract) fail(node, 'Calls inside contracts are unsupported');
      const name = node.expression.text;
      const target = signatures.get(name);
      if (!target || !checker.getSymbolAtLocation(node.expression)?.declarations?.includes(target.declaration))
        return fail(node, 'Only direct calls to functions in this file are supported');
      if (node.arguments.length !== target.fn.params.length) fail(node, 'Wrong argument count');
      const args = node.arguments.map((arg, i) => expected(arg, scope, target.fn.params[i]!.sort));
      return { sort: target.fn.sort, expr: { loc, kind: 'call', name, args } };
    }
    return fail(node, `Unsupported expression: ${ts.SyntaxKind[node.kind]}`);
  }

  function branch(node: ts.Statement, scope: Scope): Stmt[] {
    const inner = new Map(scope);
    return ts.isBlock(node) ? node.statements.flatMap((s) => statement(s, inner)) : statement(node, inner);
  }

  function statement(node: ts.Statement, scope: Scope): Stmt[] {
    const loc = location(node);
    if (ts.isReturnStatement(node) && node.expression) {
      return [{ loc, kind: 'return', expr: expected(node.expression, scope, fn.sort) }];
    }
    if (ts.isIfStatement(node)) {
      return [
        {
          loc,
          kind: 'if',
          test: expected(node.expression, scope, 'boolean'),
          yes: branch(node.thenStatement, scope),
          else: node.elseStatement ? branch(node.elseStatement, scope) : [],
        },
      ];
    }
    if (
      ts.isVariableStatement(node) &&
      (node.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const
    ) {
      return node.declarationList.declarations.map((d) => {
        if (!ts.isIdentifier(d.name) || !d.initializer) return fail(d, 'Expected const with initializer');
        const name = d.name.text;
        if (scope.has(name)) fail(d, 'Shadowing is unsupported');
        const { expr, sort } = expression(d.initializer, scope);
        scope.set(name, sort);
        return { loc: location(d), kind: 'const', name, expr };
      });
    }
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      if (!call.questionDotToken && marker(checker, call) === 'assert' && call.arguments.length === 1) {
        return [{ loc, kind: 'assert', expr: expected(call.arguments[0]!, scope, 'boolean') }];
      }
    }
    return fail(node, `Unsupported statement: ${ts.SyntaxKind[node.kind]}. Put requires and ensures first.`);
  }

  const locals = new Map(params);
  for (const node of declaration.body!.statements) {
    if (inContract && ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      const kind = marker(checker, call);
      if (kind === 'requires' || kind === 'ensures') {
        if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one contract argument');
        const arg = call.arguments[0]!;
        if (kind === 'requires') {
          fn.requires.push(expected(arg, params, 'boolean'));
        } else {
          if (
            !ts.isArrowFunction(arg) ||
            arg.parameters.length !== 1 ||
            arg.modifiers?.length ||
            arg.typeParameters ||
            ts.isBlock(arg.body)
          ) {
            fail(arg, 'Expected a synchronous one-parameter arrow with an expression body');
          }
          const param = arg.parameters[0]!;
          const result = parameterName(param).text;
          if (params.has(result)) fail(param, 'Result cannot shadow a parameter');
          const resultType = checker.getTypeAtLocation(param);
          // An unannotated callback can infer unknown. Its value here always
          // has the return sort of the function being verified.
          if (!(resultType.flags & ts.TypeFlags.Unknown) && primitive(resultType, param) !== fn.sort)
            fail(param, 'Result type does not match function return type');
          fn.ensures.push({
            result,
            expr: expected(arg.body, new Map(params).set(result, fn.sort), 'boolean'),
          });
        }
        continue;
      }
    }
    inContract = false;
    fn.body.push(...statement(node, locals));
  }
}

// Collect signatures first so that calls can refer to later declarations.
export function lower(source: ts.SourceFile, checker: ts.TypeChecker): { functions: Fn[]; diagnostics: Diagnostic[] } {
  const signatures = new Map<string, Signature>();
  const diagnostics: Diagnostic[] = [];
  function attempt(action: () => void) {
    try {
      action();
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      diagnostics.push({ ...location(e.node), message: e.message });
    }
  }

  for (const node of source.statements)
    attempt(() => {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier) &&
        node.moduleSpecifier.text === 'proofscript'
      )
        return;
      if (
        !ts.isFunctionDeclaration(node) ||
        !node.name ||
        !node.body ||
        node.typeParameters ||
        node.asteriskToken ||
        node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword && m.kind !== ts.SyntaxKind.DefaultKeyword)
      ) {
        return fail(
          node,
          'Unsupported top-level statement. Expected a named synchronous function or proofscript import',
        );
      }
      const name = node.name.text;
      if (signatures.has(name)) fail(node, 'Duplicate function');
      const params = node.parameters.map((param) => ({
        name: parameterName(param).text,
        sort: primitive(checker.getTypeAtLocation(param), param),
      }));
      if (new Set(params.map((p) => p.name)).size !== params.length) fail(node, 'Duplicate parameter');
      const signature = checker.getSignatureFromDeclaration(node);
      if (!signature) return fail(node, 'Missing function signature');
      const sort = primitive(checker.getReturnTypeOfSignature(signature), node);
      signatures.set(name, {
        declaration: node,
        fn: { loc: location(node), name, params, sort, requires: [], ensures: [], body: [] },
      });
    });
  for (const entry of signatures.values()) attempt(() => lowerBody(entry, signatures, checker));
  if (!signatures.size && !diagnostics.length)
    diagnostics.push({ ...location(source), message: 'No functions to verify' });
  return {
    functions: diagnostics.length ? [] : [...signatures.values()].map((s) => s.fn),
    diagnostics,
  };
}
