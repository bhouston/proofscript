import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';
import type { Piece } from './mutation.js';

const max = 4294967295;
const field = '([A-Za-z_]\\w*)';
const invariant = new RegExp('^boundedSequence\\(\\s*this\\.' + field + '\\s*,\\s*this\\.' + field + '\\s*\\)$');

function clause(tag: ts.JSDocTag | undefined, kind: string) {
  if (!tag || tag.tagName.text !== kind || typeof tag.comment !== 'string') throw Error('Expected @' + kind);
  const raw = tag.getSourceFile().text.slice(tag.tagName.end, tag.end);
  if (!/^\s+/.test(raw) || !raw.trimStart().startsWith(tag.comment)) throw Error('Malformed sequence clause');
  if (/\w\s+\w/.test(tag.comment)) throw Error('Split word in sequence contract');
  return tag.comment.trim();
}

function parameters(method: ts.MethodDeclaration | ts.ConstructorDeclaration) {
  const ids = new Set<string>();
  for (const p of method.parameters) {
    if (
      !ts.isIdentifier(p.name) ||
      p.initializer ||
      p.dotDotDotToken ||
      (ts.getJSDocType(p)?.kind !== ts.SyntaxKind.NumberKeyword &&
        !(ts.isMethodDeclaration(method) && jsdocNumericName(ts.getJSDocType(p)) === 'float64')) ||
      ids.has(p.name.text) ||
      p.name.text === 'result' ||
      /[$\\]/.test(p.getText())
    )
      throw Error('Expected distinct numeric parameters');
    ids.add(p.name.text);
  }
  return ids;
}

function record(node: ts.Expression, params: Set<string>) {
  if (!ts.isObjectLiteralExpression(node) || !node.properties.length) throw Error('Expected a record literal');
  const values = new Map<string, string>();
  for (const p of node.properties) {
    const v =
      ts.isShorthandPropertyAssignment(p) && !p.objectAssignmentInitializer
        ? p.name
        : ts.isPropertyAssignment(p)
          ? p.initializer
          : undefined;
    if (
      !p.name ||
      !ts.isIdentifier(p.name) ||
      p.name.text === '__proto__' ||
      values.has(p.name.text) ||
      !v ||
      !ts.isIdentifier(v) ||
      !params.has(v.text)
    )
      throw Error('Expected a unique field initialized from a parameter');
    values.set(p.name.text, v.text);
  }
  return values;
}

// Under the ordinary-array contract, each standard push extends the old
// sequence by its arguments, preserving every existing cell and its identity.
// Accept no other effects, including writes through a local alias.
function appendChecks(method: ts.MethodDeclaration, path: string, params: Set<string>, post: string) {
  const source = ts.createSourceFile('append.js', post, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const stmt = source.statements[0];
  if (
    (source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length ||
    source.statements.length !== 1 ||
    !stmt ||
    !ts.isExpressionStatement(stmt) ||
    !ts.isCallExpression(stmt.expression) ||
    stmt.expression.questionDotToken ||
    stmt.expression.expression.getText() !== 'appended' ||
    stmt.expression.arguments[0]?.getText() !== path ||
    stmt.expression.arguments.length < 2
  )
    throw Error('Expected appended(sequence, ...records)');
  const expected = stmt.expression.arguments.slice(1).map((node) => record(node, params));
  const actual = method.body!.statements.flatMap((line) => {
    if (
      !ts.isExpressionStatement(line) ||
      !ts.isCallExpression(line.expression) ||
      line.expression.questionDotToken ||
      line.expression.expression.getText() !== path + '.push' ||
      !line.expression.arguments.length
    )
      throw Error('Only direct pushes preserve the modeled prefix');
    return line.expression.arguments.map((node) => record(node, params));
  });
  const tests = [String(actual.length === expected.length)];
  for (const [i, item] of expected.entries()) {
    const row = actual[i];
    if (!row || item.size !== row.size) {
      tests.push('false');
      break;
    }
    for (const [key, value] of item)
      tests.push(row.has(key) ? 'Object.is(' + row.get(key) + ',' + value + ')' : 'false');
  }
  return { count: actual.length, tests };
}

function projection(
  origin: number,
  name: string,
  inputs: string[],
  requires: string,
  checks: string[],
  post: number,
  payload = new Set<string>(),
): Piece[] {
  return [
    {
      origin,
      text:
        '/**\n * @numeric int\n' +
        inputs
          .map(
            (id) =>
              ' * @param {' + (payload.has(id) ? "import('@rattlescript/core').float64" : 'number') + '} ' + id + '\n',
          )
          .join('') +
        ' * @requires ' +
        requires +
        '\n */\nfunction ' +
        name +
        '(' +
        inputs.join(',') +
        '){\n',
    },
    { origin: post, postcondition: true, text: 'post$$assert(' + checks.join(' && ') + ');\n' },
    { origin, text: '}\n' },
  ];
}

export function sequenceMethod(
  method: ts.MethodDeclaration,
  name: string,
  tags: readonly ts.JSDocTag[],
  path: string,
  limit?: string,
): Piece[] {
  const params = parameters(method);
  const [pre, post] = tags;
  if (tags.length !== 2) throw Error('Expected one sequence guard and one postcondition');
  const guard = clause(pre, 'requires').replace(/\s+/g, '');
  const contract = clause(post, 'ensures');
  const length = 'this$' + path.slice(5) + '$length';
  const cap = limit ? 'this$' + limit : String(max);
  const inputs = [...params, length, ...(limit ? [cap] : [])];
  const valid = '0 <= ' + length + ' && ' + length + ' <= ' + cap + ' && ' + cap + ' <= ' + max;
  let bound = valid;
  const checks: string[] = [];
  const simple = method.body!.statements[0];
  const expression =
    method.body!.statements.length === 1 && simple && ts.isExpressionStatement(simple) ? simple.expression : undefined;
  if (limit && contract.replace(/\s+/g, '') === path + '.length===0') {
    if (
      guard !== 'true' ||
      !expression ||
      !ts.isBinaryExpression(expression) ||
      expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      expression.left.getText() !== path + '.length' ||
      expression.right.getText() !== '0'
    )
      throw Error('Expected an in-place clear');
    checks.push('0 <= ' + cap);
  } else if (limit && contract.replace(/\s+/g, '') === 'shifted(' + path + ')') {
    if (
      guard !== path + '.length>0' ||
      !expression ||
      !ts.isCallExpression(expression) ||
      expression.questionDotToken ||
      expression.expression.getText() !== path + '.shift' ||
      expression.arguments.length
    )
      throw Error('Expected a guarded shift');
    bound += ' && ' + length + ' >= 1';
    checks.push(length + ' - 1 >= 0', length + ' - 1 <= ' + cap);
  } else {
    const { count, tests } = appendChecks(method, path, params, contract);
    const ceiling = limit ? 'this.' + limit : 'Uint32.MAX_VALUE';
    if (guard === path + '.length<' + ceiling) bound += ' && ' + length + ' + 1 <= ' + cap;
    else if (guard !== 'true' || !limit) {
      const split = guard.split('+');
      const n = split[1]?.split('<=')[0];
      if (!n || !/^[1-9]\d{0,9}$/.test(n) || guard !== path + '.length+' + n + '<=' + ceiling)
        throw Error('Expected a sequence length guard');
      bound += ' && ' + length + ' + ' + n + ' <= ' + cap;
    }
    checks.push(length + ' + ' + count + ' <= ' + cap, ...tests);
  }
  return projection(method.getStart(), name, inputs, bound, checks, post!.getStart(), params);
}

export function sequenceClass(
  node: ts.ClassDeclaration,
  tags: ts.JSDocTag[],
  contracts: (n: ts.Node) => ts.JSDocTag[],
): Piece[] {
  const match = invariant.exec(clause(tags[0], 'invariant'));
  if (
    !match ||
    tags.length !== 1 ||
    node.heritageClauses ||
    /[$\\]/.test(node.getText()) ||
    node.modifiers?.some(ts.isDecorator)
  )
    throw Error('Expected a plain class with one boundedSequence invariant');
  const [, list, limit] = match;
  const names = new Set([list, limit, '__proto__', 'constructor']);
  if (names.size !== 4) throw Error('Expected distinct ordinary sequence fields');
  const owner = node.name!.text + '$';
  const path = 'this.' + list;
  const parts: Piece[] = [];
  let created = false;
  for (const member of node.members) {
    const clauses = contracts(member);
    if (ts.getJSDocTags(member).some((t) => t.tagName.text === 'numeric'))
      throw Error('Unexpected numeric mode override');
    if (ts.isConstructorDeclaration(member)) {
      const params = [...parameters(member)];
      const statements = member.body?.statements;
      if (
        created ||
        member.modifiers?.length ||
        params.length !== 1 ||
        clauses.length !== 1 ||
        clause(clauses[0], 'requires').replace(/\s+/g, '') !== 'validCapacity(' + params[0] + ')' ||
        statements?.length !== 2
      )
        throw Error('Expected a constructor with one validCapacity parameter');
      let capacity: string | undefined;
      let empty = false;
      for (const s of statements) {
        if (
          !ts.isExpressionStatement(s) ||
          !ts.isBinaryExpression(s.expression) ||
          s.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
        )
          throw Error('Expected simple initializers');
        const { left, right } = s.expression;
        if (left.getText() === path && ts.isArrayLiteralExpression(right) && !right.elements.length) empty = true;
        if (
          left.getText() === 'this.' + limit &&
          (right.getText() === params[0] || /^-?\d{1,10}$/.test(right.getText()))
        )
          capacity = right.getText();
      }
      if (!empty || !capacity) throw Error('Initialize a fresh empty array and its capacity');
      created = true;
      parts.push(
        ...projection(
          member.getStart(),
          owner + 'constructor',
          params,
          '0 <= ' + params[0] + ' && ' + params[0] + ' <= ' + max,
          ['0 <= ' + capacity, capacity + ' <= ' + max],
          tags[0]!.getStart(),
        ),
      );
    } else {
      if (
        !ts.isMethodDeclaration(member) ||
        !ts.isIdentifier(member.name) ||
        !member.body ||
        member.modifiers?.length ||
        member.asteriskToken ||
        names.has(member.name.text)
      )
        throw Error('Expected distinct checked sequence methods');
      names.add(member.name.text);
      parts.push(...sequenceMethod(member, owner + member.name.text, clauses, path, limit));
    }
  }
  if (!created) throw Error('Missing sequence constructor');
  return parts;
}
