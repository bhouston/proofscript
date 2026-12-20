import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';
import { FieldUsage, type MethodFields } from './field-access.js';
import type { Piece } from './mutation.js';
import { singleExpression } from './contract-expression.js';

const path = /^this(?:\.[A-Za-z_]\w*){1,3}$/;
const literal = /^(0|[1-9]\d*)$/;
const safe = '9007199254740991n';

function clause(tag: ts.JSDocTag) {
  const text = typeof tag.comment === 'string' ? tag.comment.trim() : '';
  if (!singleExpression(text) || !tag.getSourceFile().text.slice(tag.tagName.end, tag.end).trimStart().startsWith(text))
    throw new Error('Expected a single range contract');
  return text;
}
function args(text: string, operation: string) {
  const match = /^([a-zA-Z0-9]+)\(([^()]*)\)$/.exec(text);
  return match?.[1] === operation ? match[2].split(',').map((v) => v.trim()) : undefined;
}

// Lower a store to an ordinary isolated procedure. A free backing-cell
// address is universally quantified by verification, so neither the frame
// nor an observed overlapping range needs a finite unrolling bound.
export function stridedStore(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  usage?: MethodFields,
): Piece[] {
  const origin = method.getStart();
  const fields = new FieldUsage();
  const params = new Map<string, string>([
    ['probe$$', 'bigint'],
    ['old$$', 'number'],
  ]);
  const requirements: string[] = [];
  const body: Piece[] = [];
  function effect(key: string, kind: 'read' | 'write') {
    const split = key.lastIndexOf('.');
    fields.add(key.slice(0, split), key.slice(split + 1), kind);
  }
  function obligation(at: ts.Node, test: string) {
    body.push({ origin: at.getStart(), abstract: true, postcondition: true, text: 'post$$assert(' + test + ');\n' });
  }
  const clauses = tags.map((tag) => ({ tag, kind: tag.tagName.text, text: clause(tag) }));
  const layout = clauses.find((c) => c.kind === 'requires' && c.text.startsWith('stridedFloat64('));
  const shape = layout && args(layout.text, 'stridedFloat64');
  if (!shape || shape.length !== 5) throw new Error('Expected stridedFloat64(view, stride, offset, width, index)');
  const [view, strideKey, offsetText, widthText, index] = shape;
  // The offset may add integer parameters, such as a component column, to fields.
  const offsetKeys = offsetText.split('+').map((k) => k.trim());
  const width = Number(widthText);
  if (!path.test(view) || !literal.test(widthText) || !Number.isSafeInteger(width) || width < 1 || !/^\w+$/.test(index))
    throw new Error('Invalid strided layout');
  const names = new Set(method.parameters.map((p) => p.name.getText()));
  const layoutParams = new Set([index, ...offsetKeys.filter((k) => /^[A-Za-z_]\w*$/.test(k) && names.has(k))]);
  // `@requires this.flag === false` names a field whose guarded branch is dead.
  const guardField = (c: (typeof clauses)[number]) => {
    const field = c.kind === 'requires' ? /^(\S+)\s*===\s*false$/.exec(c.text)?.[1] : undefined;
    return field && path.test(field) ? field : undefined;
  };
  const guards = new Set(clauses.map(guardField).filter((f) => f !== undefined));
  if ([strideKey, ...offsetKeys].some((k) => k === index || k === view || guards.has(k)) || guards.has(view))
    throw new Error('Expected independent view and layout fields');
  const variables = new Map<string, string>();
  function metadata(key: string) {
    if (literal.test(key) && Number.isSafeInteger(Number(key))) return key + 'n';
    if (!path.test(key) && !layoutParams.has(key)) throw new Error('Expected an integer layout field or literal');
    const id = key.replaceAll('.', '$');
    if (!variables.has(key)) {
      variables.set(key, id);
      params.set(id, 'bigint');
      requirements.push(id + ' >= 0n && ' + id + ' <= ' + safe);
    }
    return id;
  }
  const stride = metadata(strideKey),
    offset = offsetKeys.length === 1 ? metadata(offsetKeys[0]) : '(' + offsetKeys.map(metadata).join(' + ') + ')',
    row = metadata(index) + ' * ' + stride;
  const start = '(' + row + ' + ' + offset + ')';
  const length = metadata(view + '.length');
  requirements.push(offset + ' + ' + width + 'n <= ' + stride);
  const values = new Set<string>();
  for (const p of method.parameters) {
    const numeric = jsdocNumericName(ts.getJSDocType(p));
    if (
      !ts.isIdentifier(p.name) ||
      p.dotDotDotToken ||
      p.initializer ||
      (ts.getJSDocType(p)?.kind !== ts.SyntaxKind.NumberKeyword && !numeric) ||
      values.has(p.name.text)
    )
      throw new Error('Expected simple numeric store parameters');
    values.add(p.name.text);
    if (!layoutParams.has(p.name.text)) params.set(p.name.text, numeric ?? 'number');
    else if (numeric && !['NonNegativeInteger', 'int', 'float64'].includes(numeric))
      throw new Error('The layout index must admit all nonnegative safe integers');
  }
  if (!values.delete(index)) throw new Error('Expected a row index parameter');
  for (const k of layoutParams) values.delete(k);
  const post = clauses.find((c) => c.kind === 'ensures' && c.text.startsWith('writesRow('));
  const rowArgs = post && args(post.text, 'writesRow');
  if (!rowArgs || rowArgs[0] !== view || rowArgs.length !== width + 1 || rowArgs.slice(1).some((v) => !values.has(v)))
    throw new Error('Expected writesRow(view, ...values) matching layout width');
  const observe = clauses.find((c) => c.kind === 'ensures' && c.text.startsWith('unchangedRange('));
  const range = observe && args(observe.text, 'unchangedRange');
  let observedLength: string | undefined;
  if (observe) {
    if (!range || range.length !== 3 || !path.test(range[0]) || range[0] === view)
      throw new Error('Expected unchangedRange(otherView, begin, end)');
    observedLength = metadata(range[0] + '.length');
    // A signed origin relative to view[0] covers either overlap direction.
    // Disjoint buffers embed into the same address space without overlap.
    params.set('base$$', 'bigint');
  }
  for (const c of clauses) {
    if (c === layout || c === post || c === observe) continue;
    if (c.kind === 'ensures' && /^result\s*===\s*this$/.test(c.text)) continue;
    if (c.kind !== 'requires') throw new Error('Unsupported store contract');
    const complete = args(c.text, 'completeRow');
    const disjoint = args(c.text, 'disjointStorage');
    const shared = args(c.text, 'sharedFloat64');
    const eq = /^([\w.]+)\s*===\s*(0|[1-9]\d*)$/.exec(c.text);
    if (complete?.length === 1 && complete[0] === view) requirements.push(row + ' + ' + stride + ' <= ' + length);
    else if (range && shared?.length === 3 && shared[0] === range[0] && shared[1] === view && literal.test(shared[2]))
      requirements.push('base$$ === ' + metadata(shared[2]));
    else if (range && disjoint?.length === 2 && disjoint[0] === view && disjoint[1] === range[0])
      requirements.push('base$$ >= ' + length + ' || base$$ + ' + observedLength + ' <= 0n');
    else if (guardField(c)) continue;
    else if (eq && variables.has(eq[1])) requirements.push(variables.get(eq[1]) + ' === ' + metadata(eq[2]));
    else throw new Error('Unsupported store precondition');
  }
  function checked(n: ts.Node, code: string) {
    obligation(n, '(' + code + ') >= -' + safe + ' && (' + code + ') <= ' + safe);
    return '(' + code + ')';
  }
  function address(n: ts.Expression): string {
    if (ts.isParenthesizedExpression(n)) return address(n.expression);
    if (ts.isNumericLiteral(n)) return metadata(n.getText());
    if (ts.isBinaryExpression(n) && ['+', '-', '*'].includes(n.operatorToken.getText())) {
      return checked(n, address(n.left) + ' ' + n.operatorToken.getText() + ' ' + address(n.right));
    }
    const key = n.getText();
    if (!variables.has(key)) throw new Error('Unsupported store address');
    if (path.test(key)) effect(key, 'read');
    return variables.get(key)!;
  }
  const statements = method.body!.statements;
  const last = statements.at(-1);
  if (!last || !ts.isReturnStatement(last) || last.expression?.kind !== ts.SyntaxKind.ThisKeyword)
    throw new Error('Expected a final return this');
  let cell = 'old$$';
  let adjusted = false;
  for (const stmt of statements.slice(0, -1)) {
    if (ts.isIfStatement(stmt) && !stmt.elseStatement && guards.has(stmt.expression.getText())) {
      effect(stmt.expression.getText(), 'read');
      continue;
    }
    if (!ts.isExpressionStatement(stmt) || !ts.isBinaryExpression(stmt.expression))
      throw new Error('Unsupported store effect');
    const { left, operatorToken, right } = stmt.expression;
    const op = operatorToken.getText();
    if (left.getText() === index && (op === '=' || op === '*=')) {
      if (adjusted) throw new Error('Expected one row address adjustment');
      adjusted = true;
      const rhs = address(right);
      variables.set(index, op === '=' ? rhs : checked(stmt, variables.get(index) + ' * ' + rhs));
      continue;
    }
    if (
      op !== '=' ||
      !ts.isElementAccessExpression(left) ||
      left.questionDotToken ||
      left.expression.getText() !== view ||
      !ts.isIdentifier(right) ||
      !values.has(right.text)
    )
      throw new Error('Expected a direct typed store');
    effect(view, 'read');
    effect(view, 'write');
    const at = address(left.argumentExpression);
    // Check permissions at every write, even if a later write restores it.
    obligation(stmt, `${at} >= 0n && ${at} < ${length} && ${at} >= ${start} && ${at} < ${start} + ${width}n`);
    cell = '(probe$$ === ' + at + ' ? ' + right.text + ' : ' + cell + ')';
  }
  let expected = 'old$$';
  for (const [i, v] of rowArgs.slice(1).entries())
    expected = '(probe$$ === ' + start + ' + ' + i + 'n ? ' + v + ' : ' + expected + ')';
  obligation(post!.tag, start + ' + ' + width + 'n <= ' + length + ' && Object.is(' + cell + ', ' + expected + ')');
  if (range && observe) {
    const boundary = (s: string) => (s === range[0] + '.length' ? observedLength! : literal.test(s) ? metadata(s) : '');
    const begin = boundary(range[1]),
      end = boundary(range[2]);
    if (!begin || !end) throw new Error('Invalid observed range');
    obligation(observe.tag, begin + ' <= ' + end + ' && ' + end + ' <= ' + observedLength);
    obligation(
      observe.tag,
      'probe$$ < base$$ + ' + begin + ' || probe$$ >= base$$ + ' + end + ' || Object.is(' + cell + ', old$$)',
    );
  }
  if (usage) fields.save(usage, name);
  const head = [
    '/**',
    ...Array.from(params, ([id, type]) => ' * @param {' + type + '} ' + id),
    ...requirements.map((r) => ' * @requires ' + r),
    ' */',
  ].join('\n');
  return [
    { origin, text: head + '\nfunction ' + name + '(' + [...params.keys()].join(',') + '){\n' },
    ...body,
    { origin: last.getStart(), text: '}\n' },
  ];
}
