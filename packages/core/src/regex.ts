import type { Context, Re } from 'z3-solver';
import { stringLiteral } from './strings.js';

// Regular-expression literals for RegExp.prototype.test, without the u or v
// flag. A pattern matches UTF-16 code units, the alphabet of the Z3 strings
// (see getContext). Only constructs whose language is exactly regular are
// accepted. Annex B leniencies, such as a literal `{` or an octal escape, are
// rejected rather than interpreted.

/** A set of code units, one byte per unit in 0..0xFFFF. */
type Units = Uint8Array;
export type Regex =
  | { kind: 'units'; units: Units }
  | { kind: 'seq' | 'alt'; items: Regex[] }
  | { kind: 'repeat'; body: Regex; min: number; max: number };

const MAX_COUNT = 1000;
function units(...ranges: [number, number?][]): Units {
  const u = new Uint8Array(0x10000);
  for (const [lo, hi = lo] of ranges) u.fill(1, lo, hi + 1);
  return u;
}
const single = (x: number | Units) => (typeof x === 'number' ? units([x]) : x);
const union = (a: Units, b: Units) => a.map((x, i) => x | b[i]!);
const invert = (a: Units) => a.map((x) => 1 - x);
const digit = units([0x30, 0x39]);
const word = units([0x30, 0x39], [0x41, 0x5a], [0x5f], [0x61, 0x7a]);
// WhiteSpace and LineTerminator (§22.2.2.9): the Unicode Zs category, plus tab,
// vertical tab, form feed, BOM and the four line terminators.
const space = units(
  [0x09, 0x0d],
  [0x20],
  [0xa0],
  [0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f],
  [0x205f],
  [0x3000],
  [0xfeff],
);
const lineTerminators = units([0x0a], [0x0d], [0x2028, 0x2029]);
const all = units([0, 0xffff]);
const anything: Regex = { kind: 'repeat', body: { kind: 'units', units: all }, min: 0, max: Infinity };
const nothing: Regex = { kind: 'seq', items: [] };

// Without u, Canonicalize (§22.2.2.7.3) maps a unit to its upper case unless a
// non-ASCII unit would become ASCII. So ASCII letters pair only with their
// other case, and no non-ASCII unit is equivalent to an ASCII one. Non-ASCII
// case pairs depend on Unicode tables, so a set must contain all non-ASCII
// units outside the uncased whitespace, or none of them.
function fold(u: Units): Units {
  let some = false;
  let every = true;
  for (let c = 0x80; c <= 0xffff; c++)
    if (!space[c]) {
      if (u[c]) some = true;
      else every = false;
    }
  if (some && !every) throw new Error('the i flag is only supported for ASCII characters');
  const out = u.slice();
  for (let c = 0x41; c <= 0x5a; c++) if (u[c] || u[c + 32]) out[c] = out[c + 32] = 1;
  return out;
}

/** Parse a regular-expression literal such as `/^a+$/i`, or throw an Error naming the unsupported part. */
export function parseRegex(literal: string): Regex {
  const end = literal.lastIndexOf('/');
  const source = literal.slice(1, end);
  const flags = literal.slice(end + 1);
  const unsupported = (what: string): never => {
    throw new Error(`Unsupported regular expression ${literal}: ${what}`);
  };
  for (const flag of flags)
    if (!'ims'.includes(flag)) unsupported(`the ${flag} flag` + ('gy'.includes(flag) ? ' makes test() stateful' : ''));
  const caseless = flags.includes('i');
  const leaf = (u: Units): Regex => {
    try {
      return { kind: 'units', units: caseless ? fold(u) : u };
    } catch (error) {
      return unsupported((error as Error).message);
    }
  };
  // The m flag lets ^ and $ also match next to a line terminator.
  const lineStart: Regex = flags.includes('m')
    ? { kind: 'alt', items: [nothing, { kind: 'seq', items: [anything, leaf(lineTerminators)] }] }
    : nothing;
  const lineEnd: Regex = flags.includes('m')
    ? { kind: 'alt', items: [nothing, { kind: 'seq', items: [leaf(lineTerminators), anything] }] }
    : nothing;
  let pos = 0;
  const at = (s: string) => pos < source.length && s.includes(source[pos]!);

  function escape(inClass: boolean): number | Units {
    const c = source[pos++];
    if (c === undefined) return unsupported('a trailing backslash');
    const sets: Record<string, Units> = {
      d: digit,
      D: invert(digit),
      w: word,
      W: invert(word),
      s: space,
      S: invert(space),
    };
    const controls: Record<string, number> = { t: 9, n: 10, v: 11, f: 12, r: 13 };
    if (Object.hasOwn(sets, c)) return sets[c]!;
    if (Object.hasOwn(controls, c)) return controls[c]!;
    if (inClass && c === 'b') return 8;
    if (c === '0' && !at('0123456789')) return 0;
    if (c === 'x' || c === 'u') {
      const hex = source.slice(pos, pos + (c === 'x' ? 2 : 4));
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== (c === 'x' ? 2 : 4))
        return unsupported(`the escape \\${c}${hex}`);
      pos += hex.length;
      return Number.parseInt(hex, 16);
    }
    if ('^$\\.*+?()[]{}|/-'.includes(c)) return c.charCodeAt(0);
    return unsupported(
      c === 'b' || c === 'B' ? 'word boundaries' : /[1-9]/.test(c) ? 'backreferences' : `the escape \\${c}`,
    );
  }

  function characterClass(): Regex {
    const negate = at('^');
    if (negate) pos++;
    let u = units();
    while (!at(']')) {
      if (pos >= source.length) unsupported('an unterminated character class');
      const read = () => (source[pos] === '\\' ? (pos++, escape(true)) : source.charCodeAt(pos++));
      const a = read();
      if (at('-') && pos + 1 < source.length && source[pos + 1] !== ']') {
        pos++;
        const b = read();
        if (typeof a !== 'number' || typeof b !== 'number') return unsupported('a range with a class escape');
        if (a > b) unsupported('an out-of-order range');
        u = union(u, units([a, b]));
      } else u = union(u, single(a));
    }
    pos++;
    // Fold the listed units before complementing, as CharacterSetMatcher does.
    const folded = leaf(u);
    return negate && folded.kind === 'units' ? { kind: 'units', units: invert(folded.units) } : folded;
  }

  function atom(): Regex {
    const c = source[pos++]!;
    switch (c) {
      case '.':
        return leaf(flags.includes('s') ? all : invert(lineTerminators));
      case '[':
        return characterClass();
      case '\\':
        return leaf(single(escape(false)));
      case '(': {
        if (source.startsWith('?:', pos)) pos += 2;
        else if (at('?')) unsupported('lookaround, named groups and modifiers');
        const body = alternatives(false);
        if (!at(')')) unsupported('an unbalanced parenthesis');
        pos++;
        return body;
      }
      case '^':
      case '$':
        return unsupported('anchors are only supported at the start or end of a top-level alternative');
      case '*':
      case '+':
      case '?':
      case '{':
      case '}':
      case ']':
        return unsupported(`an unescaped ${c}`);
      default:
        return leaf(units([c.charCodeAt(0)]));
    }
  }

  function quantified(body: Regex): Regex {
    let min = 0;
    let max = Infinity;
    if (at('+')) min = 1;
    else if (at('?')) max = 1;
    else if (at('{')) {
      const count = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(pos));
      if (!count) return unsupported('an unescaped {');
      min = Number(count[1]);
      max = count[2] === undefined ? min : count[3] ? Number(count[3]) : Infinity;
      if (min > max) unsupported('an out-of-order repetition count');
      if (min > MAX_COUNT || (max !== Infinity && max > MAX_COUNT)) unsupported(`repetition counts above ${MAX_COUNT}`);
      pos += count[0].length - 1;
    } else if (!at('*')) return body;
    pos++;
    // A lazy quantifier matches the same strings as a greedy one.
    if (at('?')) pos++;
    if (at('*+?{')) unsupported('a repeated quantifier');
    return { kind: 'repeat', body, min, max };
  }

  // A test() succeeds if some substring matches. Each top-level alternative
  // matches a substring of the input, so pad it with arbitrary text unless an
  // anchor pins that side.
  function alternatives(top: boolean): Regex {
    const items: Regex[] = [];
    for (;;) {
      const seq: Regex[] = [];
      if (top) {
        const anchored = at('^');
        if (anchored) pos++;
        seq.push(anchored ? lineStart : anything);
      }
      let anchored = false;
      while (pos < source.length && !at('|)')) {
        if (top && at('$') && (pos + 1 === source.length || source[pos + 1] === '|')) {
          pos++;
          anchored = true;
          break;
        }
        seq.push(quantified(atom()));
      }
      if (top) seq.push(anchored ? lineEnd : anything);
      items.push({ kind: 'seq', items: seq });
      if (!at('|')) break;
      pos++;
    }
    if (top && pos < source.length) unsupported('an unbalanced parenthesis');
    return items.length === 1 ? items[0]! : { kind: 'alt', items };
  }
  return alternatives(true);
}

/** The language of strings for which `regex.test(s)` is true. */
export function regexTerm(ctx: Context, regex: Regex): Re {
  const sort = ctx.Re.sort(ctx.String.sort());
  switch (regex.kind) {
    case 'units': {
      const ranges: Re[] = [];
      for (let lo = 0; lo <= 0xffff; lo++) {
        if (!regex.units[lo]) continue;
        let hi = lo;
        while (hi < 0xffff && regex.units[hi + 1]) hi++;
        const unit = (c: number) => stringLiteral(ctx, String.fromCharCode(c));
        ranges.push(lo === 0 && hi === 0xffff ? ctx.AllChar(sort) : ctx.Range(unit(lo), unit(hi)));
        lo = hi;
      }
      return ranges.length === 0 ? ctx.Empty(sort) : ranges.length === 1 ? ranges[0]! : ctx.Union(...ranges);
    }
    case 'seq': {
      const items = regex.items.map((item) => regexTerm(ctx, item));
      return items.length === 0 ? ctx.Re.toRe('') : items.length === 1 ? items[0]! : ctx.ReConcat(...items);
    }
    case 'alt':
      return ctx.Union(...regex.items.map((item) => regexTerm(ctx, item)));
    case 'repeat': {
      const body = regexTerm(ctx, regex.body);
      const { min, max } = regex;
      // Z3's Loop reads an upper bound of 0 as unbounded.
      if (max === 0) return ctx.Re.toRe('');
      if (max !== Infinity) return ctx.Loop(body, min, max);
      return min === 0 ? ctx.Star(body) : ctx.ReConcat(ctx.Loop(body, min, min), ctx.Star(body));
    }
  }
}
