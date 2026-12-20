import { expandLimits } from './numeric-limits.js';
import ts from 'typescript';
import { singleExpression } from './contract-expression.js';
import type { Piece } from './mutation.js';

const operators = new Set(['&', '|', '^', '<<', '>>>', '&=', '|=', '^=']);
export function maskMethod(body: ts.Block, tags: readonly ts.JSDocTag[]) {
  if (hasBitwise(body)) return true;
  return tags.some(
    (t) =>
      typeof t.comment === 'string' &&
      /[|&^~]|<<|>>>/.test(t.comment) &&
      hasBitwise(ts.createSourceFile('mask.js', '(' + t.comment + ')', ts.ScriptTarget.ES2022, true)),
  );
}

export function maskInputs(inputs: Record<string, string>) {
  const words = new Map<string, number>();
  for (const [k, v] of Object.entries(inputs)) {
    const match = /^(.+)\$\$bit(\d+)$/.exec(k);
    if (!match) return inputs;
    const key = match[1]!;
    words.set(key, ((words.get(key) ?? 0) | (v === 'true' ? 1 << Number(match[2]) : 0)) >>> 0);
  }
  return Object.fromEntries([...words].map(([k, v]) => [k, String(v)]));
}

function hasBitwise(node: ts.Node): boolean {
  return (
    (ts.isBinaryExpression(node) && operators.has(node.operatorToken.getText())) ||
    (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.TildeToken) ||
    !!ts.forEachChild(node, hasBitwise)
  );
}

// Every 32-bit pattern is realizable by a JavaScript number. Project inputs
// through ToUint32 only when no observation of the original number is possible.
// The sign of a computed word matters for === even when its bits agree.
type Word = { bits: string[]; kind: 'input' | 'signed' | 'unsigned' };
type Value = Word | string;
function bits(f: (i: number) => string) {
  return Array.from({ length: 32 }, (_, i) => f(i));
}
function word(x: Value) {
  if (typeof x === 'string') throw new Error('Expected a bitwise number');
  return x;
}
function bool(x: Value) {
  if (typeof x !== 'string') throw new Error('Expected a boolean in mask contract');
  return x;
}
function literal(x: number): Word {
  if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) throw new Error('Expected an unsigned 32-bit literal');
  return { kind: 'unsigned', bits: bits((i) => String(!!(x & (1 << i)))) };
}
function equal(a: Value, b: Value) {
  if (typeof a === 'string' || typeof b === 'string') return '(' + bool(a) + ' === ' + bool(b) + ')';
  if (a.kind === 'input' || b.kind === 'input')
    throw new Error('Raw numeric inputs require a bitwise operation before comparison');
  const same = bits((i) => '(' + a.bits[i] + ' === ' + b.bits[i] + ')');
  if (a.kind !== b.kind) same.push('!' + a.bits[31]);
  return '(' + same.join(' && ') + ')';
}
function combine(a: Word, op: string, b: Word): Word {
  if (op === '<<' && a.bits.join() === literal(1).bits.join()) {
    // 1 << n selects exactly the index equal to the low five bits of n.
    return {
      kind: 'signed',
      bits: bits(
        (i) =>
          '(' +
          b.bits
            .slice(0, 5)
            .map((part, j) => (i & (1 << j) ? part : '!' + part))
            .join(' && ') +
          ')',
      ),
    };
  }
  if (op === '>>>' && b.bits.slice(0, 5).every((v) => v === 'false')) return { kind: 'unsigned', bits: a.bits };
  const logic = op === '&' ? '&&' : op === '|' ? '||' : op === '^' ? '!==' : undefined;
  if (!logic) throw new Error('Expected &, |, ^, 1 << index or word >>> 0');
  return { kind: 'signed', bits: bits((i) => '(' + a.bits[i] + ' ' + logic + ' ' + b.bits[i] + ')') };
}

export function bitwiseSource(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  objects: Set<string>,
  params: Map<string, string>,
): Piece[] {
  if (
    // Each of these domains realizes every 32-bit pattern. A byte or
    // binary32 parameter would require additional constraints on the bits.
    [...params.values()].some((t) => !['number', 'float64', 'int', 'uint32', 'NonNegativeInteger'].includes(t)) ||
    method.parameters.some((p) => p.initializer || p.name.getText() === 'result')
  )
    throw new Error('Expected numeric mask parameters or object fields');
  const origin = method.getStart();
  const inputs = new Set<string>();
  const pieces: Piece[] = [];
  let result: Value | undefined;
  let write: { field: string; value: Word } | undefined;
  function input(id: string): Word {
    return {
      kind: 'input',
      bits: bits((i) => {
        const key = id + '$$bit' + i;
        inputs.add(key);
        return key;
      }),
    };
  }
  function read(n: ts.Expression, phase: 'body' | 'post' | 'old'): Value {
    const value = (e: ts.Expression) => read(e, phase);
    if (ts.isParenthesizedExpression(n)) return value(n.expression);
    if (ts.isNumericLiteral(n)) return literal(Number(n.text));
    if (ts.isIdentifier(n)) {
      if (phase === 'post' && n.text === 'result' && result !== undefined) return result;
      if (params.has(n.text)) return input(n.text);
    }
    if (
      ts.isPropertyAccessExpression(n) &&
      !n.questionDotToken &&
      ts.isIdentifier(n.name) &&
      objects.has(n.expression.getText())
    ) {
      const field = n.expression.getText() + '$' + n.name.text;
      if (phase === 'post' && write?.field === field) return write.value;
      return input(field);
    }
    if (
      ts.isCallExpression(n) &&
      phase === 'post' &&
      n.expression.getText() === 'old' &&
      !n.questionDotToken &&
      n.arguments.length === 1 &&
      ts.isPropertyAccessExpression(n.arguments[0]!)
    )
      return read(n.arguments[0]!, 'old');
    if (ts.isPrefixUnaryExpression(n)) {
      const x = value(n.operand);
      if (n.operator === ts.SyntaxKind.TildeToken) return { kind: 'signed', bits: word(x).bits.map((v) => '!' + v) };
      if (n.operator === ts.SyntaxKind.ExclamationToken) return '!' + bool(x);
    }
    if (ts.isBinaryExpression(n)) {
      const a = value(n.left),
        b = value(n.right),
        op = n.operatorToken.getText();
      if (op === '===' || op === '!==') return (op === '===' ? '' : '!') + equal(a, b);
      if (op === '&&' || op === '||') return '(' + bool(a) + ' ' + op + ' ' + bool(b) + ')';
      return combine(word(a), op, word(b));
    }
    throw new Error('Unsupported mask expression');
  }
  const [line] = method.body!.statements;
  if (!line || method.body!.statements.length !== 1) throw new Error('Expected one mask assignment or return');
  if (ts.isReturnStatement(line) && line.expression) result = read(line.expression, 'body');
  else if (ts.isExpressionStatement(line) && ts.isBinaryExpression(line.expression)) {
    const { left, right, operatorToken } = line.expression;
    const op = operatorToken.getText();
    if (
      objects.size !== 1 ||
      !ts.isPropertyAccessExpression(left) ||
      left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      !['=', '&=', '|=', '^='].includes(op)
    )
      throw new Error('Expected an isolated receiver mask assignment');
    const before = word(read(left, 'body')),
      rhs = word(read(right, 'body'));
    write = { field: 'this$' + left.name.text, value: op === '=' ? rhs : combine(before, op[0]!, rhs) };
  } else throw new Error('Expected a mask assignment or return');
  for (const tag of tags) {
    const text = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
    const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
    if (
      tag.tagName.text !== 'ensures' ||
      !singleExpression(text) ||
      text.includes('$') ||
      !/^\s+/.test(raw) ||
      !raw.trimStart().startsWith(text)
    )
      throw new Error('Expected a single mask postcondition expression');
    const file = ts.createSourceFile('mask.js', '(' + expandLimits(text) + ')', ts.ScriptTarget.ES2022, true);
    const stmt = file.statements[0];
    if (
      (file as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length ||
      !stmt ||
      !ts.isExpressionStatement(stmt) ||
      !ts.isParenthesizedExpression(stmt.expression)
    )
      throw new Error('Invalid mask postcondition');
    pieces.push({
      origin: tag.getStart(),
      postcondition: true,
      text: 'post$$assert(' + bool(read(stmt.expression, 'post')) + ');\n',
    });
  }
  return [
    {
      origin,
      text:
        '/**\n' +
        [...inputs].map((k) => ' * @param {boolean} ' + k + '\n').join('') +
        ' * @requires true\n */\nfunction ' +
        name +
        '(' +
        [...inputs].join(',') +
        ') {\n',
    },
    ...pieces,
    { origin, text: '}\n' },
  ];
}
