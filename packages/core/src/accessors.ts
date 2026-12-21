import { iteratorKey, type Methods } from './methods.js';
import { jsdocNumericName } from './jsdoc-numeric.js';
import ts from 'typescript';

export type Accessor = ts.GetAccessorDeclaration | ts.SetAccessorDeclaration;

function field(node: ts.Expression): node is ts.PropertyAccessExpression {
  return (
    ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword &&
    ts.isIdentifier(node.name)
  );
}

// A longer path such as `this.data.count` reads through other objects. The
// projection checks that every step is declared plain data or an array length.
function path(node: ts.Expression): boolean {
  return (
    node.kind === ts.SyntaxKind.ThisKeyword ||
    (ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.name) &&
      path(node.expression))
  );
}

function unmodelled(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) ||
    ts.isElementAccessExpression(node) ||
    (ts.isPropertyAccessExpression(node) && !!node.questionDotToken) ||
    !!ts.forEachChild(node, unmodelled)
  );
}

// Accessors are verified as separate entry points. Calls through another
// accessor could run arbitrary code, so only plain numeric or boolean data may
// be used. A field is boolean only if its declaration says so: every other
// field is a number, and the two sorts never mix.
export function accessorParameters(member: Accessor, methods: Methods, booleanField: (key: string) => boolean) {
  const setter = ts.isSetAccessorDeclaration(member);
  const line = member.body?.statements.at(-1);
  if (
    !line ||
    member.modifiers?.length ||
    !ts.isIdentifier(member.name) ||
    !ts.isClassDeclaration(member.parent) ||
    /[$\\]/.test(member.getFullText()) ||
    member.parameters.length !== Number(setter)
  )
    throw new Error('Expected a simple numeric or boolean instance accessor');
  for (const other of member.parent.members) {
    if (!other.name || other === member) continue;
    if (ts.isComputedPropertyName(other.name)) {
      if (iteratorKey(other.name)) continue;
      throw new Error('Computed class members may shadow an accessor');
    }
    if (
      (ts.isIdentifier(other.name) || ts.isStringLiteral(other.name)) &&
      other.name.text === member.name.text &&
      !(setter ? ts.isGetAccessorDeclaration(other) : ts.isSetAccessorDeclaration(other))
    )
      throw new Error('Duplicate accessor');
  }
  const p = member.parameters[0];
  const params = new Map<string, string>();
  const flags = new Set<string>();
  if (p) {
    const type = ts.getJSDocType(p);
    const boolean = type?.kind === ts.SyntaxKind.BooleanKeyword;
    if (
      !ts.isIdentifier(p.name) ||
      p.initializer ||
      p.dotDotDotToken ||
      (!boolean && type?.kind !== ts.SyntaxKind.NumberKeyword && !jsdocNumericName(type))
    )
      throw new Error('Expected one numeric or boolean setter parameter');
    params.set(p.name.text, boolean ? 'boolean' : (jsdocNumericName(type) ?? 'number'));
    if (boolean) flags.add(p.name.text);
  }
  const locals = new Set(params.keys());
  function arithmetic(node: ts.Expression): boolean {
    if (ts.isNumericLiteral(node) || node.getText() === 'Math.PI') return true;
    if (ts.isIdentifier(node))
      return locals.has(node.text) ? !flags.has(node.text) : methods.numericImport(node) !== undefined;
    if (ts.isPropertyAccessExpression(node)) return field(node) ? !booleanField(node.name.text) : path(node);
    if (ts.isConditionalExpression(node))
      return condition(node.condition) && arithmetic(node.whenTrue) && arithmetic(node.whenFalse);
    if (ts.isParenthesizedExpression(node)) return arithmetic(node.expression);
    if (ts.isPrefixUnaryExpression(node)) return node.operator === ts.SyntaxKind.MinusToken && arithmetic(node.operand);
    return (
      ts.isBinaryExpression(node) &&
      ['+', '-', '*', '/'].includes(node.operatorToken.getText()) &&
      arithmetic(node.left) &&
      arithmetic(node.right)
    );
  }
  function condition(node: ts.Expression): boolean {
    if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return true;
    if (ts.isIdentifier(node)) return flags.has(node.text);
    if (ts.isPropertyAccessExpression(node)) return field(node) && booleanField(node.name.text);
    if (ts.isParenthesizedExpression(node)) return condition(node.expression);
    if (ts.isBinaryExpression(node) && ['&&', '||', '===', '!=='].includes(node.operatorToken.getText()))
      return condition(node.left) && condition(node.right);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      return condition(node.operand);
    return (
      ts.isCallExpression(node) &&
      !node.questionDotToken &&
      node.expression.getText() === 'Number.isFinite' &&
      node.arguments.length === 1 &&
      arithmetic(node.arguments[0]!)
    );
  }
  for (const stmt of member.body!.statements.slice(0, -1)) {
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const))
      throw new Error('Expected a numeric or boolean accessor constant');
    for (const d of stmt.declarationList.declarations) {
      const flag = !!d.initializer && condition(d.initializer);
      if (!ts.isIdentifier(d.name) || locals.has(d.name.text) || !d.initializer || !(flag || arithmetic(d.initializer)))
        throw new Error('Expected a fresh numeric or boolean accessor constant');
      if (flag) flags.add(d.name.text);
      locals.add(d.name.text);
    }
  }
  // The sort of a field comes from its declaration, never from its use.
  const hint = '. Undeclared fields are numbers: declare a boolean field with @type {boolean}';
  // `this.field = value` keeps the declared sort of the field. A statement-form
  // `this.count++` is a numeric update.
  function write(node: ts.Statement) {
    if (!ts.isExpressionStatement(node)) return false;
    const step = node.expression;
    if (
      (ts.isPostfixUnaryExpression(step) || ts.isPrefixUnaryExpression(step)) &&
      (step.operator === ts.SyntaxKind.PlusPlusToken || step.operator === ts.SyntaxKind.MinusMinusToken)
    )
      return arithmetic(step.operand) && field(step.operand);
    if (!ts.isBinaryExpression(step) || step.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !field(step.left))
      return false;
    const boolean = booleanField(step.left.name.text);
    if (boolean ? condition(step.right) : arithmetic(step.right)) return true;
    if (boolean ? arithmetic(step.right) : condition(step.right))
      throw new Error(
        'Expected a ' + (boolean ? 'boolean' : 'numeric') + ' value for ' + step.left.getText() + (boolean ? '' : hint),
      );
    return false;
  }
  if (setter) {
    // A guard without an else leaves every field unchanged on the other path.
    const guarded = ts.isIfStatement(line) && !line.elseStatement && condition(line.expression);
    const body = guarded ? line.thenStatement : line;
    const target = guarded && ts.isBlock(body) && body.statements.length === 1 ? body.statements[0]! : body;
    if (!write(target)) throw new Error('Expected a single numeric or boolean setter assignment');
  } else {
    const declared = ts.getJSDocReturnType(member) ?? ts.getJSDocType(member);
    const want =
      declared?.kind === ts.SyntaxKind.BooleanKeyword
        ? 'boolean'
        : declared?.kind === ts.SyntaxKind.NumberKeyword || jsdocNumericName(declared)
          ? 'numeric'
          : undefined;
    const value = ts.isReturnStatement(line) ? line.expression : undefined;
    if (!value || !((want !== 'boolean' && arithmetic(value)) || (want !== 'numeric' && condition(value))))
      throw new Error(
        'Expected a single ' +
          (want ?? 'numeric or boolean') +
          ' getter return' +
          (want === 'boolean' && value && arithmetic(value)
            ? hint
            : value && unmodelled(value)
              ? ': calls, optional chaining and computed access are not modeled'
              : ''),
      );
  }
  return params;
}
