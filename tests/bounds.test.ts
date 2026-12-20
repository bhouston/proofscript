import { test, expect } from 'vitest';
import { verifyBounds, type Binary64Domain } from '../packages/core/src/verify.js';

const finite = { kind: 'finite' } as const;
const tiny = Number.MIN_VALUE;
const largest = Number.MAX_VALUE;
function evaluate(source: string, x: Binary64Domain) {
  return verifyBounds(source, { x }, finite);
}

test('keeps both zeros, infinities, subnormals and NaN in the enclosure', () => {
  expect(evaluate('1 / x', [-0, 0])).toMatchObject({
    status: 'inconclusive',
    range: { min: -Infinity, max: Infinity, mayNaN: false },
    possible: ['division-by-zero'],
  });
  expect(evaluate('x * 0', [-Infinity, Infinity]).range).toEqual({ min: -0, max: 0, mayNaN: true });
  expect(evaluate('x+x', NaN)).toMatchObject({ status: 'refuted', range: { min: NaN, max: NaN, mayNaN: true } });
  expect(evaluate('Math.sqrt(x)', [-1, 4]).range).toEqual({ min: -0, max: 2, mayNaN: true });
  expect(evaluate('Math.sqrt(x)', -0).range.min).toBe(-0);
  expect(evaluate('Math.abs(x)', [-Infinity, 5]).range).toEqual({ min: 0, max: Infinity, mayNaN: false });
  expect(evaluate('x/2', -tiny)).toMatchObject({
    status: 'proved',
    range: { min: -0, max: -0 },
    possible: ['underflow'],
  });
  expect(evaluate('x-x', [1, 2])).toMatchObject({
    status: 'proved',
    range: { min: -1, max: 1 },
    possible: ['cancellation'],
  });
  expect(evaluate('x * x', [1, largest])).toMatchObject({ status: 'inconclusive', possible: ['overflow'] });
});

const check = (kind: 'absolute' | 'relative' | 'ulp', x: Binary64Domain, reference: number, tolerance: number) =>
  verifyBounds('x', { x }, { kind, reference, tolerance }).status;

test('checks exact error budgets even when floating-point subtraction or multiplication rounds', () => {
  expect(check('absolute', -tiny, 1, 1)).toBe('refuted');
  expect(check('absolute', [-tiny, tiny], 0, tiny)).toBe('proved');
  expect(check('relative', 2 * tiny, tiny, 0.75)).toBe('refuted');
  expect(check('relative', -largest, largest, 1.5)).toBe('refuted');
  expect(check('relative', [-1.25, -0.75], -1, 0.25)).toBe('proved');
  expect(check('ulp', -0, 0, 0)).toBe('refuted');
  expect(check('ulp', -tiny, tiny, 3)).toBe('proved');
  expect(check('ulp', 1 + Number.EPSILON, 1, 1)).toBe('proved');
  expect(check('ulp', -1 - Number.EPSILON, -1, 0)).toBe('refuted');
  expect(check('ulp', Infinity, largest, 1)).toBe('refuted');
  expect(check('ulp', [-tiny, tiny], 0, 1)).toBe('inconclusive');
});
test('a guarded midpoint preserves point boxes at both scales', () => {
  for (const x of [1e308, -1e308, tiny, -tiny, 0, -0]) {
    const same = { kind: 'ulp' as const, reference: x, tolerance: 0 };
    expect(verifyBounds('Number.isFinite(x+x) ? (x+x)*0.5 : x*0.5+x*0.5', { x }, same).status).toBe('proved');
    expect(verifyBounds('(x+x)*0.5', { x }, same).status).toBe(Math.abs(x) === 1e308 ? 'refuted' : 'proved');
  }
  expect(evaluate('Number.isFinite(x+x) ? 1 : 2', [0, largest]).range).toEqual({ min: 1, max: 2, mayNaN: false });
});
test('bounds a normalized vector and squared distance with explicit domains', () => {
  const inv = '(1 / Math.sqrt(x*x+y*y))';
  const expression = `Math.sqrt((x*${inv})*(x*${inv})+(y*${inv})*(y*${inv}))`;
  const goal = { kind: 'absolute' as const, reference: 1, tolerance: 1e-12 };
  expect(verifyBounds(expression, { x: [3, 3.000000000000001], y: 4 }, goal).status).toBe('proved');
  expect(verifyBounds(expression, { x: [0, 3], y: [0, 4] }, goal).status).toBe('inconclusive');
  expect(verifyBounds(expression, { x: largest, y: largest }, goal).status).toBe('refuted');
  expect(verifyBounds('x*x+y*y', { x: [1, 2], y: [2, 3] }, { kind: 'between', min: 0, max: 16 }).status).toBe('proved');
});
test('does not infer transcendental precision beyond the trusted range', () => {
  expect(evaluate('Math.cos(x)', [-1, 1]).range).toEqual({ min: -1, max: 1, mayNaN: false });
  expect(evaluate('Math.sin(x)', Infinity).status).toBe('refuted');
  expect(verifyBounds('Math.cos(0)', {}, { kind: 'ulp', reference: 1, tolerance: 0 }).status).toBe('inconclusive');
});
test('rejects malformed expressions, unsupported calls, and invalid domains or budgets', () => {
  for (const source of ['x;foo()', 'x +', 'x % 2', 'y', 'Math.tan(x)', 'x <= 0 ? x : 1'])
    expect(() => evaluate(source, 1)).toThrow();
  for (const x of [
    [NaN, 1],
    [0, -0],
    [2, 1],
  ] as const)
    expect(() => evaluate('x', x)).toThrow();
  expect(() => verifyBounds('Math.sqrt(4)', { Math: 4 }, finite)).toThrow();
  for (const [kind, reference, tolerance] of [
    ['relative', 0, 1],
    ['absolute', Infinity, 1],
    ['absolute', 0, NaN],
    ['ulp', 0, 0.5],
    ['relative', 1, -1],
  ] as const)
    expect(() => verifyBounds('0', {}, { kind, reference, tolerance })).toThrow();
  expect(() => verifyBounds('0', {}, { kind: 'between', min: 2, max: 1 })).toThrow();
});

test('rounded extrema enclose interior samples across exceptional classes', () => {
  const values = [-Infinity, -largest, -1, -tiny, -0, 0, tiny, 1, largest, Infinity];
  const operations = [
    ['+', (a: number, b: number) => a + b],
    ['-', (a: number, b: number) => a - b],
    ['*', (a: number, b: number) => a * b],
    ['/', (a: number, b: number) => a / b],
  ] as const;
  for (const [operator, apply] of operations) {
    for (const [i, j] of [
      [0, 9],
      [1, 8],
      [1, 3],
      [4, 7],
      [2, 5],
      [6, 8],
    ]) {
      const domain = [values[i], values[j]] as const;
      for (const divisor of values) {
        const { range } = verifyBounds('x ' + operator + ' y', { x: domain, y: divisor }, finite);
        for (const x of values.slice(i, j + 1)) {
          const result = apply(x, divisor);
          if (Number.isNaN(result)) expect(range.mayNaN).toBe(true);
          else {
            expect(Math.min(range.min, result)).toBe(range.min);
            expect(Math.max(range.max, result)).toBe(range.max);
          }
        }
      }
    }
  }
});

test('negation reverses interval endpoints and swaps the zero sign', () => {
  expect(evaluate('-x', [-1, 3]).range).toEqual({ min: -3, max: 1, mayNaN: false });
  expect(evaluate('-x', 0).range.min).toBe(-0);
});
