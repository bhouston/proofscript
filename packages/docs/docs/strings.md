# Strings

RattleScript checks a subset of `string` code with exact JavaScript semantics. A string is a sequence of UTF-16 code units, as in JavaScript. An emoji such as `"😀"` has length 2, and lone surrogates are ordinary values. Comparisons with `<`, `<=`, `>` and `>=` order code units lexicographically, so `"a" < "B"` is false.

## Check a truncation

In [truncate.js](https://github.com/bhouston/rattlescript/blob/main/examples/truncate.js), a long label is cut and marked with an ellipsis. Replace `width - 1` with `width` and the checker reports a label such as `"\uffff\ufffe"` whose result is one code unit too long.

```js
/**
 * @param {string} label
 * @param {number} width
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
| `a + b`, `s += t`, `` `x${s}` ``                 | Concatenation. Every operand and template part must be a string.                                               |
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

Numeric arguments must be safe integers. Other string methods report `String method X is unsupported`. These include `at`, `lastIndexOf`, `codePointAt`, `toUpperCase`, `toLowerCase`, `trim`, `padStart`, `padEnd`, `repeat`, `split`, `normalize`, `localeCompare` and `match`. Regular expressions, `replace` with a replacement that is not a literal or that contains `$`, `String(x)`, `toString()`, number-to-string concatenation and template parts that are not strings are rejected too. Iterate with an index `while` loop or a [counted `for` loop](rts.md#loop-with-for-and-forof). Scans bounded by `s.length` get the same [inferred bounds](rts.md#infer-bounds-and-progress-for-an-integer-scan) as arrays. `for...of` and spreading a string are unsupported.

## Numeric modes and solver limits

Strings work in every numeric mode. Lengths and indices are safe integers. In float64 mode they widen to binary64. Comparisons between lengths and integer literals stay exact integer comparisons. Index arithmetic on binary64 parameters requires converting the result back to an integer, which is often inconclusive. In mixed mode, declare index parameters as `int`.

The checker never treats an inconclusive answer as success. Quantified string properties and prefix facts about slices of concatenations, such as `label.startsWith(result.slice(0, -1))`, can exceed the solver budget. Restate them as equalities between slices where possible, as in the example above.

Each string has at most 2<sup>53</sup> - 1 code units. JavaScript throws a `RangeError` before exceeding that limit, so a concatenation outside a quantifier or callback is checked only on paths where it succeeds. Actual engines throw at much smaller lengths. As with memory limits, that failure is outside the model.

Checked exports guard string parameters with `typeof x === "string"` and evaluate string preconditions at runtime.
