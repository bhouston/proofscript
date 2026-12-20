import type { Arith, Bool, Context, FP, Model } from 'z3-solver';

export type IntegerTerm = { sort: 'number' | 'bigint'; z: Arith; negativeZero?: Bool; original?: FP };
export interface FloatTerm {
  sort: 'float64';
  z: FP;
  nanCondition?: Bool;
  finiteCondition?: Bool;
  integer?: IntegerTerm;
}

export function floating(z: FP): FloatTerm {
  return { sort: 'float64', z };
}

// IEEE comparison treats zeros as equal and NaN as unordered. SMT structural
// equality instead matches Object.is, including NaN and the two distinct zeros.
export function compare(op: string, a: FP, b: FP): Bool | undefined {
  switch (op) {
    case '===':
      return a.le(b).and(a.ge(b));
    case '!==':
      return a.le(b).and(a.ge(b)).not();
    case '<':
      return a.lt(b);
    case '<=':
      return a.le(b);
    case '>':
      return a.gt(b);
    case '>=':
      return a.ge(b);
    case 'is':
      return a.eq(b);
  }
}

export function arithmetic(ctx: Context, op: string, a: FP, b: FP): FloatTerm | undefined {
  const rounding = ctx.FloatRM.RNE();
  switch (op) {
    case '+':
      return floating(a.add(rounding, b));
    case '-':
      return floating(a.sub(rounding, b));
    case '*':
      return floating(a.mul(rounding, b));
    case '/':
      // Classifying a quotient does not require solving a 53-bit division.
      // Keep the actual rounded quotient for every value-dependent query.
      return {
        ...floating(a.div(rounding, b)),
        nanCondition: a.isNaN().or(b.isNaN()).or(a.isZero().and(b.isZero())).or(a.isInf().and(b.isInf())),
      };
  }
}

// For unbiased exponent e in [0,51] the low 52-e fraction bits
// must be zero. Both zeros are integers, nonzero subnormals never are.
function integer(x: FP): Bool {
  const bits = x.toIEEEBV();
  const exponent = bits.extract(62, 52);
  const fraction = bits.extract(51, 0);
  const whole = exponent
    .uge(1023)
    .and(exponent.uge(1075).or(fraction.shl(exponent.sub(1023).zeroExt(41)).eq(x.ctx.BitVec.val(0, 52))));
  return x.isZero().or(x.isNormal().and(whole));
}

export function classify(method: string, term: FloatTerm): Bool {
  const x = term.z;
  if (term.integer) return x.ctx.Bool.val(method !== 'isNaN');
  switch (method) {
    case 'isNaN':
      return term.nanCondition ?? x.isNaN();
    case 'isFinite':
      return term.finiteCondition ?? x.isInf().or(x.isNaN()).not();
    case 'isInteger':
      return integer(x);
    case 'isSafeInteger':
      return integer(x).and(x.abs().le(Number.MAX_SAFE_INTEGER));
    default:
      throw new Error('Unknown Number predicate');
  }
}

export function math(ctx: Context, method: string, args: FP[]): FP | undefined {
  const x = args[0];
  const val = (n: number) => ctx.Float.val(n, ctx.Float.sort64());
  switch (method) {
    case 'abs':
      return x.abs();
    case 'sign':
      return ctx.If(x.isZero().or(x.isNaN()), x, ctx.If(x.isNegative(), val(-1), val(1)));
    case 'min':
    case 'max': {
      const min = method === 'min';
      return args.reduce((a, b) => {
        // Prefer -0 for min and +0 for max regardless of argument order.
        const tie = a
          .isZero()
          .and(b.isZero())
          .and(min ? a.isNegative() : a.isPositive());
        const prefer = (min ? a.lt(b) : a.gt(b)).or(tie);
        return ctx.If(a.isNaN().or(prefer), a, b);
      });
    }
  }
}

// fp.to_ieee_bv is unspecified for NaN. Test NaN first, then decode the
// precise 64 bits, since decimal numeral conversion can lose a zero sign.
export function displayFloat(ctx: Context, model: Model, x: FP): string {
  if (ctx.isTrue(model.eval(x.isNaN(), true))) return 'NaN';
  const bits = model.eval(x.toIEEEBV(), true);
  if (!ctx.isBitVecVal(bits)) throw new Error('Expected a binary64 model value');
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setBigUint64(0, bits.value());
  const value = bytes.getFloat64(0);
  return Object.is(value, -0) ? '-0' : String(value);
}

// The JS binding has no high-level constructor for these SMT conversions.
// Parse only fixed templates once per context and substitute typed ASTs.
// A signed 54-bit vector represents the entire safe integer interval.
const templates = new WeakMap<Context, { promote: FP; round: FP }>();
function conversions(ctx: Context) {
  let result = templates.get(ctx);
  if (!result) {
    const parse = (input: string, body: string) => {
      const eq = ctx.ast_from_string(`(declare-const value ${input})(assert (= ${body} (_ +zero 11 53)))`);
      if (!ctx.isBool(eq)) throw new Error('Invalid conversion formula');
      const term = eq.arg(0);
      if (!ctx.isFP(term)) throw new Error('Invalid conversion result');
      return term;
    };
    result = {
      promote: parse('Int', '((_ to_fp 11 53) RNE ((_ int_to_bv 54) value))'),
      round: parse('(_ FloatingPoint 11 53)', '((_ to_fp 11 53) RNE ((_ to_fp 8 24) RNE value))'),
    };
    templates.set(ctx, result);
  }
  return result;
}

export function promote(x: Arith, negativeZero?: Bool): FP {
  const ctx = x.ctx;
  const sort = ctx.Float.sort64();
  const value = ctx.isIntVal(x)
    ? ctx.Float.val(Number(x.value()), sort)
    : (ctx.substitute(conversions(ctx).promote, [ctx.Int.const('value'), x]) as FP);
  return negativeZero ? ctx.If(negativeZero, ctx.Float.zero(sort, true), value) : value;
}

export function fround(x: FP): FP {
  const ctx = x.ctx;
  return ctx.substitute(conversions(ctx).round, [ctx.Float.const('value', ctx.Float.sort64()), x]) as FP;
}
