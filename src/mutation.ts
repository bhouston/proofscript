import ts from 'typescript';
import { singleExpression } from './contract-expression.js';
import { Aliases } from './alias.js';
import { hasMethodCall, Methods, namedType, type ClassRef } from './methods.js';
import type { Diagnostic } from './ir.js';

export type Piece = { origin: number; text: string; postcondition?: boolean; precondition?: string };
type Reference = { root: string; type?: ClassRef };
type Value = string | Reference;
type Scope = Map<string, Value>;

function scalar(value: Value) {
  if (typeof value !== 'string') throw new Error('Expected a scalar expression');
  return value;
}

function contract(tag: ts.JSDocTag) {
  const value = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  if (!singleExpression(value) || /\$/.test(value) || !/^[ \t]+/.test(raw) || !raw.trimStart().startsWith(value))
    throw new Error('Expected a single-line contract expression');
  const parsed = ts.createSourceFile('contract.js', '(' + value + ')', ts.ScriptTarget.ES2022, true);
  const { parseDiagnostics } = parsed as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
  if (parseDiagnostics.length || parsed.statements.length !== 1 || !ts.isExpressionStatement(parsed.statements[0]!))
    throw new Error('Expected a single contract expression');
  return parsed.statements[0].expression;
}

// Inline straight-line methods into a single scalar procedure. Each call
// captures scalar arguments before the first write and retains object identity.
// The caller proves preconditions at the call site. No callee guarantees are
// assumed: even a contract-free helper is checked through its actual body.
export function mutationSource(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  objects: Set<string>,
  params: Map<string, string>,
  error: (offset: number, message: string) => Diagnostic,
  methods: Methods,
): Piece[] | Diagnostic {
  const start = method.getStart();
  const roots = new Set<string>();
  const aliases = new Aliases(roots);
  const fields = new Set<string>();
  let mutated = false;
  const statements: Piece[] = [];
  const requires: Piece[] = [];
  const active = new Set<ts.MethodDeclaration>();
  let origin = start;
  let next = 0;
  let calls = 0;
  const scope: Scope = new Map();
  const input = { root: 'this', type: { file: method.getSourceFile(), name: name.split('$')[0]! } };
  scope.set('this', input);
  for (const p of method.parameters) {
    const id = p.name.getText();
    if (id === 'result') return error(start, 'Reserved result parameter');
    scope.set(id, objects.has(id) ? { root: id, type: namedType(ts.getJSDocType(p)) } : id);
  }

  function capture(value: Value): Value {
    if (typeof value !== 'string') return value;
    const id = 'local$$' + next++;
    statements.push({ origin, text: 'const ' + id + ' = ' + value + ';\n' });
    return id;
  }

  function reference(n: ts.Expression, env: Scope): Reference {
    const value = expression(n, env, 'body');
    if (typeof value === 'string') throw new Error('Expected a named object receiver');
    return value;
  }

  function readField(ref: Reference, key: string, before: boolean): Value {
    // Resolve declared object members of the enclosing class lazily. This
    // keeps nested vectors distinct from their numeric coordinates.
    if (ref.type && ref.type.name === input.type.name && ref.type.file === input.type.file && !ref.root.includes('$')) {
      const type = methods.field(input.type, key);
      if (type) {
        const root = ref.root + '$' + key;

        return { root, type };
      }
    }
    fields.add(key);
    roots.add(ref.root);
    return before ? ref.root + '$' + key : aliases.read(ref.root, key);
  }

  function expression(n: ts.Expression, env: Scope, phase: 'body' | 'requires' | 'ensures' | 'callee'): Value {
    const expr = (x: ts.Expression): Value => expression(x, env, phase);
    const num = (x: ts.Expression) => scalar(expr(x));
    if (ts.isParenthesizedExpression(n)) return expr(n.expression);
    if (
      ts.isNumericLiteral(n) ||
      [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.BigIntLiteral].includes(n.kind)
    )
      return n.getText();
    if (ts.isIdentifier(n) || n.kind === ts.SyntaxKind.ThisKeyword) {
      const value = env.get(n.getText());
      if (value !== undefined) return value;
      if (['Infinity', 'NaN'].includes(n.getText())) return n.getText();
      throw new Error('Unknown method binding ' + n.getText());
    }
    if (ts.isPropertyAccessExpression(n) && !n.questionDotToken && ts.isIdentifier(n.name)) {
      const base = expr(n.expression);
      if (typeof base === 'string') throw new Error('Expected an object field');
      return readField(base, n.name.text, phase === 'requires');
    }
    if (
      ts.isPrefixUnaryExpression(n) &&
      [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.ExclamationToken].includes(n.operator)
    )
      return '(' + ts.tokenToString(n.operator) + ' ' + num(n.operand) + ')';
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.getText();
      if (
        (n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
        op === ','
      )
        throw new Error('Expected a pure expression');
      if ((op === '&&' || op === '||') && hasMethodCall(n.right))
        throw new Error('Conditional method calls are unsupported');
      const a = hasMethodCall(n.right) ? capture(expr(n.left)) : expr(n.left);
      const b = expr(n.right);
      if (typeof a !== 'string' && typeof b !== 'string' && (op === '===' || op === '!==')) {
        if (a.root === b.root) return op === '===' ? 'true' : 'false';
        roots.add(a.root);
        roots.add(b.root);
        return (op === '!==' ? '!' : '') + aliases.identity(a.root, b.root);
      }
      return '(' + scalar(a) + ' ' + op + ' ' + scalar(b) + ')';
    }
    if (ts.isConditionalExpression(n) && !hasMethodCall(n.whenTrue) && !hasMethodCall(n.whenFalse))
      return '(' + num(n.condition) + ' ? ' + num(n.whenTrue) + ' : ' + num(n.whenFalse) + ')';
    if (ts.isCallExpression(n) && !n.questionDotToken) {
      const fn = n.expression;
      if (
        ts.isIdentifier(fn) &&
        fn.text === 'old' &&
        phase === 'ensures' &&
        n.arguments.length === 1 &&
        ts.isPropertyAccessExpression(n.arguments[0]!)
      )
        return scalar(expression(n.arguments[0]!, env, 'requires'));
      if (ts.isPropertyAccessExpression(fn) && !fn.questionDotToken && ts.isIdentifier(fn.name)) {
        if (['Math', 'Number', 'Object'].includes(fn.expression.getText())) {
          if (n.arguments.length > 1 && n.arguments.some(hasMethodCall))
            throw new Error('Expected simple intrinsic arguments');
          return fn.getText() + '(' + n.arguments.map(num).join(',') + ')';
        }
        if (phase !== 'body') throw new Error('Method calls in contracts are unsupported');
        const receiver = reference(fn.expression, env);
        if (!receiver.type) throw new Error('Ambiguous method receiver type');
        const target = methods.method(receiver.type, fn.name.text);
        if (target.parameters.length !== n.arguments.length) throw new Error('Expected all method arguments');
        const frame: Scope = new Map([['this', receiver]]);
        for (const [i, p] of target.parameters.entries()) {
          const id = p.name.getText();
          const type = ts.getJSDocType(p);
          if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken || !type || frame.has(id))
            throw new Error('Expected simple typed method parameters');
          const arg = capture(expr(n.arguments[i]!));
          const types = ts.isUnionTypeNode(type) ? type.types : [type];
          if (
            typeof arg === 'string'
              ? !['number', 'boolean', 'bigint'].includes(type.getText())
              : !types.every(namedType)
          )
            throw new Error('Incorrect method argument kind');
          frame.set(id, arg);
        }
        if (++calls > 128 || active.has(target)) throw new Error('Recursive or excessive method expansion');
        for (const tag of ts.getJSDocTags(target)) {
          if (tag.tagName.text !== 'requires') continue;
          const check = scalar(expression(contract(tag), frame, 'callee'));
          statements.push({
            origin,
            precondition: receiver.type.name + '.' + fn.name.text,
            text: 'post$$assert(' + check + ');\n',
          });
        }
        return run(target, frame);
      }
    }
    throw new Error('Unsupported method expression: ' + n.getText());
  }

  function run(m: ts.MethodDeclaration, args: Scope): Value {
    active.add(m);
    const env = new Map(args);
    const body = m.body!.statements;
    const last = body.at(-1);
    if (!last || !ts.isReturnStatement(last) || !last.expression) throw new Error('Expected a final method return');
    for (const stmt of body.slice(0, -1)) {
      if (m === method) origin = stmt.getStart();
      if (ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const) {
        for (const d of stmt.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || env.has(d.name.text))
            throw new Error('Expected a fresh initialized const');
          env.set(d.name.text, capture(expression(d.initializer, env, 'body')));
        }
        continue;
      }
      // A required numeric argument cannot be undefined. Accept only a
      // leading defaulting guard, before any reassignment or local binding.
      if (
        stmt === body[0] &&
        ts.isIfStatement(stmt) &&
        !stmt.elseStatement &&
        ts.isBinaryExpression(stmt.expression) &&
        stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        stmt.expression.right.getText() === 'undefined' &&
        m.parameters.some(
          (p) =>
            p.name.getText() === stmt.expression.getChildAt(0).getText() && ts.getJSDocType(p)?.getText() === 'number',
        )
      )
        continue;
      if (!ts.isExpressionStatement(stmt)) throw new Error('Expected a straight-line method body');
      if (ts.isCallExpression(stmt.expression)) {
        expression(stmt.expression, env, 'body');
        continue;
      }
      if (!ts.isBinaryExpression(stmt.expression)) throw new Error('Expected a field assignment');
      const { left, right, operatorToken } = stmt.expression;
      const op = operatorToken.getText();
      if (
        !ts.isPropertyAccessExpression(left) ||
        left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
        left.questionDotToken ||
        !ts.isIdentifier(left.name) ||
        !['=', '+=', '-=', '*=', '/='].includes(op)
      )
        throw new Error('Expected a direct numeric assignment to this.field');
      const self = env.get('this') as Reference;
      const key = left.name.text;
      // Compound assignments read their left operand before evaluating
      // the right operand. Reads already refer to immutable snapshots.
      const previous = scalar(readField(self, key, false));
      const value = scalar(expression(right, env, 'body'));
      const rhs = op === '=' ? value : previous + ' ' + op[0] + ' (' + value + ')';
      aliases.write(self.root, key, scalar(capture(rhs)));
      mutated = true;
    }
    if (m === method) origin = last.getStart();
    const result = expression(last.expression, env, 'body');
    active.delete(m);
    return result;
  }

  try {
    for (const tag of tags) {
      origin = tag.getStart();
      if (tag.tagName.text === 'requires')
        requires.push({ origin, text: ' * @requires ' + scalar(expression(contract(tag), scope, 'requires')) + '\n' });
      else if (tag.tagName.text !== 'ensures') throw new Error('Unsupported method contract');
    }
    const result = capture(run(method, scope));
    if (mutated === (typeof result === 'string'))
      throw new Error('Mutating methods must return an object and read-only methods must return a scalar');
    scope.set('result', result);
    for (const tag of tags) {
      if (tag.tagName.text !== 'ensures') continue;
      origin = tag.getStart();
      statements.push({
        origin,
        postcondition: true,
        text: 'post$$assert(' + scalar(expression(contract(tag), scope, 'ensures')) + ');\n',
      });
    }
  } catch (e) {
    return error(origin, (e as Error).message);
  }
  if (!statements.some((p) => p.postcondition)) return error(start, 'Expected a method postcondition');
  for (const obj of roots) for (const field of fields) params.set(obj + '$' + field, 'number');
  for (const id of aliases.params()) params.set(id, 'boolean');
  const assumptions = aliases.constraints([...fields]);
  const header = [
    '/**',
    ...Array.from(params, ([id, t]) => ' * @param {' + t + '} ' + id),
    ...assumptions.map((a) => ' * @requires ' + a),
  ];
  if (!assumptions.length && !requires.length) header.push(' * @requires true');
  return [
    { origin: start, text: header.join('\n') + '\n' },
    ...requires,
    { origin: start, text: ' */\nfunction ' + name + '(' + [...params.keys()].join(',') + ') {\n' },
    ...statements,
    { origin: method.body!.end - 1, text: '}\n' },
  ];
}
