import { expandLimits } from './numeric-limits.js';
import ts from 'typescript';
import { scalar, type Typed } from './scalar.js';
import type { Expr, Location, Sort } from './ir.js';
import type { Library } from './library.js';

export interface ExternalMethod {
  name: string;
  params: { name: string; sort: Sort }[];
  fields: Set<string>;
  float64: boolean;
  sort: Sort | 'void';
  requires: Expr[];
  ensures: Expr[];
}

type Reject = (node: ts.Node, message: string) => never;

function primitive(node: ts.TypeNode | undefined, float64: boolean): Sort | undefined {
  switch (node?.kind) {
    case ts.SyntaxKind.NumberKeyword:
      return float64 ? 'float64' : 'number';
    case ts.SyntaxKind.BooleanKeyword:
      return 'boolean';
    case ts.SyntaxKind.BigIntKeyword:
      return 'bigint';
  }
}

export function externalMethod(name: string, member: ts.MethodSignature, lib: Library, reject: Reject): ExternalMethod {
  if (member.typeParameters || member.modifiers) reject(member, 'Expected a simple method signature');
  const tags = ts.getJSDocTags(member);
  const modes = tags.filter((tag) => tag.tagName.text === 'float64');
  if (modes.length && (!lib.intrinsics || modes.length > 1 || modes[0].comment))
    reject(member, 'Expected a single @float64 marker on a static method');
  const float64 = modes.length === 1;
  const sort = member.type?.kind === ts.SyntaxKind.VoidKeyword ? 'void' : primitive(member.type, float64);
  if (!sort) return reject(member, 'Expected a scalar or void return type');
  const scope = new Map<string, Sort>();
  const params = member.parameters.map((p) => {
    const type = primitive(p.type, float64);
    if (!type || !ts.isIdentifier(p.name) || p.questionToken || p.initializer || p.dotDotDotToken || p.modifiers)
      return reject(p, 'Expected a simple required scalar parameter');
    const key = p.name.text;
    if (key === 'this' || key === 'result' || scope.has(key)) reject(p, 'Reserved or duplicate parameter ' + key);
    scope.set(key, type);
    return { name: key, sort: type };
  });
  const spec: ExternalMethod = { name, params, sort, float64, fields: new Set(), requires: [], ensures: [] };
  for (const tag of tags) {
    if (tag.tagName.text === 'float64') continue;
    const kind = tag.tagName.text;
    if (kind !== 'requires' && kind !== 'ensures') return reject(tag, 'Expected @requires or @ensures');
    if (kind === 'ensures' && sort === 'void') reject(tag, 'Void methods only support @requires');
    const text = typeof tag.comment === 'string' ? tag.comment.trim().replace(/;$/, '') : '';
    if (!text || /[;\r\n\u2028\u2029]|\/[/*]/u.test(text)) reject(tag, 'Expected one expression after @' + kind);
    const ast = ts.createSourceFile('predicate.ts', expandLimits(text), ts.ScriptTarget.ES2022, true);
    const statement = ast.statements[0];
    // The parser recovers malformed input. Never trust a recovered expression.
    const { parseDiagnostics } = ast as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
    if (parseDiagnostics.length || ast.statements.length !== 1 || !ts.isExpressionStatement(statement))
      return reject(tag, 'Invalid @' + kind + ' expression');
    const source = tag.getSourceFile();
    const position = source.getLineAndCharacterOfPosition(tag.getStart());
    const loc: Location = { file: source.fileName, line: position.line + 1, column: position.character + 1 };
    function expression(node: ts.Expression): Typed {
      const simple = scalar(node, loc, float64, false, expression, (_, message) => reject(tag, message));
      if (simple) return simple;
      if (ts.isIdentifier(node)) {
        const key = node.text;
        const type = key === 'result' && kind === 'ensures' ? sort : scope.get(key);
        if (type && type !== 'void') return { sort: type, expr: { kind: 'var', name: key, loc } };
      }
      if (
        ts.isPropertyAccessExpression(node) &&
        !node.questionDotToken &&
        node.expression.kind === ts.SyntaxKind.ThisKeyword &&
        lib.fields.has(node.name.text)
      ) {
        spec.fields.add(node.name.text);
        return { sort: 'number', expr: { kind: 'var', name: 'this.' + node.name.text, loc } };
      }
      return reject(tag, 'Unsupported expression in @' + kind + ': ' + node.getText());
    }
    const value = expression(statement.expression);
    if (value.sort !== 'boolean') reject(tag, 'Expected a boolean @' + kind + ' expression');
    spec[kind].push(value.expr);
  }
  return spec;
}
