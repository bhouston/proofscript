import { expandLimits } from './numeric-limits.js';
import ts from 'typescript';
import type { Piece } from './mutation.js';

// writableRanges denotes an ordinary dense, extensible Array with writable
// length, configurable elements and the unmodified Array.prototype.push.
// Exclude proxies, index setters and other observable side effects. The only
// supported operations mutate this very array. A single push below 2^32-1
// writes exactly at the previous length, preserving every existing entry.
// In this domain integer length arithmetic is exact even at the upper bound.
export function rangeListSource(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  params: Map<string, string>,
  tokens: ReadonlySet<string>,
): Piece[] {
  const origin = method.getStart();
  const specs = tags.map((tag) => {
    const text = typeof tag.comment === 'string' ? tag.comment.trim() : '';
    const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
    if (!text || !/^\s+/.test(raw) || !raw.trimStart().startsWith(text))
      throw new Error('Expected a range list contract');
    return tag.tagName.text + ' ' + expandLimits(text);
  });
  const field = /^requires writableRanges\(\s*this\.([A-Za-z_]\w*)\s*\)$/.exec(specs[0]!)?.[1];
  const [line] = method.body!.statements;
  if (!field || tokens.has(field) || !line || method.body!.statements.length !== 1 || !ts.isExpressionStatement(line))
    throw new Error('Expected a single operation on a writable range list');
  const path = 'this.' + field;
  const expression = line.expression;
  if (ts.isBinaryExpression(expression)) {
    if (
      method.parameters.length ||
      specs.length !== 2 ||
      /^ensures (this\.\w+)\.length\s*===\s*0$/.exec(specs[1]!)?.[1] !== path ||
      expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      expression.left.getText() !== path + '.length' ||
      !ts.isNumericLiteral(expression.right) ||
      !/^\d+$/.test(expression.right.getText()) ||
      Number(expression.right.text) > 4294967295
    )
      throw new Error('Expected an assignment of a valid array length');
    // Only truncation to zero is guaranteed to keep the array dense.
    return [
      {
        origin,
        generatedPostOrigin: tags[1]!.getStart(),
        text: '/** @ensures result === 0 */\nfunction ' + name + '(){return ' + expression.right.getText() + ';}\n',
      },
    ];
  }
  if (
    method.parameters.length !== 2 ||
    params.size !== 2 ||
    [...params.values()].some((t) => t !== 'number' && t !== 'float64') ||
    params.has('result') ||
    specs.length !== 3 ||
    /^requires (this\.\w+)\.length\s*<\s*4294967295$/.exec(specs[1]!)?.[1] !== path ||
    !ts.isCallExpression(expression) ||
    expression.questionDotToken ||
    expression.expression.getText() !== path + '.push' ||
    expression.arguments.length !== 1
  )
    throw new Error('Expected one range push with an explicit length bound');
  const post = /^ensures appendedRange\(\s*(this\.\w+)\s*,\s*(\w+)\s*,\s*(\w+)\s*\)$/.exec(specs[2]!);
  const record = expression.arguments[0]!;
  if (
    !post ||
    post[1] !== path ||
    !params.has(post[2]!) ||
    !params.has(post[3]!) ||
    !ts.isObjectLiteralExpression(record) ||
    record.properties.length !== 2
  )
    throw new Error('Expected an appended range with numeric start and count');
  const values = new Map<string, string>();
  for (const property of record.properties) {
    const value =
      ts.isShorthandPropertyAssignment(property) && !property.objectAssignmentInitializer
        ? property.name
        : ts.isPropertyAssignment(property)
          ? property.initializer
          : undefined;
    if (
      !property.name ||
      !ts.isIdentifier(property.name) ||
      !value ||
      !ts.isIdentifier(value) ||
      !params.has(value.text)
    )
      throw new Error('Expected a plain range field initialized from a parameter');
    values.set(property.name.text, value.text);
  }
  if (!values.has('start') || !values.has('count')) throw new Error('Missing start or count in range record');
  const ids = [...params.keys()];
  return [
    {
      origin,
      text:
        '/**\n' +
        ids.map((id) => ' * @param {number} ' + id + '\n').join('') +
        ' * @requires true\n */\nfunction ' +
        name +
        '(' +
        ids.join(',') +
        '){\n',
    },
    {
      origin: tags[2]!.getStart(),
      postcondition: true,
      text:
        'post$$assert(Object.is(' +
        values.get('start') +
        ',' +
        post[2] +
        ') && Object.is(' +
        values.get('count') +
        ',' +
        post[3] +
        '));\n',
    },
    { origin, text: '}\n' },
  ];
}
