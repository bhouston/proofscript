import type { Bool, FP, Model } from 'z3-solver';

/** Runs the failing query with extra facts. The model is absent unless a violation was found. */
export type Probe = (facts: Bool[]) => Promise<{ outcome: string; model?: Model }>;

/** Values that every violation needs in some input, when that was proved. */
export type Special = 'NaN or infinite' | 'NaN, infinite or -0';

const small = Array.from({ length: 10 }, (_, i) => [i + 1, -i - 1]).flat();

/**
 * Look for a violation with easier numbers, starting from one that was found. Every model returned comes from the
 * failing query itself with extra facts, so it is always one complete violation. An unanswered probe keeps the
 * current model.
 */
export async function simplestModel(start: Model, inputs: FP[], probe: Probe) {
  let model = start;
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

  const holds = (facts: Bool[]) => ctx.isTrue(model.eval(ctx.And(...facts), true));
  const attempt = async (facts: Bool[]) => {
    if (holds(facts)) return 'sat';
    const { outcome, model: found } = await probe(facts);
    if (!found) return outcome;
    model.release();
    model = found;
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
  for (const x of inputs) {
    const others = inputs.filter((y) => y !== x);
    for (const level of [unit, integers, everyday, normal]) {
      const fixed = others.map((y) => y.eq(model.eval(y, true)));
      if ((await attempt([level(x), ...fixed])) === 'sat') break;
    }
  }
  return { model, special };
}
