# Strings

RattleScript checks a subset of `string` code with exact JavaScript semantics. A string is a sequence of UTF-16 code units, as in JavaScript. An emoji such as `"😀"` has length 2, and lone surrogates are ordinary values. Comparisons with `<`, `<=`, `>` and `>=` order code units lexicographically, so `"a" < "B"` is false.

## Check a truncation

In [truncate.js](https://github.com/bhouston/rattlescript/blob/main/examples/truncate.js), a long label is cut and marked with an ellipsis. Replace `width - 1` with `width` and the checker reports a label such as `"\uffff\ufffe"` whose result is one code unit too long.

```js
/**
 * @param {string} label
 * @param {int} width
 * @returns {string}
 * @requires width >= 1
 * @ensures result.length <= width
 * @ensures label.length > width || result === label
 * @ensures label.length <= width || (result.endsWith("…") && result.slice(0, -1) === label.slice(0, width - 1))
 */
export function truncate(label, width) {
  if (label.length <= width) return label;
  return label.slice(0, width - 1) + '…';
}
```

```sh
pnpm check examples/truncate.js
```

String parameters, locals, results and literals work in TypeScript, JSDoc and `.rts` files, including contracts and bounded quantifiers over indices. Counterexamples print strings as JavaScript literals, with `\uXXXX` escapes for non-printable code units and surrogates. A `.rts` refinement can constrain a string, for example `type Name = string where nonEmpty;`.

## Supported operations

| Operation                                        | What RattleScript checks                                                                                       |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `===`, `!==`, `<`, `<=`, `>`, `>=`               | Equality and code-unit order. `==` and `!=` between two strings mean `===` and `!==`.                          |
| `a + b`, `s += t`, `` `x${s}` ``                 | Concatenation. A number or bigint operand or template part is converted with `String(n)`.                      |
| `String(n)`                                      | Exact decimal for a safe integer or bigint. See [numbers to strings](#convert-integers-to-strings).            |
| `s.length`                                       | The number of code units.                                                                                      |
| `s[i]`                                           | The code unit at `i`. You must prove `0 <= i && i < s.length`, since JavaScript returns `undefined` otherwise. |
| `s.charAt(i)`                                    | The code unit at `i`, or `""` out of range.                                                                    |
| `s.charCodeAt(i)`                                | A code unit in `0..65535`. You must prove `i` in range, since JavaScript returns `NaN` otherwise.              |
| `s.indexOf(t)`, `s.indexOf(t, from)`             | The first match at or after `from`, clamped to `0..s.length`. `"abc".indexOf("", 10)` is `3`.                  |
| `s.includes(t, from?)`, `s.startsWith(t, from?)` | Matches at the clamped position.                                                                               |
| `s.endsWith(t, end?)`                            | A match ending at the clamped position.                                                                        |
| `s.slice(start, end?)`                           | Negative positions count from the end. Positions clamp, and `start >= end` gives `""`.                         |
| `s.substring(start, end?)`                       | Positions clamp to `0..s.length` and swap when reversed.                                                       |
| `s.replace(pattern, "literal")`                  | Replaces the first occurrence of a string pattern. An empty pattern prepends the replacement.                  |
| `/pattern/.test(s)`                              | Membership in a regular language. See [regular expressions](#regular-expressions).                             |

Numeric arguments must be safe integers. Other string methods report `String method X is unsupported`. These include `at`, `lastIndexOf`, `codePointAt`, `toUpperCase`, `toLowerCase`, `trim`, `padStart`, `padEnd`, `repeat`, `split`, `normalize`, `localeCompare` and `match`. Regular expressions other than a literal's `test`, `replace` with a replacement that is not a literal or that contains `$`, `toString()` and booleans in `String(x)`, concatenation or templates are rejected too. Iterate with an index `while` loop or a [counted `for` loop](rts.md#loop-with-for-and-forof). Scans bounded by `s.length` get the same [inferred bounds](rts.md#infer-bounds-and-progress-for-an-integer-scan) as arrays. `for...of` and spreading a string are unsupported.

## Regular expressions

`/pattern/flags.test(s)` is checked exactly when the receiver is a regular-expression literal and the pattern is regular. As in JavaScript, the pattern matches UTF-16 code units, and without anchors it succeeds if any substring matches. `/[0-9]+/.test(s)` therefore does not imply `/^[0-9]+$/.test(s)`.

```ts
export function joinSlug(a: string, b: string): string {
  requires(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(b));
  ensures((r: string) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r) && !/--/.test(r));
  return a + '-' + b;
}
```

[slug.ts](https://github.com/bhouston/rattlescript/blob/main/examples/slug.ts) is checked in CI. Join with `'--'` instead and the checker reports `a = "0", b = "0"`.

Patterns may use literal characters, the escapes `\t \n \v \f \r \0 \xHH \uHHHH`, escaped syntax characters, `\d \D \w \W \s \S`, `.`, character classes with ranges and negation, groups `(...)` and `(?:...)`, alternation, and the greedy or lazy quantifiers `*`, `+`, `?`, `{m}`, `{m,}` and `{m,n}` with counts up to 1000. `.` excludes `\n`, `\r`, U+2028 and U+2029, and a negated class such as `[^a]` matches any other code unit, including a lone surrogate. `^` may only start and `$` may only end a top-level alternative, as in `/^a|b$/`.

The supported flags are:

- `s`, so that `.` matches every code unit.
- `m`, so that `^` and `$` also match next to a line terminator.
- `i`, when every literal and class lists only ASCII characters. Without the `u` flag, `/k/i` matches `k` and `K` but not the Kelvin sign. A class or escape that contains some non-ASCII letters but not all of them, such as `[é]`, is rejected, because its case pairs depend on the engine's Unicode tables. `.`, `\W`, `\S` and negated ASCII classes are allowed.

Everything else is rejected with `Unsupported regular expression`: the `g` and `y` flags, which make `test` depend on `lastIndex`, the `u`, `v` and `d` flags, backreferences, lookahead and lookbehind, named groups, modifiers, `\b` and `\B`, `\p{...}`, `\cX`, octal escapes, anchors inside groups, and Annex B forms such as a literal `{` or `]`. A regular expression stored in a variable, `exec`, `match`, `matchAll`, `search`, `split` and `replace` with a regular expression are unsupported.

Mixing membership with other string operations can exceed the solver budget, for example deriving `s.endsWith(".com")` from `/^[a-z]+@[a-z]+\.com$/.test(s)`. The checker then reports an inconclusive result. JSDoc contracts accept only patterns without backslashes, braces, quotes, `@` or unbalanced brackets. TypeScript and `.rts` contracts accept any supported pattern.

## Convert integers to strings

`String(n)`, `` `${n}` ``, `s + n` and `n + s` are exact when `n` is a safe integer or a bigint. The result is the decimal digits with a leading `-` for negatives. `-0` prints as `"0"`, and a bigint has no `n` suffix.

```ts
export function label(n: int): string {
  requires(n < 0);
  ensures((r: string) => r.startsWith('-') && r.length >= 2);
  return String(n);
}
```

An `int` or bigint converts without conditions. A plain `number` is binary64 by default and may hold `0.5`, `1e21` or `NaN`, which print with fractions, exponents or letters. Converting one reports `Number to string conversion requires a safe integer` unless the checker proves `Number.isSafeInteger(n)`, for example from a precondition. Non-integer values are not modeled. `n.toString()`, `toFixed` and `String(true)` stay unsupported.

Facts that mix the digits of a symbolic integer with other string operations can exceed the solver budget. Bounding the sign helps. For example, a length bound on `String(n)` proves or fails quickly for `n < 0`, but may be inconclusive across both signs.

## Numeric modes and solver limits

Strings work in every numeric mode. Lengths and indices are safe integers. In float64 mode they widen to binary64. Comparisons between lengths and integer literals stay exact integer comparisons. Index arithmetic on binary64 parameters requires converting the result back to an integer, which is often inconclusive. In mixed mode, declare index parameters as `int`.

The checker never treats an inconclusive answer as success. Quantified string properties and prefix facts about slices of concatenations, such as `label.startsWith(result.slice(0, -1))`, can exceed the solver budget. Restate them as equalities between slices where possible, as in the example above.

Each string has at most 2<sup>53</sup> - 1 code units. JavaScript throws a `RangeError` before exceeding that limit, so a concatenation outside a quantifier or callback is checked only on paths where it succeeds. Actual engines throw at much smaller lengths. As with memory limits, that failure is outside the model.

Checked exports guard string parameters with `typeof x === "string"` and evaluate string preconditions at runtime.
