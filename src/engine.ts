import type { Expr, Fn, Location, Stmt, Report, Sort, Diagnostic } from './ir.js';
import { init, type Context, type Bool, type Arith, type Model } from 'z3-solver';

type Value = Arith | Bool;

let context: Promise<Context> | undefined;
function getContext() {
  return (context ??= init().then(({ Context }) => new Context('main')));
}

function safe(x: Arith): Bool {
  return x.ge(Number.MIN_SAFE_INTEGER).and(x.le(Number.MAX_SAFE_INTEGER));
}

function display(ctx: Context, model: Model, x: Value): string {
  const v = model.eval(x, true);
  return ctx.isIntVal(v) ? v.value().toString() : v.toString();
}

type Term = { sort: 'boolean'; z: Bool } | { sort: 'number' | 'bigint'; z: Arith };
type Env = Map<string, Term>;
type Exit = { path: Bool; result: Term };
interface Query {
  loc: Location;
  message: string;
  formula: Bool;
  expectSat?: boolean;
  result?: Term;
}

class Unsupported extends Error {
  constructor(
    public loc: Location,
    message: string,
  ) {
    super(message);
  }
}

function bool(z: Bool): Term {
  return { sort: 'boolean', z };
}

function predicate(term: Term, loc: Location): Bool {
  if (term.sort !== 'boolean') throw new Unsupported(loc, 'Expected a boolean');
  return term.z;
}

function select(ctx: Context, test: Bool, a: Term, b: Term, loc: Location): Term {
  if (a.sort === 'boolean' && b.sort === 'boolean') return bool(ctx.If(test, a.z, b.z));
  if (a.sort !== 'boolean' && a.sort === b.sort) {
    return { sort: a.sort, z: ctx.If(test, a.z, b.z) };
  }
  throw new Unsupported(loc, 'Mismatched branch types');
}

// Analyze one function at a time. A path formula records exactly when a
// subexpression is evaluated, including short-circuiting in contracts.
class Execution {
  private queries: Query[] = [];
  private active = new Set<Fn>();
  private remaining = 10_000;

  constructor(
    private ctx: Context,
    private functions: Fn[],
  ) {}

  private arithmetic(sort: Exclude<Sort, 'boolean'>, z: Arith, path: Bool, loc: Location): Term {
    if (sort === 'number') {
      this.queries.push({
        loc,
        message: 'Unsafe integer arithmetic',
        formula: path.and(safe(z).not()),
      });
    }
    return { sort, z };
  }

  private expr(e: Expr, env: Env, path: Bool): Term {
    const { loc } = e;
    if (--this.remaining < 0) throw new Unsupported(loc, 'Inlining budget exceeded');
    const evaluate = (x: Expr, guard = path) => this.expr(x, env, guard);
    switch (e.kind) {
      case 'literal':
        if (typeof e.value === 'boolean') return bool(this.ctx.Bool.val(e.value));
        if (typeof e.value === 'bigint') return { sort: 'bigint', z: this.ctx.Int.val(e.value) };
        if (!Number.isSafeInteger(e.value)) throw new Unsupported(loc, 'Expected a safe integer literal');
        return { sort: 'number', z: this.ctx.Int.val(e.value) };
      case 'var': {
        const value = env.get(e.name);
        if (!value) throw new Unsupported(loc, 'Unknown variable ' + e.name);
        return value;
      }
      case 'unary': {
        const v = evaluate(e.operand);
        if (e.op === '!') return bool(predicate(v, loc).not());
        if (e.op === '-' && v.sort !== 'boolean') return { sort: v.sort, z: v.z.neg() };
        throw new Unsupported(loc, 'Unsupported unary operation ' + e.op);
      }
      case 'binary': {
        const a = evaluate(e.left);
        if (e.op === '&&' || e.op === '||') {
          const left = predicate(a, loc);
          const right = predicate(evaluate(e.right, path.and(e.op === '&&' ? left : left.not())), loc);
          return bool(e.op === '&&' ? left.and(right) : left.or(right));
        }
        const b = evaluate(e.right);
        if (a.sort !== b.sort) throw new Unsupported(loc, 'Mismatched operand types');
        if (e.op === '===') return bool(a.z.eq(b.z));
        if (e.op === '!==') return bool(a.z.neq(b.z));
        if (a.sort === 'boolean' || b.sort === 'boolean') throw new Unsupported(loc, 'Expected integers');
        switch (e.op) {
          case '+':
            return this.arithmetic(a.sort, a.z.add(b.z), path, loc);
          case '-':
            return this.arithmetic(a.sort, a.z.sub(b.z), path, loc);
          case '*':
            return this.arithmetic(a.sort, a.z.mul(b.z), path, loc);
          case '<':
            return bool(a.z.lt(b.z));
          case '<=':
            return bool(a.z.le(b.z));
          case '>':
            return bool(a.z.gt(b.z));
          case '>=':
            return bool(a.z.ge(b.z));
          default:
            throw new Unsupported(loc, 'Unsupported operator ' + e.op);
        }
      }
      case 'conditional': {
        const test = predicate(evaluate(e.test), loc);
        return select(this.ctx, test, evaluate(e.yes, path.and(test)), evaluate(e.else, path.and(test.not())), loc);
      }
      case 'call': {
        const fn = this.functions.find((f) => f.name === e.name);
        if (!fn) throw new Unsupported(loc, 'Unknown function ' + e.name);
        return this.invoke(
          fn,
          e.args.map((x) => evaluate(x)),
          path,
          loc,
        );
      }
    }
  }

  // Locals are immutable and block scoped. Only the fallthrough paths need
  // to be joined after an if, so sequential branches do not duplicate work.
  private block(body: Stmt[], parent: Env, path: Bool, exits: Exit[]): Bool {
    const env = new Map(parent);
    for (const stmt of body) {
      if (stmt.kind === 'if') {
        const test = predicate(this.expr(stmt.test, env, path), stmt.loc);
        const yes = this.block(stmt.yes, env, path.and(test), exits);
        const no = this.block(stmt.else, env, path.and(test.not()), exits);
        path = yes.or(no);
        continue;
      }
      const value = this.expr(stmt.expr, env, path);
      if (stmt.kind === 'return') {
        exits.push({ path, result: value });
        return this.ctx.Bool.val(false);
      }
      if (stmt.kind === 'const') {
        env.set(stmt.name, value);
      } else {
        const test = predicate(value, stmt.loc);
        this.queries.push({
          loc: stmt.loc,
          message: 'Assertion failed',
          formula: path.and(test.not()),
        });
        path = path.and(test);
      }
    }
    return path;
  }

  private invoke(fn: Fn, args: Term[], path: Bool, call?: Location): Term {
    const loc = call ?? fn.loc;
    if (this.active.has(fn)) throw new Unsupported(loc, 'Recursive call to ' + fn.name);
    this.active.add(fn);
    if (args.length !== fn.params.length) throw new Unsupported(loc, 'Incorrect argument count');
    const env: Env = new Map();
    fn.params.forEach(({ name, sort }, i) => {
      const arg = args[i]!;
      if (arg.sort !== sort) throw new Unsupported(loc, 'Incorrect argument type for ' + name);
      env.set(name, arg);
    });
    for (const e of fn.requires) {
      const test = predicate(this.expr(e, env, path), e.loc);
      if (call) {
        this.queries.push({
          loc,
          message: 'Precondition failed calling ' + fn.name,
          formula: path.and(test.not()),
        });
      }
      path = path.and(test);
    }
    if (!call && fn.requires.length) {
      this.queries.push({
        loc,
        message: 'Unsatisfiable preconditions',
        formula: path,
        expectSat: true,
      });
    }
    const exits: Exit[] = [];
    const fallthrough = this.block(fn.body, env, path, exits);
    if (!exits.length) throw new Unsupported(loc, 'Missing return');
    this.queries.push({ loc, message: 'Missing return', formula: fallthrough });
    let result = exits[0]!.result;
    for (const exit of exits) {
      if (exit.result.sort !== fn.sort) throw new Unsupported(loc, 'Incorrect return type');
      if (exit !== exits[0]) result = select(this.ctx, exit.path, exit.result, result, loc);
    }
    for (const post of fn.ensures) {
      const scope = new Map(env).set(post.result, result);
      const test = predicate(this.expr(post.expr, scope, path), post.expr.loc);
      this.queries.push({
        loc: post.expr.loc,
        message: 'Postcondition failed',
        formula: path.and(test.not()),
        result,
      });
    }
    this.active.delete(fn);
    return result;
  }

  async check(fn: Fn): Promise<Diagnostic | undefined> {
    const args = fn.params.map(({ sort }, i): Term =>
      sort === 'boolean' ? bool(this.ctx.Bool.const('p' + i)) : { sort, z: this.ctx.Int.const('p' + i) },
    );
    let path = this.ctx.Bool.val(true);
    for (const x of args) if (x.sort === 'number') path = path.and(safe(x.z));
    this.invoke(fn, args, path);

    const solver = new this.ctx.Solver();
    try {
      solver.set('timeout', 3000);
      for (const q of this.queries) {
        solver.push();
        solver.add(q.formula);
        const status = await solver.check();
        if (status === 'unknown') return { ...q.loc, message: 'Inconclusive solver result for ' + q.message };
        if (status === 'sat' && !q.expectSat) {
          const model = solver.model();
          try {
            const counterexample = Object.fromEntries(
              fn.params.map(({ name }, i) => [name, display(this.ctx, model, args[i]!.z)]),
            );
            if (q.result) {
              let key = '$result';
              while (Object.hasOwn(counterexample, key)) key = '$' + key;
              counterexample[key] = display(this.ctx, model, q.result.z);
            }
            return { ...q.loc, message: q.message, counterexample };
          } finally {
            model.release();
          }
        }
        if (status === 'unsat' && q.expectSat) return { ...q.loc, message: q.message };
        solver.pop();
      }
    } finally {
      solver.release();
    }
  }
}

export async function solve(functions: Fn[]): Promise<Report> {
  const ctx = await getContext();
  const report: Report = { verified: [], diagnostics: [] };
  for (const fn of functions) {
    try {
      const diagnostic = await new Execution(ctx, functions).check(fn);
      if (diagnostic) report.diagnostics.push(diagnostic);
      else report.verified.push(fn.name);
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      report.diagnostics.push({ ...error.loc, message: error.message });
    }
  }
  return report;
}
