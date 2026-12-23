import { maximumProduct, minimumProduct, remainderLower, safeInterval } from './verified-arithmetic.js';
import { expandLimits } from './numeric-limits.js';
import { jsdocNumericName, rejectLostType } from './jsdoc-numeric.js';
import ts from 'typescript';
import { rejectNumericProjection, type Methods } from './methods.js';
import { singleExpression } from './contract-expression.js';
import type { Piece } from './mutation.js';

type Value = { text: string; min: bigint; max: bigint };
type Frame = Map<string, Value>;

// An exact integer projection for binary64. Check every intermediate, even
// in the specification. None of the accepted operations can observe -0.
function bounded(text: string, min: bigint, max: bigint): Value {
  if (!safeInterval(min, max)) throw new Error('Potentially unsafe integer intermediate');
  return { text, min, max };
}
function literal(text: string): Value {
  if (!/^(0|[1-9]\d*)$/.test(text)) throw new Error('Expected a nonnegative integer literal');
  return bounded(text + 'n', BigInt(text), BigInt(text));
}
function combine(a: Value, op: string, b: Value) {
  const text = '(' + a.text + ' ' + op + ' ' + b.text + ')';
  if (op === '+') return bounded(text, a.min + b.min, a.max + b.max);
  if (op === '-') return bounded(text, a.min - b.max, a.max - b.min);
  if (op === '*') {
    const products = [a.min * b.min, a.min * b.max, a.max * b.min, a.max * b.max] as const;
    return bounded(text, minimumProduct(...products), maximumProduct(...products));
  }
  if (op === '%' && b.min > 0n && b.min === b.max) return bounded(text, remainderLower(a.min, b.max), b.max - 1n);
  throw new Error('Expected integer arithmetic with positive constant modulus');
}

// The projection computes over safe integers. Accept a numeric annotation
// only when it contains the entire interval, including at inlined calls.
function checkDomain(annotation: ts.TypeNode | undefined, value: Value) {
  if (annotation?.kind === ts.SyntaxKind.NumberKeyword) return;
  const type = jsdocNumericName(annotation);
  switch (type) {
    case 'int':
    case 'float64':
    case 'FiniteNumber':
      return;
    case 'NonNegativeInteger':
      if (value.min >= 0n) return;
      break;
    case 'uint8':
    case 'uint32':
    case 'NormalizedFloat':
      if (value.min >= 0n && value.max <= (type === 'uint8' ? 255n : type === 'uint32' ? 4294967295n : 1n)) return;
      break;
    case 'float32':
      if (value.min >= -16777216n && value.max <= 16777216n) return;
      break;
    default:
      throw new Error('Expected numeric parameters and result');
  }
  throw new Error('Integer interval exceeds ' + type + ' domain');
}

export function boundedIntegers(fn: ts.FunctionDeclaration, tags: readonly ts.JSDocTag[], methods: Methods): Piece[] {
  const source = fn.getSourceFile();
  const origin = fn.getStart();
  const args: Frame = new Map();
  const post: ts.JSDocTag[] = [];
  let calls = 0;
  function comment(tag: ts.JSDocTag) {
    const text = typeof tag.comment === 'string' ? tag.comment.trim() : '';
    const raw = source.text.slice(tag.tagName.end, tag.end);
    if (!singleExpression(text) || !/^\s+/.test(raw) || !raw.trimStart().startsWith(text))
      throw new Error('Expected a single integer contract');
    return expandLimits(text);
  }
  function bounds(tag: ts.JSDocTag) {
    const range = comment(tag).match(/^uintRange\(\s*([a-zA-Z_]\w*)\s*,\s*(\d+)\s*\)$/);
    if (tag.tagName.text !== 'requires' || !range) throw new Error('Expected uintRange per parameter');
    return bounded(range[1]!, 0n, literal(range[2]!).max);
  }
  for (const tag of tags) {
    if (tag.tagName.text === 'ensures') {
      post.push(tag);
      continue;
    }
    const v = bounds(tag);
    if (args.has(v.text)) throw new Error('Duplicate uintRange');
    args.set(v.text, v);
  }
  if (!fn.name || !post.length || args.size !== fn.parameters.length)
    throw new Error('Missing integer bounds or postconditions');
  const statements: Piece[] = [];
  function expression(node: ts.Expression, frame: Frame, spec = false): Value {
    const read = (n: ts.Expression) => expression(n, frame, spec);
    if (ts.isParenthesizedExpression(node)) return read(node.expression);
    if (ts.isNumericLiteral(node)) return literal(node.getText());
    if (ts.isIdentifier(node)) {
      const value = frame.get(node.text);
      if (value) return value;
      const imported = !spec && methods.numericImport(node);
      if (imported) return literal(imported);
    }
    if (ts.isBinaryExpression(node)) return combine(read(node.left), node.operatorToken.getText(), read(node.right));
    if (
      !spec &&
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression) &&
      !frame.has(node.expression.text)
    ) {
      const key = node.expression.text;
      const owner = ts.findAncestor(node, ts.isFunctionDeclaration);
      if (
        !owner?.body ||
        owner.body.statements.some(
          (s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) => d.name.getText() === key),
        )
      )
        throw new Error('Shadowed integer helper');
      const targets = source.statements.filter(ts.isFunctionDeclaration).filter((t) => t.name?.text === key);
      if (targets.length === 1) return run(targets[0]!, node.arguments.map(read));
    }
    throw new Error('Unsupported bounded integer expression');
  }
  function run(target: ts.FunctionDeclaration, values: Value[]): Value {
    if (
      ++calls > 32 ||
      !target.body ||
      target.asteriskToken ||
      target.modifiers?.some((t) => t.kind !== ts.SyntaxKind.ExportKeyword) ||
      target.parameters.length !== values.length ||
      /[$\\]/.test(target.getText())
    )
      throw new Error('Expected a bounded synchronous numeric function');
    rejectLostType(target);
    rejectNumericProjection(target.body);
    const frame: Frame = new Map();
    const bind = (id: ts.BindingName, v: Value) => {
      if (!ts.isIdentifier(id) || id.text === 'result' || frame.has(id.text))
        throw new Error('Expected a fresh integer variable');
      frame.set(id.text, v);
    };
    target.parameters.forEach((p, i) => {
      if (p.dotDotDotToken || (p.initializer && !ts.isNumericLiteral(p.initializer)))
        throw new Error('Expected numeric parameters');
      checkDomain(ts.getJSDocType(p), values[i]!);
      bind(p.name, values[i]!);
    });
    if (target !== fn) {
      for (const tag of ts.getJSDocTags(target)) {
        if (tag.tagName.text !== 'requires') continue;
        const upper = bounds(tag);
        const actual = frame.get(upper.text);
        if (!actual || actual.min < 0n || actual.max > upper.max)
          throw new Error('Cannot establish integer helper precondition');
      }
    }
    for (const stmt of target.body.statements.slice(0, -1)) {
      if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const))
        throw new Error('Expected integer constants before return');
      for (const d of stmt.declarationList.declarations) {
        if (!d.initializer) throw new Error('Missing initializer');
        const v = expression(d.initializer, frame);
        const text = 'integer$$' + statements.length;
        statements.push({ origin: d.getStart(), text: 'const ' + text + ' = ' + v.text + ';\n' });
        bind(d.name, { ...v, text });
      }
    }
    const last = target.body.statements.at(-1);
    if (!last || !ts.isReturnStatement(last) || !last.expression) throw new Error('Expected final integer return');
    const result = expression(last.expression, frame);
    const annotation = ts.getJSDocReturnType(target);
    if (annotation) checkDomain(annotation, result);
    return result;
  }
  const params = fn.parameters.map((p) => p.name.getText());
  const out = run(
    fn,
    params.map((id) => {
      const value = args.get(id);
      if (!value) throw new Error('Missing uintRange for ' + id);
      return value;
    }),
  );
  const head =
    '/**\n' +
    params
      .map(
        (k) => ' * @param {bigint} ' + k + '\n * @requires ' + k + ' >= 0n && ' + k + ' <= ' + args.get(k)!.max + 'n\n',
      )
      .join('') +
    ' */\nfunction ' +
    fn.name.text +
    '$$uint(' +
    params.join(',') +
    '){\n';
  statements.push({ origin, text: 'const output$$ = ' + out.text + ';\n' });
  args.set('result', { ...out, text: 'output$$' });
  for (const tag of post) {
    const file = ts.createSourceFile('integer.js', '(' + comment(tag) + ')', ts.ScriptTarget.ES2022, true);
    const line = file.statements[0];
    if (
      (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length ||
      !line ||
      !ts.isExpressionStatement(line) ||
      !ts.isParenthesizedExpression(line.expression)
    )
      throw new Error('Invalid integer postcondition');
    const n = line.expression.expression;
    if (!ts.isBinaryExpression(n) || !['===', '!==', '>=', '<=', '>', '<'].includes(n.operatorToken.getText()))
      throw new Error('Expected integer comparison');
    const check =
      expression(n.left, args, true).text +
      ' ' +
      n.operatorToken.getText() +
      ' ' +
      expression(n.right, args, true).text;
    statements.push({ origin: tag.getStart(), text: 'post$$assert(' + check + ');\n', postcondition: true });
  }
  return [{ origin, text: head }, ...statements, { origin, text: '}\n' }];
}
