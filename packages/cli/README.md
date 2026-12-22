# @rattlescript/cli

Write a contract in a comment on a JavaScript function, and get the exact input that breaks it. This package provides the `rts` command. For example, `truncate.js`:

```js
/**
 * Shorten text to at most `max` characters.
 * @param {string} text
 * @param {NonNegativeInteger} max
 * @returns {string}
 * @ensures result.length <= max
 * @ensures text.length > max || result === text
 */
export function truncate(text, max) {
  return text.length > max ? text.slice(0, max - 3) + '...' : text;
}
```

```console
$ npm install --save-dev @rattlescript/cli
$ npx rts check truncate.js
truncate.js:6:13  Postcondition failed
  Counterexample  text = "\uffff", max = 0, $result = "..."
0 verified, 1 diagnostics
```

RattleScript found a one-character string and a limit of 0 that produce three characters. (`\uffff` is an arbitrary character, and the solver may pick a different failing input on your machine.) The same bug turns `truncate('hello', 2)` into `'hell...'`, because `slice(0, -1)` counts from the end. Handle small limits first:

```js
if (max < 3) return text.slice(0, max);
return text.length > max ? text.slice(0, max - 3) + '...' : text;
```

```console
$ npx rts check truncate.js
✓ truncate
  0 preconditions, 2 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
1 verified, 0 diagnostics
```

[Playground](https://bhouston.github.io/rattlescript/playground) · [Tutorial](https://bhouston.github.io/rattlescript/docs/tutorial) · [CLI reference](https://bhouston.github.io/rattlescript/docs/cli) · [GitHub](https://github.com/bhouston/rattlescript)

RattleScript is an **experimental** static verifier for a subset of JavaScript and TypeScript. It runs the Z3 solver locally. Contracts are comments, so they add no runtime cost. It needs Node.js 22.12 or later.

## Commands

```sh
npx rts check file.js             # check a .js, .ts or .rts file
npx rts check --isolated file.js  # check only the annotated functions in an existing .js file
npx rts check --json file.js      # print the report as JSON
npx rts build file.rts            # verify a .rts module, then write JavaScript and .d.ts files to build/
```

The exit code is 0 when everything passes, 1 for a failed, unsupported or inconclusive check, and 2 for a usage or configuration error. `build` writes nothing if a check fails.

Use `@requires` for what callers must provide and `@ensures` for what the function guarantees. The [JSDoc guide](https://bhouston.github.io/rattlescript/docs/jsdoc) covers loops, arrays and TypeScript. The [`.rts` guide](https://bhouston.github.io/rattlescript/docs/rts) covers modules that compile to JavaScript.

General async code, most mutation of shared objects and arbitrary library calls are not supported. Read [what is supported](https://bhouston.github.io/rattlescript/docs/supported) before starting on a large file.

To call the verifier from Node.js, use [`@rattlescript/core`](https://www.npmjs.com/package/@rattlescript/core).

## What "verified" means

The solver found no permitted input that breaks the stated contract or the built-in checks, under [these assumptions](https://bhouston.github.io/rattlescript/docs/verification#what-you-still-have-to-trust). A weak contract can still pass on wrong code, so keep your tests. You are trusting the translator, Z3, any library contracts used, the JavaScript emitter and the runtime. If you get a wrong "verified" result, please [report it](https://github.com/bhouston/rattlescript/security/policy).

RattleScript is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle). It is an independent project, not affiliated with or endorsed by Anthropic, and unlike Rattle it has no verified backend.

[MIT license](https://github.com/bhouston/rattlescript/blob/main/LICENSE)
