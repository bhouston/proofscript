import { inferredInteger } from './unsupported.js';
import { sampleClock, queryDuration } from './verified-clock.js';
import { defaultTimeoutMs, limitSolver, resourceCount, resourceLimits, simplerTimeoutMs } from './solver-limits.js';
import { simplestModel, type Special } from './simplest-model.js';
import { errorChecks } from './error-budget.js';
import { callGroups } from './call-groups.js';
import { support, type Assumption, type Support } from './premises.js';
import type { ProofPass, Proof } from './incremental.js';
import { reviewFunction, type ReviewCase } from './review.js';
import * as fp from './float64.js';
import type { Options, QueryTiming } from './verify.js';
import { decode } from './bytes.js';
import { certifyUnsat, type ProofTape } from './certificates.js';
import {
  collectionParts,
  declaredName,
  isArray,
  isCollection,
  sourceNames,
  type ArraySort,
  type CollectionSort,
} from './ir.js';
import type { Expr, ExternalCall, Fn, Guard, Location, Stmt, Report, Sort, Diagnostic } from './ir.js';
import {
  init,
  Z3_error_code,
  type Z3_context,
  type Context,
  type Bool,
  type Arith,
  type Model,
  type FP,
  type Seq,
  type SMTArray,
  type Solver,
} from 'z3-solver';
import { parseRegex, regexTerm } from './regex.js';
import { stringLiteral, stringOperation, showString, type StringTerm } from './strings.js';
import { type Apart, Heap, type FieldMap, type ObjectTerm } from './heap.js';
import { numericRefinement } from './numeric-refinement.js';

let context: Promise<Context> | undefined;
let release: (() => Promise<void>) | undefined;
export function getContext() {
  return (context ??= init().then(({ Context, setParam, Z3, em }) => {
    release = () => releaseHeap(em);
    // Handles release their terms when JavaScript collects them. Term ids then
    // depend on when that happens, and with them the search and its resource
    // count. Keep all terms, so that the same run always gives the same
    // answers. They are small next to the solvers, which are released.
    Z3.dec_ref = () => {};
    // Restrict the string alphabet to 0..0xFFFF before creating the context.
    // Each SMT character is then exactly one UTF-16 code unit, so length,
    // indexing and lexicographic order agree with JavaScript, lone surrogates
    // included. Every string term, fresh or derived, has this invariant.
    setParam('encoding', 'bmp');
    // The WASM heap stops at 2 GB, and hitting that aborts the whole process.
    // Below it, Z3 gives up on the call with an error, and solveAlone reports
    // the function as inconclusive.
    setParam('memory_max_size', 1500);
    const ctx = new Context('main');
    // The bindings ignore an error in these calls, and the next call clears it.
    // A lost pop would keep an old goal among the premises of the next one.
    const check = (c: Z3_context, only?: Z3_error_code) => {
      const code = Z3.get_error_code(c);
      if (code !== Z3_error_code.Z3_OK && (!only || code === only)) throw new Error(Z3.get_error_msg(c, code));
    };
    const calls = Z3 as unknown as Record<string, (c: Z3_context, ...rest: unknown[]) => unknown>;
    for (const [name, call] of Object.entries(calls))
      if (/^(?:mk_|solver_(?:push|pop)$)/.test(name))
        calls[name] = (c, ...rest) => {
          const result = call(c, ...rest);
          check(c);
          return result;
        };
    // Without memory the answer is unknown, and only the error tells why.
    const { solver_check_assumptions: solverCheck } = Z3;
    Z3.solver_check_assumptions = async (c, ...rest) => {
      const answer = await solverCheck(c, ...rest);
      check(c, Z3_error_code.Z3_MEMOUT_FAIL);
      return answer;
    };
    return ctx;
  }));
}

// From Z3's own limit, its allocator, or the engine when a new heap does not fit.
const outOfMemory = (error: unknown) =>
  error instanceof Error &&
  /out of memory|memory allocation failed|cannot enlarge memory|could not allocate memory/i.test(error.message);

// A module holds up to 2 GB, so drop everything that refers to its heap. Its
// threads do. V8 also keeps a heap alive while Atomics.waitAsync waits on it,
// and Emscripten waits again whenever a wait ends. End that wait, and never
// settle the next one. It is on the field of the main thread's record that
// holds the record's own address, in the static data at the start of the heap.
async function releaseHeap({ PThread, HEAPU32 }: { PThread: Record<string, Worker[]>; HEAPU32: Uint32Array }) {
  for (const worker of [...PThread.runningWorkers!, ...PThread.unusedWorkers!]) worker.terminate();
  const atomics = Atomics as { waitAsync?: (array: Int32Array, ...rest: number[]) => unknown };
  const { waitAsync } = atomics;
  if (!waitAsync) return;
  const heap = new Int32Array(HEAPU32.buffer);
  await new Promise<void>((resolve) => {
    // Nothing waits in a module that failed to start.
    setTimeout(resolve, 100);
    atomics.waitAsync = (array, ...rest) => {
      if (array.buffer !== heap.buffer) return waitAsync(array, ...rest);
      resolve();
      return { async: true, value: new Promise(() => {}) };
    };
    for (let i = 0; i < 2 ** 24; i++) if (heap[i] === i * 4) Atomics.notify(heap, i);
  });
  atomics.waitAsync = waitAsync;
}

/** Start the next check with a fresh module. */
async function discardContext() {
  context = undefined;
  // These closures hold terms of the discarded context.
  failures = new WeakMap();
  await release?.();
  release = undefined;
}

// Mixed mode parses plain integer tokens as safe integers. Preserve literal
// identity when widening, so unit bounds and endpoint guards can see them.
function floatingLiteral(expr: Expr) {
  if (expr.kind === 'literal' && expr.floating && typeof expr.value === 'number') return expr.value;
  if (expr.kind !== 'convert' || expr.target !== 'float64') return;
  const arg = expr.operand;
  if (arg.kind === 'literal' && typeof arg.value === 'number') return arg.value;
}

function safe(x: Arith): Bool {
  return x.ge(Number.MIN_SAFE_INTEGER).and(x.le(Number.MAX_SAFE_INTEGER));
}

// Every JS string has at most 2^53 - 1 code units (ECMA-262 §6.1.4).
const lengthBound = (term: StringTerm) => term.z.length().le(Number.MAX_SAFE_INTEGER);
function bounded(term: { sort: string; z: unknown }, path: Bool): Bool {
  return term.sort === 'string' ? path.and(lengthBound(term as StringTerm)) : path;
}

const inconclusive = (q?: Query) =>
  'Inconclusive solver result' +
  (!q ? '' : q.expectSat ? ': could not confirm that any input satisfies the preconditions' : ' for ' + q.message);

// Without a model, a satisfiable query is reported as inconclusive.
function modelOf(solver: Solver): Model | undefined {
  try {
    return solver.model();
  } catch (error) {
    if ((error as Error).message !== 'there is no current model') throw error;
    // Z3 keeps the error until its next call, where an asynchronous check would throw it again.
    solver.numScopes();
  }
}

function display(ctx: Context, model: Model, term: Term | Coll): string {
  if (term.sort === 'string') return showString(ctx, model, term.z);
  if (term.sort === 'number' && term.negativeZero && ctx.isTrue(model.eval(term.negativeZero, true))) return '-0';
  const x = term.z;
  if (ctx.isFP(x)) return fp.displayFloat(ctx, model, x);
  const v = model.eval(x, true);
  return ctx.isIntVal(v) ? v.value().toString() : v.toString();
}

type Term = fp.FloatTerm | { sort: 'boolean'; z: Bool; apart?: Apart } | IntegerTerm | StringTerm | ObjectTerm;
type Scalar = Exclude<Term, ObjectTerm>;
// The current state of an unaliased local array: its length, the cell values
// and, for safe-integer cells, the sign of zero. It lives in the environment,
// so branches merge it and loops forget it like any other local.
type Cells = { sort: 'cells'; z: Arith; elem: ArraySort; values: SMTArray; signs?: SMTArray };
const maxLength = 0xffffffff;
// A Map or Set: which normalized keys are present, their values and the size.
type Coll = {
  sort: 'collection';
  z: Arith;
  type: CollectionSort;
  present: SMTArray;
  values?: SMTArray;
  signs?: SMTArray;
};
type IntegerTerm = fp.IntegerTerm;
function minusZero(value: IntegerTerm) {
  return value.negativeZero ?? value.z.ctx.Bool.val(false);
}
function signed(value: IntegerTerm) {
  return value.z.lt(0).or(minusZero(value));
}
// Math.floor/ceil/trunc(a / b) for safe integers a and nonzero b equals the
// mathematical rounding of the real quotient q = a / b. If q is an integer,
// |q| <= |a| < 2^53 so binary64 represents it. Otherwise q lies at distance at
// least 1 / |b| from every integer, while rounding to nearest moves it by at
// most |q| * 2^-53 = |a| / |b| * 2^-53 < 1 / |b|, so it never reaches an integer.
// Math.round also needs exactness at half integers, so the frontend limits it
// to power-of-two divisors, where binary64 division is exact.
function integerQuotient(ctx: Context, method: string, a: IntegerTerm, b: IntegerTerm): IntegerTerm {
  // SMT div rounds toward -infinity for a positive divisor.
  const floor = (x: Arith, y: Arith) => ctx.If(y.gt(0), x.div(y), x.neg().div(y.neg()));
  const down = floor(a.z, b.z);
  const up = floor(a.z.neg(), b.z).neg();
  const z =
    method === 'floor'
      ? down
      : method === 'ceil'
        ? up
        : method === 'trunc'
          ? ctx.If(a.z.lt(0).xor(b.z.lt(0)), up, down)
          : floor(a.z.mul(2).add(b.z), b.z.mul(2));
  // A zero result is -0 exactly when the quotient is negative or -0.
  return { sort: 'number', z, negativeZero: z.eq(0).and(signed(a).xor(signed(b))) };
}
type Fields = FieldMap<Scalar>;
// A field map has the key '.' + its name, which no binding has.
type Env = Map<string, Term | Cells | Coll | Fields>;
// A dense array value: its length and a pure read for any in-bounds index.
type ArrayValue = { length: Arith; sort: Sort; read: (index: Arith) => Term };
type Exit = { path: Bool; result: Term; fields?: Term[]; array?: ArrayValue; state?: Env; apart?: readonly string[] };
/** One successful query recorded by {@link verifyWithEvidence}. */
export interface GoalEvidence extends Location {
  /** Assumption groups sufficient to rule out a violation. Absent on satisfiability checks. */
  support?: Support;
  /** Violation ruled out or consistency condition checked. */
  violation: string;
  /** Source label for a named postcondition. */
  clause?: string;
  /** `sat` witnesses consistent preconditions or library contracts. `unsat` rules out a violation. */
  result: 'sat' | 'unsat';
  /** Whether the verifier used the solver alone or also checked a linear certificate. */
  method: 'solver' | 'checked-linear-certificate';
}

interface Query {
  suggestion?: string;
  loc: Location;
  message: string;
  formula: Bool;
  expectSat?: boolean;
  // The path to a library call, whose contract must not contradict itself there.
  library?: Bool;
  result?: Term;
  fields?: Term[];
  // The violated clause and the comparisons in it by === or Object.is.
  clause?: { test: Bool; equalities: Equality[] };
  // Raised while checking this loop candidate. In a Houdini round its failure drops the candidate.
  candidate?: [Expr, Loop];
  // Labelled loop state shown with a counterexample.
  state?: [string, Term][];
}
type Loop = Extract<Stmt, { kind: 'while' }>;
type Equality = { op: '===' | 'is'; left: FP; right: FP; test: Bool };

// Print at most this many array cells in a counterexample.
const CELLS = 8;

class Unsupported extends Error {
  constructor(
    public loc: Location,
    message: string,
  ) {
    super(message);
  }
}

function bool(z: Bool, pairs?: Apart): Term {
  return { sort: 'boolean', z, ...(pairs && { apart: pairs }) };
}

function compareIntegers(op: string, a: Arith, b: Arith) {
  switch (op) {
    case '===':
      return a.eq(b);
    case '!==':
      return a.neq(b);
    case '<':
      return a.lt(b);
    case '<=':
      return a.le(b);
    case '>':
      return a.gt(b);
    case '>=':
      return a.ge(b);
  }
}

function predicate(term: Term, loc: Location): Bool {
  if (term.sort !== 'boolean') throw new Unsupported(loc, 'Expected a boolean');
  return term.z;
}

function apart(term: Term): Apart {
  return (term.sort === 'boolean' && term.apart) || {};
}

type Jumps = Record<'break' | 'continue', { path: Bool; env: Env; loc: Location }[]>;

function select<T extends Term | Cells | Coll>(ctx: Context, test: Bool, a: T, b: T, loc: Location): T;
function select(
  ctx: Context,
  test: Bool,
  a: Term | Cells | Coll,
  b: Term | Cells | Coll,
  loc: Location,
): Term | Cells | Coll {
  if (a.sort === 'object' && b.sort === 'object') return { sort: 'object', z: ctx.If(test, a.z, b.z) };
  if (a.sort === 'collection' && b.sort === 'collection' && a.type === b.type) {
    const pick = (x?: SMTArray, y?: SMTArray) => x && y && (ctx.If(test, x, y) as SMTArray);
    return {
      ...a,
      z: ctx.If(test, a.z, b.z),
      present: pick(a.present, b.present)!,
      values: pick(a.values, b.values),
      signs: pick(a.signs, b.signs),
    };
  }
  if (a.sort === 'boolean' && b.sort === 'boolean') return bool(ctx.If(test, a.z, b.z));
  if (a.sort === 'string' && b.sort === 'string') return { sort: 'string', z: ctx.If(test, a.z, b.z) };
  if (a.sort === 'cells' && b.sort === 'cells' && a.elem === b.elem)
    return {
      ...a,
      z: ctx.If(test, a.z, b.z),
      values: ctx.If(test, a.values, b.values) as SMTArray,
      signs: a.signs && b.signs && (ctx.If(test, a.signs, b.signs) as SMTArray),
    };
  if (a.sort === 'float64' && b.sort === 'float64')
    return { ...fp.floating(ctx.If(test, a.z, b.z)), ...fp.unitBounds(ctx, 'select', [a, b]) };
  if ((a.sort === 'number' || a.sort === 'bigint') && a.sort === b.sort) {
    return {
      sort: a.sort,
      z: ctx.If(test, a.z, b.z),
      negativeZero: a.negativeZero || b.negativeZero ? ctx.If(test, minusZero(a), minusZero(b)) : undefined,
    };
  }
  throw new Unsupported(loc, 'Mismatched branch types');
}

// Analyze one function at a time. A path formula records exactly when a
// subexpression is evaluated, including short-circuiting in contracts.
class Execution {
  private queries: (Query | Assumption)[] = [];
  private arrays = new Map<string, ArrayValue>();
  // Array parameters and the concrete-index reads of them, for counterexamples.
  private inputs = new Map<ArrayValue, string>();
  private reads: { array: ArrayValue; index: Arith; path: Bool }[] = [];
  // One immutable sequence per receiver. Range projection stays inside
  // quantifiers and keeps two reads at equal offsets consistent.
  private cells = new Map<string, (index: Arith) => Arith>();
  private cell(receiver: string, index: Arith, min: number, max: number) {
    let read = this.cells.get(receiver);
    if (!read) {
      // oxlint-disable-next-line unicorn/no-array-sort
      const sort = this.ctx.Int.sort();
      const raw = this.ctx.Array.const('view' + this.cells.size, sort, sort);
      read = (i) => raw.select(i);
      this.cells.set(receiver, read);
    }
    const x = read(index);
    return this.ctx.If(x.ge(min).and(x.le(max)), x, this.ctx.Int.val(min));
  }
  // Optimization hint only. We still guard each rewrite with the predicate.
  private readonly checkedIntegers = new Set<number>();
  private hasExpensiveMath = false;
  private readonly equalities: Equality[] = [];
  /** Rounded comparisons that a unit bound can decide, each with a free Boolean to replace it. */
  private readonly unitTests: [Bool, Bool][] = [];
  private fresh = 0;
  // Accumulator symbols of reduce calls without an invariant, by source name.
  // `known` is what every callback query already says about the symbol.
  private readonly folds = new Map<string, { name: string; known?: Bool }>();
  // Break and continue states of each enclosing loop, innermost last.
  private jumps: Jumps[] = [];
  private measures = new Map<Fn[], Arith>();
  private remaining = 10_000;
  private guessed = { quantifiers: 0, nodes: 0 };
  private callDepth = 0;
  private quantifierDepth = 0;
  private quantifiers = 0;

  // Candidate invariants refuted (or not proved) in this Houdini round.
  readonly refuted = new Map<Expr, Loop>();
  /** The goal being checked, for the report when the solver fails. */
  current?: Query;
  /** The objects that exist at entry, for a method. */
  private heap?: Heap<Scalar>;

  constructor(
    private ctx: Context,
    private functions: Fn[],
    private options: Options,
    private groups: Map<string, Fn[]>,
    // Candidates dropped by earlier rounds. The lowered IR stays unchanged
    // so that incremental sessions can still compare it.
    private dropped = new WeakSet<Expr>(),
    private houdini = false,
  ) {}

  private createHeap({ fields, encoding }: NonNullable<Fn['heap']>, first: number) {
    // Entry values follow the parameters, so that counterexamples can treat them alike.
    let next = first;
    return new Heap<Scalar>(
      {
        ctx: this.ctx,
        symbol: (sort) => this.symbol(this.termSort(sort), 'p' + next++) as Scalar,
        wrap: (sort, z) => (sort === 'boolean' ? bool(z as Bool) : fp.floating(z as FP)) as Scalar,
        same: (a, b) => {
          const equal = (a.z as Bool).eq(b.z as Bool);
          return a.sort === 'number' && b.sort === 'number' ? equal.and(minusZero(a).eq(minusZero(b))) : equal;
        },
        select: (test, yes, no) => select<Term>(this.ctx, test, yes, no, { file: '', line: 0, column: 0 }),
        assume: (assume) => this.queries.push({ assume }),
        domain: (field, value) => {
          const facts: Bool[] = [];
          if (value.sort === 'number') facts.push(safe(value.z));
          if (value.sort === 'string') facts.push(lengthBound(value));
          if (field.sort === 'float32') facts.push((value.z as FP).eq(fp.fround(value.z as FP)));
          const loc = { file: '', line: 0, column: 0 };
          const type = field.refinement && numericRefinement(field.refinement, 'value', loc, false);
          if (type) facts.push(predicate(this.expr(type, new Map([['value', value]]), this.ctx.Bool.val(true)), loc));
          return facts.length ? this.ctx.And(...facts) : undefined;
        },
      },
      fields,
      encoding,
    );
  }

  // The object of a field access, which must not be null.
  private object(e: Expr, env: Env, path: Bool): ObjectTerm {
    const value = this.expr(e, env, path);
    if (value.sort !== 'object' || !this.heap) throw new Unsupported(e.loc, 'Expected an object');
    // Only a field that can be null, or a null literal, leads to null.
    if (this.heap.fields.some((field) => field.nullable))
      this.queries.push({
        loc: e.loc,
        message: 'The object can be null',
        formula: path.and(this.heap.isNull(value)),
      });
    return value;
  }

  /** Evaluate where the pairs are distinct. */
  private within<R>(pairs: readonly string[] | undefined, run: () => R) {
    return this.heap ? this.heap.within(pairs, run) : run();
  }

  private termSort(sort: Sort) {
    return sort === 'float32' ? 'float64' : sort;
  }

  private symbol(sort: Term['sort'], name: string): Term {
    if (sort === 'object') return { sort, z: this.ctx.Const(name, this.ctx.Sort.declare('Object')) };
    if (sort === 'boolean') return bool(this.ctx.Bool.const(name));
    if (sort === 'float64') return fp.floating(this.ctx.Float.const(name, this.ctx.Float.sort64()));
    if (sort === 'string') return { sort, z: this.ctx.String.const(name) };
    const z = this.ctx.Int.const(name);
    return {
      sort,
      z,
      negativeZero: sort === 'number' ? z.eq(0).and(this.ctx.Bool.const(name + 'MinusZero')) : undefined,
    };
  }

  // Totalize the projection outside the guarded safe range. The conversion
  // obligation still rejects every reachable non-integer or out-of-range input.
  private project(x: FP) {
    const n = this.ctx.ToInt(x.toReal());
    return this.ctx.If(safe(n), n, this.ctx.Int.val(0));
  }

  // A concatenation throws a RangeError beyond 2^53 - 1 code units, so a
  // normal path may assume the bound. Quantified bodies and callbacks must
  // stay assumption-free; omitting the fact there is only weaker.
  private concat(z: Seq, path: Bool): StringTerm {
    const result: StringTerm = { sort: 'string', z };
    if (!this.quantifierDepth) this.queries.push({ assume: path.implies(bounded(result, this.ctx.Bool.val(true))) });
    return result;
  }

  private arithmetic(sort: IntegerTerm['sort'], z: Arith, path: Bool, loc: Location, negativeZero?: Bool): Term {
    if (sort === 'number') {
      this.queries.push({
        loc,
        message: 'Unsafe integer arithmetic',
        formula: path.and(safe(z).not()),
      });
    }
    return { sort, z, negativeZero };
  }

  // An unconstrained dense array of the given sort. Number cells are
  // projected to safe integers pointwise, including under quantifiers.
  private freshArray(sort: ArraySort, name: string, length: Arith): ArrayValue {
    return this.view(this.freshCells(sort, name, length));
  }

  private freshCells(elem: ArraySort, name: string, length: Arith): Cells {
    // Z3's sort() constructs a logical sort, unrelated to Array.prototype.sort.
    // oxlint-disable-next-line unicorn/no-array-sort
    const intSort = this.ctx.Int.sort();
    const floating = elem === 'float64[]' || elem === 'float32[]';
    const valueSort =
      elem === 'string[]'
        ? this.ctx.String.sort()
        : elem === 'boolean[]'
          ? this.ctx.Bool.sort()
          : floating
            ? this.ctx.Float.sort64()
            : intSort;
    const values = this.ctx.Array.const('cells' + name, intSort, valueSort);
    // oxlint-disable-next-line unicorn/no-array-sort
    const signs = elem === 'number[]' ? this.ctx.Array.const('signs' + name, intSort, this.ctx.Bool.sort()) : undefined;
    return { sort: 'cells', z: length, elem, values, signs };
  }

  private view({ z: length, elem, values, signs }: Cells): ArrayValue {
    if (elem === 'float64[]' || elem === 'float32[]') {
      return {
        length,
        sort: elem === 'float32[]' ? 'float32' : 'float64',
        read: (index) => {
          const raw = values.select(index) as FP;
          return elem === 'float32[]' ? { ...fp.floating(fp.fround(raw)), binary32: true } : fp.floating(raw);
        },
      };
    }
    if (elem === 'string[]')
      return { length, sort: 'string', read: (index) => ({ sort: 'string', z: values.select(index) as Seq }) };
    if (elem === 'boolean[]') return { length, sort: 'boolean', read: (index) => bool(values.select(index) as Bool) };
    return {
      length,
      sort: elem === 'bigint[]' ? 'bigint' : 'number',
      read: (index) => {
        const raw = values.select(index) as Arith;
        if (elem === 'bigint[]') return { sort: 'bigint', z: raw };
        const value = this.ctx.If(safe(raw), raw, this.ctx.Int.val(0));
        return { sort: 'number', z: value, negativeZero: value.eq(0).and(signs!.select(index) as Bool) };
      },
    };
  }

  // A readonly array binding or the current state of a local array.
  private array(name: string, env: Env): ArrayValue | undefined {
    const local = env.get(name);
    return local?.sort === 'cells' ? this.view(local) : this.arrays.get(name);
  }

  // Write one element of a local array. The frontend converts the value to
  // the element sort. Stored numbers are already safe integers, so the
  // projection in `view` returns them unchanged.
  private write(cells: Cells, index: Arith, value: Term): Cells {
    return {
      ...cells,
      values: cells.values.store(index, value.z as Arith),
      signs: cells.signs?.store(index, minusZero(value as IntegerTerm)),
    };
  }

  private smtSort(sort: Sort) {
    // oxlint-disable-next-line unicorn/no-array-sort
    if (sort === 'boolean') return this.ctx.Bool.sort();
    // oxlint-disable-next-line unicorn/no-array-sort
    if (sort === 'string') return this.ctx.String.sort();
    if (sort === 'float64' || sort === 'float32') return this.ctx.Float.sort64();
    // oxlint-disable-next-line unicorn/no-array-sort
    return this.ctx.Int.sort();
  }

  // An arbitrary Map or Set. Every real collection has a safe-integer size
  // that is zero exactly when no key is present.
  private freshCollection(type: CollectionSort, name: string): { coll: Coll; facts: Bool } {
    const { key, value } = collectionParts(type);
    const domain = this.smtSort(key);
    const size = this.ctx.Int.const('size' + name);
    // oxlint-disable-next-line unicorn/no-array-sort
    const boolean = this.ctx.Bool.sort();
    const present = this.ctx.Array.const('present' + name, domain, boolean);
    const values = value && this.ctx.Array.const('values' + name, domain, this.smtSort(value));
    const signs = value === 'number' ? this.ctx.Array.const('zeros' + name, domain, boolean) : undefined;
    const coll: Coll = { sort: 'collection', z: size, type, present, values, signs };
    const k = this.ctx.Const('key' + this.fresh++, domain);
    let facts = size
      .ge(0)
      .and(size.le(Number.MAX_SAFE_INTEGER))
      .and(size.eq(0).eq(this.ctx.ForAll([k], (present.select(k) as Bool).not())));
    if (key === 'boolean') {
      const one = (b: boolean) => this.ctx.If(present.select(this.ctx.Bool.val(b)) as Bool, 1, 0);
      facts = facts.and(size.eq(one(true).add(one(false))));
    }
    return { coll, facts };
  }

  // SameValueZero: -0 and +0 are one key. SMT floating point has a single NaN,
  // so every NaN is one key too. Safe-integer zero carries its sign separately.
  private key(value: Term) {
    if (value.sort !== 'float64') return value.z;
    return this.ctx.If(value.z.isZero(), this.ctx.Float.val(0, this.ctx.Float.sort64()), value.z);
  }

  private stored(coll: Coll, key: unknown): Term {
    const value = collectionParts(coll.type).value!;
    const raw = coll.values!.select(key as Arith);
    if (value === 'number') {
      const z = this.ctx.If(safe(raw as Arith), raw as Arith, this.ctx.Int.val(0));
      return { sort: 'number', z, negativeZero: z.eq(0).and(coll.signs!.select(key as Arith) as Bool) };
    }
    if (value === 'float64' || value === 'float32')
      return fp.floating(value === 'float32' ? fp.fround(raw as FP) : (raw as FP));
    if (value === 'boolean') return bool(raw as Bool);
    if (value === 'string') return { sort: 'string', z: raw as Seq };
    return { sort: 'bigint', z: raw as Arith };
  }

  // Evaluate an inline callback once at a fresh index. Its obligations are
  // checked for every in-bounds index. The body must be a pure function of
  // that index, so no assumptions may be introduced while evaluating it.
  private callback(e: Extract<Expr, { kind: 'iterate' }>, env: Env, path: Bool) {
    const array = this.array(e.name, env);
    if (!array) throw new Unsupported(e.loc, 'Expected an array binding');
    if (this.quantifierDepth >= 8 || ++this.quantifiers > 64)
      throw new Unsupported(e.loc, 'Quantifier budget exceeded');
    this.quantifierDepth++;
    const first = this.queries.length;
    const index = this.ctx.Int.const('bound' + this.fresh++);
    const range = index.ge(0).and(index.lt(array.length));
    const scope = new Map(env).set(e.element, array.read(index));
    if (e.position) scope.set(e.position, { sort: 'number', z: index });
    const body = this.expr(e.body, scope, path.and(range));
    this.quantifierDepth--;
    for (let i = first; i < this.queries.length; i++) {
      if ('assume' in this.queries[i]!) throw new Unsupported(e.loc, 'Impure array callback');
    }
    return { array, index, range, body };
  }

  // The kept elements in order: a strictly increasing map from result
  // positions to source indices that hit every matching index exactly once.
  // This definition has exactly one solution, so it can be assumed outright.
  private filter(e: Extract<Expr, { kind: 'iterate' }>, env: Env, path: Bool): ArrayValue {
    const { array, index, range, body } = this.callback(e, env, path);
    const test = predicate(body, e.body.loc);
    const id = this.fresh++;
    // oxlint-disable-next-line unicorn/no-array-sort
    const intSort = this.ctx.Int.sort();
    const length = this.ctx.Int.const('kept' + id);
    const source = this.ctx.Array.const('keep' + id, intSort, intSort);
    const rank = this.ctx.Array.const('rank' + id, intSort, intSort);
    const k = this.ctx.Int.const('bound' + this.fresh++);
    const at = (i: Arith) => source.select(i);
    const kept = (i: Arith) => this.ctx.substitute(test, [index, i]) as Bool;
    const n = array.length;
    const inside = k.ge(0).and(k.lt(length));
    const facts = [
      length.ge(0),
      length.le(n),
      this.ctx.ForAll(
        [k],
        inside.implies(this.ctx.And(at(k).ge(k), at(k).lt(n), at(k).le(n.sub(length).add(k)), kept(at(k)))),
      ),
      this.ctx.ForAll(
        [k],
        k
          .ge(0)
          .and(k.add(1).lt(length))
          .implies(at(k).lt(at(k.add(1)))),
      ),
      // Completeness, Skolemized: each matching index has a result position.
      this.ctx.ForAll(
        [index],
        range.and(test).implies(
          rank
            .select(index)
            .ge(0)
            .and(rank.select(index).lt(length))
            .and(at(rank.select(index)).eq(index)),
        ),
      ),
      // A consequence of the definition that needs a counting argument.
      length.eq(n).eq(this.ctx.ForAll([index], range.implies(test))),
    ];
    this.queries.push({ assume: this.ctx.And(...facts) });
    return { length, sort: array.sort, read: (i) => array.read(at(i)) };
  }

  // Prove the invariants by induction over the visited prefix: the initial
  // value satisfies them at index 0, and one step at an arbitrary index from
  // an arbitrary accumulator preserves them. Callback obligations are checked
  // in that arbitrary state. The result satisfies them at the array length.
  private reduce(e: Extract<Expr, { kind: 'reduce' }>, env: Env, path: Bool): Term {
    const array = this.array(e.name, env);
    if (!array) throw new Unsupported(e.loc, 'Expected an array binding');
    if (this.quantifierDepth >= 8 || ++this.quantifiers > 64)
      throw new Unsupported(e.loc, 'Quantifier budget exceeded');
    const initial = this.expr(e.init, env, path);
    this.quantifierDepth++;
    const first = this.queries.length;
    const state = (acc: Term, i: Arith) => {
      const scope = new Map(env).set(e.acc, acc);
      if (e.position) scope.set(e.position, { sort: 'number', z: i });
      return scope;
    };
    const establish = (scope: Env, guard: Bool, message: string) => {
      for (const inv of e.invariants) {
        const check = predicate(this.expr(inv, scope, guard), inv.loc);
        this.queries.push({ loc: inv.loc, message, formula: guard.and(check.not()) });
        guard = guard.and(check);
      }
      return guard;
    };
    const assumed = (scope: Env) =>
      this.ctx.And(...e.invariants.map((inv) => predicate(this.expr(inv, scope, this.ctx.Bool.val(false)), inv.loc)));
    establish(state(initial, this.ctx.Int.val(0)), path, 'Reduce invariant failed on entry');
    const name = 'acc' + this.fresh++;
    const acc = this.symbol(initial.sort, name);
    const index = this.ctx.Int.const('bound' + this.fresh++);
    let step = path.and(index.ge(0)).and(index.lt(array.length));
    if (acc.sort === 'number') step = step.and(safe(acc.z));
    step = step.and(assumed(state(acc, index)));
    const scope = state(acc, index).set(e.element, array.read(index));
    const next = this.expr(e.body, scope, step);
    if (next.sort !== acc.sort) throw new Unsupported(e.loc, 'Incorrect accumulator type');
    establish(state(next, index.add(1)), step, 'Reduce invariant not preserved');
    this.quantifierDepth--;
    for (let i = first; i < this.queries.length; i++) {
      if ('assume' in this.queries[i]!) throw new Unsupported(e.loc, 'Impure reduce callback');
    }
    const final = 'reduced' + this.fresh++;
    const result = this.symbol(initial.sort, final);
    if (!e.invariants.length) this.folds.set(name, { name: e.acc, known: step }).set(final, { name: e.acc });
    const same =
      result.sort === 'number' && initial.sort === 'number'
        ? result.z.eq(initial.z).and(minusZero(result).eq(minusZero(initial)))
        : (result.z as Bool).eq(initial.z as Bool);
    const facts = [array.length.eq(0).implies(same), assumed(state(result, array.length))];
    if (result.sort === 'number') facts.push(safe(result.z));
    this.queries.push({ assume: path.implies(this.ctx.And(...facts)) });
    return result;
  }

  private isArrayExpr(e: Expr) {
    return (
      e.kind === 'array' ||
      e.kind === 'elements' ||
      (e.kind === 'iterate' && (e.method === 'map' || e.method === 'filter')) ||
      (e.kind === 'call' && !!this.functions.find((f) => f.name === e.name)?.arrayResult)
    );
  }

  private arrayValue(e: Expr, env: Env, path: Bool): ArrayValue {
    switch (e.kind) {
      case 'array': {
        const value = this.array(e.name, env);
        if (!value) throw new Unsupported(e.loc, 'Unknown array ' + e.name);
        return value;
      }
      case 'elements': {
        const sort = e.sort.slice(0, -2) as ArrayValue['sort'];
        const values = e.values.map((x) => this.expr(x, env, path));
        const fallback = this.symbol(this.termSort(sort), 'element' + this.fresh++);
        return {
          length: this.ctx.Int.val(values.length),
          sort,
          read: (index) =>
            values.reduceRight((rest, value, i) => select(this.ctx, index.eq(i), value, rest, e.loc), fallback),
        };
      }
      case 'iterate': {
        if (e.method === 'filter') return this.filter(e, env, path);
        if (e.method !== 'map' || !e.sort) break;
        const { array, index, body } = this.callback(e, env, path);
        const sort = e.sort.slice(0, -2) as ArrayValue['sort'];
        if (body.sort !== this.termSort(sort)) throw new Unsupported(e.loc, 'Incorrect map element type');
        // Each element is the callback body at that index. Substitution keeps
        // reads quantifier-free and exact for every in-bounds index.
        return {
          length: array.length,
          sort,
          read: (at) => {
            const replace = <T extends Bool | Arith | FP>(t: T) => this.ctx.substitute(t, [index, at]) as T;
            if (body.sort === 'float64') return fp.floating(replace(body.z));
            if (body.sort === 'boolean') return bool(replace(body.z));
            if (body.sort === 'string' || body.sort === 'object')
              throw new Unsupported(e.loc, `Arrays of ${body.sort}s are unsupported`);
            return {
              sort: body.sort,
              z: replace(body.z),
              negativeZero: body.negativeZero && replace(body.negativeZero),
            };
          },
        };
      }
      case 'call': {
        const { array } = this.call(e, env, path);
        if (array) return array;
      }
    }
    throw new Unsupported(e.loc, 'Expected an array value');
  }

  private call(e: Extract<Expr, { kind: 'call' }>, env: Env, path: Bool): { result: Term; array?: ArrayValue } {
    const { loc } = e;
    const evaluate = (x: Expr) => this.expr(x, env, path);
    const fn = this.functions.find((f) => f.name === e.name);
    if (!fn) throw new Unsupported(loc, 'Unknown function ' + e.name);
    // A contract does not say which fields a method leaves alone, so only its body can stand for it.
    if (fn.heap && !fn.expanded) throw new Unsupported(loc, 'Expected the body of ' + e.name);
    // Evaluate all arguments in caller scope before rebinding array names.
    const caller = this.arrays;
    const arrays: typeof caller = new Map();
    const args = e.args.map((x, i): Term | Coll => {
      const param = fn.params[i];
      if (param && isCollection(param.sort)) {
        // The callee cannot keep the collection, so it reads the current state.
        return env.get((x as Extract<Expr, { kind: 'var' }>).name) as Coll;
      }
      if (!param || !isArray(param.sort)) return evaluate(x);
      const local = x.kind === 'var' ? env.get(x.name) : undefined;
      const value = local?.sort === 'cells' ? this.view(local) : x.kind === 'var' ? caller.get(x.name) : undefined;
      if (!value || value.sort + '[]' !== param.sort) throw new Unsupported(x.loc, 'Incorrect array argument');
      arrays.set(param.name, value);
      return { sort: 'number', z: value.length };
    });
    // Arguments belong to the caller. Only calls in the callee consume
    // another level, even when the callee itself has no postconditions.
    this.callDepth++;
    this.arrays = arrays;
    try {
      if (fn.spec) {
        const statement = fn.body[0];
        if (fn.body.length !== 1 || statement?.kind !== 'return')
          throw new Unsupported(loc, 'Expected a single specification expression');
        const scope: Env = new Map(fn.params.map((p, i) => [p.name, args[i]!]));
        return { result: this.expr(statement.expr, scope, path) };
      }
      if (this.quantifierDepth) throw new Unsupported(loc, 'Expected a specification function');
      const { result, output, array } = this.invoke(fn, args, path, loc, env);
      if (fn.fields) {
        if (!e.bind) throw new Unsupported(loc, 'Expected record binding');
        fn.fields.forEach((field, i) => env.set(e.bind + '.' + field.name, output[i]));
      }
      return { result, array };
    } finally {
      this.callDepth--;
      this.arrays = caller;
    }
  }

  // Create or update a local array. Only statements reach here, so the
  // previous state is never observable through another binding.
  private mutate(e: Expr, env: Env, path: Bool): Cells {
    const { loc } = e;
    const evaluate = (x: Expr) => this.expr(x, env, path);
    if (e.kind === 'fresh') {
      let cells = this.freshCells(e.sort, 'fresh' + this.fresh++, this.ctx.Int.val(e.values.length));
      e.values.forEach((x, i) => (cells = this.write(cells, this.ctx.Int.val(i), evaluate(x))));
      return cells;
    }
    const { name } = e as Extract<Expr, { kind: 'push' | 'store' }>;
    let cells = env.get(name) as Cells;
    if (e.kind === 'push') {
      // JavaScript evaluates every argument before writing any element.
      const values = e.values.map((x) => evaluate(x));
      for (const value of values) {
        this.queries.push({
          loc,
          message: 'Array length may exceed 2^32 - 1',
          formula: path.and(cells.z.ge(maxLength)),
        });
        cells = { ...this.write(cells, cells.z, value), z: cells.z.add(1) };
      }
      return cells;
    }
    const { index, value } = e as Extract<Expr, { kind: 'store' }>;
    const at = evaluate(index).z as Arith;
    const stored = evaluate(value);
    this.queries.push({
      loc,
      message: 'Array index out of bounds',
      formula: path.and(at.lt(0).or(at.ge(cells.z))),
    });
    return this.write(cells, at, stored);
  }

  private update(e: Expr, env: Env, path: Bool): Coll {
    if (e.kind === 'collection') {
      const { key } = collectionParts(e.sort);
      const { coll } = this.freshCollection(e.sort, 'new' + this.fresh++);
      return {
        ...coll,
        z: this.ctx.Int.val(0),
        present: this.ctx.Array.K(this.smtSort(key), this.ctx.Bool.val(false)),
      };
    }
    const update = e as Extract<Expr, { kind: 'update' }>;
    const coll = env.get(update.name) as Coll;
    if (update.method === 'clear') {
      const { key } = collectionParts(coll.type);
      return {
        ...coll,
        z: this.ctx.Int.val(0),
        present: this.ctx.Array.K(this.smtSort(key), this.ctx.Bool.val(false)),
      };
    }
    // JavaScript evaluates the key, then the value, then updates the entry.
    const key = this.key(this.expr(update.key!, env, path));
    const value = update.value && this.expr(update.value, env, path);
    const had = coll.present.select(key as Arith) as Bool;
    if (update.method === 'delete') {
      return {
        ...coll,
        z: coll.z.sub(this.ctx.If(had, 1, 0)),
        present: coll.present.store(key as Arith, this.ctx.Bool.val(false)),
      };
    }
    const z = coll.z.add(this.ctx.If(had, 0, 1));
    // No engine holds 2^53 entries; this bounds the size as it grows.
    this.queries.push({ assume: path.implies(z.le(Number.MAX_SAFE_INTEGER)) });
    const next: Coll = { ...coll, z, present: coll.present.store(key as Arith, this.ctx.Bool.val(true)) };
    if (!value) return next;
    return {
      ...next,
      values: coll.values!.store(key as Arith, value.z as Arith),
      signs: coll.signs?.store(key as Arith, minusZero(value as IntegerTerm)),
    };
  }

  private expr(e: Expr, env: Env, path: Bool): Term {
    const { loc } = e;
    if (--this.remaining < 0) throw new Unsupported(loc, 'Inlining budget exceeded');
    const evaluate = (x: Expr, guard = path) => this.expr(x, env, guard);
    switch (e.kind) {
      case 'literal':
        if (typeof e.value === 'boolean') return bool(this.ctx.Bool.val(e.value));
        if (typeof e.value === 'string') return { sort: 'string', z: stringLiteral(this.ctx, e.value) };
        if (typeof e.value === 'bigint') return { sort: 'bigint', z: this.ctx.Int.val(e.value) };
        if (e.floating) return fp.floating(this.ctx.Float.val(e.value, this.ctx.Float.sort64()));
        if (!Number.isSafeInteger(e.value)) throw new Unsupported(loc, 'Expected a safe integer literal');
        return { sort: 'number', z: this.ctx.Int.val(e.value) };
      case 'convert': {
        const source = evaluate(e.operand);
        if (source.sort !== 'number' && source.sort !== 'float64')
          throw new Unsupported(loc, 'Expected a numeric conversion');
        // Keep the integer term for safe-integer guards, division and round
        // trips. Apply unary minus in binary64 to preserve the sign of zero.
        if (source.sort === 'number' && e.target === 'float64') {
          const { operand } = e;
          const minus = operand.kind === 'unary' && operand.op === '-';
          const arg = minus ? operand.operand : operand;
          if (arg.kind === 'literal' && typeof arg.value === 'number') {
            const z = this.ctx.Float.val(arg.value, this.ctx.Float.sort64());
            return { ...fp.floating(minus ? z.neg() : z), integer: source };
          }
        }
        const value =
          source.sort === 'float64' ? source.z : (source.original ?? fp.promote(source.z, source.negativeZero));
        if (e.target === 'number') {
          if (source.sort === 'float64' && source.integer) return source.integer;
          const product = source.sort === 'float64' && !this.quantifierDepth ? source.floorProduct : undefined;
          const guard =
            product &&
            product.factor.z.ge(0).and(product.factor.z.le(1)).and(safe(product.bound.z)).and(product.bound.z.ge(0));
          let projected = this.project(value);
          if (product && guard) {
            // RNE multiplication is monotone: 0 <= t <= 1 and a safe
            // nonnegative integer n imply 0 <= floor(t*n) <= n. The fresh
            // integer over-approximates that result; all other inputs retain
            // the exact floating-point projection and conversion check.
            const abstract = this.ctx.Int.const('#floorProduct' + this.fresh++);
            this.queries.push({
              assume: path.and(guard).implies(
                abstract
                  .ge(0)
                  .and(abstract.le(product.bound.z))
                  .and(product.factor.z.isZero().or(product.bound.z.eq(0)).implies(abstract.eq(0))),
              ),
            });
            projected = this.ctx.If(guard, abstract, projected);
          }
          this.queries.push({
            loc,
            message: e.message ?? 'Conversion to int requires a safe integer',
            formula: path
              .and(guard ? guard.not() : this.ctx.Bool.val(true))
              .and(fp.classify('isSafeInteger', fp.floating(value)).not()),
          });
          return {
            sort: 'number',
            original: value,
            z: projected,
            negativeZero: value.isZero().and(value.isNegative()),
          };
        }
        if (e.target === 'float32') {
          this.queries.push({
            loc,
            message: 'Conversion to float32 loses precision. Use Math.fround',
            formula: path.and(value.neq(fp.fround(value))),
          });
        }
        // Conversion preserves the JS value. Retain the original term so
        // round trips never need to invert a symbolic FP conversion.
        return source.sort === 'float64' ? source : { ...fp.floating(value), integer: source };
      }
      case 'var': {
        this.guard(e, env, path);
        const value = env.get(e.name);
        if (!value || value.sort === 'cells' || value.sort === 'collection' || value.sort === 'field')
          throw new Unsupported(loc, 'Unknown variable ' + e.name);
        return value;
      }
      case 'null':
        if (!this.heap) throw new Unsupported(loc, 'Expected a method');
        return this.heap.null;
      case 'field': {
        const object = this.object(e.object, env, path);
        const map = e.entry ? this.heap!.entry.get(e.field) : (env.get('.' + e.field) as Fields | undefined);
        if (!map) throw new Unsupported(loc, 'Unknown field ' + e.field);
        return map.read(object);
      }
      case 'length':
      case 'index': {
        const a = this.array(e.name, env);
        if (!a) throw new Unsupported(loc, 'Expected array parameter');
        if (e.kind === 'length') return { sort: 'number', z: a.length };
        const index = evaluate(e.index);
        if (index.sort !== 'number') throw new Unsupported(loc, 'Expected number index');
        if (!this.quantifierDepth && this.inputs.has(a)) this.reads.push({ array: a, index: index.z, path });
        this.queries.push({
          loc,
          message: 'Array index out of bounds',
          formula: path.and(index.z.lt(0).or(index.z.ge(a.length))),
        });
        return a.read(index.z);
      }
      case 'quantifier': {
        if (this.quantifierDepth >= 8 || ++this.quantifiers > 64)
          throw new Unsupported(loc, 'Quantifier budget exceeded');
        this.quantifierDepth++;
        const first = this.queries.length;
        const lower = evaluate(e.lower);
        const upper = evaluate(e.upper);
        if (lower.sort !== 'number' || upper.sort !== 'number')
          throw new Unsupported(loc, 'Expected safe integer bounds');
        const index = this.ctx.Int.const('bound' + this.fresh++);
        const range = index.ge(lower.z).and(index.lt(upper.z));
        // The runtime starts at lower, preserving -0. Incrementing -1
        // instead reaches +0, so only the initial index can carry the sign.
        const scope = new Map(env).set(e.name, {
          sort: 'number',
          z: index,
          negativeZero: lower.negativeZero?.and(index.eq(lower.z)),
        });
        // Definedness queries use an arbitrary free index, even for exists.
        // Bind it only in the predicate, never in the enclosing path.
        const body = predicate(this.expr(e.body, scope, path.and(range)), e.body.loc);
        this.quantifierDepth--;
        for (let i = first; i < this.queries.length; i++) {
          if ('assume' in this.queries[i]!) throw new Unsupported(loc, 'Impure quantified expression');
        }
        return bool(
          e.op === 'forall' ? this.ctx.ForAll([index], range.implies(body)) : this.ctx.Exists([index], range.and(body)),
        );
      }
      case 'unary': {
        const v = evaluate(e.operand);
        if (e.op === '!') {
          const { yes, no, exact } = apart(v);
          return bool(predicate(v, loc).not(), (yes || no) && { yes: no, no: yes, exact });
        }
        if (v.sort === 'float64') {
          if (e.op === '-') return fp.floating(v.z.neg());
          throw new Unsupported(loc, 'Expected numeric negation');
        }
        if (e.op === '-' && (v.sort === 'number' || v.sort === 'bigint'))
          return {
            sort: v.sort,
            z: v.z.neg(),
            negativeZero: v.sort === 'number' ? v.z.eq(0).and(minusZero(v).not()) : undefined,
          };
        throw new Unsupported(loc, 'Unsupported unary operation ' + e.op);
      }
      case 'binary': {
        const a = evaluate(e.left);
        if (e.op === '||' && a.sort === 'float64') {
          const fallback = a.z.isZero().or(fp.classify('isNaN', a));
          return select(this.ctx, fallback, evaluate(e.right, path.and(fallback)), a, loc);
        }
        if (e.op === '&&' || e.op === '||') {
          const left = predicate(a, loc);
          const side = e.op === '&&' ? 'yes' : 'no';
          const known = apart(a)[side];
          const other = this.within(known, () => evaluate(e.right, path.and(e.op === '&&' ? left : left.not())));
          let right = predicate(other, loc);
          // In a guarded property (t !== 0 || ...), the second operand can
          // use the known value of t. Keep the original guard on all paths.
          const guard = e.left;
          if (guard.kind === 'binary' && guard.op === (e.op === '||' ? '!==' : '===') && guard.left.kind === 'var') {
            const term = env.get(guard.left.name);
            const value = floatingLiteral(guard.right);
            if (term?.sort === 'float64' && (value === 0 || value === 1)) right = fp.specialize(right, term.z, value);
          }
          const both = [...(known ?? []), ...(apart(other)[side] ?? [])];
          return bool(e.op === '&&' ? left.and(right) : left.or(right), both.length ? { [side]: both } : undefined);
        }
        const b = evaluate(e.right);
        if (a.sort !== b.sort) throw new Unsupported(loc, 'Mismatched operand types');
        if (a.sort === 'string' && b.sort === 'string') {
          // Code-unit lexicographic order (IsLessThan, ECMA-262 §7.2.13) is
          // str.< over the BMP alphabet.
          switch (e.op) {
            case '===':
              return bool(a.z.eq(b.z));
            case '!==':
              return bool(a.z.neq(b.z));
            case '<':
              return bool(a.z.lt(b.z));
            case '<=':
              return bool(a.z.le(b.z));
            case '>':
              return bool(b.z.lt(a.z));
            case '>=':
              return bool(b.z.le(a.z));
            case '+':
              return this.concat(a.z.concat(b.z), path);
          }
        }
        if (a.sort === 'float64' || b.sort === 'float64') {
          if (a.sort !== 'float64' || b.sort !== 'float64') throw new Unsupported(loc, 'Expected two floats');
          // Promotion is exact for safe integers. Keep quantified Object.is
          // checks in integer arithmetic instead of bit-blasting both casts.
          // A widened safe integer (for example a string length), a scaled one
          // or a safe-integer literal compares exactly as an integer. This
          // avoids a symbolic integer-to-binary64 conversion.
          if (a.integer || b.integer || a.scaled || b.scaled) {
            const exact = (t: fp.FloatTerm, x: Expr): [IntegerTerm, number] | undefined => {
              if (t.integer) return [t.integer, 0];
              if (t.scaled) return [t.scaled.base, t.scaled.exponent];
              const value = floatingLiteral(x);
              if (e.op !== 'is' && value !== undefined && Number.isSafeInteger(value))
                return [{ sort: 'number', z: this.ctx.Int.val(value) }, 0];
            };
            const left = exact(a, e.left);
            const right = exact(b, e.right);
            if (left && right) {
              const shift = Math.min(left[1], right[1]);
              const lift = ([t, k]: [IntegerTerm, number]) => (k === shift ? t.z : t.z.mul(2n ** BigInt(k - shift)));
              const comparison = compareIntegers(e.op === 'is' ? '===' : e.op, lift(left), lift(right));
              if (comparison && e.op === 'is') return bool(comparison.and(minusZero(left[0]).eq(minusZero(right[0]))));
              if (comparison) return bool(comparison);
            }
          }
          // Structural equality lets the solver propagate literal inputs.
          // Strict equality admits either signed zero and never matches NaN.
          if ((e.op === '===' || e.op === '!==') && e.right.kind === 'literal' && e.right.floating) {
            const equal = Number.isNaN(e.right.value)
              ? this.ctx.Bool.val(false)
              : e.right.value === 0
                ? a.z.isZero()
                : a.z.eq(b.z);
            return bool(e.op === '===' ? equal : equal.not());
          }
          // Avoid bit-blasting a complete binary64 product for a sign check.
          if (e.op === '<=' || e.op === '>=') {
            const [lower, upper] = e.op === '<=' ? [a, b] : [b, a];
            const one = this.ctx.Float.val(1, this.ctx.Float.sort64());
            if (upper.nonnegativeOrNaN && lower.z.eqIdentity(this.ctx.Float.zero(this.ctx.Float.sort64())))
              return bool(fp.classify('isNaN', upper).not());
            if (lower.atMostOneOrNaN && upper.z.eqIdentity(one)) return bool(fp.classify('isNaN', lower).not());
            if (upper.atLeastMinusOneOrNaN && lower.z.eqIdentity(one.neg()))
              return bool(fp.classify('isNaN', upper).not());
          }
          const rounded = fp.compare(e.op, a.z, b.z);
          if (rounded) {
            const unit = fp.unitImplies(e.op, a, b);
            const test = unit ? unit.or(rounded) : rounded;
            if (e.op === '===' || e.op === 'is') this.equalities.push({ op: e.op, left: a.z, right: b.z, test });
            if (unit) this.unitTests.push([rounded, this.ctx.Bool.const('#rounded' + this.unitTests.length)]);
            // In the safe-integer case use the same projection as a later
            // narrowing. This keeps index and range proofs in integer arithmetic.
            if (e.op !== 'is' && !!a.integer !== !!b.integer) {
              const x = a.integer ? b : a;
              if (!this.checkedIntegers.has(x.z.id())) return bool(test);
              const left = a.integer?.z ?? this.project(a.z);
              const right = b.integer?.z ?? this.project(b.z);
              const exact = compareIntegers(e.op, left, right);
              if (exact) return bool(this.ctx.If(fp.classify('isSafeInteger', x), exact, test));
            }
            return bool(test);
          }
          const result = fp.arithmetic(this.ctx, e.op, a, b);
          const quotient = e.op === '/' &&
            a.integer &&
            b.integer && { quotient: { dividend: a.integer, divisor: b.integer } };
          if (result && (e.op === '*' || e.op === '/')) {
            const scaled =
              fp.scale(e.op, a, floatingLiteral(e.right), result) ??
              (e.op === '*' ? fp.scale(e.op, b, floatingLiteral(e.left), result) : undefined);
            if (scaled) return { ...scaled, ...quotient };
          }
          if (result && e.op === '/' && a.integer && b.integer) {
            // The largest finite quotient of two safe integers has magnitude
            // at most MAX_SAFE_INTEGER. A zero divisor is the only exception.
            result.finiteCondition = b.integer.z.neq(0);
            result.nanCondition = a.integer.z.eq(0).and(b.integer.z.eq(0));
          }
          if (result && e.op === '*') {
            if (b.integer) result.product = { factor: a, bound: b.integer };
            else if (a.integer) result.product = { factor: b, bound: a.integer };
          }
          if (result) return { ...result, ...quotient, scaledUnit: fp.scaleUnit(e.op, a, b) };
          throw new Unsupported(loc, 'Unsupported floating-point operation ' + e.op);
        }
        if (a.sort === 'object' && b.sort === 'object' && this.heap) {
          const pairs = [this.heap.pair(a, b)];
          if (e.op === '===') return bool(a.z.eq(b.z), { no: pairs, exact: true });
          if (e.op === '!==') return bool(a.z.neq(b.z), { yes: pairs, exact: true });
        }
        if (e.op === '===') return bool(a.z.eq(b.z));
        if (e.op === '!==') return bool(a.z.neq(b.z));
        if (a.sort === 'boolean' || b.sort === 'boolean' || a.sort === 'string' || b.sort === 'string')
          throw new Unsupported(loc, 'Expected integers');
        if (a.sort === 'object' || b.sort === 'object') throw new Unsupported(loc, 'Objects support only === and !==');
        const comparison = compareIntegers(e.op, a.z, b.z);
        if (comparison) return bool(comparison);
        switch (e.op) {
          case '+':
            return this.arithmetic(
              a.sort,
              a.z.add(b.z),
              path,
              loc,
              a.sort === 'number' ? minusZero(a).and(minusZero(b)) : undefined,
            );
          case '-':
            return this.arithmetic(
              a.sort,
              a.z.sub(b.z),
              path,
              loc,
              a.sort === 'number' ? minusZero(a).and(b.z.eq(0)).and(minusZero(b).not()) : undefined,
            );
          case '*':
            return this.arithmetic(
              a.sort,
              a.z.mul(b.z),
              path,
              loc,
              a.sort === 'number'
                ? a.z
                    .eq(0)
                    .or(b.z.eq(0))
                    .and(signed(a).xor(signed(b)))
                : undefined,
            );
          case '&': {
            // ToInt32 preserves the low 32 bits; the allowed mask excludes the sign bit.
            const mask = Number((e.right as { value: number }).value);
            const word = a.z.mod(2 ** 32);
            if (Number.isInteger(Math.log2(mask + 1))) return { sort: 'number', z: word.mod(mask + 1) };
            let z: Arith = this.ctx.Int.val(0);
            for (let bit = 0; bit < 31; bit++) {
              const power = 2 ** bit;
              if (Math.floor(mask / power) % 2 === 1) z = z.add(word.div(power).mod(2).mul(power));
            }
            return { sort: 'number', z };
          }
          case '>>':
          case '>>>': {
            // The frontend requires a literal count; JavaScript uses its low five bits.
            const shift = 2 ** (Number((e.right as { value: number }).value) & 31);
            const word = a.z.mod(2 ** 32);
            const value = e.op === '>>>' ? word : this.ctx.If(word.ge(2 ** 31), word.sub(2 ** 32), word);
            return { sort: 'number', z: value.div(shift) };
          }
          case '/':
          case '%': {
            if (
              a.sort === 'number' &&
              e.op === '%' &&
              e.right.kind === 'literal' &&
              typeof e.right.value === 'number' &&
              e.right.value > 0
            ) {
              const divisor = e.right.value;
              const z = this.ctx.If(a.z.lt(0), a.z.neg().mod(divisor).neg(), a.z.mod(divisor));
              return { sort: 'number', z, negativeZero: z.eq(0).and(signed(a)) };
            }
            if (a.sort === 'number' && e.op === '%') {
              this.queries.push({ loc, message: 'Division by zero', formula: path.and(b.z.eq(0)) });
              const abs = (x: Arith) => this.ctx.If(x.lt(0), x.neg(), x);
              const magnitude = abs(a.z).mod(abs(b.z));
              const z = this.ctx.If(a.z.lt(0), magnitude.neg(), magnitude);
              return { sort: 'number', z, negativeZero: z.eq(0).and(signed(a)) };
            }
            if (a.sort !== 'bigint') throw new Unsupported(loc, 'Expected bigint division');
            this.queries.push({ loc, message: 'Division by zero', formula: path.and(b.z.eq(0)) });
            // SMT integer division rounds differently from JS for negatives.
            const abs = (x: Arith) => this.ctx.If(x.lt(0), x.neg(), x);
            const mag = abs(a.z).div(abs(b.z));
            const quotient = this.ctx.If(a.z.lt(0).xor(b.z.lt(0)), mag.neg(), mag);
            return { sort: 'bigint', z: e.op === '/' ? quotient : a.z.sub(quotient.mul(b.z)) };
          }
          default:
            throw new Unsupported(loc, 'Unsupported operator ' + e.op);
        }
      }
      case 'conditional': {
        const value = evaluate(e.test);
        const test = predicate(value, loc);
        const yes = this.within(apart(value).yes, () => evaluate(e.yes, path.and(test)));
        const no = this.within(apart(value).no, () => evaluate(e.else, path.and(test.not())));
        return select(this.ctx, test, yes, no, loc);
      }
      case 'binding': {
        const value = evaluate(e.value);
        const scope = new Map(env).set(e.name, value);
        if (!e.check) return this.expr(e.body, scope, path);
        const test = predicate(this.expr(e.check.expr, scope, path), e.loc);
        this.queries.push({
          loc,
          message: 'Type invariant failed: ' + e.check.refinement,
          formula: path.and(test.not()),
        });
        return this.expr(e.body, scope, path.and(test));
      }
      case 'math': {
        // Classification never coerces its argument. Evaluate it even when
        // its static sort determines the answer, to check intermediate safety.
        if (['isNaN', 'isFinite', 'isInteger', 'isSafeInteger'].includes(e.method)) {
          const value = evaluate(e.args[0]);
          if (value.sort === 'float64') {
            if (e.method === 'isSafeInteger') this.checkedIntegers.add(value.z.id());
            return bool(fp.classify(e.method, value));
          }
          return bool(this.ctx.Bool.val(value.sort === 'number' && e.method !== 'isNaN'));
        }
        const quotient = e.args[0];
        if (e.quotient && quotient) {
          let a: Term | undefined;
          let b: Term | undefined;
          if (quotient.kind === 'binary') {
            a = evaluate(quotient.left);
            b = evaluate(quotient.right);
          } else {
            // The term of a constant keeps the operands it was computed from.
            const value = evaluate(quotient);
            if (value.sort === 'float64') ({ dividend: a, divisor: b } = value.quotient ?? {});
          }
          if (a?.sort !== 'number' || b?.sort !== 'number') throw new Unsupported(loc, 'Expected safe integers');
          if (e.method === 'round') {
            const divisor = this.ctx.isIntVal(b.z) ? Number(b.z.value()) : NaN;
            if (!(divisor > 0) || 2 ** Math.round(Math.log2(divisor)) !== divisor)
              throw new Unsupported(loc, 'Math.round of an integer quotient requires a power-of-two divisor');
          }
          this.queries.push({ loc: quotient.loc, message: 'Division by zero', formula: path.and(b.z.eq(0)) });
          return integerQuotient(this.ctx, e.method, a, b);
        }
        const terms = e.args.map((arg) => evaluate(arg));
        if (terms[0]?.sort === 'float64') {
          const args = terms.map((term) => {
            if (term.sort !== 'float64') throw new Unsupported(loc, 'Expected binary64 operands');
            return term.z;
          });
          if (errorChecks.includes(e.method)) {
            const budget = floatingLiteral(e.args.at(-1)!);
            if (budget === undefined) throw new Unsupported(loc, 'Expected literal error budget');
            return bool(fp.withinError(e.method, args, budget));
          }
          if (e.method === 'sqrt') {
            if (this.heap) this.hasExpensiveMath = true;
            return fp.sqrt(terms[0]);
          }
          if (fp.trigArity(e.method)) {
            this.fresh++;
            return fp.trig(this.ctx, e.method, args);
          }
          if (e.method === 'fround' && terms[0].binary32) return terms[0];
          const value = e.method === 'fround' ? fp.fround(args[0]) : fp.math(this.ctx, e.method, args);
          if (e.method === 'fround' && value) return { ...fp.floating(value), binary32: true };
          if (!value) throw new Unsupported(loc, 'Unsupported float64 Math.' + e.method);
          // Extrema select an input unless any argument is NaN.
          if (e.method === 'min' || e.method === 'max') {
            const inputs = terms as fp.FloatTerm[];
            return {
              ...fp.floating(value),
              ...fp.unitBounds(this.ctx, e.method, inputs),
              nanCondition: this.ctx.Or(...inputs.map((t) => fp.classify('isNaN', t))),
            };
          }
          if (e.method === 'abs')
            return {
              ...fp.floating(value),
              nonnegativeOrNaN: true,
              atLeastMinusOneOrNaN: true,
              atMostOneOrNaN: terms[0].atLeastMinusOneOrNaN && terms[0].atMostOneOrNaN,
              nanCondition: fp.classify('isNaN', terms[0]),
            };
          const result: fp.FloatTerm = {
            ...fp.floating(value),
            scaledUnit: fp.roundUnit(e.method as 'floor' | 'ceil' | 'trunc' | 'round' | 'sign', terms[0]),
          };
          if (e.method === 'floor' && terms[0].product) result.floorProduct = terms[0].product;
          return result;
        }
        const integers = terms.map((term) => {
          if (term.sort !== 'number') throw new Unsupported(loc, 'Expected safe integers');
          return term;
        });
        const args = integers.map((term) => term.z);
        const [a, b] = args;
        const choose = this.ctx.If;
        let z: Arith;
        switch (e.method) {
          case 'abs':
            z = choose(a.lt(0), a.neg(), a);
            break;
          case 'min':
            z = args.reduce((x, y) => choose(x.lt(y), x, y));
            break;
          case 'max':
            z = args.reduce((x, y) => choose(x.gt(y), x, y));
            break;
          case 'imul':
            // Shift before taking the modulus to produce a signed 32-bit result.
            z = a
              .mul(b)
              .add(2 ** 31)
              .mod(2 ** 32)
              .sub(2 ** 31);
            break;
          case 'clz32': {
            const bits = a.mod(2 ** 32);
            z = this.ctx.Int.val(32);
            for (let i = 0; i < 32; i++) z = choose(bits.ge(2 ** i), this.ctx.Int.val(31 - i), z);
            break;
          }
          case 'sign':
            z = choose(a.lt(0), this.ctx.Int.val(-1), choose(a.gt(0), this.ctx.Int.val(1), this.ctx.Int.val(0)));
            break;
          case 'floor':
          case 'ceil':
          case 'trunc':
          case 'round':
            z = a;
            break;
          default:
            throw new Unsupported(loc, 'Unknown Math intrinsic');
        }
        let negativeZero: Bool | undefined;
        if (['sign', 'floor', 'ceil', 'trunc', 'round'].includes(e.method)) negativeZero = integers[0].negativeZero;
        if (e.method === 'min' || e.method === 'max') {
          const signs = integers.map(signed);
          negativeZero = z.eq(0).and(e.method === 'min' ? this.ctx.Or(...signs) : this.ctx.And(...signs));
        }
        return { sort: 'number', z, negativeZero };
      }
      case 'string': {
        // The frontend fixes each argument to a string or a safe integer.
        const args = e.args.map((x) => evaluate(x) as StringTerm | { sort: 'number'; z: Arith });
        if (e.regex)
          return { sort: 'boolean', z: this.ctx.InRe(args[0]!.z as Seq, regexTerm(this.ctx, parseRegex(e.regex))) };
        const result = stringOperation(this.ctx, e.method, args, (message, violation) =>
          this.queries.push({ loc, message, formula: path.and(violation) }),
        );
        return result.sort === 'string' && e.method === 'replace' ? this.concat(result.z, path) : result;
      }
      case 'external': {
        const result = this.external(e, env, path);
        if (!result) throw new Unsupported(loc, 'Expected a non-void external method');
        return result;
      }
      case 'read': {
        this.guard(e, env, path);
        const length = env.get(e.name + '.' + (e.spec.lengthField ?? 'length'));
        const offset = evaluate(e.offset);
        const endian = e.littleEndian && predicate(evaluate(e.littleEndian), e.littleEndian.loc);
        if (length?.sort !== 'number' || offset.sort !== 'number')
          throw new Unsupported(loc, 'Expected numeric offset and length');
        this.queries.push({
          loc,
          message: 'Read out of bounds: ' + e.method,
          formula: path.and(offset.z.lt(0).or(offset.z.add(e.spec.width).gt(length.z))),
        });
        if (e.method === 'indexed read') {
          return { sort: 'number', z: this.cell(e.name, offset.z, e.spec.min, e.spec.max) };
        }
        if (e.spec.encoding) {
          return { sort: 'number', z: decode(this.ctx, e.spec, offset.z, endian, (i) => this.cell(e.name, i, 0, 255)) };
        }
        const result = this.ctx.Int.const('read' + this.fresh++);
        this.queries.push({
          source: { kind: 'read', name: e.name + '.' + e.method },
          assume: path.implies(result.ge(e.spec.min).and(result.le(e.spec.max))),
        });
        return { sort: 'number', z: result };
      }
      case 'increase': {
        const input = evaluate(e.operand);
        if (input.sort !== 'bigint') throw new Unsupported(loc, 'Expected bigint callback input');
        // Each invocation can make a different jump. Even inlining the helper
        // must not specialize it to the concrete function supplied by a caller.
        const z = this.ctx.Int.const('increase' + this.fresh++);
        this.queries.push({
          source: { kind: 'callback', name: 'IncreasingBigInt' },
          assume: path.implies(z.gt(input.z)),
        });
        return { sort: 'bigint', z };
      }
      case 'call': {
        const { result, array } = this.call(e, env, path);
        if (array) throw new Unsupported(loc, 'Bind an array result directly to a const or return it');
        return result;
      }
      case 'iterate': {
        if (e.method === 'map' || e.method === 'filter')
          throw new Unsupported(loc, 'Bind an array result directly to a const or return it');
        const { array, index, range, body } = this.callback(e, env, path);
        const test = predicate(body, e.body.loc);
        if (e.method === 'every') return bool(this.ctx.ForAll([index], range.implies(test)));
        if (e.method === 'some') return bool(this.ctx.Exists([index], range.and(test)));
        // findIndex: the least matching index, or -1. This definition has
        // exactly one solution for every array, so it can be assumed outright.
        const found = this.ctx.Int.const('found' + this.fresh++);
        const missing = found.eq(-1).and(this.ctx.ForAll([index], range.implies(test.not())));
        const first = found
          .ge(0)
          .and(found.lt(array.length))
          .and(
            this.ctx.ForAll(
              [index],
              index
                .ge(0)
                .and(index.le(found))
                .implies(test.eq(index.eq(found))),
            ),
          );
        this.queries.push({ assume: missing.or(first) });
        return { sort: 'number', z: found };
      }
      case 'reduce':
        return this.reduce(e, env, path);
      case 'array':
      case 'elements':
        throw new Unsupported(loc, 'Arrays support only .length and indexed reads');
      case 'size':
        return { sort: 'number', z: (env.get(e.name) as Coll).z };
      case 'has': {
        const coll = env.get(e.name) as Coll;
        return bool(coll.present.select(this.key(evaluate(e.key)) as Arith) as Bool);
      }
      case 'get': {
        const coll = env.get(e.name) as Coll;
        const key = this.key(evaluate(e.key));
        const present = coll.present.select(key as Arith) as Bool;
        const value = this.stored(coll, key);
        if (!e.fallback) {
          this.queries.push({ loc, message: 'Map key may be missing', formula: path.and(present.not()) });
          return value;
        }
        // `??` evaluates the fallback only for a missing key.
        return select(this.ctx, present, value, evaluate(e.fallback, path.and(present.not())), loc);
      }
      // Local array and collection updates are statements, handled by `block`.
      default:
        throw new Unsupported(loc, 'Expected a local array statement');
    }
  }

  private loop(stmt: Loop, env: Env, path: Bool, exits: Exit[]): Bool {
    const { test, body, decreases, invariants, inferred } = stmt;
    let candidates = (stmt.candidates ?? []).filter((c) => !this.dropped.has(c));
    // Tag every obligation a candidate raises. In a Houdini round an
    // unsupported candidate is refuted, which forces another round. Candidates
    // spend their own quantifier and inlining budget, never the user's.
    const guessing = (inv: Expr, run: () => void) => {
      const start = this.queries.length;
      const { quantifiers, quantifierDepth, remaining } = this;
      try {
        run();
        this.guessed.quantifiers += this.quantifiers - quantifiers;
        this.guessed.nodes += remaining - this.remaining;
        if (this.houdini && (this.guessed.quantifiers > 64 || this.guessed.nodes > 10_000))
          throw new Unsupported(inv.loc, 'Candidate budget exceeded');
        for (let k = start; k < this.queries.length; k++) {
          const q = this.queries[k]!;
          if (!('assume' in q)) q.candidate = [inv, stmt];
        }
      } catch (error) {
        if (!(this.houdini && error instanceof Unsupported)) throw error;
        this.queries.length = start;
        this.quantifierDepth = quantifierDepth;
        this.refuted.set(inv, stmt);
        candidates = candidates.filter((c) => c !== inv);
      } finally {
        this.quantifiers = quantifiers;
        this.remaining = remaining;
      }
    };
    // Only publish inferred expressions in evidence for a completely verified function.
    // Failure, unknown and certificate paths all use the annotation request.
    const clause = (key: keyof typeof inferred, message: string) =>
      inferred[key]
        ? {
            message:
              'Supply an explicit loop ' +
              (key === 'invariant' ? 'invariant' : 'decreases clause') +
              ' (' +
              message +
              ')',
            suggestion: message + ' (inferred ' + inferred[key] + ')',
          }
        : { message };
    const establish = (scope: Env, guard: Bool, message: string, loc?: Location) => {
      for (const inv of invariants) {
        const check = predicate(this.expr(inv, scope, guard), inv.loc);
        this.queries.push({
          loc: loc ?? inv.loc,
          ...clause('invariant', message),
          formula: guard.and(check.not()),
        });
        guard = guard.and(check);
      }
      for (const inv of candidates)
        guessing(inv, () => {
          const check = predicate(this.expr(inv, scope, guard), inv.loc);
          this.queries.push({
            loc: loc ?? inv.loc,
            message,
            suggestion: message + ' (inferred candidate)',
            formula: guard.and(check.not()),
          });
          guard = guard.and(check);
        });
    };
    establish(env, path, 'Loop invariant failed on entry');

    // Forget exactly the outer locals that could change during any iteration.
    // Preserve the entry path, which constrains inputs and unchanged locals.
    const modified = new Set<string>();
    const visit = (items: Stmt[]) => {
      for (const item of items) {
        if (item.kind === 'assign') modified.add(item.name);
        if (item.kind === 'while') visit(item.body);
        if (item.kind === 'if') {
          visit(item.yes);
          visit(item.else);
        }
      }
    };
    visit(body);
    for (const name of modified) {
      const old = env.get(name);
      if (!old || old.sort === 'field') continue;
      const symbol = 'loop' + this.fresh++;
      if (old.sort === 'collection') {
        const { coll, facts } = this.freshCollection(old.type, symbol);
        path = path.and(facts);
        env.set(name, coll);
        continue;
      }
      if (old.sort === 'cells') {
        const cells = this.freshCells(old.elem, symbol, this.ctx.Int.const(symbol));
        path = path.and(cells.z.ge(0)).and(cells.z.le(maxLength));
        env.set(name, cells);
        continue;
      }
      const fresh = this.symbol(old.sort, symbol);
      if (fresh.sort === 'number') path = path.and(safe(fresh.z));
      path = bounded(fresh, path);
      env.set(name, fresh);
    }
    const start = [...modified].flatMap((name) => {
      const value = env.get(name);
      // ponytail: mutable local arrays are not printed.
      return value && value.sort !== 'cells' ? [[name + ' (iteration start)', value] as [string, Term]] : [];
    });
    const first = this.queries.length;
    for (const inv of invariants) {
      // Definedness of the invariant is proved on entry and after the body.
      // Avoid requiring it to be defined on arbitrary non-invariant states.
      path = path.and(predicate(this.expr(inv, env, this.ctx.Bool.val(false)), inv.loc));
    }
    for (const inv of candidates)
      guessing(inv, () => (path = path.and(predicate(this.expr(inv, env, this.ctx.Bool.val(false)), inv.loc))));
    const condition = predicate(this.expr(test, env, path), test.loc);
    const running = path.and(condition);
    const before = this.expr(decreases, env, running);
    if (before.sort !== 'number' && before.sort !== 'bigint')
      throw new Unsupported(decreases.loc, 'Expected integer loop measure');
    this.queries.push({
      loc: decreases.loc,
      ...clause('decreases', 'Loop measure may be negative'),
      formula: running.and(before.z.lt(0)),
    });
    const next = new Map(env);
    // Only back edges (fallthrough and continue) owe preservation and progress.
    // Returns carry their own guard to the function postconditions, even in nested loops.
    const jumps: Jumps = { break: [], continue: [] };
    this.jumps.push(jumps);
    let end: Bool;
    try {
      end = this.block(body, next, running, exits);
    } finally {
      this.jumps.pop();
    }
    const back = (state: Env, guard: Bool, at?: Location) => {
      const suffix = at ? ' at continue' : '';
      const from = this.queries.length;
      establish(state, guard, 'Loop invariant not preserved' + suffix, at);
      const after = this.expr(decreases, state, guard);
      if (after.sort !== before.sort) throw new Unsupported(decreases.loc, 'Inconsistent loop measure');
      this.queries.push({
        loc: at ?? decreases.loc,
        ...clause('decreases', 'Loop measure did not strictly decrease' + suffix),
        formula: guard.and(after.z.ge(before.z)),
      });
      const finish = start.map(([key]): [string, Term] => {
        const name = key.slice(0, key.indexOf(' ('));
        return [name + ' (iteration end)', state.get(name) as Term];
      });
      for (const q of this.queries.slice(from)) if (!('assume' in q)) q.state = [...start, ...finish];
    };
    back(next, end);
    for (const jump of jumps.continue) back(jump.env, jump.path, jump.loc);
    // Inner loops label their own queries first.
    for (const q of this.queries.slice(first)) if (!('assume' in q)) q.state ??= start;
    // A break leaves with its own state. It assumes neither the invariant nor the negated test.
    let exit = path.and(condition.not());
    for (const jump of jumps.break) {
      for (const [name, value] of env) {
        const taken = jump.env.get(name)!;
        if (taken !== value) env.set(name, select(this.ctx, jump.path, taken as Term, value as Term, jump.loc));
      }
      exit = exit.or(jump.path);
    }
    return exit;
  }

  // Only assignments to outer bindings escape a block. Merge them on
  // fallthrough and keep early returns as separate guarded outcomes.
  private block(body: Stmt[], parent: Env, path: Bool, exits: Exit[]): Bool {
    const env = new Map(parent);
    for (const stmt of body) {
      if (stmt.kind === 'if') {
        const value = this.expr(stmt.test, env, path);
        const test = predicate(value, stmt.loc);
        const sides = apart(value);
        const left = new Map(env),
          right = new Map(env);
        const yes = this.within(sides.yes, () => this.block(stmt.yes, left, path.and(test), exits));
        const no = this.within(sides.no, () => this.block(stmt.else, right, path.and(test.not()), exits));
        for (const name of env.keys()) {
          const a = left.get(name)!,
            b = right.get(name)!;
          if (a === b) continue;
          if (a.sort === 'field' && b.sort === 'field') {
            const { sort } = this.heap!.fields.find((field) => '.' + field.name === name)!;
            env.set(name, this.heap!.merge(test, a, b, sort, sides));
          } else env.set(name, select(this.ctx, test, a as Term, b as Term, stmt.loc));
        }
        path = yes.or(no);
        continue;
      }
      if (stmt.kind === 'write') {
        const object = this.object(stmt.object, env, path);
        const key = '.' + stmt.field;
        const value = this.expr(stmt.value, env, path);
        // Evaluating the value can call a method that writes this field.
        const map = env.get(key);
        const field = this.heap!.fields.find(({ name }) => name === stmt.field);
        if (map?.sort !== 'field' || value.sort !== this.termSort(field!.sort))
          throw new Unsupported(stmt.loc, 'Incorrect write of ' + stmt.field);
        env.set(key, this.heap!.write(map, object, value));
        continue;
      }
      if (stmt.kind === 'while') {
        if (this.heap) throw new Unsupported(stmt.loc, 'Loops in methods are unsupported');
        path = this.loop(stmt, env, path, exits);
        continue;
      }
      if (stmt.kind === 'external') {
        this.external(stmt, env, path);
        continue;
      }
      if (stmt.kind === 'break' || stmt.kind === 'continue') {
        this.jumps.at(-1)![stmt.kind].push({ path, env: new Map(env), loc: stmt.loc });
        return this.ctx.Bool.val(false);
      }
      if ((stmt.kind === 'const' || stmt.kind === 'return') && this.isArrayExpr(stmt.expr)) {
        const array = this.arrayValue(stmt.expr, env, path);
        if (stmt.kind === 'const') {
          this.arrays.set(stmt.name, array);
          continue;
        }
        exits.push({ path, result: { sort: 'number', z: array.length }, array });
        return this.ctx.Bool.val(false);
      }
      if ('name' in stmt && ['fresh', 'push', 'store'].includes(stmt.expr.kind)) {
        env.set(stmt.name, this.mutate(stmt.expr, env, path));
        continue;
      }
      if ('name' in stmt && (stmt.expr.kind === 'collection' || stmt.expr.kind === 'update')) {
        env.set(stmt.name, this.update(stmt.expr, env, path));
        continue;
      }
      const known = this.equalities.length;
      const value = this.expr(stmt.expr, env, path);
      if (stmt.kind === 'lemma') continue;
      if (stmt.kind === 'return') {
        exits.push({
          path,
          result: value,
          fields: stmt.fields?.map((x) => this.expr(x, env, path)),
          ...(this.heap && { state: env, apart: this.heap.known }),
        });
        return this.ctx.Bool.val(false);
      }
      if ('name' in stmt) {
        env.set(stmt.name, value);
      } else {
        const test = predicate(value, stmt.loc);
        this.queries.push({
          loc: stmt.loc,
          message: stmt.refinement ? 'Type invariant failed: ' + stmt.refinement : 'Assertion failed',
          formula: path.and(test.not()),
          clause: { test, equalities: this.equalities.slice(known) },
        });
        path = path.and(test);
      }
    }
    for (const name of parent.keys()) parent.set(name, env.get(name)!);
    return path;
  }

  private preconditions(fn: Pick<Fn, 'name' | 'requires'>, env: Env, path: Bool, call?: Location) {
    for (const e of fn.requires) {
      const value = this.expr(e, env, path);
      const test = predicate(value, e.loc);
      if (call) {
        this.queries.push({
          loc: call,
          message: 'Precondition failed calling ' + fn.name,
          formula: path.and(test.not()),
        });
      } else this.heap?.separate(apart(value).yes);
      path = path.and(test);
    }
    return path;
  }

  // A read through a null object throws, and a missing value has no meaning in a proof.
  private guard({ guard = [], loc }: { guard?: Guard; loc: Location }, env: Env, path: Bool) {
    for (const name of guard) {
      const [, value, missing] = /^(.*) !== (null|undefined)$/.exec(name) ?? [];
      this.queries.push({
        loc,
        message: value ? `${value} can be ${missing}` : 'Record payload requires a successful result',
        formula: path.and(predicate(env.get(name) as Term, loc).not()),
      });
    }
  }

  private external(call: ExternalCall, caller: Env, path: Bool): Term | undefined {
    const { spec, receiver, loc } = call;
    this.guard(call, caller, path);
    const env: Env = new Map();
    // Bind actuals once, in caller scope. Receiver fields and backing bytes
    // are stable by the pack contract, even across void commands.
    spec.params.forEach(({ name, sort, optional }, i) => {
      const arg = call.args[i];
      // A clause can read an omitted argument only after it compares it with undefined.
      env.set(name, arg ? this.expr(arg, caller, path) : this.symbol(this.termSort(sort), 'omitted' + this.fresh++));
      if (optional) env.set(name + ' !== undefined', { sort: 'boolean', z: this.ctx.Bool.val(!!arg) });
    });
    for (const field of spec.fields) {
      const value = caller.get(receiver + '.' + field);
      if (!value) throw new Unsupported(loc, 'Unknown receiver field ' + field);
      env.set('this.' + field, value);
    }
    path = this.preconditions(spec, env, path, loc);
    if (spec.sort === 'void') return;
    if (spec.name === 'Math.sqrt' && spec.sort === 'float64' && spec.params.length === 1) {
      this.hasExpensiveMath = true;
      const value = env.get(spec.params[0].name);
      if (value?.sort === 'float64') return fp.sqrt(value);
    }
    const method = spec.name.slice('Math.'.length);
    const abstractTrig =
      spec.name.startsWith('Math.') &&
      spec.sort === 'float64' &&
      spec.params.length > 0 &&
      spec.params.length === fp.trigArity(method) &&
      spec.params.every((p) => p.sort === 'float64');
    if (abstractTrig) this.hasExpensiveMath = true;
    const result = abstractTrig
      ? fp.trig(
          this.ctx,
          method,
          spec.params.map((p) => (env.get(p.name) as fp.FloatTerm).z),
        )
      : this.symbol(this.termSort(spec.sort), 'external' + this.fresh);
    this.fresh++;
    if (result.sort === 'number')
      this.queries.push({ source: { kind: 'external', name: spec.name }, assume: path.implies(safe(result.z)) });
    if (result.sort === 'string')
      this.queries.push({
        source: { kind: 'external', name: spec.name },
        assume: path.implies(bounded(result, this.ctx.Bool.val(true))),
      });
    if (spec.sort === 'float32' && result.sort === 'float64')
      this.queries.push({
        source: { kind: 'external', name: spec.name },
        assume: path.implies(result.z.eq(fp.fround(result.z))),
      });
    env.set('result', result);
    for (const post of spec.ensures) {
      const test = predicate(this.expr(post, env, path), post.loc);
      this.queries.push({ source: { kind: 'external', name: spec.name }, assume: path.implies(test) });
    }
    return result;
  }

  private invoke(
    fn: Fn,
    args: (Term | Coll)[],
    path: Bool,
    call?: Location,
    caller?: Env,
  ): { result: Term; output: Term[]; array?: ArrayValue } {
    const output: Term[] = [];
    let array: ArrayValue | undefined;
    const loc = call ?? fn.loc;
    const entry = path;
    const postScope = (name: string, value: Term) => {
      const scope = new Map(env).set(name, value);
      if (array) this.arrays.set(name, array);
      fn.fields?.forEach((field, i) => scope.set(name + '.' + field.name, output[i]));
      return scope;
    };
    // Even when a summary is available, each internal edge must descend
    // from the caller's entry rank before using the induction hypothesis.
    const group = this.groups.get(fn.name)!;
    const previous = this.measures.get(group);
    if (args.length !== fn.params.length) throw new Unsupported(loc, 'Incorrect argument count');
    const env: Env = new Map();
    fn.params.forEach(({ name, sort }, i) => {
      const arg = args[i]!;
      if (isArray(sort)) return;
      if (!isCollection(sort) && arg.sort !== this.termSort(sort))
        throw new Unsupported(loc, 'Incorrect argument type for ' + name);
      env.set(name, arg);
    });
    for (const field of this.heap?.fields ?? []) {
      const key = '.' + field.name;
      env.set(key, caller?.get(key) ?? this.heap!.entry.get(field.name)!);
    }
    path = this.preconditions(fn, env, path, call);
    if (!call && fn.requires.length) {
      this.queries.push({
        loc,
        message: 'Unsatisfiable preconditions',
        formula: path,
        expectSat: true,
      });
    }
    // Measured functions keep their induction boundary.
    const inline = this.options.inlineCalls && this.callDepth === 1 && !fn.decreases && !fn.lemma && !fn.trusted;
    const summary = call && !fn.spec && (fn.trusted || fn.ensures.length > 0) && !inline;
    if (fn.decreases && (previous || !summary)) {
      const rank = this.expr(fn.decreases, env, path);
      if (rank.sort !== 'number' && rank.sort !== 'bigint')
        throw new Unsupported(fn.decreases.loc, 'Expected integer recursion measure');
      this.queries.push({
        loc: fn.decreases.loc,
        message: 'Function measure may be negative',
        formula: path.and(rank.z.lt(0)),
      });
      if (previous) {
        this.queries.push({
          loc,
          message: 'Recursive call did not strictly decrease',
          formula: path.and(rank.z.ge(previous)),
        });
      } else this.measures.set(group, rank.z);
    }
    // A proven callee, or a smaller legal recursive call by induction,
    // supplies exactly its declared guarantees. Assumptions enter the solver
    // only after the precondition and termination obligations above.
    if (previous || summary) {
      for (const field of fn.fields ?? []) {
        const term = this.symbol(this.termSort(field.sort), 'field' + this.fresh++);
        if (term.sort === 'number') this.queries.push({ assume: path.implies(safe(term.z)) });
        if (field.sort === 'float32' && term.sort === 'float64')
          this.queries.push({ assume: path.implies(term.z.eq(fp.fround(term.z))) });
        output.push(term);
      }
      const symbol = 'result' + this.fresh++;
      const result = this.symbol(this.termSort(fn.sort), symbol);
      if (fn.arrayResult && result.sort === 'number') {
        array = this.freshArray(fn.arrayResult, symbol, result.z);
        this.queries.push({ assume: result.z.ge(0).and(result.z.le(0xffffffff)) });
      }
      if (fn.sort === 'float32' && result.sort === 'float64')
        this.queries.push({
          source: { kind: 'callee', name: fn.name },
          assume: path.implies(result.z.eq(fp.fround(result.z))),
        });
      if (result.sort === 'number')
        this.queries.push({ source: { kind: 'callee', name: fn.name }, assume: path.implies(safe(result.z)) });
      if (result.sort === 'string')
        this.queries.push({
          source: { kind: 'callee', name: fn.name },
          assume: bounded(result, this.ctx.Bool.val(true)),
        });
      const facts = fn.ensures.map((post) => {
        const scope = postScope(post.result, result);
        return predicate(this.expr(post.expr, scope, this.ctx.Bool.val(false)), post.expr.loc);
      });
      // No proof stands behind these facts. Facts that no result satisfies would prove anything.
      if (fn.trusted && facts.length)
        this.queries.push({
          loc,
          message: 'No result can satisfy the contract of ' + fn.name + ' for this call',
          formula: this.ctx.And(path, ...facts),
          expectSat: true,
          library: path,
        });
      for (const test of facts)
        this.queries.push({ source: { kind: 'callee', name: fn.name }, assume: path.implies(test) });
      return { result, output, array };
    }
    const exits: Exit[] = [];
    const fallthrough = this.block(fn.body, new Map(env), path, exits);
    if (!exits.length) throw new Unsupported(loc, 'Missing return');
    this.queries.push({ loc, message: 'Missing return', formula: fallthrough });
    let result = exits[0]!.result;
    // Carry each projection through the same branch and call boundary.
    fn.fields?.forEach((_, i) => {
      let term = exits[0].fields![i];
      for (const exit of exits.slice(1)) term = select(this.ctx, exit.path, exit.fields![i], term, loc);
      output.push(term);
    });
    array = exits[0].array;
    for (const exit of exits) {
      if (exit.result.sort !== this.termSort(fn.sort)) throw new Unsupported(loc, 'Incorrect return type');
      if (!!exit.array !== !!fn.arrayResult) throw new Unsupported(loc, 'Incorrect return type');
      if (exit === exits[0]) continue;
      result = select(this.ctx, exit.path, exit.result, result, loc);
      const [yes, no] = [exit.array, array];
      if (yes && no) {
        if (yes.sort !== no.sort) throw new Unsupported(loc, 'Incorrect return type');
        array = {
          length: result.z as Arith,
          sort: yes.sort,
          read: (index) => select(this.ctx, exit.path, yes.read(index), no.read(index), loc),
        };
      }
    }
    // A caller goes on with the fields that the taken return left.
    if (caller)
      for (const { name, sort } of this.heap?.fields ?? []) {
        const [first, ...rest] = exits.map((exit) => [exit, exit.state!.get('.' + name) as Fields] as const);
        let map = first![1];
        for (const [{ path: taken, apart: yes }, other] of rest)
          if (other !== map) map = this.heap!.merge(taken, other, map, sort, { yes });
        caller.set('.' + name, map);
      }
    path = this.ctx.Or(...exits.map((exit) => exit.path));
    for (const post of fn.ensures) {
      const scope = postScope(post.result, result);
      // Dependencies were proved separately, with their own inlining depth.
      // Keep those guarantees when nested calls revert to weaker summaries.
      if (inline) {
        const test = predicate(this.expr(post.expr, scope, this.ctx.Bool.val(false)), post.expr.loc);
        this.queries.push({ source: { kind: 'callee', name: fn.name }, assume: path.implies(test) });
        continue;
      }
      // Keep expensive floating-point arithmetic on its own return path.
      // A guard proving an endpoint result should not need to solve a division
      // on another path. Calls still receive the merged result above.
      // The same holds for the fields that each return path leaves.
      const cases: Exit[] = result.sort === 'float64' || this.heap ? exits : [{ path, result }];
      for (const exit of cases) {
        // The fields that this return leaves, and the snapshots at the start of the body.
        for (const [name, value] of exit.state ?? [])
          if (name.startsWith('.') || !scope.has(name)) scope.set(name, value);
        scope.set(post.result, exit.result);
        const known = this.equalities.length;
        const value = this.within(exit.apart, () => this.expr(post.expr, scope, exit.path));
        const test = predicate(value, post.expr.loc);
        this.queries.push({
          loc: post.expr.loc,
          message: post.refinement ? 'Return type invariant failed: ' + post.refinement : 'Postcondition failed',
          formula: exit.path.and(test.not()),
          clause: { test, equalities: this.equalities.slice(known) },
          result: fn.fields ? undefined : exit.result,
          fields: fn.fields && output,
        });
      }
    }
    if (!call && fn.growthObligation) {
      const input = args[0];
      if (input?.sort !== 'bigint' || result.sort !== 'bigint')
        throw new Unsupported(fn.growthObligation, 'Expected bigint callback');
      this.queries.push({
        loc: fn.growthObligation,
        message: 'Callback obligation failed: ' + fn.name + ' must return more than its input',
        formula: path.and(result.z.le(input.z)),
        result,
      });
    }
    // At call sites the symbolic values at loop exits are fresh symbols.
    // Restrict their use to actual return paths, only if this call ran.
    if (call) this.queries.push({ assume: entry.implies(path) });
    this.measures.delete(group);
    return { result, output, array };
  }

  // A violation that mentions a fold without an invariant can hold only
  // because its accumulator is arbitrary.
  private foldHint(q: Query) {
    if (!this.folds.size || q.message.includes(inferredInteger)) return '';
    const uses = (formula: Bool | undefined, symbol: string) =>
      formula?.sexpr().match(new RegExp('\\b' + symbol + '\\b', 'g'))?.length ?? 0;
    const name = [...this.folds].find(([symbol, { known }]) => uses(q.formula, symbol) > uses(known, symbol))?.[1].name;
    if (!name) return '';
    // Isolated functions cannot import invariant.
    const until = this.options.isolated
      ? 'between reduce steps'
      : 'until the reduce callback starts with invariant(...)';
    return `. Nothing is known about ${sourceNames(name)} ${until}`;
  }

  // The parameters whose value cannot matter to this violation. Every value
  // of a parameter satisfies its own domain, so the domain can become true. If
  // its symbol then no longer occurs, the violation holds for every value.
  // Arrays and collections are always shown.
  private async irrelevant(violation: Bool, fn: Fn, domains: Bool[]) {
    const domainFree = domains.map((domain): [Bool, Bool] => [domain, this.ctx.Bool.val(true)]);
    const text = (await this.ctx.simplify(this.ctx.substitute(violation, ...domainFree))).sexpr();
    return fn.params.flatMap(({ name, sort, range }, i) =>
      isCollection(sort) ||
      sort === 'object' ||
      (this.heap && name.startsWith('alias.')) ||
      this.arrays.has(name) ||
      (range && range.min === range.max) ||
      new RegExp('\\bp' + i + '(?!\\d)').test(text)
        ? []
        : [name],
    );
  }

  private specialHint(special: Special, model: Model | undefined, clause: Query['clause']) {
    const nan = special === 'NaN or infinite';
    // Would the clause hold here with the other kind of equality?
    const swaps = (clause?.equalities ?? []).flatMap(({ op, left, right, test }): [Bool, Bool][] =>
      op === (nan ? '===' : 'is') ? [[test, fp.compare(nan ? 'is' : '===', left, right)!]] : [],
    );
    const other =
      model && swaps.length && this.ctx.isTrue(model.eval(this.ctx.substitute(clause!.test, ...swaps), true));
    const advice = nan
      ? other
        ? 'NaN === NaN is false, so compare with Object.is if NaN is intended, or require finite inputs'
        : 'Require finite inputs, for example with Number.isFinite, or handle these values'
      : other
        ? 'Compare with === if the sign of zero does not matter'
        : 'Exclude these inputs or handle them';
    return `This failure needs an input that is ${special}. ${advice}`;
  }

  // Entry values and possible aliases take part in models like parameters.
  private showHeap(fn: Fn, args: (Term | Coll)[]): Fn {
    const { inputs, objects } = this.heap!;
    const params = [...fn.params];
    const show = (name: string, sort: Sort, value: Term) => {
      params.push({ name, sort });
      args.push(value);
    };
    for (const { name, value } of inputs) show(name, value.sort, value);
    for (const [i, a] of objects.entries())
      for (const b of objects.slice(i + 1)) show(`alias.${a.name}.${b.name}`, 'boolean', bool(a.value.z.eq(b.value.z)));
    return { ...fn, params };
  }

  async check(fn: Fn, goals?: GoalEvidence[], tape?: ProofTape): Promise<Diagnostic | undefined> {
    let path = this.ctx.Bool.val(true);
    // What the type alone says about each parameter.
    const domains: Bool[] = [];
    const narrow = (domain: Bool) => {
      domains.push(domain);
      path = path.and(domain);
    };
    if (fn.heap) this.heap = this.createHeap(fn.heap, fn.params.length);
    const args = fn.params.map(({ name, sort, range }, i): Term | Coll => {
      const symbol = 'p' + i;
      if (sort === 'object' && this.heap) return this.heap.object(name);
      if (isCollection(sort)) {
        const { coll, facts } = this.freshCollection(sort, symbol);
        path = path.and(facts);
        return coll;
      }
      if (sort === 'float64' || sort === 'float32') {
        const z = this.ctx.Float.const(symbol, this.ctx.Float.sort64());
        if (sort === 'float32') narrow(z.eq(fp.fround(z)));
        return { ...fp.floating(z), binary32: sort === 'float32' };
      }
      if (sort === 'boolean') return bool(this.ctx.Bool.const(symbol));
      // A field with one possible value, such as gl.TRIANGLES, is a constant.
      // Evidence keeps the variable so that support can name the trusted field.
      if (!goals && range && range.min === range.max) return { sort: 'number', z: this.ctx.Int.val(range.min) };
      const z = this.ctx.Int.const(symbol);
      if (sort === 'number') narrow(safe(z));
      if (range) {
        const bounds = z.ge(range.min).and(z.le(range.max));
        if (goals) {
          this.queries.push({ source: { kind: 'field', name }, assume: bounds });
          domains.push(bounds);
        } else narrow(bounds);
      }
      if (isArray(sort)) {
        const array = this.freshArray(sort, String(i), z);
        this.arrays.set(name, array);
        this.inputs.set(array, name);
        path = path.and(z.ge(0)).and(z.le(0xffffffff));
        return { sort: 'number', z };
      }
      const term = this.symbol(sort, symbol);
      if (term.sort === 'string') narrow(lengthBound(term));
      return term;
    });
    this.invoke(fn, args, path);
    if (this.heap) fn = this.showHeap(fn, args);

    const { requireCertificates } = this.options;
    const assumptions: Assumption[] = [];
    const solver = new this.ctx.Solver();
    let retry: typeof solver | undefined;
    let witness: Model | undefined;
    try {
      const { isolated, queryTimeoutMs: timeoutMs = defaultTimeoutMs } = this.options;
      const budget = this.options.queryResourceLimit ?? resourceLimits[isolated ? 'isolated' : 'query'];
      limitSolver(solver, budget, timeoutMs);
      let goal = 0;
      const record = async (q: Query) =>
        goals?.push({
          ...q.loc,
          ...(!q.expectSat && { support: await support(q.formula, assumptions) }),
          violation: q.suggestion ?? q.message,
          result: q.expectSat ? 'sat' : 'unsat',
          method: requireCertificates && !q.expectSat ? 'checked-linear-certificate' : 'solver',
        });
      for (const q of this.queries) {
        if ('assume' in q) {
          solver.add(q.assume);
          if (requireCertificates || goals) assumptions.push(q);
          continue;
        }
        // Once a candidate falls, only other candidates matter in this round.
        if (this.refuted.size && !q.candidate) continue;
        goal++;
        this.current = q;
        // A solver left by an earlier query has no model of this one.
        retry?.release();
        retry = undefined;
        if (tape?.replay) {
          const reason = tape.step(
            fn.loc.file,
            fn.name,
            goal,
            [...assumptions.map((a) => a.assume), q.formula],
            !!q.expectSat,
          );
          if (reason) return { ...q.loc, message: reason + ' for ' + q.message };
          // Only feasibility still uses the solver during replay.
          if (!q.expectSat) continue;
        }
        // Which limit stopped an attempt. Time wins, because then a rerun can
        // end differently even if another attempt used up its resources.
        let limit: 'resources' | 'time' | undefined;
        const attempt = async <T extends string>(
          strategy: QueryTiming['strategy'],
          resourceLimit: number,
          run: () => Promise<T>,
          active = solver,
        ) => {
          const before = resourceCount(active);
          const start = sampleClock(performance);
          const outcome = await run();
          const resources = (resourceCount(active) - before) >>> 0;
          if (outcome === 'unknown') {
            // Z3 gives the same reason for both limits.
            if (resources >= resourceLimit) limit ??= 'resources';
            else if (/^(?:timeout|canceled)$/.test(active.reasonUnknown())) limit = 'time';
          }
          this.options.onQuery?.({
            ...q.loc,
            functionName: fn.name,
            goal,
            category: q.expectSat ? 'feasibility' : 'obligation',
            message: q.message,
            strategy,
            resourceLimit,
            resources,
            timeoutMs,
            elapsedMs: queryDuration(performance, start),
            outcome,
          });
          return outcome;
        };
        if (
          !requireCertificates &&
          !q.expectSat &&
          this.hasExpensiveMath &&
          (await attempt('boolean', resourceLimits.boolean, async () =>
            (await fp.booleanContradiction(q.formula, timeoutMs)) ? 'unsat' : 'fallback',
          )) === 'unsat'
        ) {
          if (goals) await record(q);
          continue;
        }
        // Bit-blasting the rounded comparisons can use the whole limit even
        // when the unit bound suffices. Freeing them only adds models, so unsat
        // proves the goal and any other answer proves nothing.
        if (this.unitTests.length && !requireCertificates && !q.expectSat) {
          const relaxed = this.ctx.substitute(this.ctx.And(...solver.assertions(), q.formula), ...this.unitTests);
          const unit = new this.ctx.Solver();
          try {
            limitSolver(unit, resourceLimits.unit, timeoutMs);
            unit.add(relaxed as Bool);
            if ((await attempt('boolean', resourceLimits.unit, () => unit.check(), unit)) === 'unsat') {
              if (goals) await record(q);
              continue;
            }
          } finally {
            unit.release();
          }
        }
        solver.push();
        // Simplify repeated FP expressions before bit-blasting. Certificate
        // checking below always uses the original obligation.
        solver.add(
          this.options.isolated && !requireCertificates ? ((await this.ctx.simplify(q.formula)) as Bool) : q.formula,
        );
        // Finding one model is enough for a non-vacuity check. Try unit
        // inputs before bit-blasting products of many symbolic coordinates.
        // A float32 parameter also introduces a binary32 round-trip
        // constraint. Guarded float indices can also make finding a single
        // feasible value expensive because of the integer projection.
        // Never carry the extra constraints into the guarantee checks.
        if (
          !tape &&
          q.expectSat &&
          (this.checkedIntegers.size > 0 ||
            fn.params.some((p) => p.sort === 'float32') ||
            args.filter((a) => a.sort === 'float64').length >= 4)
        ) {
          const one = this.ctx.Float.val(1, this.ctx.Float.sort64());
          const sample = new this.ctx.Solver();
          try {
            limitSolver(sample, resourceLimits.sample, timeoutMs);
            sample.add(solver.assertions());
            for (const arg of args) if (arg.sort === 'float64') sample.add(arg.z.eq(one));
            if ((await attempt('sample', resourceLimits.sample, () => sample.check(), sample)) === 'sat') {
              witness?.release();
              witness = modelOf(sample);
              if (witness) {
                if (goals) await record(q);
                solver.pop();
                continue;
              }
            }
          } finally {
            sample.release();
          }
        }
        let status = await attempt('solver', budget, () => solver.check());
        // A timeout shows no contradiction, and an unreachable call satisfies no contract.
        let skipped = !!q.library && status === 'unknown';
        if (q.library && status === 'unsat') {
          solver.pop();
          solver.push();
          solver.add(q.library);
          skipped = (await attempt('solver', budget, () => solver.check())) === 'unsat';
        }
        if (skipped) status = 'sat';
        else if (status === 'sat' && q.expectSat) {
          witness?.release();
          witness = modelOf(solver);
          // The answer alone rules out a contradiction in a library contract.
          if (!witness && q.library) skipped = true;
          else if (!witness) status = 'unknown';
        }
        if (this.houdini && q.candidate && status !== 'unsat') {
          this.refuted.set(...q.candidate);
          solver.pop();
          continue;
        }
        // Without an answer, try a concrete violation at unit inputs or at the
        // precondition witness, then with every array parameter at most three
        // long: quantified array facts are much cheaper to model at small
        // lengths. Keep the original query and all assumptions, leaving alias
        // choices symbolic. Restricted unsat proves nothing. Finally retry
        // binary64 queries without restrictions in a fresh solver: after push()
        // Z3 solves incrementally, which can be far slower than bit-blasting
        // the query once. Only this last retry can prove the goal.
        if (status === 'unknown' && !q.expectSat) {
          const restrictions: Bool[][] = [];
          const floating = args.some((arg) => arg.sort === 'float64');
          if (floating) {
            const one = this.ctx.Float.val(1, this.ctx.Float.sort64());
            for (const sample of witness ? [undefined, witness] : [undefined])
              restrictions.push(
                args.flatMap((arg) =>
                  arg.sort === 'float64' ? [arg.z.eq(sample ? sample.eval(arg.z, true) : one)] : [],
                ),
              );
          }
          const lengths = fn.params.flatMap(({ name }, i) => (this.arrays.has(name) ? [args[i]!.z as Arith] : []));
          if (lengths.length) restrictions.push(lengths.map((length) => length.le(3)));
          if (floating) restrictions.push([]);
          for (const facts of restrictions) {
            retry?.release();
            retry = new this.ctx.Solver();
            const resources = facts.length ? resourceLimits.restricted : Math.min(budget, resourceLimits.retry);
            limitSolver(retry, resources, timeoutMs);
            retry.add(solver.assertions());
            for (const fact of facts) retry.add(fact);
            const outcome = await attempt('retry', resources, () => retry!.check(), retry);
            if (outcome === 'sat' || (outcome === 'unsat' && !facts.length)) {
              status = outcome;
              break;
            }
          }
        }
        const found = status === 'sat' && !q.expectSat ? modelOf(retry ?? solver) : undefined;
        if (status === 'unknown' || (status === 'sat' && !q.expectSat && !found)) {
          // An accumulator with the wrong type needs its annotation, not a rerun.
          const advice = q.message.includes(inferredInteger)
            ? ''
            : limit === 'resources'
              ? '. The solver reached its resource limit, so the same run gives the same answer. Tighter bounds may help'
              : limit === 'time'
                ? '. The solver ran out of time before its resource limit. A rerun on a less busy machine may help'
                : '. The solver gave up. Tighter bounds may help';
          return { ...q.loc, message: inconclusive(q) + advice };
        }
        if (found) {
          const describe = (model: Model) => {
            // Objects are different unless a line says otherwise.
            const distinct = (name: string, i: number) =>
              !!this.heap && name.startsWith('alias.') && !this.ctx.isTrue(model.eval(args[i]!.z as Bool, true));
            const counterexample = Object.fromEntries(
              fn.params.flatMap(({ name, sort, range }, i) =>
                sort === 'object' || (range && range.min === range.max) || distinct(name, i)
                  ? []
                  : [
                      [
                        this.arrays.has(name) ? name + '.length' : isCollection(sort) ? name + '.size' : name,
                        display(this.ctx, model, args[i]!),
                      ],
                    ],
              ),
            );
            for (const [array, name] of this.inputs) {
              const length = Number(display(this.ctx, model, { sort: 'number', z: array.length }));
              const cell = (k: number) => display(this.ctx, model, array.read(this.ctx.Int.val(k)));
              if (length <= CELLS) {
                counterexample[name] = '[' + Array.from({ length }, (_, k) => cell(k)).join(', ') + ']';
                continue;
              }
              // Long arrays list only the cells read on the failing path.
              const cells = new Set<number>();
              for (const read of this.reads) {
                if (read.array !== array || !this.ctx.isTrue(model.eval(read.path, true))) continue;
                const k = Number(display(this.ctx, model, { sort: 'number', z: read.index }));
                if (Number.isInteger(k) && k >= 0 && k < length) cells.add(k);
              }
              for (const k of [...cells].toSorted((a, b) => a - b).slice(0, CELLS))
                counterexample[name + '[' + k + ']'] = cell(k);
              if (cells.size > CELLS) counterexample[name + '[…]'] = '…';
            }
            for (const [key, value] of q.state ?? [])
              counterexample[sourceNames(key)] = display(this.ctx, model, value);
            q.fields?.forEach((value, i) => {
              const field = fn.fields![i];
              if (field.payload && counterexample['$result.ok'] === 'false') return;
              counterexample['$result.' + field.name] = display(this.ctx, model, value);
            });
            // Identities say which object a method returns.
            if (q.result && q.result.sort !== 'object') {
              let key = '$result';
              while (Object.hasOwn(counterexample, key)) key = '$' + key;
              counterexample[key] = display(this.ctx, model, q.result);
            }
            // Inputs are concrete only when every array is a fully printed parameter.
            const partial = [...this.arrays.values()].some(
              (array) => !this.inputs.has(array) || !Object.hasOwn(counterexample, this.inputs.get(array)!),
            );
            const abstract = this.fresh > 0 || partial || this.cells.size > 0 || fn.params.some((p) => p.range);
            return { counterexample, ...(abstract ? { abstract: true } : {}) };
          };
          let shown: ReturnType<typeof describe>;
          try {
            shown = describe(found);
          } finally {
            found.release();
          }
          const simplify = async () => {
            const facts = this.queries
              .slice(0, this.queries.indexOf(q))
              .flatMap((earlier) => ('assume' in earlier ? [earlier.assume] : []));
            const violation = this.ctx.And(q.formula, ...facts);
            const simplified = (await this.ctx.simplify(violation)) as Bool;
            // Extra facts only choose which violation to show.
            let left: number = resourceLimits.simplest;
            const deadline = performance.now() + Math.min(timeoutMs, simplerTimeoutMs);
            const arrays = [...this.inputs];
            const short = arrays.every(([, name]) => Object.hasOwn(shown.counterexample, name));
            const long = (m: Model) => arrays.some(([array]) => !this.ctx.isTrue(m.eval(array.length.le(CELLS), true)));
            const irrelevant = await this.irrelevant(violation, fn, domains);
            const { model, special } = await simplestModel(
              fn.params.flatMap(({ name }, i): [FP, number][] => {
                const arg = args[i]!;
                return arg.sort === 'float64' && !irrelevant.includes(name)
                  ? [[arg.z, Number(shown.counterexample[name])]]
                  : [];
              }),
              async (preferences) => {
                const time = Math.floor(deadline - performance.now());
                if (left <= 0 || time <= 0) return { outcome: 'unknown' };
                const simpler = new this.ctx.Solver();
                try {
                  const resources = Math.min(left, resourceLimits.simpler);
                  limitSolver(simpler, resources, time);
                  simpler.add(simplified, ...preferences);
                  const before = resourceCount(simpler);
                  const outcome = await attempt('simplify', resources, () => simpler.check(), simpler);
                  left -= (resourceCount(simpler) - before) >>> 0;
                  const candidate = outcome === 'sat' ? modelOf(simpler) : undefined;
                  // An array too long to print would make a concrete violation abstract.
                  if (!candidate || !short || !long(candidate)) return { outcome, model: candidate };
                  candidate.release();
                  return { outcome: 'unknown' };
                } finally {
                  simpler.release();
                }
              },
            );
            try {
              return {
                ...(model ? describe(model) : shown),
                ...(irrelevant.length ? { irrelevant } : {}),
                ...(special ? { hint: this.specialHint(special, model, q.clause) } : {}),
              };
            } finally {
              model?.release();
            }
          };
          failures.set(shown.counterexample, simplify);
          return { ...q.loc, message: q.message + this.foldHint(q), ...shown };
        }
        if (status === 'unsat' && q.expectSat) return { ...q.loc, message: q.message };
        if (tape && !tape.replay) {
          const reason = tape.step(
            fn.loc.file,
            fn.name,
            goal,
            [...assumptions.map((a) => a.assume), q.formula],
            !!q.expectSat,
          );
          if (reason) return { ...q.loc, message: reason + ' for ' + q.message };
        }
        if (
          !tape &&
          requireCertificates &&
          status === 'unsat' &&
          !certifyUnsat([...assumptions.map((a) => a.assume), q.formula])
        )
          return { ...q.loc, message: 'No checked linear certificate for ' + q.message };
        if (goals && !skipped) await record(q);
        solver.pop();
      }
    } finally {
      witness?.release();
      retry?.release();
      solver.release();
    }
  }
}

const maxRounds = 8;

function forEachLoop(body: Stmt[], visit: (loop: Loop) => void) {
  for (const s of body) {
    if (s.kind === 'while') {
      visit(s);
      forEachLoop(s.body, visit);
    } else if (s.kind === 'if') {
      forEachLoop(s.yes, visit);
      forEachLoop(s.else, visit);
    }
  }
}

// Specification functions can be referenced from any contract.
export function dependencies(fn: Fn, visit?: (expr: Expr) => void) {
  const calls = new Map<string, Location>();
  function expr(e: Expr) {
    visit?.(e);
    switch (e.kind) {
      case 'external':
      case 'math':
      case 'string':
        e.args.forEach(expr);
        break;
      case 'read':
        expr(e.offset);
        if (e.littleEndian) expr(e.littleEndian);
        break;
      case 'quantifier':
        expr(e.lower);
        expr(e.upper);
        expr(e.body);
        break;
      case 'iterate':
        expr(e.body);
        break;
      case 'reduce':
        expr(e.init);
        expr(e.body);
        e.invariants.forEach(expr);
        break;
      case 'elements':
      case 'fresh':
      case 'push':
        e.values.forEach(expr);
        break;
      case 'store':
        expr(e.index);
        expr(e.value);
        break;
      case 'has':
        expr(e.key);
        break;
      case 'get':
        expr(e.key);
        if (e.fallback) expr(e.fallback);
        break;
      case 'update':
        if (e.key) expr(e.key);
        if (e.value) expr(e.value);
        break;
      case 'call':
        calls.set(e.name, e.loc);
        if (e.callback) calls.set(e.callback.name, e.callback.loc);
        e.args.forEach(expr);
        break;
      case 'binary':
        expr(e.left);
        expr(e.right);
        break;
      case 'increase':
      case 'unary':
      case 'convert':
        expr(e.operand);
        break;
      case 'conditional':
        expr(e.test);
        expr(e.yes);
        expr(e.else);
        break;
      case 'binding':
        expr(e.value);
        if (e.check) expr(e.check.expr);
        expr(e.body);
        break;
      case 'index':
        expr(e.index);
        break;
      case 'field':
        expr(e.object);
        break;
    }
  }
  function stmt(s: Stmt) {
    if (s.kind === 'while') {
      expr(s.test);
      s.invariants.forEach(expr);
      expr(s.decreases);
      s.body.forEach(stmt);
    } else if (s.kind === 'if') {
      expr(s.test);
      s.yes.forEach(stmt);
      s.else.forEach(stmt);
    } else if (s.kind === 'write') {
      expr(s.object);
      expr(s.value);
    } else if (s.kind === 'external') expr(s);
    else if (s.kind !== 'break' && s.kind !== 'continue') {
      expr(s.expr);
      if (s.kind === 'return') s.fields?.forEach(expr);
    }
  }
  fn.requires.forEach(expr);
  fn.ensures.forEach((post) => expr(post.expr));
  if (fn.decreases) expr(fn.decreases);
  fn.body.forEach(stmt);
  return calls;
}

// Failures of the current run, by the counterexample first found. Extra solver
// work renumbers later terms, which can change whether a hard query is
// answered. So look for simpler values only once every verdict is known.
let failures = new WeakMap<Record<string, string>, () => Promise<Omit<Diagnostic, 'message' | keyof Location>>>();

// Every run shares one Z3 context, and Z3 is not thread safe: while a check
// runs on its worker thread, terms built by another run corrupt its memory. Run
// one at a time. An unexpected error can leave that memory in any state, so
// later checks start with a fresh module.
let last: Promise<unknown> = Promise.resolve();
export function solve(...args: Parameters<typeof solveAlone>): Promise<Report> {
  const run = last.then(() => solveAlone(...args));
  last = run.catch(discardContext);
  return run;
}

async function solveAlone(
  functions: Fn[],
  options: Options = {},
  {
    pass,
    review,
    evidence,
    policy,
    tape,
    unsupported,
  }: {
    policy?: (fn: Fn) => string | undefined;
    tape?: ProofTape;
    pass?: ProofPass;
    review?: ReviewCase[];
    evidence?: Map<string, GoalEvidence[]>;
    unsupported?: Set<string>;
  } = {},
): Promise<Report> {
  await getContext();
  const report: Report = { verified: [], diagnostics: [] };
  const calls = new Map(functions.map((fn) => [fn, dependencies(fn)]));
  const ordered = callGroups(functions, calls);
  const groups = new Map<string, Fn[]>();
  for (const members of ordered) for (const fn of members) groups.set(fn.name, members);
  const dropped = new WeakSet<Expr>();
  const certify = !!tape || !!options.requireCertificates;
  // Running out of memory leaves this function without an answer. Nothing from
  // that context is used again, so the others are checked in a new one.
  const execute = async (fn: Fn, settings: Options, houdini?: boolean, items?: GoalEvidence[], proof?: ProofTape) => {
    let execution: Execution | undefined;
    try {
      execution = new Execution(await getContext(), functions, settings, groups, dropped, houdini);
      const diagnostic = await execution.check(fn, items, proof);
      return { diagnostic, refuted: execution.refuted };
    } catch (error) {
      if (!outOfMemory(error)) throw error;
      await discardContext();
      const goal = execution?.current;
      const message = inconclusive(goal) + '. The solver ran out of memory. A smaller function may help';
      const diagnostic: Diagnostic = { ...(goal ?? fn).loc, message };
      return { diagnostic, refuted: execution?.refuted };
    }
  };
  // Houdini: each round drops the loop candidates it could not prove
  // inductive, until a round refutes none. Dropping is always sound, and the
  // last round checks every survivor exactly like an explicit invariant.
  // Certified runs prune without certificates, then check the survivors once.
  const prove = async (fn: Fn, items?: GoalEvidence[]): Promise<Diagnostic | undefined> => {
    let guessing = false;
    forEachLoop(fn.body, (loop) => (guessing ||= !!loop.candidates?.length));
    if (certify && !guessing) return (await execute(fn, options, false, items, tape)).diagnostic;
    const plain = certify ? { ...options, requireCertificates: false } : options;
    // Loops that lost a guess, named when the proof still fails.
    const lines = new Set<number>();
    let clean = false;
    for (let round = 0; round < maxRounds; round++) {
      const goals = certify ? undefined : items && [];
      const { diagnostic, refuted } = await execute(fn, plain, true, goals, certify ? undefined : tape);
      if (refuted?.size) {
        for (const [inv, loop] of refuted) {
          dropped.add(inv);
          lines.add(loop.loc.line);
        }
        continue;
      }
      clean = true;
      if (certify) break;
      if (goals) items!.push(...goals);
      if (!diagnostic || !lines.size || diagnostic.message.includes(inferredInteger)) return diagnostic;
      return {
        ...diagnostic,
        message:
          diagnostic.message +
          '. No inferred invariant proves it. Write invariant(...) for the loop at line ' +
          [...lines].join(', '),
      };
    }
    // Over budget: give up on the remaining guesses.
    if (!clean) forEachLoop(fn.body, (loop) => loop.candidates?.forEach((c) => dropped.add(c)));
    return (await execute(fn, options, false, items, tape)).diagnostic;
  };
  const proofs = new Map<Fn[], Proof>();
  const verified = new Set<Fn[]>();
  for (const members of ordered) {
    const inputs: Proof[] = [];
    try {
      for (const fn of members) {
        const issue = !fn.trusted && policy?.(fn);
        if (issue) throw new Unsupported(fn.loc, issue);
        if (members.length > 1) {
          if (fn.spec || fn.callback)
            throw new Unsupported(fn.loc, 'Mutual recursion requires first-order functions or lemmas');
          // Contracts and ranks must have a meaning independent of the
          // hypothesis currently being established.
          for (const [name, loc] of dependencies({ ...fn, body: [] })) {
            if (groups.get(name) === members) throw new Unsupported(loc, 'Circular induction contract or measure');
          }
        }
        for (const [name, loc] of calls.get(fn)!) {
          const target = groups.get(name);
          if (!target)
            throw new Unsupported(loc, (unsupported?.has(name) ? 'Unverified callee ' : 'Unknown function ') + name);
          if (target === members) {
            if (!fn.decreases) throw new Unsupported(loc, 'Recursive call to ' + fn.name + ' requires decreases');
            continue;
          }
          if (!verified.has(target)) throw new Unsupported(loc, 'Unverified callee ' + name);
          if (pass) inputs.push(proofs.get(target)!);
        }
      }
      const goals = new Map<string, GoalEvidence[]>();
      const check = async () => {
        for (const fn of members) {
          if (fn.trusted || fn.expanded) return;
          const items: GoalEvidence[] | undefined = evidence && [];
          const diagnostic = await prove(fn, items);
          if (diagnostic) return diagnostic;
          if (items) goals.set(fn.name, items);
        }
      };
      const { diagnostic, proof } = pass
        ? await pass.prove(members, inputs, check)
        : { diagnostic: await check(), proof: undefined };
      if (diagnostic) {
        report.diagnostics.push(diagnostic);
        continue;
      }
      // Publish nothing from a failed group, even if earlier members passed.
      if (proof) proofs.set(members, proof);
      verified.add(members);
      for (const [name, items] of goals) evidence!.set(name, items);
      report.verified.push(...members.filter((fn) => !fn.trusted && !fn.expanded).map((fn) => fn.name));
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      report.diagnostics.push({ ...error.loc, message: error.message });
    }
  }
  if (review && !report.diagnostics.length) {
    for (const fn of functions) {
      // Isolated methods can encode writes as synthetic return values.
      if (fn.trusted || (options.isolated && declaredName(fn.name).includes('$'))) continue;
      const cases = await reviewFunction(fn, async (variant) => {
        try {
          return (await execute(variant, options)).diagnostic;
        } catch (error) {
          if (!(error instanceof Unsupported)) throw error;
          return { ...error.loc, message: error.message };
        }
      });
      review.push(...cases);
    }
  }
  for (const [i, { abstract: _, ...diagnostic }] of report.diagnostics.entries()) {
    const simplify = diagnostic.counterexample && failures.get(diagnostic.counterexample);
    if (!simplify) continue;
    try {
      report.diagnostics[i] = { ...diagnostic, ...(await simplify()) };
    } catch (error) {
      if (!outOfMemory(error)) throw error;
      // The violation found first still stands.
      await discardContext();
    }
  }
  return report;
}
