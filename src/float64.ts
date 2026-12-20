import type { Bool, Context, FP, Model } from 'z3-solver';

export interface FloatTerm {
  sort: 'float64';
  z: FP;
  nanCondition?: Bool;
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
  switch (method) {
    case 'isNaN':
      return term.nanCondition ?? x.isNaN();
    case 'isFinite':
      return x.isInf().or(x.isNaN()).not();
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
