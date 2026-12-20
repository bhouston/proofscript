import { expect, test } from 'vitest';
import { solve } from '../packages/core/src/engine.js';
import type { Expr, Fn } from '../packages/core/src/ir.js';

const loc = { file: 'input.ts', line: 2, column: 3 };
const zero: Expr = { kind: 'literal', value: 0, loc };
const bool: Expr = { kind: 'literal', value: true, loc };
const float: Expr = { kind: 'literal', value: 1, floating: true, loc };
const variable: Expr = { kind: 'var', name: 'x', loc };

function fn(expr: Expr, overrides: Partial<Fn> = {}): Fn {
  return {
    name: 'example',
    loc,
    sort: 'number',
    params: [],
    requires: [],
    ensures: [],
    body: [{ kind: 'return', expr, loc }],
    ...overrides,
  };
}

// Exercise the solver boundary independently of the frontend's own type checks.
test.each<[Expr, string]>([
  [{ kind: 'literal', value: 2 ** 53, loc }, 'Expected a safe integer literal'],
  [{ kind: 'convert', target: 'number', operand: bool, loc }, 'Expected a numeric conversion'],
  [variable, 'Unknown variable x'],
  [{ kind: 'length', name: 'x', loc }, 'Expected array parameter'],
  [{ kind: 'conditional', test: zero, yes: zero, else: zero, loc }, 'Expected a boolean'],
  [{ kind: 'conditional', test: bool, yes: zero, else: bool, loc }, 'Mismatched branch types'],
  [
    { kind: 'quantifier', op: 'forall', name: 'i', lower: zero, upper: float, body: bool, loc },
    'Expected safe integer bounds',
  ],
  [{ kind: 'unary', op: '~', operand: float, loc }, 'Expected numeric negation'],
  [{ kind: 'unary', op: '-', operand: bool, loc }, 'Unsupported unary operation -'],
  [{ kind: 'binary', op: '+', left: zero, right: float, loc }, 'Mismatched operand types'],
  [{ kind: 'binary', op: '+', left: bool, right: bool, loc }, 'Expected integers'],
  [{ kind: 'binary', op: '/', left: zero, right: zero, loc }, 'Expected bigint division'],
  [{ kind: 'binary', op: '**', left: zero, right: zero, loc }, 'Unsupported operator **'],
  [{ kind: 'binary', op: '**', left: float, right: float, loc }, 'Unsupported floating-point operation **'],
  [{ kind: 'math', method: 'max', args: [float, zero], loc }, 'Expected binary64 operands'],
  [{ kind: 'math', method: 'max', args: [zero, float], loc }, 'Expected safe integers'],
  [{ kind: 'math', method: 'exp', args: [float], loc }, 'Unsupported float64 Math.exp'],
  [{ kind: 'math', method: 'exp', args: [zero], loc }, 'Unknown Math intrinsic'],
  [{ kind: 'increase', operand: zero, loc }, 'Expected bigint callback input'],
  [{ kind: 'call', name: 'missing', args: [], loc }, 'Unknown function missing'],
  [
    { kind: 'read', name: 'x', method: 'get', offset: zero, spec: { width: 1, min: 0, max: 255 }, loc },
    'Expected numeric offset and length',
  ],
  [bool, 'Incorrect return type'],
])('rejects invalid expressions with their location: %s', async (expr, message) => {
  expect(await solve([fn(expr)])).toEqual({ verified: [], diagnostics: [{ ...loc, message }] });
});

test.each<[Partial<Fn>, string]>([
  [{ body: [] }, 'Missing return'],
  [{ growthObligation: loc }, 'Expected bigint callback'],
  [{ decreases: bool }, 'Expected integer recursion measure'],
  [
    { body: [{ kind: 'while', test: bool, decreases: bool, invariants: [], inferred: {}, body: [], loc }] },
    'Expected integer loop measure',
  ],
])('rejects malformed function obligations: %s', async (fields, message) => {
  expect(await solve([fn(zero, fields)])).toEqual({ verified: [], diagnostics: [{ ...loc, message }] });
});

test.each<[Expr[], string]>([
  [[], 'Incorrect argument count'],
  [[bool], 'Incorrect argument type for x'],
])('does not admit calls outside a verified signature: %s', async (args, message) => {
  const identity = fn(variable, { name: 'identity', params: [{ name: 'x', sort: 'number' }] });
  const caller = fn({ kind: 'call', name: 'identity', args, loc });
  expect(await solve([identity, caller])).toEqual({ verified: ['identity'], diagnostics: [{ ...loc, message }] });
});

test('enforces the nesting limit before constructing unbounded quantifier terms', async () => {
  let expr: Expr = bool;
  for (let i = 0; i < 9; i++)
    expr = { kind: 'quantifier', op: 'exists', name: 'i' + i, lower: zero, upper: zero, body: expr, loc };
  expect(await solve([fn(expr, { sort: 'boolean' })])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Quantifier budget exceeded' }],
  });
});

test('rejects a scalar supplied to an array parameter', async () => {
  const size = fn({ kind: 'length', name: 'xs', loc }, { name: 'size', params: [{ name: 'xs', sort: 'number[]' }] });
  const caller = fn({ kind: 'call', name: 'size', args: [zero], loc });
  expect(await solve([size, caller])).toEqual({
    verified: ['size'],
    diagnostics: [{ ...loc, message: 'Incorrect array argument' }],
  });
});

test('distinguishes bigint array values from numeric indices', async () => {
  const params: Fn['params'] = [{ name: 'xs', sort: 'bigint[]' }];
  const length: Expr = { kind: 'length', name: 'xs', loc };
  const first = fn(
    { kind: 'index', name: 'xs', index: zero, loc },
    {
      params,
      sort: 'bigint',
      requires: [{ kind: 'binary', op: '>', left: length, right: zero, loc }],
    },
  );
  expect(await solve([first])).toEqual({ verified: ['example'], diagnostics: [] });
  const bad = fn(
    { kind: 'index', name: 'xs', index: { kind: 'literal', value: 0n, loc }, loc },
    { params, sort: 'bigint' },
  );
  expect(await solve([bad])).toEqual({ verified: [], diagnostics: [{ ...loc, message: 'Expected number index' }] });
});

test('rejects a symbolic error tolerance even when all operands have binary64 type', async () => {
  const expr: Expr = { kind: 'math', method: 'withinAbsolute', args: [float, float, variable], loc };
  const candidate = fn(expr, { sort: 'boolean', params: [{ name: 'x', sort: 'float64' }] });
  expect(await solve([candidate])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Expected literal error budget' }],
  });
});

test('external commands require receiver fields and cannot supply expression values', async () => {
  const command: Expr = {
    kind: 'external',
    receiver: 'counter',
    args: [],
    loc,
    spec: {
      name: 'Counter.reset',
      sort: 'void',
      fields: new Set(['value']),
      params: [],
      requires: [],
      ensures: [],
      float64: false,
    },
  };
  expect(await solve([fn(command)])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Unknown receiver field value' }],
  });
  const candidate = fn(command, { params: [{ name: 'counter.value', sort: 'number' }] });
  expect(await solve([candidate])).toEqual({
    verified: [],
    diagnostics: [{ ...loc, message: 'Expected a non-void external method' }],
  });
});

test('only single-expression specifications may be expanded inside a quantifier', async () => {
  const call: Expr = { kind: 'call', name: 'predicate', args: [], loc };
  const caller = fn(
    { kind: 'quantifier', op: 'forall', name: 'i', lower: zero, upper: zero, body: call, loc },
    { sort: 'boolean' },
  );
  const predicate = fn(bool, { name: 'predicate', sort: 'boolean' });
  expect(await solve([predicate, caller])).toEqual({
    verified: ['predicate'],
    diagnostics: [{ ...loc, message: 'Expected a specification function' }],
  });
  const spec = { ...predicate, spec: true };
  expect(await solve([spec, caller])).toEqual({ verified: ['predicate', 'example'], diagnostics: [] });
  const block: Fn = { ...spec, body: [{ kind: 'assert', expr: bool, loc }, ...spec.body] };
  expect(await solve([block, caller])).toEqual({
    verified: ['predicate'],
    diagnostics: [{ ...loc, message: 'Expected a single specification expression' }],
  });
});
