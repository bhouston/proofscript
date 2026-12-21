import ts from 'typescript';

/** How an explored task can finish. */
export type AsyncOutcome = 'completed' | 'rejected' | 'cancelled';
/** Buffer ownership assumptions for async verification. */
export interface AsyncOptions {
  /** Transferable buffers can be detached by another task at any await. */
  buffer?: 'exclusive' | 'transferable' | 'detached' | 'shared';
}
/** Results across the explored async interleavings. */
export interface AsyncReport {
  /** Whether all paths passed or verification encountered a failure or unsupported operation. */
  status: 'verified' | 'failed' | 'unsupported';
  /** Distinct ways the modeled task can finish. */
  outcomes: AsyncOutcome[];
  /** Failures and unsupported operations with source locations. */
  diagnostics: {
    /** One-based source line. */
    line: number;
    /** Reason the check failed or could not run. */
    message: string;
    /** Execution steps leading to the failure, when available. */
    trace: string[];
  }[];
}

type State = {
  aborted: boolean;
  ready: boolean;
  detached: boolean;
  held: boolean;
  locals: Map<string, boolean>;
  exit?: AsyncOutcome;
  trace: string[];
};
type Step = (state: State) => State[];
type Test = (state: State) => boolean;
const bits = [false, true];
const names = ['signal', 'state', 'buffer'];
const actions = ['acquire', 'release', 'read', 'transfer', 'detach', 'write', 'assert', 'pause'];
const describe = (s: State) => `aborted=${s.aborted}, ready=${s.ready}, detached=${s.detached}`;

/**
 * Check one async function against a fixed cancellation and ownership protocol.
 *
 * This is not a general async verifier. The function may only take `signal`,
 * `state` and `buffer` parameters and call the recognized helpers `acquire`,
 * `release`, `read`, `write`, `assert`, `await pause()` and the buffer
 * operations `transfer`, `detach` and `slice(0)`. Any other call, loop or
 * catch returns `unsupported`. Within that protocol it explores every
 * interleaving at each `await pause()`, within a bounded budget.
 */
export function verifyAsync(source: string, options: AsyncOptions = {}): AsyncReport {
  const file = ts.createSourceFile('task.js', source, ts.ScriptTarget.ES2022, true);
  const diagnostics: AsyncReport['diagnostics'] = [];
  const outcomes = new Set<AsyncOutcome>();
  const storage = options.buffer ?? 'transferable';
  let pathsExplored = 0;
  const locals = new Set<string>();
  const params = new Set<string>();
  const line = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  function unsupported(node: ts.Node, reason = 'Unsupported async operation'): never {
    diagnostics.push({ line: line(node), message: reason, trace: [] });
    throw unsupported;
  }
  function fail(node: ts.Node, message: string, state: State) {
    const at = line(node);
    if (!diagnostics.some((d) => d.line === at && d.message === message))
      diagnostics.push({ line: at, message, trace: state.trace });
  }
  function condition(node: ts.Expression): Test {
    if (ts.isParenthesizedExpression(node)) return condition(node.expression);
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      const test = condition(node.operand);
      return (s) => !test(s);
    }
    if (ts.isIdentifier(node) && locals.has(node.text)) return (s) => s.locals.get(node.text)!;
    if (
      ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken &&
      ts.isIdentifier(node.expression) &&
      params.has(node.expression.text)
    ) {
      const key = node.expression.text + '.' + node.name.text;
      if (key === 'signal.aborted') return (s) => s.aborted;
      if (key === 'state.ready') return (s) => s.ready;
      if (key === 'buffer.detached') return (s) => s.detached;
    }
    return unsupported(node, 'Expected a boolean snapshot, signal.aborted, state.ready or buffer.detached');
  }

  // Compile the entire body before exploring it. Unsupported code in a dead
  // branch must not be mistaken for a verified shared-memory operation.
  function block(body: ts.Block, root = false): Step {
    const steps = body.statements.map((node) => statement(node, root));
    return (input) => {
      let states = [input];
      for (const step of steps) {
        states = states.flatMap((s) => {
          if (s.exit) return [s];
          if (++pathsExplored > 4096) unsupported(body, 'Async transition limit exceeded');
          return step(s);
        });
      }
      return states;
    };
  }
  function suspend(s: State): State[] {
    const paths: State[] = [];
    // A fulfilled pause may resume after abort. A rejection unwinds through
    // finally even when the abort signal has also changed.
    for (const aborted of s.aborted ? [true] : bits)
      for (const ready of params.has('state') ? bits : [s.ready])
        for (const detached of params.has('buffer') && !s.detached && storage === 'transferable'
          ? bits
          : [s.detached]) {
          const next = { ...s, aborted, ready, detached };
          for (const rejected of bits)
            paths.push({
              ...next,
              exit: rejected ? 'rejected' : undefined,
              trace: [...s.trace, (rejected ? 'reject' : 'resume') + ' ' + describe(next)],
            });
        }
    return paths;
  }
  function bufferOperation(node: ts.Node, method: string): Step {
    return (s) => {
      if (s.detached) fail(node, method + ' through a detached buffer', s);
      return method === 'read' ? [s] : [{ ...s, detached: true, trace: [...s.trace, method + ' buffer'] }];
    };
  }
  function statement(node: ts.Statement, root = false): Step {
    if (ts.isBlock(node)) return block(node);
    if (ts.isReturnStatement(node) && !node.expression)
      return (s) => [{ ...s, exit: s.aborted ? 'cancelled' : 'completed' }];
    if (
      ts.isVariableStatement(node) &&
      root &&
      (node.declarationList.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const &&
      node.declarationList.declarations.length === 1
    ) {
      const d = node.declarationList.declarations[0]!;
      if (!ts.isIdentifier(d.name) || !d.initializer || d.type) unsupported(d);
      const name = d.name.text;
      if (locals.has(name) || names.includes(name) || actions.includes(name))
        unsupported(d, 'Duplicate or reserved snapshot');
      const test = condition(d.initializer);
      locals.add(name);
      return (s) => [{ ...s, locals: new Map(s.locals).set(name, test(s)) }];
    }
    if (ts.isIfStatement(node)) {
      const test = condition(node.expression);
      const yes = statement(node.thenStatement);
      const no: Step = node.elseStatement ? statement(node.elseStatement) : (s) => [s];
      return (s) => (test(s) ? yes(s) : no(s));
    }
    if (ts.isTryStatement(node) && !node.catchClause && node.finallyBlock) {
      const attempt = block(node.tryBlock),
        cleanup = block(node.finallyBlock);
      return (s) =>
        attempt(s).flatMap((result) =>
          cleanup({ ...result, exit: undefined }).map((final) => ({ ...final, exit: final.exit ?? result.exit })),
        );
    }
    if (!ts.isExpressionStatement(node)) unsupported(node);
    const expr = node.expression;
    const awaited = ts.isAwaitExpression(expr);
    const call = awaited ? expr.expression : expr;
    if (!ts.isCallExpression(call) || call.questionDotToken || call.typeArguments) unsupported(node);
    const args = call.arguments;
    if (!awaited && params.has('buffer') && ts.isPropertyAccessExpression(call.expression)) {
      if (call.expression.getText() === 'buffer.transfer' && !args.length) return bufferOperation(node, 'transfer');
      if (call.expression.getText() === 'buffer.slice' && args.length === 1 && args[0]!.getText() === '0')
        return bufferOperation(node, 'read');
      unsupported(node);
    }
    if (!ts.isIdentifier(call.expression)) unsupported(node);
    const method = call.expression.text;
    if (awaited) {
      if (method !== 'pause' || args.length) unsupported(node, 'Expected await pause()');
      return suspend;
    }
    if (method === 'assert' && args.length === 1) {
      const test = condition(args[0]!);
      return (s) => {
        if (!test(s)) fail(node, 'Assertion failed', s);
        return [s];
      };
    }
    if (
      ['transfer', 'detach', 'read'].includes(method) &&
      params.has('buffer') &&
      args.length === 1 &&
      ts.isIdentifier(args[0]!) &&
      args[0].text === 'buffer'
    ) {
      return bufferOperation(node, method);
    }
    if (args.length) unsupported(node);
    if (method === 'write')
      return (s) => {
        if (s.aborted) fail(node, 'Write after cancellation', s);
        return [s];
      };
    if (method === 'acquire' || method === 'release')
      return (s) => {
        const held = method === 'acquire';
        if (held === s.held) fail(node, held ? 'Resource already acquired' : 'Release without acquisition', s);
        return [{ ...s, held }];
      };
    return unsupported(node);
  }
  try {
    const fn = file.statements[0];
    if (
      (file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics.length ||
      file.statements.length !== 1 ||
      !fn ||
      !ts.isFunctionDeclaration(fn) ||
      !fn.name ||
      !fn.body ||
      fn.asteriskToken ||
      fn.modifiers?.length !== 1 ||
      fn.modifiers[0]?.kind !== ts.SyntaxKind.AsyncKeyword ||
      fn.type ||
      fn.typeParameters ||
      actions.includes(fn.name.text)
    )
      unsupported(file, 'Expected one plain async function');
    if (!['exclusive', 'transferable', 'detached'].includes(storage)) unsupported(fn, 'Shared memory is unsupported');
    for (const p of fn.parameters) {
      if (
        !ts.isIdentifier(p.name) ||
        !names.includes(p.name.text) ||
        params.has(p.name.text) ||
        p.initializer ||
        p.dotDotDotToken ||
        p.type ||
        p.questionToken
      )
        unsupported(p, 'Expected distinct signal, state or buffer parameters');
      params.add(p.name.text);
    }
    if (!params.has('signal')) unsupported(fn, 'Expected signal parameter');
    const run = block(fn.body, true);
    for (const aborted of bits)
      for (const ready of params.has('state') ? bits : [false]) {
        const entry: State = {
          aborted,
          ready,
          detached: storage === 'detached',
          held: false,
          locals: new Map(),
          trace: [],
        };
        entry.trace = ['entry ' + describe(entry)];
        for (const state of run(entry)) {
          const exit = state.exit ?? (state.aborted ? 'cancelled' : 'completed');
          outcomes.add(exit);
          if (state.held) fail(fn.body, 'Resource leak on ' + exit, state);
        }
      }
  } catch (error) {
    if (error !== unsupported) throw error;
    return { status: 'unsupported', outcomes: [], diagnostics };
  }
  return { status: diagnostics.length ? 'failed' : 'verified', outcomes: [...outcomes], diagnostics };
}
