import ts from 'typescript';

type Completion = 'normal' | 'return' | 'throw';
interface Path {
  resource: 'empty' | 'owned' | 'released';
  completion: Completion;
  thrown?: number;
  promised?: number;
  trace: string[];
}

const unsupported = (node: ts.Node): never => {
  throw new Error('Unsupported cleanup syntax: ' + node.getText().slice(0, 80));
};

/**
 * Check a synchronous, loop-free body against a single resource protocol.
 * acquire and release are total. Each use may independently throw a fresh error.
 * Boolean guards are nondeterministic. Only throw of the caught variable rethrows.
 */
export function verifyCleanup(body: string, { propagate = true } = {}) {
  const text = 'function cleanup(){\n' + body + '\n}';
  const source = ts.createSourceFile('cleanup.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const diagnostics = new Set<string>();
  const exits: Path[] = [];
  const fn = source.statements[0];
  if (
    ts.transpileModule(text, {
      fileName: 'cleanup.js',
      reportDiagnostics: true,
      compilerOptions: { allowJs: true, target: ts.ScriptTarget.Latest },
    }).diagnostics?.length ||
    source.statements.length !== 1 ||
    !fn ||
    !ts.isFunctionDeclaration(fn) ||
    !fn.body
  )
    return { verified: false, diagnostics: ['Invalid cleanup body'], exits };
  let budget = 10000;
  const fallthrough = (path: Path): Path => ({ ...path, completion: 'normal', thrown: undefined });
  function step(node: ts.Statement, p: Path, caught?: number): Path[] {
    if (--budget < 0) throw new Error('Cleanup path budget exhausted');
    if (ts.isBlock(node)) {
      let states = [p];
      for (const s of node.statements)
        states = states.flatMap((state) => (state.completion === 'normal' ? step(s, state, caught) : [state]));
      return states;
    }
    if (ts.isIfStatement(node) && ts.isIdentifier(node.expression)) {
      return [
        ...step(node.thenStatement, p, caught),
        ...(node.elseStatement ? step(node.elseStatement, p, caught) : [p]),
      ];
    }
    if (ts.isReturnStatement(node) && !node.expression) return [{ ...p, completion: 'return' }];
    if (ts.isThrowStatement(node)) {
      if (ts.isStringLiteral(node.expression)) return [{ ...p, completion: 'throw', thrown: node.pos }];
      if (caught !== undefined && ts.isIdentifier(node.expression) && node.expression.text === 'error')
        return [{ ...p, completion: 'throw', thrown: caught }];
      return unsupported(node);
    }
    if (ts.isTryStatement(node)) {
      const handler = node.catchClause;
      if (
        handler?.variableDeclaration?.name.getText() !== undefined &&
        handler.variableDeclaration.name.getText() !== 'error'
      )
        return unsupported(handler);
      const paths = step(node.tryBlock, p, caught).flatMap((state) => {
        if (handler && state.completion === 'throw')
          return step(handler.block, fallthrough(state), handler.variableDeclaration ? state.thrown : caught);
        return [state];
      });
      const cleanup = node.finallyBlock;
      if (!cleanup) return paths;
      // A normally completing finally resumes the pending return/throw with
      // its updated ownership. Abrupt completion overrides the pending exit.
      return paths.flatMap((state) =>
        step(cleanup, fallthrough(state), caught).map((end) =>
          end.completion === 'normal' ? { ...end, completion: state.completion, thrown: state.thrown } : end,
        ),
      );
    }
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)) {
      const call = node.expression;
      if (call.arguments.length || call.questionDotToken || !ts.isIdentifier(call.expression)) return unsupported(node);
      const op = call.expression.text;
      const next = { ...p, trace: [...p.trace, op] };
      if (op === 'acquire') {
        if (p.resource !== 'empty') diagnostics.add('Repeated acquisition');
        return [{ ...next, resource: 'owned' }];
      }
      if (op === 'release') {
        if (p.resource !== 'owned') diagnostics.add('Release without ownership');
        return [{ ...next, resource: 'released' }];
      }
      if (op === 'use') {
        if (p.resource !== 'owned') diagnostics.add('Use without ownership');
        return [next, { ...next, completion: 'throw', thrown: node.pos, promised: p.promised ?? node.pos }];
      }
    }
    return unsupported(node);
  }
  try {
    exits.push(...step(fn.body, { resource: 'empty', completion: 'normal', trace: [] }));
    for (const p of exits) {
      if (p.resource !== 'released') diagnostics.add('Expected exactly one release on ' + p.completion);
      if (propagate && p.promised !== undefined && p.thrown !== p.promised) diagnostics.add('Masked use exception');
    }
  } catch (error) {
    diagnostics.add(String(error));
  }
  return { verified: !diagnostics.size, diagnostics: [...diagnostics], exits };
}
