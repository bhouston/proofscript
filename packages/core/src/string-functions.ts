import type { Arith, Bool, Context, Re, Seq } from 'z3-solver';
import { parseRegex, regexTerm, type Regex } from './regex.js';

// String methods that Z3 lacks. Each is an uninterpreted function with facts about this one application, so equal
// arguments give equal results. Every fact holds for every string, so it can be assumed on every path.

type Assume = (fact: Bool) => void;

const matches = (z: Seq, pattern: string) => z.ctx.InRe(z, regexTerm(z.ctx, parseRegex(pattern)));

// `\s` is WhiteSpace and LineTerminator, the characters that trimming removes. One expression for the whole string
// is far easier for the solver than a test of its first or last character.
const isTrimmed = {
  trim: '/^(?:\\S|\\S[\\s\\S]*\\S)?$/',
  trimStart: '/^(?:\\S[\\s\\S]*)?$/',
  trimEnd: '/^(?:[\\s\\S]*\\S)?$/',
};

function declare(ctx: Context, name: string) {
  // oxlint-disable-next-line unicorn/no-array-sort
  const sort = ctx.String.sort();
  const f = ctx.Function.declare('#string.' + name, sort, sort);
  return (s: Seq) => f.call(s) as Seq;
}

/** §22.1.3.32 to §22.1.3.34. Only one string can remain, because it has no white space at a trimmed end. */
export function trimmed(ctx: Context, s: Seq, method: keyof typeof isTrimmed, assume: Assume): Seq {
  const trim = declare(ctx, method);
  const rest = trim(s);
  const start = declare(ctx, method + 'First')(s);
  const end = declare(ctx, method + 'Last')(s);
  const [first, last] = [method !== 'trimEnd', method !== 'trimStart'];
  assume(s.eq(first ? start.concat(last ? rest.concat(end) : rest) : rest.concat(end)));
  for (const removed of [...(first ? [start] : []), ...(last ? [end] : [])]) assume(matches(removed, '/^\\s*$/'));
  assume(matches(rest, isTrimmed[method]));
  // These follow from the definition, but the solver needs long to find out.
  assume(matches(s, isTrimmed[method]).eq(rest.eq(s)));
  assume(trim(rest).eq(rest));
  return rest;
}

/** A string whose case changed. */
export type Cased = { source: Seq; to: 'Lower' | 'Upper' };

const ascii = (s: Seq) => matches(s, '/^[\\0-\\x7f]*$/');

/**
 * §22.1.3.28 and §22.1.3.30. The Unicode tables decide the result, and can change the length, so only facts that
 * hold for every string are known. A test checks them for every code point.
 */
export function cased(ctx: Context, { source, to }: Cased, assume: Assume): Seq {
  const change = declare(ctx, 'to' + to);
  const result = change(source);
  // The ASCII letters that the result cannot have.
  const letters = to === 'Lower' ? 'A-Z' : 'a-z';
  const plain = `/^[^${letters}]*$/`;
  assume(matches(result, plain));
  assume(change(result).eq(result));
  assume(ascii(source).implies(result.length().eq(source.length()).and(ascii(result))));
  assume(ascii(source).and(matches(source, plain)).implies(result.eq(source)));
  assume(result.length().eq(0).eq(source.length().eq(0)));
  // Neither end gets white space that it did not have. The converse holds too, but makes the solver slow.
  for (const end of [isTrimmed.trimStart, isTrimmed.trimEnd])
    assume(matches(source, end).implies(matches(result, end)));
  return result;
}

/**
 * What a test of a cased string with a regular expression says about an ASCII source: that it matches
 * the expression in which each letter stands for both cases.
 */
export function casedTest(test: Bool, { source, to }: Cased, pattern: string): Bool {
  const either = (regex: Regex): Regex => {
    if (regex.kind === 'repeat') return { ...regex, body: either(regex.body) };
    if (regex.kind !== 'units') return { ...regex, items: regex.items.map(either) };
    const units = regex.units.slice();
    for (let upper = 0x41; upper <= 0x5a; upper++)
      units[upper] = units[upper + 32] = regex.units[to === 'Lower' ? upper + 32 : upper]!;
    return { kind: 'units', units };
  };
  const { ctx } = source;
  return ascii(source).implies(test.eq(ctx.InRe(source, regexTerm(ctx, either(parseRegex(pattern))))));
}

/** A pattern for exactly the code units of a string. */
export const literalPattern = (text: string) =>
  Array.from({ length: text.length }, (_, i) => '\\u' + text.charCodeAt(i).toString(16).padStart(4, '0')).join('');

/** `count` copies of a constant string, or none if the count is negative. Only one string has this form and length. */
export function padding(ctx: Context, filler: Seq, count: Arith, assume: Assume): Seq {
  // oxlint-disable-next-line unicorn/no-array-sort
  const [string, int] = [ctx.String.sort(), ctx.Int.sort()];
  const result = ctx.Function.declare('#string.padding', string, int, string).call(filler, count) as Seq;
  assume(ctx.InRe(result, ctx.Star(ctx.Re.toRe(filler) as Re)));
  assume(result.length().eq(ctx.If(count.gt(0), count, ctx.Int.val(0)).mul(filler.length())));
  return result;
}

/** §22.1.3.23: the length of `s.split(separator)` for a nonempty constant separator. */
export function partCount(ctx: Context, s: Seq, separator: Seq, assume: Assume): Arith {
  // oxlint-disable-next-line unicorn/no-array-sort
  const [string, int] = [ctx.String.sort(), ctx.Int.sort()];
  const count = ctx.Function.declare('#string.parts', string, string, int).call(s, separator) as Arith;
  const [n, width] = [s.length(), separator.length()];
  // Without the matches, which do not overlap, the string is shorter by their length.
  const rest = s.replaceAll(separator, ctx.String.val(''));
  assume(count.sub(1).mul(width).eq(n.sub(rest.length())));
  assume(count.ge(1));
  assume(count.sub(1).mul(width).le(n));
  // The solver knows little about replaceAll, so state how the first matches relate to the count.
  let start: Arith = ctx.Int.val(0);
  let found = ctx.Bool.val(true);
  for (let k = 1; k <= 2; k++) {
    const at = s.indexOf(separator, start);
    found = found.and(at.ge(0));
    assume(count.gt(k).eq(found));
    start = at.add(width);
  }
  return count;
}
