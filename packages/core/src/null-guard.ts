import ts from 'typescript';
import { jsdocNumericName } from './jsdoc-numeric.js';

export const notNumber = 'A nullable field is not a number: compare it with === null or === undefined';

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
