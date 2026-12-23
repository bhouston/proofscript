# Contracts one function at a time in five projects

This study adds one contract at a time to code that was not written for a verifier, and runs `rts check` with the project's own `tsconfig.json`. The [results](../../packages/docs/docs/case-studies/open-source.md) are in the docs.

## Projects

The five projects were chosen by kind and popularity before any of them was checked. None was replaced.

| Project                                          | Kind             | Release | Commit                                     | `tsconfig.json`           |
| ------------------------------------------------ | ---------------- | ------- | ------------------------------------------ | ------------------------- |
| [date-fns](https://github.com/date-fns/date-fns) | Dates            | v4.4.0  | `cd53d2538cfa318404eff7ade6449b49bf34562e` | `pkgs/core/tsconfig.json` |
| [PixiJS](https://github.com/pixijs/pixijs)       | Graphics         | v8.24.0 | `faa85b9db4656c4cfcca7ad21a2d0049b18ff85b` | `tsconfig.json`           |
| [Hono](https://github.com/honojs/hono)           | Server           | v5.0.5  | `10314ab3bf8d90105a520dda1090aebeafc322e8` | `tsconfig.build.json`     |
| [es-toolkit](https://github.com/toss/es-toolkit) | Utilities        | v1.54.0 | `7a60c332e2f5a69667d8d03661136350f3ed746f` | `tsconfig.json`           |
| [Recharts](https://github.com/recharts/recharts) | React components | v3.11.3 | `c4491f11774a0d1272df4e6adb5fd3c3fb15d658` | `tsconfig.json`           |

All five have the MIT license. The root `tsconfig.json` of date-fns and Hono only lists references, so the study uses the referenced project with the library source.

## Selection rule

1. [select.mjs](select.mjs) lists the exported top-level functions of the source folder that have a body, are at most 15 lines long and return a number, boolean, string or bigint, possibly also `null` or `undefined`. It leaves out tests, benchmarks, declaration files, and the `locale` and `fp` folders. The list is in path order.
2. It marks ten evenly spaced functions.
3. A marked function is used if a true and useful contract can be written with its parameters, their fields and the operators that the docs list for contracts. Otherwise the next function in the list that qualifies and is not already in the sample is used. Whether the checker supports the function is not considered.

Step 3 replaced nine marked functions. The value of each depends on something a contract cannot name, such as the weekday, the current time, a React context or a callback:

| Project  | Marked function                | Used instead                   |
| -------- | ------------------------------ | ------------------------------ |
| date-fns | `isMonday`                     | `isSameDay`                    |
| date-fns | `isThisYear`                   | `isWithinInterval`             |
| PixiJS   | `testVideoFormat`              | `getUrlExtension`              |
| Hono     | `baseRoutePath`                | `dirname`                      |
| Hono     | `isOldBunVersion`              | `isUntrustedObject`            |
| Hono     | `tryDecode`                    | `tryDecodeURI`                 |
| Recharts | `useGraphicalItemId`           | `selectChartLayout`            |
| Recharts | `selectCalculatedYAxisPadding` | `combineMaxStrokeWidthOfStack` |
| Recharts | `isPolarCoordinate`            | `isNonEmptyArray`              |

[contracts.json](contracts.json) has the 50 contracts. They were written once, before the first check, and only add JSDoc comments. Each entry also has a deliberately wrong postcondition, which must not verify.

## Measurements

[run.mjs](run.mjs) adds one contract, runs the CLI on the project and restores the file. It makes these checks for each function:

- **In place.** The contract is added to the original file.
- **As an excerpt.** The function is copied to a file of its own with only the imports and declarations that it reaches. Names of scalar types in its signature are written out. This shows whether the function itself is supported.
- **Control.** The original file gets one extra function that always verifies on its own. If it does not verify, something else in the file or its imports stops it.
- **Wrong contract.** The wrong postcondition replaces the right ones, in place and in the excerpt.

With `--every`, the script checks every function from step 1 instead, with `@ensures true`. This measures which code the checker can read. It says nothing about useful contracts.

An error counts for the function if it is on the lines of the function or its comment. When a file has TypeScript errors, the checker reports only those, so later causes in the same file are not counted.

## Reproduce

Clone each project at its commit and install its dependencies without scripts, for example with `npm ci --ignore-scripts`. The study does not build the projects or run their code.

```sh
pnpm install --frozen-lockfile
pnpm build
node studies/projects/select.mjs path/to/hono/tsconfig.build.json path/to/hono/src
node studies/projects/run.mjs hono path/to/hono > hono.json
node studies/projects/summarize.mjs hono=hono.json
```

`run.mjs` edits files in the clone and needs it for itself, so do not run it twice on one clone at the same time.
