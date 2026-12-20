import ts from 'typescript';
import { singleExpression } from './contract-expression.js';

/** A single input or a closed interval of binary64 values. */
export type Binary64Domain = number | readonly [number, number];
/** Required finiteness, inclusive bounds or error budget. */
export type BoundContract =
  | {
      /** Condition to check. */
      kind: 'finite';
    }
  | {
      /** Condition to check. */
      kind: 'between';
      /** Inclusive lower bound. */
      min: number;
      /** Inclusive upper bound. */
      max: number;
    }
  | {
      /** Condition to check. */
      kind: 'absolute' | 'relative' | 'ulp';
      /** Expected result. */
      reference: number;
      /** Maximum permitted error in the selected metric. */
      tolerance: number;
    };

/** Enclosure of possible results including a separate NaN flag. */
export interface Binary64Range {
  /** Both endpoints are NaN if no ordered value is possible. */
  min: number;
  /** Upper endpoint of the ordered results. */
  max: number;
  /** Whether the result can be NaN. */
  mayNaN: boolean;
}
/** Potential source of numerical error. */
export type NumericHazard = 'overflow' | 'underflow' | 'cancellation' | 'division-by-zero';
/** Result of checking a binary64 expression against a bound. */
export interface BoundResult {
  /** Whether the analysis established or refuted the contract. */
  status: 'proved' | 'refuted' | 'inconclusive';
  /** Computed enclosure of expression values. */
  range: Binary64Range;
  /** Numerical hazards the analysis could not rule out. */
  possible: NumericHazard[];
}

const tiny = Number.MIN_VALUE;
const normal = 2 ** -1022;
const largest = Number.MAX_VALUE;
const sign = 1n << 63n;
const unit = 1n << 1074n;
const bits = new DataView(new ArrayBuffer(8));

function encoding(value: number) {
  bits.setFloat64(0, value);
  return bits.getBigUint64(0);
}

// Monotone bit rank, with -0 immediately below +0.
function rank(value: number) {
  const word = encoding(value);
  return word >= sign ? ~word + sign : word;
}

// Exact signed multiples of the least subnormal. Subtracting endpoints or
// multiplying a relative budget in binary64 could round a failure into a pass.
function units(value: number) {
  const word = encoding(Math.abs(value));
  const exponent = word >> 52n;
  const magnitude = exponent === 0n ? word : ((word & ((1n << 52n) - 1n)) + (1n << 52n)) << (exponent - 1n);
  return value < 0 ? -magnitude : magnitude;
}
function abs(value: bigint) {
  return value < 0n ? -value : value;
}

function predicate(contract: BoundContract) {
  if (contract.kind === 'finite') return Number.isFinite;
  if (contract.kind === 'between') {
    const { min, max } = contract;
    if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) throw new Error('Expected ordered finite bounds');
    return (x: number) => min <= x && x <= max;
  }
  const { reference, tolerance, kind } = contract;
  if (!Number.isFinite(reference) || !Number.isFinite(tolerance) || tolerance < 0)
    throw new Error('Expected finite reference and finite nonnegative tolerance');
  if (kind === 'ulp') {
    if (!Number.isSafeInteger(tolerance)) throw new Error('Expected a safe integer ULP tolerance');
    return (x: number) => Number.isFinite(x) && abs(rank(x) - rank(reference)) <= BigInt(tolerance);
  }
  if (kind === 'absolute')
    return (x: number) => Number.isFinite(x) && abs(units(x) - units(reference)) <= units(tolerance);
  if (kind !== 'relative' || reference === 0) throw new Error('Expected relative contract with nonzero reference');
  return (x: number) =>
    Number.isFinite(x) && abs(units(x) - units(reference)) * unit <= units(tolerance) * abs(units(reference));
}

function hull(values: number[]): Binary64Range {
  const ordered = values.filter((x) => !Number.isNaN(x));
  return {
    min: ordered.length ? Math.min(...ordered) : NaN,
    max: ordered.length ? Math.max(...ordered) : NaN,
    mayNaN: ordered.length !== values.length,
  };
}

function domain(input: Binary64Domain) {
  if (typeof input === 'number') return hull([input]);
  if (
    !Array.isArray(input) ||
    input.length !== 2 ||
    typeof input[0] !== 'number' ||
    typeof input[1] !== 'number' ||
    Number.isNaN(input[0]) ||
    Number.isNaN(input[1]) ||
    rank(input[0]) > rank(input[1])
  )
    throw new Error('Expected an ordered binary64 domain');
  return hull([...input]);
}

// On each rectangle of fixed sign and class (infinity, nonzero finite,
// signed zero, NaN), the rounded basic operations are monotone in each
// operand or constant. Include both finite neighbors of each discontinuity.
function corners({ min, max: upper, mayNaN }: Binary64Range) {
  if (Number.isNaN(min)) return [NaN];
  const values = [min];
  if (!Object.is(min, upper)) {
    for (const v of [-largest, -tiny, -0, 0, tiny, largest])
      if (rank(min) < rank(v) && rank(v) < rank(upper)) values.push(v);
    values.push(upper);
  }
  if (mayNaN) values.push(NaN);
  return values;
}

const operations = new Map<string, (x: number, y: number) => number>([
  ['+', (x, y) => x + y],
  ['-', (x, y) => x - y],
  ['*', (x, y) => x * y],
  ['/', (x, y) => x / y],
]);

/** A separate proof for the given expression and domains. Does not execute source or add solver premises. */
export function verifyBounds(
  expression: string,
  domains: Record<string, Binary64Domain>,
  contract: BoundContract,
): BoundResult {
  const accept = predicate(contract);
  const variables = new Map(Object.entries(domains).map(([name, input]) => [name, domain(input)]));
  if (variables.has('Math') || variables.has('Number')) throw new Error('Reserved intrinsic name');
  const source = ts.createSourceFile('bounds.js', '(' + expression + ')', ts.ScriptTarget.ES2022, true);
  const statement = source.statements[0];
  if (
    !singleExpression(expression) ||
    (source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length ||
    !statement ||
    !ts.isExpressionStatement(statement) ||
    source.statements.length !== 1
  )
    throw new Error('Expected one numeric expression');
  const possible = new Set<NumericHazard>();

  function evaluate(node: ts.Expression): Binary64Range {
    if (ts.isParenthesizedExpression(node)) return evaluate(node.expression);
    if (ts.isIdentifier(node)) {
      const value = variables.get(node.text);
      if (!value) throw new Error('Missing domain for ' + node.text);
      return value;
    }
    if (ts.isNumericLiteral(node)) return hull([Number(node.text)]);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken)
      return hull(corners(evaluate(node.operand)).map((x) => -x));
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.getText();
      const apply = operations.get(op);
      if (!apply) throw new Error('Unsupported binary operation ' + op);
      const left = corners(evaluate(node.left)),
        right = corners(evaluate(node.right));
      const results: number[] = [];
      for (const x of left)
        for (const y of right) {
          const value = apply(x, y);
          results.push(value);
          if (op === '/' && y === 0) possible.add('division-by-zero');
          if (!Number.isFinite(x) || !Number.isFinite(y) || (op === '/' && y === 0)) continue;
          if (!Number.isFinite(value)) possible.add('overflow');
          if ((op === '*' || op === '/') && x !== 0 && y !== 0 && Math.abs(value) < normal) possible.add('underflow');
          if (
            ((op === '+' && Math.sign(x) === -Math.sign(y)) || (op === '-' && Math.sign(x) === Math.sign(y))) &&
            x !== 0 &&
            y !== 0
          )
            possible.add('cancellation');
        }
      return hull(results);
    }
    if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const name = node.expression.getText();
      const inputs = corners(evaluate(node.arguments[0]!));
      if (name === 'Math.sqrt') return hull(inputs.map(Math.sqrt));
      if (name === 'Math.abs') return hull(inputs.map(Math.abs));
      // Trusted range only, no approximation quality or monotonicity.
      if (name === 'Math.sin' || name === 'Math.cos')
        return hull(inputs.flatMap((x) => (Number.isFinite(x) ? [-1, 1] : [NaN])));
    }
    if (
      ts.isConditionalExpression(node) &&
      ts.isCallExpression(node.condition) &&
      node.condition.expression.getText() === 'Number.isFinite' &&
      node.condition.arguments.length === 1
    ) {
      const test = corners(evaluate(node.condition.arguments[0]!));
      const yes = evaluate(node.whenTrue);
      const no = evaluate(node.whenFalse);
      if (test.every(Number.isFinite)) return yes;
      if (!test.some(Number.isFinite)) return no;
      return hull([...corners(yes), ...corners(no)]);
    }
    throw new Error('Unsupported bound expression ' + node.getText());
  }

  const range = evaluate(statement.expression);
  // All supported acceptance sets are convex in rank. A failed endpoint
  // alone need not be reachable because interval operations lose correlations.
  const proved = !range.mayNaN && accept(range.min) && accept(range.max);
  const singleton = Object.is(range.min, range.max) && !accept(range.min);
  return { range, possible: [...possible], status: proved ? 'proved' : singleton ? 'refuted' : 'inconclusive' };
}
