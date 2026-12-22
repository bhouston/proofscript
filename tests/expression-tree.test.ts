import { expect, test } from 'vitest';
import { children, rewrite } from '../packages/core/src/loop-inference.js';
import type { Expr } from '../packages/core/src/ir.js';

test('expression traversal and substitution include binding refinement checks', () => {
  const loc = { file: 'input.ts', line: 1, column: 1 };
  const input: Expr = { kind: 'var', name: 'input', loc };
  const bound: Expr = { kind: 'var', name: 'bound', loc };
  const check: Expr = { kind: 'binary', op: '<=', left: input, right: bound, loc };
  const binding: Expr = {
    kind: 'binding',
    name: 'bound',
    value: { kind: 'literal', value: 10, loc },
    check: { expr: check, refinement: 'uint8' },
    body: bound,
    loc,
  };
  expect(children(binding)).toContain(check);
  const rewritten = rewrite(binding, (node) =>
    node.kind === 'var' && node.name === 'input' ? { kind: 'literal', value: 5, loc } : undefined,
  );
  expect(rewritten).toMatchObject({
    kind: 'binding',
    check: { refinement: 'uint8', expr: { left: { kind: 'literal', value: 5 } } },
  });
  expect(check).toMatchObject({ left: { kind: 'var', name: 'input' } });
});
