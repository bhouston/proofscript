import ts from 'typescript';
import { jsdocNumericName } from './jsdoc-numeric.js';

// This is a domain restriction on the entry receiver. A field declared null
// stays null throughout the expansion, including across inlined calls.
export function nullField(node: ts.Expression) {
  if (
    !ts.isBinaryExpression(node) ||
    node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken ||
    node.right.kind !== ts.SyntaxKind.NullKeyword ||
    !ts.isPropertyAccessExpression(node.left) ||
    node.left.questionDotToken ||
    node.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
    !ts.isIdentifier(node.left.name)
  )
    return;
  return node.left.name.text;
}

export function absentGuard(stmt: ts.IfStatement, fields: Set<string>, locals: Set<string>) {
  let test = stmt.expression;
  if (ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    test = test.left;
  if (
    !ts.isBinaryExpression(test) ||
    test.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    test.right.kind !== ts.SyntaxKind.NullKeyword
  )
    return false;
  const left = test.left;
  if (
    !(ts.isIdentifier(left)
      ? locals.has(left.text)
      : ts.isPropertyAccessExpression(left) &&
        !left.questionDotToken &&
        left.expression.kind === ts.SyntaxKind.ThisKeyword &&
        ts.isIdentifier(left.name) &&
        fields.has(left.name.text))
  )
    return false;
  // Avoid hoisted declarations in the skipped arm.
  if (!ts.isBlock(stmt.thenStatement) || !stmt.thenStatement.statements.every(ts.isExpressionStatement))
    throw new Error('Expected only expressions behind an absent field guard');
  return true;
}

// A field may hold null or undefined only if its declaration says so, as in
// `@type {number|null}`, `@type {?Array<number>}` or `@type {number|undefined}`.
// `numeric` names the only other member when that member is a number. Any
// other present value is opaque: it is known only to be neither null nor
// undefined.
export type NullableDomain = { null: boolean; undefined: boolean; numeric?: string };

const isNull = (t: ts.TypeNode) => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword;
const isUndefined = (t: ts.TypeNode) => t.kind === ts.SyntaxKind.UndefinedKeyword;

export function nullableDomain(type: ts.TypeNode | undefined): NullableDomain | undefined {
  if (!type) return;
  const members = ts.isJSDocNullableType(type) ? [type.type] : ts.isUnionTypeNode(type) ? [...type.types] : [];
  const domain: NullableDomain = {
    null: ts.isJSDocNullableType(type) || members.some(isNull),
    undefined: members.some(isUndefined),
  };
  if (!domain.null && !domain.undefined) return;
  const rest = members.filter((t) => !isNull(t) && !isUndefined(t));
  const only = rest.length === 1 ? rest[0]! : undefined;
  const numeric =
    only && (jsdocNumericName(only) ?? (only.kind === ts.SyntaxKind.NumberKeyword ? 'number' : undefined));
  if (numeric) domain.numeric = numeric;
  return domain;
}

// Tags 0n and 1n stand for null and undefined. Every other tag is a present
// value, whose number is `value` when the declaration says it is one. Keep the
// pair wrapped so that a possibly null value never enters arithmetic.
export class Nullable {
  constructor(
    readonly kind: string,
    readonly value?: string,
    readonly domain?: NullableDomain,
  ) {}
}

// Only the literals. A local named `undefined` is not the global.
export function nullLiteral(givenNode: ts.Expression, bound: (name: string) => boolean) {
  let node = givenNode;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (node.kind === ts.SyntaxKind.NullKeyword) return new Nullable('0n');
  if (ts.isIdentifier(node) && node.text === 'undefined' && !bound('undefined')) return new Nullable('1n');
}

// Strict equality, or Object.is when `same` is set. null and undefined equal
// only themselves, so neither equals a number, including NaN and zero. A
// literal compares only with a literal or a field declared nullable.
export function nullableEquals(left: unknown, right: unknown, text: string, same = false): string {
  const [a, b] = typeof left === 'string' ? [right, left] : [left, right];
  if (
    !(a instanceof Nullable) ||
    !(typeof b === 'string' || b instanceof Nullable) ||
    (typeof b === 'string' && !a.domain)
  )
    throw new Error('Expected a field declared nullable, such as @type {number|null}, in ' + text);
  // Adding 0n keeps the type checker from narrowing a tag to one literal
  // across contracts, which would reject a later comparison with another.
  const is = (x: Nullable, tag: string) => x.kind + ' + 0n === ' + tag;
  const present = (x: Nullable) => '!(' + is(x, '0n') + ') && !(' + is(x, '1n') + ')';
  const equal = (x: string, y: string) => (same ? 'Object.is(' + x + ', ' + y + ')' : x + ' === ' + y);
  const opaque = 'Expected null or undefined in a comparison with the nullable object field in ' + text;
  if (typeof b === 'string') {
    if (!a.value) throw new Error(opaque);
    return '(' + present(a) + ' && ' + equal(a.value, b) + ')';
  }
  const literal = !a.domain ? a : !b.domain ? b : undefined;
  if (literal) return '(' + is(literal === a ? b : a, literal.kind) + ')';
  if (!a.value || !b.value) throw new Error(opaque);
  const both = (tag: string) => '(' + is(a, tag) + ' && ' + is(b, tag) + ')';
  const numbers = '(' + present(a) + ' && ' + present(b) + ' && ' + equal(a.value, b.value) + ')';
  return '(' + both('0n') + ' || ' + both('1n') + ' || ' + numbers + ')';
}
