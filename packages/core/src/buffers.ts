import { jsdocNumericName } from './jsdoc-numeric.js';
import { expandLimits } from './numeric-limits.js';
import ts from 'typescript';
import { singleExpression } from './contract-expression.js';
import { rejectNumericProjection, type Methods } from './methods.js';
import type { Piece } from './mutation.js';
import type { Diagnostic } from './ir.js';

type Value = { code: string; fixed?: number; cells?: string[] };
type Frame = Map<string, Value>;

function parse(tag: ts.JSDocTag) {
  const text = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  if (!singleExpression(text) || text.includes('$') || !/^\s+/.test(raw) || !raw.trimStart().startsWith(text))
    throw new Error('Expected a buffer contract expression');
  const file = ts.createSourceFile('buffer.js', '(' + expandLimits(text) + ')', ts.ScriptTarget.ES2022, true);
  const line = file.statements[0];
  if (
    (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length ||
    !line ||
    !ts.isExpressionStatement(line) ||
    !ts.isParenthesizedExpression(line.expression)
  )
    throw new Error('Invalid buffer contract');
  return line.expression.expression;
}

const fail = (why: string): never => {
  throw new Error(why);
};
function numeric(v: Value) {
  if (v.cells) fail('Expected a numeric operand');
  return v.code;
}

// This projection uses binary64 arithmetic throughout. Integer annotations
// apply only to metadata whose exact value is known at each boundary.
function checkParameter(type: string | undefined, value: Value) {
  if (type === 'number' || type === 'float64') return;
  if (type !== 'int' && type !== 'NonNegativeInteger') fail('Expected numeric buffer parameters');
  if (
    value.fixed === undefined ||
    !Number.isSafeInteger(value.fixed) ||
    (type === 'NonNegativeInteger' && value.fixed < 0)
  )
    fail('Expected a fixed ' + type + ' buffer parameter');
}

// Encode at most two ordinary receiver fields with a separator forbidden
// in source identifiers. Nested views keep stride and storage on one owner.
function fieldPath(n: ts.Expression) {
  if (!ts.isPropertyAccessExpression(n) || n.questionDotToken || !ts.isIdentifier(n.name)) return;
  const base = n.expression;
  if (base.kind === ts.SyntaxKind.ThisKeyword) return n.name.text;
  if (
    ts.isPropertyAccessExpression(base) &&
    !base.questionDotToken &&
    base.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isIdentifier(base.name)
  )
    return base.name.text + '$' + n.name.text;
}

// The getter must forward the very same view without a call or any writes.
// As with method inlining, dispatch is assumed to resolve to this class.
function forwardedView(method: ts.MethodDeclaration, name: string) {
  const owner = method.parent;
  if (!ts.isClassDeclaration(owner)) return;
  const matches = owner.members.filter(
    (m) =>
      m.name &&
      (ts.isComputedPropertyName(m.name) ||
        ((ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && m.name.text === name)),
  );
  const getter = matches[0];
  if (
    matches.length !== 1 ||
    !getter ||
    !ts.isGetAccessorDeclaration(getter) ||
    !ts.isIdentifier(getter.name) ||
    getter.modifiers?.length ||
    !getter.body ||
    getter.body.statements.length !== 1 ||
    getter.parameters.length ||
    /[$\\]/.test(getter.getText())
  )
    return;
  const stmt = getter.body.statements[0]!;
  if (ts.isReturnStatement(stmt) && stmt.expression) return fieldPath(stmt.expression);
}

function shape(n: ts.Expression) {
  if (
    !ts.isCallExpression(n) ||
    !(
      (n.expression.getText() === 'disjointFloat64' && n.arguments.length === 2) ||
      (n.expression.getText() === 'float64View' && n.arguments.length === 1)
    ) ||
    n.questionDotToken
  )
    return;
  return n.arguments.map((arg) => {
    const key = fieldPath(arg);
    if (!key || (n.arguments.length !== 1 && key.includes('$'))) return fail('Expected Float64Array fields');
    return key;
  });
}

// A shape contract describes stable, non-overlapping Float64Array views.
// Keep actual arithmetic symbolic. Only fold the separate integer metadata
// used for checking each unrolled access, never the numeric result itself.
export function bufferSource(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  params: Map<string, string>,
  error: (offset: number, message: string) => Diagnostic,
  methods: Methods,
  stringFields: ReadonlySet<string>,
): Piece[] | Diagnostic {
  const start = method.getStart();
  let origin = start;
  const scope: Frame = new Map();
  const fields: Frame = new Map();
  const statements: Piece[] = [];
  const requires: Piece[] = [];
  let next = 0;
  const direct = method.parameters.find((p) => ts.getJSDocType(p)?.getText() === 'Float64Array')?.name.getText();
  let single = false;
  let view: string | undefined;
  const disabled = new Set<string>();
  const receiver: Value = { code: 'this', cells: [] };
  let entry: string[] | undefined;
  let checkingPost = false;
  let sourceCells: string[] | undefined;
  function capture(v: Value): Value {
    if (v.cells) return v;
    const code = 'tmp$$' + next++;
    statements.push({ origin, text: 'const ' + code + ' = ' + v.code + ';\n' });
    return { ...v, code };
  }
  function cell(n: ts.ElementAccessExpression, env: Frame) {
    const a = expr(n.expression, env);
    const i = expr(n.argumentExpression, env).fixed;
    if (!a.cells || n.questionDotToken || i === undefined || !Number.isSafeInteger(i) || i < 0 || i >= a.cells.length)
      return fail('Expected a fixed in-bounds Float64Array index');
    return { cells: a.cells, i };
  }
  function expr(n: ts.Expression, env: Frame): Value {
    const read = (node: ts.Expression) => expr(node, env);
    const num = (node: ts.Expression) => numeric(read(node));
    if (checkingPost && single && n.kind === ts.SyntaxKind.ThisKeyword) return receiver;
    if (ts.isIdentifier(n)) return env.get(n.text) ?? fail('Unknown buffer binding ' + n.text);
    if (ts.isNumericLiteral(n)) return { code: n.getText(), fixed: Number(n.text) };
    if (ts.isParenthesizedExpression(n)) return read(n.expression);
    if (ts.isPropertyAccessExpression(n) && !n.questionDotToken) {
      const key = fieldPath(n);
      if (key && fields.has(key)) return fields.get(key)!;
      if (view && n.expression.kind === ts.SyntaxKind.ThisKeyword && forwardedView(method, n.name.text) === view)
        return fields.get(view)!;
      if (n.expression.kind === ts.SyntaxKind.ThisKeyword) return fail('Missing receiver field contract');
      if (n.name.text === 'length') {
        const obj = read(n.expression);
        if (obj === receiver) return fail('Expected a buffer length');
        const width = obj.cells?.length;
        if (width !== undefined) return { code: String(width), fixed: width };
      }
    }
    if (
      checkingPost &&
      entry &&
      ts.isCallExpression(n) &&
      !n.questionDotToken &&
      n.expression.getText() === 'old' &&
      n.arguments.length === 1 &&
      ts.isElementAccessExpression(n.arguments[0]!)
    ) {
      const { i } = cell(n.arguments[0]!, env);
      return { code: entry[i]! };
    }
    if (ts.isElementAccessExpression(n)) {
      const { cells, i } = cell(n, env);
      return { code: cells[i]! };
    }
    if (ts.isBinaryExpression(n)) {
      const a = read(n.left),
        b = read(n.right),
        op = n.operatorToken.getText();
      if (a.cells && b.cells && (op === '===' || op === '!=='))
        return { code: String((a.cells === b.cells) === (op === '===')) };
      if (!['+', '-', '*', '/', '===', '!==', '<', '>', '<=', '>=', '&&', '||'].includes(op))
        return fail('Unsupported buffer operator');
      let fixed: number | undefined;
      if (a.fixed !== undefined && b.fixed !== undefined) {
        if (op === '+') fixed = a.fixed + b.fixed;
        if (op === '-') fixed = a.fixed - b.fixed;
        if (op === '*') fixed = a.fixed * b.fixed;
      }
      return { code: '(' + numeric(a) + ' ' + op + ' ' + numeric(b) + ')', fixed };
    }
    if (ts.isConditionalExpression(n))
      return { code: '(' + num(n.condition) + ' ? ' + num(n.whenTrue) + ' : ' + num(n.whenFalse) + ')' };
    if (
      ts.isPrefixUnaryExpression(n) &&
      [ts.SyntaxKind.MinusToken, ts.SyntaxKind.ExclamationToken].includes(n.operator)
    )
      return { code: '(' + ts.tokenToString(n.operator) + ' ' + num(n.operand) + ')' };
    if (
      ts.isCallExpression(n) &&
      !n.questionDotToken &&
      ['Object.is', 'Number.isFinite', 'Number.isNaN', 'Math.abs'].includes(n.expression.getText())
    )
      return { code: n.expression.getText() + '(' + n.arguments.map(num).join(',') + ')' };
    return fail('Unsupported buffer expression ' + n.getText());
  }
  function run(m: ts.MethodDeclaration, env: Frame): Value {
    const body = m.body!.statements;
    const last = body.at(-1);
    const out = last && ts.isReturnStatement(last) ? last.expression : undefined;
    if (!direct && !out) return fail('Expected a buffer return');
    for (const line of direct ? body : body.slice(0, -1)) {
      if (m === method) origin = line.getStart();
      if (single && ts.isIfStatement(line) && !line.elseStatement) {
        const test = line.expression;
        // The precondition rules out this branch. Restrict it to assignments
        // so that hoisted declarations cannot change the enclosing scope.
        const lines = ts.isBlock(line.thenStatement) ? line.thenStatement.statements : [line.thenStatement];
        if (
          !ts.isPropertyAccessExpression(test) ||
          test.questionDotToken ||
          test.expression.kind !== ts.SyntaxKind.ThisKeyword ||
          !disabled.has(test.name.text) ||
          !lines.every(
            (s) =>
              ts.isExpressionStatement(s) &&
              ts.isBinaryExpression(s.expression) &&
              s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
              ts.isIdentifier(s.expression.left),
          )
        )
          return fail('Expected an explicitly disabled buffer branch');
        continue;
      }
      if (single && ts.isExpressionStatement(line) && ts.isBinaryExpression(line.expression)) {
        const { left, right, operatorToken } = line.expression;
        if (ts.isElementAccessExpression(left) && operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const { cells, i } = cell(left, env);
          cells[i] = numeric(capture(expr(right, env)));
          continue;
        }
        if (ts.isIdentifier(left) && scope.has(left.text) && operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const value = expr(right, env);
          if (value.fixed === undefined) return fail('Expected a fixed offset');
          checkParameter(params.get(left.text), value);
          env.set(left.text, capture(value));
          continue;
        }
        if (ts.isIdentifier(left) && scope.has(left.text) && operatorToken.kind === ts.SyntaxKind.AsteriskEqualsToken) {
          const a = expr(left, env),
            b = expr(right, env);
          if (a.fixed === undefined || b.fixed === undefined) return fail('Expected a fixed offset');
          const product = { code: '(' + numeric(a) + ' * ' + numeric(b) + ')', fixed: a.fixed * b.fixed };
          checkParameter(params.get(left.text), product);
          env.set(left.text, capture(product));
          continue;
        }
        return fail('Expected a cell assignment or fixed offset');
      }
      if (
        ts.isVariableStatement(line) &&
        line.declarationList.flags & (ts.NodeFlags.Const | (single ? ts.NodeFlags.Let : 0))
      ) {
        for (const d of line.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer || env.has(d.name.text)) return fail('Expected a fresh const');
          env.set(d.name.text, capture(expr(d.initializer, env)));
        }
        continue;
      }
      if (
        !ts.isForStatement(line) ||
        !line.initializer ||
        !ts.isVariableDeclarationList(line.initializer) ||
        !(line.initializer.flags & ts.NodeFlags.Let) ||
        line.initializer.declarations.length !== 1 ||
        !line.condition ||
        !ts.isBinaryExpression(line.condition) ||
        line.condition.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
        !line.incrementor ||
        !ts.isPrefixUnaryExpression(line.incrementor) ||
        line.incrementor.operator !== ts.SyntaxKind.PlusPlusToken ||
        !ts.isBlock(line.statement) ||
        ![1, 2].includes(line.statement.statements.length)
      )
        return fail('Expected a fixed stride loop');
      const d = line.initializer.declarations[0]!;
      const index = d.name.getText();
      if (
        !ts.isIdentifier(d.name) ||
        env.has(index) ||
        d.initializer?.getText() !== '0' ||
        line.condition.left.getText() !== index ||
        line.incrementor.operand.getText() !== index ||
        !ts.isIdentifier(line.condition.right)
      )
        return fail('Expected a fresh unit-stride counter');
      const count = expr(line.condition.right, env).fixed;
      if (count === undefined || !Number.isSafeInteger(count) || count < 1 || count > 64)
        return fail('Expected a stride from 1 through 64');
      const assign = line.statement.statements.at(-1)!;
      const local = line.statement.statements.length === 2 ? line.statement.statements[0] : undefined;
      if (
        !ts.isExpressionStatement(assign) ||
        !ts.isBinaryExpression(assign.expression) ||
        assign.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isElementAccessExpression(assign.expression.left)
      )
        return fail('Expected one indexed assignment');
      for (let i = 0; i < count; i++) {
        const iteration = new Map(env).set(index, { code: String(i), fixed: i });
        if (local) {
          if (
            !ts.isVariableStatement(local) ||
            !(local.declarationList.flags & ts.NodeFlags.Const) ||
            local.declarationList.declarations.length !== 1
          )
            return fail('Expected a constant loop offset');
          const def = local.declarationList.declarations[0]!;
          if (!ts.isIdentifier(def.name) || iteration.has(def.name.text) || !def.initializer)
            return fail('Expected a fresh loop offset');
          const offset = expr(def.initializer, iteration);
          if (offset.fixed === undefined) return fail('Expected a fixed loop offset');
          iteration.set(def.name.text, offset);
        }
        const { cells, i: key } = cell(assign.expression.left, iteration);
        if (cells === sourceCells) fail('Cannot write the input Float64Array');
        const rhs = expr(assign.expression.right, iteration);
        cells[key] = numeric(capture(rhs));
      }
    }
    if (direct) return env.get(direct)!;
    if (!out) return fail('Expected a buffer return');
    if (single) {
      if (out.kind === ts.SyntaxKind.ThisKeyword) return receiver;
      const value = expr(out, env);
      numeric(value);
      return value;
    }
    if (
      m === method &&
      ts.isCallExpression(out) &&
      !out.questionDotToken &&
      ts.isPropertyAccessExpression(out.expression) &&
      !out.expression.questionDotToken &&
      out.expression.expression.kind === ts.SyntaxKind.ThisKeyword
    ) {
      const owner = m.parent,
        key = out.expression.name.text;
      if (!ts.isClassDeclaration(owner) || owner.members.some((x) => x.name?.getText() === key))
        return fail('Expected an inherited method');
      const base = owner.heritageClauses?.find((c) => c.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
      if (!base || !ts.isIdentifier(base)) return fail('Expected a named base class');
      const target = methods.method({ file: m.getSourceFile(), name: base.text }, key);
      methods.checkMember(target.parent as ts.ClassDeclaration, target, owner);
      rejectNumericProjection(target, { allowParams: true, allowFloat64: true });
      if (jsdocNumericName(ts.getJSDocReturnType(target))) return fail('Expected a buffer helper returning a view');
      if (target.parameters.length !== out.arguments.length) return fail('Wrong buffer helper arity');
      const frame: Frame = new Map();
      target.parameters.forEach((p, i) => {
        if (!ts.isIdentifier(p.name) || p.initializer || p.dotDotDotToken)
          return fail('Expected numeric buffer parameters');
        const v = expr(out.arguments[i]!, env);
        numeric(v);
        const annotation = ts.getJSDocType(p);
        checkParameter(jsdocNumericName(annotation) ?? annotation?.getText(), v);
        frame.set(p.name.text, v);
      });
      for (const tag of ts.getJSDocTags(target))
        if (tag.tagName.text === 'requires') {
          const n = parse(tag),
            keys = shape(n);
          if (keys) {
            if (
              keys.length !== 2 ||
              !keys.every((k) => fields.get(k)?.cells) ||
              keys[0] === keys[1] ||
              fields.get(keys[0]!)!.cells !== sourceCells
            )
              fail('Missing inherited buffer shape');
          } else
            statements.push({ origin, precondition: key, text: 'post$$assert(' + numeric(expr(n, frame)) + ');\n' });
        }
      return run(target, frame);
    }
    return expr(out, env);
  }
  try {
    if (direct === 'result' || params.size + (direct ? 1 : 0) !== method.parameters.length || params.has('result'))
      return fail('Expected numeric buffer parameters');
    for (const id of params.keys()) scope.set(id, { code: id });
    const pre: ts.Expression[] = [],
      post: [ts.JSDocTag, ts.Expression][] = [];
    const widths = new Map<string, number>();
    let keys: string[] | undefined;
    for (const tag of tags) {
      origin = tag.getStart();
      const n = parse(tag);
      if (tag.tagName.text === 'ensures') {
        post.push([tag, n]);
        continue;
      }
      if (tag.tagName.text === 'snapshot') continue;
      if (tag.tagName.text !== 'requires') return fail('Unsupported buffer tag');
      const buffers = shape(n);
      if (buffers) {
        if (direct || keys || buffers[0] === buffers[1]) fail('Expected two disjoint buffers');
        single = buffers.length === 1;
        keys = buffers;
        continue;
      }
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        n.right.kind === ts.SyntaxKind.FalseKeyword &&
        ts.isPropertyAccessExpression(n.left) &&
        !n.left.questionDotToken &&
        n.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(n.left.name)
      ) {
        disabled.add(n.left.name.text);
        continue;
      }
      pre.push(n);
      if (
        !ts.isBinaryExpression(n) ||
        n.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
        !ts.isNumericLiteral(n.right)
      )
        continue;
      const left = n.left,
        fixed = Number(n.right.text);
      if (ts.isIdentifier(left) && scope.has(left.text)) scope.set(left.text, { code: left.text, fixed });
      if (ts.isPropertyAccessExpression(left) && !left.questionDotToken) {
        if (
          direct &&
          ts.isIdentifier(left.expression) &&
          left.expression.text === direct &&
          left.name.text === 'length'
        ) {
          if (widths.has(direct) && widths.get(direct) !== fixed) fail('Conflicting buffer lengths');
          widths.set(direct, fixed);
        } else if (left.name.text === 'length' && fieldPath(left.expression)) {
          const key = fieldPath(left.expression)!;
          if (widths.has(key) && widths.get(key) !== fixed) fail('Conflicting buffer lengths');
          widths.set(key, fixed);
        } else {
          const key = fieldPath(left);
          if (!key) continue;
          const code = 'this$' + key;
          params.set(code, 'number');
          fields.set(key, { code, fixed });
        }
      }
    }
    for (const [id, value] of scope) checkParameter(params.get(id), value);
    if (direct) keys = [direct];
    if (!keys || !post.length) return fail('Missing disjointFloat64 precondition or buffer postcondition');
    const owner = method.parent;
    if (ts.isClassDeclaration(owner) && owner.name) {
      const ref = { file: method.getSourceFile(), name: owner.name.text };
      for (const key of [...(direct ? [] : keys), ...disabled]) {
        const type = methods.field(ref, key.split('$')[0]!);
        // A disabled flag may be declared as the boolean it is.
        if (typeof type === 'string' && !(type === 'boolean' && disabled.has(key)))
          fail('A buffer or flag cannot be a numeric field');
      }
    }
    for (const key of keys) {
      const width = widths.get(key);
      if (!width || !Number.isInteger(width) || width > 64 || fields.has(key))
        return fail('Expected an explicit buffer width from 1 through 64');
      const code = direct ?? 'this$' + key;
      const cells = Array.from({ length: width }, (_, i) => code + '$' + i);
      for (const id of cells) params.set(id, 'number');
      (direct ? scope : fields).set(key, { code, cells });
    }
    if (single && keys[0]!.includes('$')) view = keys[0];
    for (const key of fields.keys()) {
      if (!key.includes('$')) continue;
      const parent = key.split('$')[0]!;
      if (!view?.startsWith(parent + '$') || fields.has(parent) || disabled.has(parent) || stringFields.has(parent))
        fail('Expected a distinct nested view owner');
    }
    for (const key of stringFields)
      if (fields.has(key) || disabled.has(key)) fail('Conflicting string field in buffer contract');
    for (const key of disabled)
      if (!single || fields.has(key)) fail('Expected a distinct boolean field on a single-view receiver');
    if (single) entry = fields.get(keys[0]!)!.cells!.slice();
    else if (direct) entry = scope.get(direct)!.cells!.slice();
    else sourceCells = fields.get(keys[0]!)!.cells;
    for (const n of pre) requires.push({ origin: start, text: ' * @requires ' + numeric(expr(n, scope)) + '\n' });
    const postScope = new Map(scope);
    for (const tag of tags) {
      if (tag.tagName.text !== 'snapshot') continue;
      origin = tag.getStart();
      const def = parse(tag);
      if (
        !ts.isBinaryExpression(def) ||
        def.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isIdentifier(def.left) ||
        postScope.has(def.left.text) ||
        /^(result|old|Math|Object|Number|NaN|Infinity|undefined)$/.test(def.left.text)
      )
        return fail('Expected a fresh numeric snapshot');
      const value = expr(def.right, postScope);
      numeric(value);
      postScope.set(def.left.text, capture(value));
    }
    origin = start;
    const output = run(method, new Map(scope));
    if (!single && (!output.cells || output.cells === sourceCells)) return fail('Expected the output Float64Array');
    if (jsdocNumericName(ts.getJSDocReturnType(method)) === 'float64') {
      // The projected function returns void. A typed copy also checks that
      // the original scalar expression is numeric, e.g. not a comparison.
      statements.push({ origin, text: '/** @type {number} */\nconst result$$number = ' + numeric(output) + ';\n' });
    }
    if (!direct) postScope.set('result', output);
    checkingPost = true;
    for (const [tag, n] of post)
      statements.push({
        origin: tag.getStart(),
        postcondition: true,
        text: 'post$$assert(' + numeric(expr(n, postScope)) + ');\n',
      });
  } catch (e) {
    return error(origin, (e as Error).message);
  }
  return [
    { origin: start, text: '/**\n' + [...params.keys()].map((k) => ' * @param {number} ' + k + '\n').join('') },
    ...requires,
    { origin: start, text: ' */\nfunction ' + name + '(' + [...params.keys()].join(',') + ') {\n' },
    ...statements,
    { origin: start, text: '}\n' },
  ];
}
