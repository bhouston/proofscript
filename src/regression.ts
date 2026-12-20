import { dirname, relative, sep, isAbsolute } from 'node:path';
import ts from 'typescript';
import type { Diagnostic, Expr, Fn } from './ir.js';

// Substitute concrete literals so parameter names cannot shadow the test harness.
function render(expr: Expr, bindings: Map<string, string>): string | undefined {
  const print = (e: Expr) => render(e, bindings);
  switch (expr.kind) {
    case 'literal':
      return String(expr.value) + (typeof expr.value === 'bigint' ? 'n' : '');
    case 'convert':
      return print(expr.operand);
    case 'var':
      return bindings.get(expr.name);
    case 'unary': {
      const operand = print(expr.operand);
      return operand && `(${expr.op}(${operand}))`;
    }
    case 'binary': {
      const left = print(expr.left);
      const right = print(expr.right);
      if (expr.op === 'is') return left && right && `Object.is(${left}, ${right})`;
      return left && right && `(${left} ${expr.op} ${right})`;
    }
    case 'conditional': {
      const test = print(expr.test);
      const yes = print(expr.yes);
      const no = print(expr.else);
      return test && yes && no && `(${test} ? ${yes} : ${no})`;
    }
  }
}

function literal(sort: string, value: string) {
  if (sort === 'boolean') return /^(true|false)$/.test(value) ? value : undefined;
  // Only emit canonical Number strings from the model, including NaN and infinities.
  if (['number', 'float64', 'float32'].includes(sort) && (value === '-0' || String(Number(value)) === value))
    return value;
  if (!/^-?(0|[1-9]\d*)$/.test(value)) return;
  if (sort === 'bigint') return value + 'n';
}

export function regressionCase(file: string, source: ts.SourceFile, functions: Fn[], d: Diagnostic, index: number) {
  if (d.abstract || !d.counterexample || d.message !== 'Postcondition failed') return;
  for (const fn of functions) {
    if (fn.loc.file !== d.file) continue;
    const post = fn.ensures.find(({ expr: { loc } }) => loc.line === d.line && loc.column === d.column);
    if (!post) continue;
    const declaration = source.statements.find(
      (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === fn.name,
    );
    if (!declaration) return;
    const flags = ts.getCombinedModifierFlags(declaration);
    if (!(flags & ts.ModifierFlags.Export) || flags & ts.ModifierFlags.Default) return;
    const inputs = new Map<string, string>();
    for (const param of fn.params) {
      const value = literal(param.sort, d.counterexample[param.name]);
      if (!value) return;
      inputs.set(param.name, value);
    }
    const args = [...inputs.values()].join(', ');
    const check = render(post.expr, inputs.set(post.result, 'result'));
    if (!check) return;
    const path = relative(dirname(file), d.file);
    if (isAbsolute(path)) return;
    const specifier = './' + path.split(sep).map(encodeURIComponent).join('/');
    return `import { ${JSON.stringify(fn.name)} as subject${index} } from ${JSON.stringify(specifier)};
test(${JSON.stringify(fn.name + '(' + args + ')')}, () => {
  const result = subject${index}(${args});
  assert.ok(${check});
});
`;
  }
}
