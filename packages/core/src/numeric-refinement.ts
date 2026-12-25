import type { Expr, Location } from './ir.js';

// These are restrictions on JavaScript numbers. They never coerce or wrap values.
// The underlying integer sort already enforces integrality and safe range.
export function numericRefinement(type: string, name: string, loc: Location, array: boolean): Expr | undefined {
  if (!array) return predicate(type, { kind: 'var', name, loc });
  // Quantify only over actual elements. The same obligation is checked at calls
  // where the caller may have a wider array type.
  const index: Expr = { kind: 'var', name: '#element', loc };
  const body = predicate(type, { kind: 'index', name, index, loc });
  if (!body) return;
  return {
    kind: 'quantifier',
    op: 'forall',
    name: index.name,
    loc,
    lower: { kind: 'literal', value: 0, loc },
    upper: { kind: 'length', name, loc },
    body,
  };
}

function predicate(type: string, value: Expr): Expr | undefined {
  const { loc } = value;
  // The values of a literal union, from listedValues.
  if (type.startsWith('"'))
    return (JSON.parse('[' + type.replaceAll('"|"', '","') + ']') as string[])
      .map((text): Expr => ({
        kind: 'binary',
        op: '===',
        left: value,
        right: { kind: 'literal', value: text, loc },
        loc,
      }))
      .reduce((left, right) => ({ kind: 'binary', op: '||', left, right, loc }));
  if (type === 'FiniteNumber') return { kind: 'math', method: 'isFinite', args: [value], loc };
  const floating = type === 'NormalizedFloat';
  function bound(limit: number): Expr {
    return { kind: 'literal', value: limit, floating, loc };
  }
  const lower: Expr = { kind: 'binary', op: '<=', left: bound(0), right: value, loc };
  if (type === 'NonNegativeInteger') return lower;
  const max = floating ? 1 : type === 'int' ? undefined : integerDomain(type)?.max;
  if (max === undefined) return;
  const upper: Expr = { kind: 'binary', op: '<=', left: value, right: bound(max), loc };
  return { kind: 'binary', op: '&&', left: lower, right: upper, loc };
}

export function numericSort(name: string | undefined) {
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the other cases fall through; an empty default only adds a branch
  switch (name) {
    case 'int':
    case 'uint8':
    case 'uint32':
    case 'NonNegativeInteger':
      return 'number';
    case 'float32':
      return 'float32';
    case 'float64':
    case 'FiniteNumber':
    case 'NormalizedFloat':
      return 'float64';
  }
}

export function integerDomain(name: string | undefined) {
  if (numericSort(name) !== 'number') return;
  return {
    min: name === 'int' ? Number.MIN_SAFE_INTEGER : 0,
    max: name === 'uint8' ? 255 : name === 'uint32' ? 0xffffffff : Number.MAX_SAFE_INTEGER,
  };
}
