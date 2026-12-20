import { proofOnly, refinement } from './syntax.js';
import { dirname, resolve } from 'node:path';
import type { Diagnostic, Expr, Fn, Location, Param, Sort, Stmt } from './ir.js';
import type { Libraries } from './library.js';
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
  [ts.SyntaxKind.SlashToken]: '/',
  [ts.SyntaxKind.PercentToken]: '%',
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

function parameterSort(param: ts.ParameterDeclaration, checker: ts.TypeChecker): Param['sort'] {
  const annotation = param.type ?? ts.getJSDocType(param);
  if (
    annotation &&
    ts.isTypeOperatorNode(annotation) &&
    annotation.operator === ts.SyntaxKind.ReadonlyKeyword &&
    ts.isArrayTypeNode(annotation.type)
  ) {
    const element = annotation.type.elementType;
    if (element.kind === ts.SyntaxKind.BigIntKeyword) return 'bigint[]';
    if (element.kind === ts.SyntaxKind.NumberKeyword) return 'number[]';
  }
  return primitive(checker.getTypeAtLocation(param), param);
}

function isArray(sort: Param['sort'] | undefined): sort is 'number[]' | 'bigint[]' {
  return sort === 'bigint[]' || sort === 'number[]';
}

type Scope = Map<string, Param['sort']>;
interface Typed {
  expr: Expr;
  sort: Sort;
}
interface Signature {
  declaration: ts.FunctionDeclaration;
  fn: Fn;
  // Library parameters retain their original names here, even though the
  // solver sees only the individual scalar fields.
  objects: Libraries;
}

function lowerBody(
  { declaration, fn, objects }: Signature,
  signatures: Map<string, Signature>,
  checker: ts.TypeChecker,
  libs: Libraries,
  float64: boolean,
) {
  const params: Scope = new Map(fn.params.map((p) => [p.name, p.sort]));
  let inContract = true;
  let loopDepth = 0;
  let inAssertion = false;
  let loopTest = false;
  let quantified = false;
  const ghosts = new Set<ts.Symbol>();
  function proofContext() {
    return !loopTest && (inContract || inAssertion || fn.spec);
  }

  // A scalar refinement is a named predicate. Translate it into ordinary
  // obligations so calls, local writes and returns all use the same solver.
  function obligation(type: ts.TypeNode | undefined, name: string, at: ts.Node) {
    if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
    const predicate = refinement(declaration.getSourceFile(), type.typeName.text);
    if (!predicate) return;
    if (fn.spec) fail(type, 'Specifications must use unrefined primitive types');
    const loc = location(at);
    const expr: Expr = { kind: 'call', name: predicate, args: [{ kind: 'var', name, loc }], loc };
    return { expr, refinement: type.typeName.text };
  }
  function write(stmt: Stmt, type: ts.TypeNode | undefined, name: string, at: ts.Node): Stmt[] {
    const check = obligation(type, name, at);
    return check ? [stmt, { kind: 'assert', loc: location(at), ...check }] : [stmt];
  }

  function expected(node: ts.Expression, scope: Scope, sort: Sort): Expr {
    const value = expression(node, scope);
    if (value.sort !== sort) fail(node, `Expected ${sort}, got ${value.sort}`);
    return value.expr;
  }

  function expression(node: ts.Expression, scope: Scope): Typed {
    const loc = location(node);
    if (ts.isParenthesizedExpression(node)) return expression(node.expression, scope);
    if (ts.isIdentifier(node)) {
      if (objects.has(node.text)) fail(node, 'Whole library objects cannot be used as values');
      const binding = checker.getSymbolAtLocation(node);
      if (binding && ghosts.has(binding) && !proofContext()) fail(node, 'Ghost values cannot affect executable code');
      if (
        float64 &&
        (node.text === 'NaN' || node.text === 'Infinity') &&
        binding?.valueDeclaration?.getSourceFile().hasNoDefaultLib
      )
        return { sort: 'number', expr: { kind: 'literal', loc, value: node.text === 'NaN' ? NaN : Infinity } };
      const sort = scope.get(node.text);
      if (!sort) return fail(node, `Unknown or unsupported variable '${node.text}'`);
      if (isArray(sort)) fail(node, 'Arrays support only .length and indexed reads');
      return { sort, expr: { loc, kind: 'var', name: node.text } };
    }
    if (
      (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression)
    ) {
      const name = node.expression.text;
      if (name === 'Number' && ts.isPropertyAccessExpression(node)) {
        const key = node.name.text;
        if (
          float64 &&
          (key === 'MAX_VALUE' ||
            key === 'MIN_VALUE' ||
            key === 'EPSILON' ||
            key === 'NaN' ||
            key === 'POSITIVE_INFINITY' ||
            key === 'NEGATIVE_INFINITY')
        ) {
          if (!checker.getSymbolAtLocation(node.expression)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
            fail(node, 'Expected the global Number object');
          return { sort: 'number', expr: { kind: 'literal', loc, value: Number[key] } };
        }
        if (
          (key === 'MIN_SAFE_INTEGER' || key === 'MAX_SAFE_INTEGER') &&
          libs.get('NumberConstructor')?.intrinsics?.has(key)
        ) {
          const binding = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
          if (!binding || !binding.getSourceFile().hasNoDefaultLib) fail(node, 'Expected the global Number object');
          return { sort: 'number', expr: { kind: 'literal', loc, value: Number[key] } };
        }
      }
      const object = objects.get(name);
      if (object) {
        if (ts.isElementAccessExpression(node) && object.elements) {
          const offset = expected(node.argumentExpression, scope, 'number');
          return {
            sort: 'number',
            expr: { kind: 'read', loc, name, offset, method: 'indexed read', spec: { ...object.elements, width: 1 } },
          };
        }
        if (!ts.isPropertyAccessExpression(node) || !object.fields.has(node.name.text))
          fail(node, 'Expected a declared library field');
        return { sort: 'number', expr: { loc, kind: 'var', name: name + '.' + node.name.text } };
      }
      const sort = scope.get(name);
      if (!isArray(sort)) fail(node, 'Expected a readonly array parameter');
      if (ts.isPropertyAccessExpression(node)) {
        if (node.name.text !== 'length') fail(node, 'Unsupported array property');
        return { sort: 'number', expr: { loc, kind: 'length', name } };
      }
      const index = expected(node.argumentExpression, scope, 'number');
      return { sort: sort === 'bigint[]' ? 'bigint' : 'number', expr: { loc, kind: 'index', name, index } };
    }
    if (ts.isBigIntLiteral(node)) {
      return {
        sort: 'bigint',
        expr: { loc, kind: 'literal', value: BigInt(node.text.slice(0, -1)) },
      };
    }
    if (ts.isNumericLiteral(node)) {
      const value = Number(node.text);
      if (!float64 && !Number.isSafeInteger(value))
        fail(node, 'Only safe integer literals are supported. Try --float64');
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
      if (float64 && op === '%' && sort === 'number') fail(node, 'Unsupported float64 remainder');
      if ((op === '/' || op === '%') && sort !== 'bigint' && !float64)
        fail(node, 'Unsupported division or remainder on numbers. Use bigint');
      return {
        sort: op === '+' || op === '-' || op === '*' || op === '/' || op === '%' ? sort : 'boolean',
        expr: { loc, kind: 'binary', op, left, right },
      };
    }
    if (ts.isConditionalExpression(node)) {
      const test = expected(node.condition, scope, 'boolean');
      const { sort, expr: yes } = expression(node.whenTrue, scope);
      const other = expected(node.whenFalse, scope, sort);
      return { sort, expr: { loc, kind: 'conditional', test, yes, else: other } };
    }
    if (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isPropertyAccessExpression(node.expression) &&
      !node.expression.questionDotToken &&
      ts.isIdentifier(node.expression.expression)
    ) {
      const receiver = node.expression.expression;
      const name = receiver.text;
      const method = node.expression.name.text;
      if (float64 && name === 'Object' && method === 'is') {
        if (!checker.getSymbolAtLocation(receiver)?.valueDeclaration?.getSourceFile().hasNoDefaultLib)
          fail(node, 'Expected the global Object object');
        if (node.arguments.length !== 2) fail(node, 'Expected two operands for Object.is');
        const [left, right] = node.arguments.map((arg) => expected(arg, scope, 'number'));
        return { sort: 'boolean', expr: { kind: 'binary', op: 'is', loc, left, right } };
      }
      if (name === 'Number' && method.startsWith('is') && libs.get('NumberConstructor')?.intrinsics?.has(method)) {
        const binding = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
        if (!binding || !binding.getSourceFile().hasNoDefaultLib) fail(node, 'Expected the global Number object');
        if (node.arguments.length !== 1) fail(node, 'Expected one argument to Number.' + method);
        const args = [expression(node.arguments[0]!, scope).expr];
        return { sort: 'boolean', expr: { kind: 'math', loc, method, args } };
      }
      if (name === 'Math' && libs.get('Math')?.intrinsics?.has(method)) {
        const binding = checker.getSymbolAtLocation(receiver)?.valueDeclaration;
        if (!binding || !binding.getSourceFile().hasNoDefaultLib) fail(node, 'Expected the global Math object');
        if (float64 && !['abs', 'sign', 'min', 'max'].includes(method))
          fail(node, 'Unsupported float64 Math.' + method);
        const variadic = method === 'min' || method === 'max';
        const arity = method === 'imul' ? 2 : 1;
        if (variadic ? node.arguments.length < 1 : node.arguments.length !== arity)
          fail(node, 'Invalid argument count for Math.' + method);
        const args = node.arguments.map((arg) => expected(arg, scope, 'number'));
        return { sort: 'number', expr: { kind: 'math', loc, method, args } };
      }
      const spec = objects.get(name)?.methods.get(method);
      if (!spec) fail(node, 'Unsupported library method');
      if (!spec.encoding && (inContract || inAssertion || fn.spec))
        fail(node, 'Unmodeled library reads inside contracts are unsupported');
      if (node.arguments.length !== 1 && !(spec.littleEndian && node.arguments.length === 2))
        fail(node, 'Invalid argument count for ' + method);
      const offset = expected(node.arguments[0]!, scope, 'number');
      const littleEndian = node.arguments[1] && expected(node.arguments[1], scope, 'boolean');
      return { sort: 'number', expr: { loc, kind: 'read', name, method, offset, littleEndian, spec } };
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !node.questionDotToken) {
      const op = marker(checker, node);
      if (op === 'forall' || op === 'exists') {
        if (float64) fail(node, 'Quantifiers need integer bounds and are unsupported in float64 mode');
        if (!proofContext()) fail(node, 'Quantifiers are proof-only');
        const [lo, hi, predicate] = node.arguments;
        if (
          node.arguments.length !== 3 ||
          !ts.isArrowFunction(predicate) ||
          predicate.parameters.length !== 1 ||
          predicate.modifiers?.length ||
          predicate.typeParameters ||
          ts.isBlock(predicate.body)
        )
          return fail(node, 'Expected a bounded quantifier with a one-parameter expression predicate');
        const param = parameterName(predicate.parameters[0]);
        if (scope.has(param.text) || objects.has(param.text)) fail(param, 'Quantifier cannot shadow a binding');
        if (primitive(checker.getTypeAtLocation(param), param) !== 'number')
          fail(param, 'Expected a numeric quantifier index');
        const saved = quantified;
        quantified = true;
        const start = expected(lo, scope, 'number');
        const upper = expected(hi, scope, 'number');
        const body = expected(predicate.body, new Map(scope).set(param.text, 'number'), 'boolean');
        quantified = saved;
        return { sort: 'boolean', expr: { kind: 'quantifier', loc, op, name: param.text, lower: start, upper, body } };
      }
      const name = node.expression.text;
      const target = signatures.get(name);
      if (!target || !resolveSymbol(node.expression, checker)?.declarations?.includes(target.declaration))
        return fail(node, 'Only direct calls to verified functions are supported');
      if (target.fn.spec) {
        if (!proofContext()) fail(node, 'Specification functions are proof-only');
        if (fn.spec && target.declaration.getStart() >= declaration.getStart())
          fail(node, 'Specifications can only reference earlier specifications');
      } else if (inContract || quantified || fn.spec) fail(node, 'Calls inside contracts are unsupported');
      if (target.objects.size) fail(node, 'Calls to functions with library object parameters are unsupported');
      if (node.arguments.length !== target.fn.params.length) fail(node, 'Wrong argument count');
      const args = node.arguments.map((arg, i): Expr => {
        const sort = target.fn.params[i]!.sort;
        if (isArray(sort)) {
          if (!ts.isIdentifier(arg) || scope.get(arg.text) !== sort)
            fail(arg, `Expected a readonly ${sort} parameter identifier`);
          return { loc: location(arg), kind: 'var', name: arg.text };
        }
        return expected(arg, scope, sort);
      });
      return { sort: target.fn.sort, expr: { loc, kind: 'call', name, args } };
    }
    return fail(node, `Unsupported expression: ${ts.SyntaxKind[node.kind]}`);
  }

  function branch(node: ts.Statement, scope: Scope): Stmt[] {
    const inner = new Map(scope);
    return ts.isBlock(node) ? node.statements.flatMap((s) => statement(s, inner)) : statement(node, inner);
  }

  function measure(arg: ts.Expression, scope: Scope): Expr {
    const value = expression(arg, scope);
    if (float64 && value.sort === 'number') fail(arg, 'Use a bigint termination measure in float64 mode');
    if (value.sort === 'boolean') fail(arg, 'Expected numeric decreases measure');
    return value.expr;
  }

  function loop(node: ts.WhileStatement, scope: Scope): Stmt {
    if (!ts.isBlock(node.statement)) fail(node, 'Unsupported while without a block');
    const { statements } = node.statement;
    const invariants: Expr[] = [];
    let decreases: Expr | undefined;
    inContract = true;
    loopTest = true;
    const test = expected(node.expression, scope, 'boolean');
    loopTest = false;
    for (const annotation of statements) {
      if (!ts.isExpressionStatement(annotation) || !ts.isCallExpression(annotation.expression)) break;
      const call = annotation.expression;
      const kind = marker(checker, call);
      if (kind !== 'invariant' && kind !== 'decreases') break;
      if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one loop annotation argument');
      const arg = call.arguments[0]!;
      if (kind === 'decreases') {
        decreases = measure(arg, scope);
        break;
      }
      invariants.push(expected(arg, scope, 'boolean'));
    }
    if (!invariants.length || !decreases)
      fail(node, 'Unsupported loop. Start the body with invariant(...) followed by decreases(...)');
    inContract = false;
    const inner = new Map(scope);
    loopDepth++;
    const body = statements.slice(invariants.length + 1).flatMap((s) => statement(s, inner));
    loopDepth--;
    return { kind: 'while', loc: location(node), test, invariants, decreases, body };
  }

  function statement(node: ts.Statement, scope: Scope): Stmt[] {
    const loc = location(node);
    if (ts.isWhileStatement(node)) return [loop(node, scope)];
    if (ts.isReturnStatement(node) && node.expression) {
      if (loopDepth) fail(node, 'Unsupported return inside a loop');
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
    if (ts.isVariableStatement(node)) {
      const ghost = proofOnly(node);
      if (ghost && (!ts.isBlock(node.parent) || node.declarationList.declarations.length !== 1))
        fail(node, 'Expected a single ghost const inside a block');
      const flags = node.declarationList.flags & ts.NodeFlags.BlockScoped;
      if (flags !== ts.NodeFlags.Const && flags !== ts.NodeFlags.Let)
        fail(node, 'Only let and const declarations are supported');
      return node.declarationList.declarations.flatMap((d) => {
        if (!ts.isIdentifier(d.name) || !d.initializer) return fail(d, 'Expected local with initializer');
        const name = d.name.text;
        if (scope.has(name) || objects.has(name)) fail(d, 'Shadowing is unsupported');
        if (ghost) inContract = true;
        const { expr, sort } = expression(d.initializer, scope);
        if (ghost) {
          inContract = false;
          const binding = checker.getSymbolAtLocation(d.name);
          if (!binding) fail(d, 'Unbound ghost local');
          ghosts.add(binding);
        }
        scope.set(name, sort);
        return write(
          { loc: location(d), kind: flags === ts.NodeFlags.Let ? 'let' : 'const', name, expr },
          d.type,
          name,
          d,
        );
      });
    }
    if (
      ts.isExpressionStatement(node) &&
      ts.isBinaryExpression(node.expression) &&
      node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const { left, right } = node.expression;
      if (!ts.isIdentifier(left)) fail(left, 'Assignment only supported for let locals');
      const binding = checker.getSymbolAtLocation(left)?.valueDeclaration;
      const sort = scope.get(left.text);
      if (
        !sort ||
        isArray(sort) ||
        !binding ||
        !ts.isVariableDeclaration(binding) ||
        !ts.isVariableDeclarationList(binding.parent) ||
        !(binding.parent.flags & ts.NodeFlags.Let)
      )
        fail(left, 'Assignment only supported for let locals');
      return write(
        { loc, kind: 'assign', name: left.text, expr: expected(right, scope, sort) },
        binding.type,
        left.text,
        node,
      );
    }
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      if (!call.questionDotToken && marker(checker, call) === 'assert' && call.arguments.length === 1) {
        inAssertion = true;
        const expr = expected(call.arguments[0]!, scope, 'boolean');
        inAssertion = false;
        return [{ loc, kind: 'assert', expr }];
      }
    }
    return fail(node, `Unsupported statement: ${ts.SyntaxKind[node.kind]}. Put requires, ensures and decreases first.`);
  }

  for (const parameter of declaration.parameters) {
    const required = obligation(parameter.type, parameterName(parameter).text, parameter);
    if (required) fn.requires.push(required.expr);
  }
  const resultName = '#return';
  const guarantee = obligation(declaration.type, resultName, declaration.type ?? declaration);
  if (guarantee) fn.ensures.push({ result: resultName, ...guarantee });
  if (fn.spec) {
    const body = declaration.body!.statements;
    if (
      declaration.modifiers?.length ||
      objects.size ||
      body.length !== 1 ||
      !ts.isReturnStatement(body[0]) ||
      !body[0].expression
    )
      return fail(
        declaration,
        'A private specification must contain one return expression and use scalar or array parameters',
      );
    fn.body.push(...statement(body[0], params));
    return;
  }
  const locals = new Map(params);
  for (const node of declaration.body!.statements) {
    if (inContract && ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      const kind = marker(checker, call);
      if (kind === 'requires' || kind === 'ensures' || kind === 'decreases') {
        if (call.questionDotToken || call.arguments.length !== 1) fail(call, 'Expected one contract argument');
        const arg = call.arguments[0]!;
        if (kind === 'requires') {
          fn.requires.push(expected(arg, params, 'boolean'));
        } else if (kind === 'decreases') {
          if (fn.decreases) fail(call, 'Only one decreases measure per function is supported');
          fn.decreases = measure(arg, params);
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
          if (params.has(result) || objects.has(result)) fail(param, 'Result cannot shadow a parameter');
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

function resolveSymbol(name: ts.Identifier, checker: ts.TypeChecker) {
  const symbol = checker.getSymbolAtLocation(name);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

function checkImport(node: ts.ImportDeclaration, sources: ts.SourceFile[], checker: ts.TypeChecker) {
  const clause = node.importClause;
  if (
    !ts.isStringLiteral(node.moduleSpecifier) ||
    !clause ||
    clause.name ||
    clause.isTypeOnly ||
    !clause.namedBindings ||
    !ts.isNamedImports(clause.namedBindings)
  )
    fail(node, 'Only named value imports are supported');
  const path = node.moduleSpecifier.text;
  const contracts = path === 'proofscript';
  if (!contracts && !path.startsWith('./') && !path.startsWith('../'))
    fail(node, 'Only proofscript and relative imports are supported');
  if (!contracts) {
    const source = node.getSourceFile();
    const requested = resolve(dirname(source.fileName), path);
    const target = checker.getSymbolAtLocation(node.moduleSpecifier)?.declarations?.find(ts.isSourceFile);
    // TypeScript can prefer foo.ts even when an explicit ./foo.js exists.
    // Only accept extension substitution when the JS is still to be built.
    const resolved = target && resolve(target.fileName);
    const tsBuild =
      source.fileName.endsWith('.ts') &&
      requested.endsWith('.js') &&
      !ts.sys.fileExists(requested) &&
      resolved === requested.slice(0, -3) + '.ts';
    if (!resolved || (!tsBuild && resolved !== requested))
      fail(node, 'Ambiguous relative import. Use the exact implementation path');
  }
  for (const specifier of clause.namedBindings.elements) {
    if (specifier.isTypeOnly) fail(specifier, 'Type imports are unsupported');
    if (contracts) continue;
    if (specifier.propertyName) fail(specifier, 'Relative imports cannot use aliases');
    const declaration = resolveSymbol(specifier.name, checker)?.valueDeclaration;
    if (!declaration || !ts.isFunctionDeclaration(declaration) || !sources.includes(declaration.getSourceFile()))
      fail(specifier, 'Import must resolve to a supplied function declaration');
  }
}

// Collect signatures first so that calls can refer to later declarations.
export function lower(
  source: ts.SourceFile | ts.SourceFile[],
  checker: ts.TypeChecker,
  libs: Libraries = new Map(),
  float64 = false,
): { functions: Fn[]; diagnostics: Diagnostic[] } {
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

  const aliases: ts.TypeAliasDeclaration[] = [];
  const sources = Array.isArray(source) ? source : [source];
  for (const file of sources)
    for (const node of file.statements)
      attempt(() => {
        if (ts.isTypeAliasDeclaration(node) && refinement(file, node.name.text)) {
          aliases.push(node);
          return;
        }
        if (ts.isImportDeclaration(node)) return checkImport(node, sources, checker);
        if (
          !ts.isFunctionDeclaration(node) ||
          !node.name ||
          !node.body ||
          node.typeParameters ||
          node.asteriskToken ||
          node.modifiers?.some((m) => m.kind !== ts.SyntaxKind.ExportKeyword && m.kind !== ts.SyntaxKind.DefaultKeyword)
        ) {
          return fail(node, 'Unsupported top-level statement. Expected a named synchronous function or named import');
        }
        const name = node.name.text;
        if (signatures.has(name)) fail(node, 'Duplicate function');
        const objects: Libraries = new Map();
        const params: Param[] = [];
        const names = new Set<string>();
        for (const param of node.parameters) {
          const id = parameterName(param).text;
          if (names.has(id)) fail(param, 'Duplicate parameter');
          names.add(id);
          const type = param.type ?? ts.getJSDocType(param);
          const library =
            type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments
              ? libs.get(type.typeName.text)
              : undefined;
          if (float64 && library) fail(param, 'Library object parameters are unsupported in float64 mode');
          if (library?.intrinsics) fail(param, 'Static intrinsic objects cannot be parameters');
          if (library) {
            objects.set(id, library);
            for (const [field, range] of library.fields) params.push({ name: id + '.' + field, sort: 'number', range });
          } else {
            const sort = parameterSort(param, checker);
            if (float64 && isArray(sort)) fail(param, 'Array parameters are unsupported in float64 mode');
            params.push({ name: id, sort });
          }
        }
        const signature = checker.getSignatureFromDeclaration(node);
        if (!signature) return fail(node, 'Missing function signature');
        const sort = primitive(checker.getReturnTypeOfSignature(signature), node);
        signatures.set(name, {
          declaration: node,
          objects,
          fn: { spec: proofOnly(node), loc: location(node), name, params, sort, requires: [], ensures: [], body: [] },
        });
      });
  for (const alias of aliases)
    attempt(() => {
      const file = alias.getSourceFile();
      const name = alias.name.text;
      if (libs.has(name)) fail(alias, 'Refinement conflicts with a library type');
      const pred = signatures.get(refinement(file, name)!)?.fn;
      if (
        !pred?.spec ||
        pred.params.length !== 1 ||
        pred.sort !== 'boolean' ||
        pred.params[0].sort !== alias.type.getText()
      )
        fail(alias, 'Expected a unary boolean specification on ' + alias.type.getText());
      function checkUse(node: ts.Node) {
        if (
          ts.isTypeReferenceNode(node) &&
          ts.isIdentifier(node.typeName) &&
          node.typeName.text === name &&
          !ts.isParameter(node.parent) &&
          !ts.isFunctionDeclaration(node.parent) &&
          !ts.isVariableDeclaration(node.parent)
        )
          fail(node, 'Use a refinement directly on a parameter, return or local');
        ts.forEachChild(node, checkUse);
      }
      checkUse(file);
    });
  for (const entry of signatures.values()) attempt(() => lowerBody(entry, signatures, checker, libs, float64));
  if (sources[0] && !signatures.size && !diagnostics.length)
    diagnostics.push({ ...location(sources[0]), message: 'No functions to verify' });
  return {
    functions: diagnostics.length ? [] : [...signatures.values()].map((s) => s.fn),
    diagnostics,
  };
}
