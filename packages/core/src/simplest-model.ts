import type { Bool, FP, Model } from 'z3-solver';

/** Runs the failing query with extra facts. The model is absent unless a violation was found. */
export type Probe = (facts: Bool[]) => Promise<{ outcome: string; model?: Model }>;

/** Values that every violation needs in some input, when that was proved. */
export type Special = 'NaN or infinite' | 'NaN, infinite or -0';

const small = Array.from({ length: 10 }, (_, i) => [i + 1, -i - 1]).flat();

/**
 * Look for a violation with easier numbers than the values that were found. Every model returned comes from the
 * failing query itself with extra facts, so it is always one complete violation. An unanswered probe changes nothing.
 * There is no model when the values found are kept.
 */
export async function simplestModel(inputs: FP[], start: FP[], probe: Probe) {
  let values = start;
  let model: Model | undefined;
  let special: Special | undefined;
  if (!inputs.length) return { model, special };
  const ctx = inputs[0]!.ctx;
  const sort = ctx.Float.sort64();
  const value = (n: number) => ctx.Float.val(n, sort);
  const among = (values: number[]) => (x: FP) => ctx.Or(...values.map((n) => x.eq(value(n))));
  const between = (low: number, high: number) => (x: FP) =>
    ctx.Or(
      x.eq(value(0)),
      ctx.And(x.ge(value(low)), x.le(value(high))),
      ctx.And(x.le(value(-low)), x.ge(value(-high))),
    );
  const finite = (x: FP) => x.isNaN().or(x.isInf()).not();
  const unit = among([0, 1]);
  const integers = among([0, ...small]);
  const everyday = between(2 ** -10, 2 ** 20);
  const normal = between(2 ** -1022, Number.MAX_VALUE);
  const ordinary = (x: FP) => finite(x).and(x.isZero().and(x.isNegative()).not());

  const attempt = async (facts: Bool[]) => {
    const known = ctx.substitute(ctx.And(...facts), ...inputs.map((x, i): [FP, FP] => [x, values[i]!]));
    if (ctx.isTrue(await ctx.simplify(known))) return 'sat';
    const { outcome, model: found } = await probe(facts);
    if (!found) return outcome;
    model?.release();
    model = found;
    values = inputs.map((x) => found.eval(x, true) as FP);
    return outcome;
  };
  const all = (level: (x: FP) => Bool) => attempt(inputs.map(level));

  if ((await all(unit)) !== 'sat' && (await all(integers)) !== 'sat') {
    const answer = await all(finite);
    if (answer === 'unsat') special = 'NaN or infinite';
    if (answer === 'sat') {
      const plain = await all(ordinary);
      if (plain === 'unsat') special = 'NaN, infinite or -0';
      if (plain === 'sat' && (await all(normal)) === 'sat') await all(everyday);
    }
  }
  // Then one input at a time, with the others fixed.
  for (const [i, x] of inputs.entries()) {
    const others = inputs.flatMap((y, k) => (k === i ? [] : [y.eq(values[k]!)]));
    for (const level of [unit, integers, everyday, normal]) if ((await attempt([level(x), ...others])) === 'sat') break;
  }
  // The advice for special values needs a model to look at.
  if (special && !model) ({ model } = await probe(inputs.map((x, i) => x.eq(values[i]!))));
  return { model, special };
}
