import ts from 'typescript';
import type { Expr, Field, Sort } from './ir.js';

type Fail = (node: ts.Node, reason: string) => never;

// Inline records have no aliases, index signatures, getters or inherited fields.
// A two-arm union uses a literal ok flag. Only the success arm carries data.
export function recordFields(type: ts.TypeNode | undefined, numeric: Sort, fail: Fail): Field[] | undefined {
  if (!type) return;
  const tagged = ts.isUnionTypeNode(type);
  const arms = tagged ? type.types : [type];
  if (!arms.some(ts.isTypeLiteralNode)) return;
  if (tagged && arms.length !== 2) fail(type, 'Expected two record variants');
  const fields: Field[] = [];
  const tags = new Set<boolean>();
  for (const arm of arms) {
    if (!ts.isTypeLiteralNode(arm)) return fail(arm, 'Expected inline record type');
    let tag: boolean | undefined;
    for (const prop of arm.members) {
      if (
        !ts.isPropertySignature(prop) ||
        !ts.isIdentifier(prop.name) ||
        prop.name.text === '__proto__' ||
        !prop.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ||
        prop.questionToken ||
        !prop.type
      )
        return fail(prop, 'Expected a required readonly data field');
      const name = prop.name.text;
      if (tagged && name === 'ok') {
        const literal = ts.isLiteralTypeNode(prop.type) && prop.type.literal.kind;
        if (literal !== ts.SyntaxKind.TrueKeyword && literal !== ts.SyntaxKind.FalseKeyword)
          return fail(prop, 'Expected a literal boolean ok tag');
        tag = literal === ts.SyntaxKind.TrueKeyword;
        tags.add(tag);
        continue;
      }
      const sort =
        prop.type.kind === ts.SyntaxKind.BigIntKeyword
          ? 'bigint'
          : prop.type.kind === ts.SyntaxKind.NumberKeyword
            ? numeric
            : prop.type.kind === ts.SyntaxKind.BooleanKeyword
              ? 'boolean'
              : fail(prop, 'Expected a scalar field type');
      if (fields.some((f) => f.name === name)) fail(prop, 'Duplicate record field');
      fields.push({ name, sort, ...(tagged && { payload: true }) });
    }
    if (tagged && (tag === undefined || (!tag && arm.members.length !== 1)))
      fail(arm, 'Expected a success record and a bare false ok tag');
  }
  if (!fields.length || (tagged && tags.size !== 2)) fail(type, 'Invalid record result');
  if (tagged) fields.unshift({ name: 'ok', sort: 'boolean' });
  return fields;
}

export function recordValues(
  node: ts.Expression,
  fields: Field[],
  expected: (e: ts.Expression, sort: Sort) => Expr,
  fail: Fail,
): Expr[] {
  if (!ts.isObjectLiteralExpression(node)) return fail(node, 'Return a fresh object literal');
  const props = new Map<string, ts.Expression>();
  for (const p of node.properties) {
    if (
      (!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) ||
      !ts.isIdentifier(p.name) ||
      props.has(p.name.text) ||
      !fields.some((f) => f.name === p.name.getText())
    )
      return fail(p, 'Expected unique declared record fields');
    props.set(p.name.text, ts.isPropertyAssignment(p) ? p.initializer : p.name);
  }
  const tag = props.get('ok');
  const ok = tag?.kind === ts.SyntaxKind.TrueKeyword;
  if (fields.some((f) => f.payload) && !ok && tag?.kind !== ts.SyntaxKind.FalseKeyword)
    fail(node, 'Return an explicit ok tag');
  return fields.map(({ name, sort, payload }) => {
    const value = props.get(name);
    if (payload && !ok) {
      if (value) fail(value, 'No payload on failure');
      // Padding for merging paths. A separate obligation guards every read.
      return {
        kind: 'literal',
        loc: expected(tag!, 'boolean').loc,
        value: sort === 'bigint' ? 0n : sort === 'boolean' ? false : 0,
        floating: sort === 'float64',
      };
    }
    if (!value) return fail(node, 'Missing field ' + name);
    return expected(value, sort);
  });
}
