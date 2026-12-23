---
title: 'Five open-source projects, one function at a time'
---

# Five open-source projects, one function at a time

RattleScript is meant to be added to an existing TypeScript project one function at a time. To see how well that works, we added contracts to 50 small functions in five projects that were not written for a verifier.

**None of the 50 contracts verified in its original file.** For 46 functions, something in the function, or in a constant or helper that it uses, is unsupported. The other 4 verify when they are copied to a file of their own, but errors elsewhere in their file or its imports stop the check.

The numbers are from RattleScript at commit [8b72a92](https://github.com/bhouston/rattlescript/tree/8b72a92). They describe these projects and these functions. They do not predict how much of your code will work, and we have no reason to think that all existing code can be checked.

If you want to try RattleScript today, write the calculation in a small file with no other code and few imports. [Will it work on my code?](../supported.md) explains how.

## Method

The projects were chosen by kind before trying any of them, and none was replaced.

| Project                                                       | Kind             | Release | Candidate functions |
| ------------------------------------------------------------- | ---------------- | ------- | ------------------: |
| [date-fns](https://github.com/date-fns/date-fns/tree/v4.4.0)  | Dates            | v4.4.0  |                 103 |
| [PixiJS](https://github.com/pixijs/pixijs/tree/v8.24.0)       | Graphics         | v8.24.0 |                  44 |
| [Hono](https://github.com/honojs/hono/tree/v5.0.5)            | Server           | v5.0.5  |                  51 |
| [es-toolkit](https://github.com/toss/es-toolkit/tree/v1.54.0) | Utilities        | v1.54.0 |                 233 |
| [Recharts](https://github.com/recharts/recharts/tree/v3.11.3) | React components | v3.11.3 |                 141 |

A candidate is an exported top-level function of at most 15 lines that returns a number, boolean, string or bigint. From each project we took ten candidates at even intervals in path order. If no true and useful contract could be written for one, we took the next. Whether RattleScript supports the function played no part.

We wrote each contract once, before the first check, and changed only comments. For example, this is the contract for `getQuarter` in date-fns:

```ts
/** @ensures Number.isNaN(result) || (1 <= result && result <= 4) */
```

Each check ran `rts check` with the project's own `tsconfig.json` and one contract in the project. The [study folder](https://github.com/bhouston/rattlescript/tree/main/studies/projects) has the exact selection rule, the commits, all contracts and the scripts.

## Before adding contracts

`rts check` found and read every `tsconfig.json`, and nothing crashed. Without contracts there is nothing to check, so it reports that and exits with code 2 in under half a second. In date-fns and Hono, the root `tsconfig.json` only lists other projects. `rts` names them, and `--project` selects one.

With one contract, a check took between 0.6 and 3.5 seconds.

## Results

| Project    | Contracts | Verified in place | Verified in a file of its own | Files where even a simple function is stopped |
| ---------- | --------: | ----------------: | ----------------------------: | --------------------------------------------: |
| date-fns   |        10 |                 0 |                             0 |                                       9 of 10 |
| PixiJS     |        10 |                 0 |                             3 |                                        6 of 9 |
| Hono       |        10 |                 0 |                             0 |                                      10 of 10 |
| es-toolkit |        10 |                 0 |                             0 |                                       3 of 10 |
| Recharts   |        10 |                 0 |                             1 |                                      10 of 10 |
| Total      |        50 |                 0 |                             4 |                                      38 of 49 |

All 50 checks in place ended with an error for unsupported code. No contract was refuted, and the study found no bugs in the projects.

For the last column, we added a function to each file that always verifies on its own. In 38 of 49 files it did not, so no function in those files can be checked, whatever its code.

We also replaced each contract with a wrong one. No wrong contract verified. This is weak evidence, because only the 4 supported functions reached the solver. It refuted all 4, and Node.js gave the same result for each counterexample.

### All candidates

To see how much code the checker can read, we also ran all 572 candidates with `@ensures true`. This asks only for the [built-in checks](../verification.md). **10 of 572 passed in place** (1.7%), and 23 passed in a file of their own (4.0%). A simple function is stopped in 274 of the 471 files. Without es-toolkit, which has one function in most files, it is 223 of 239.

## What stops a file

These errors are outside the function with the contract. One of them can be enough to stop every function in the file. A file often has several, so the counts overlap. They cover the 274 files in which a simple function is stopped, and the 38 in the sample. When there are TypeScript errors, RattleScript reports only those, so the other counts are lower than they would be.

| Cause                                                                                                                     | Sample | All files | Projects | Issue                                                       |
| ------------------------------------------------------------------------------------------------------------------------- | -----: | --------: | -------: | ----------------------------------------------------------- |
| A module constant that is an object, a regular expression or a call                                                       |     19 |       157 |        4 | [#381](https://github.com/bhouston/rattlescript/issues/381) |
| A type alias, interface or enum                                                                                           |     16 |       106 |        4 | [#382](https://github.com/bhouston/rattlescript/issues/382) |
| Errors in files that are reached only through `import type`                                                               |     20 |       104 |        3 | [#383](https://github.com/bhouston/rattlescript/issues/383) |
| A generic function                                                                                                        |     11 |        85 |        3 | [#392](https://github.com/bhouston/rattlescript/issues/392) |
| An overload added to a built-in interface, such as `Array`                                                                |     10 |        70 |        1 | [#388](https://github.com/bhouston/rattlescript/issues/388) |
| A `@ts-expect-error` or `@ts-ignore` comment                                                                              |      2 |        22 |        3 | [#387](https://github.com/bhouston/rattlescript/issues/387) |
| A relative import without a file extension                                                                                |      8 |        22 |        2 | [#384](https://github.com/bhouston/rattlescript/issues/384) |
| TypeScript errors that the DOM contracts cause                                                                            |      4 |        12 |        2 | [#389](https://github.com/bhouston/rattlescript/issues/389) |
| TypeScript errors because the project does not use `strict`, which RattleScript [always turns on](../tsconfig.md#options) |      4 |        11 |        1 | By design                                                   |

A type alias, an interface or a generic function does not stop the other functions, but it makes the command fail. The other causes stop every function in the file, including an enum. [#281](https://github.com/bhouston/rattlescript/issues/281) covers the general problem.

Imports make this worse, because every file that a checked file reaches is checked too. In PixiJS, a function that compares a string with two literals imports one type. It gets 1,359 errors from 202 files.

## What stops a function

This is the main cause in each of the 50 functions, leaving the rest of the file aside.

| Cause                                                                                                         | Functions | Projects | Issue                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------- | --------: | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Object, class instance or DOM node as a parameter                                                             |        10 |        3 | [#394](https://github.com/bhouston/rattlescript/issues/394), [#270](https://github.com/bhouston/rattlescript/issues/270)                                                              |
| `unknown` or `any` parameter                                                                                  |         9 |        3 | [#390](https://github.com/bhouston/rattlescript/issues/390)                                                                                                                           |
| `Date \| number \| string` parameter                                                                          |         7 |        1 | [#393](https://github.com/bhouston/rattlescript/issues/393)                                                                                                                           |
| String methods such as `split` and `replaceAll`                                                               |         7 |        4 | [#391](https://github.com/bhouston/rattlescript/issues/391)                                                                                                                           |
| Imported constant                                                                                             |         2 |        1 | [#386](https://github.com/bhouston/rattlescript/issues/386)                                                                                                                           |
| Generic function                                                                                              |         2 |        1 | [#392](https://github.com/bhouston/rattlescript/issues/392)                                                                                                                           |
| Function used as a value                                                                                      |         2 |        2 |                                                                                                                                                                                       |
| One function each: optional parameter, `typeof`, `throw`, loop, `navigator`, `bigint` shift, `Number(bigint)` |         7 |        3 | [#271](https://github.com/bhouston/rattlescript/issues/271), [#268](https://github.com/bhouston/rattlescript/issues/268), [#230](https://github.com/bhouston/rattlescript/issues/230) |
| Nothing                                                                                                       |         4 |        2 |                                                                                                                                                                                       |

Two causes only show once another is out of the way. Three of the 4 functions that verify alone need an imported string union written out in their signature ([#385](https://github.com/bhouston/rattlescript/issues/385)). The two functions with an imported constant are inconclusive with the constant written out, because they keep the quotient in a local before rounding it ([#395](https://github.com/bhouston/rattlescript/issues/395)).

Over all 572 candidates, the most frequent causes are `unknown` and `any` parameters (68 functions in all five projects), dates (68, all in date-fns), helpers with unsupported code (41, in es-toolkit) and optional parameters without a default (48).

## Every function

The third column is what stops the function itself. The last says whether the rest of the file or its imports would stop any function.

| Project    | Function                         | Unsupported in the function          | File stopped |
| ---------- | -------------------------------- | ------------------------------------ | ------------ |
| date-fns   | `addLeadingZeros`                | `padStart`                           | no           |
| date-fns   | `differenceInMinutes`            | `Date \| number \| string` parameter | yes          |
| date-fns   | `getDaysInMonth`                 | `Date \| number \| string` parameter | yes          |
| date-fns   | `getQuarter`                     | `Date \| number \| string` parameter | yes          |
| date-fns   | `isBefore`                       | `Date \| number \| string` parameter | yes          |
| date-fns   | `isSameDay`                      | `Date \| number \| string` parameter | yes          |
| date-fns   | `isSameWeek`                     | `Date \| number \| string` parameter | yes          |
| date-fns   | `isWithinInterval`               | `Date \| number \| string` parameter | yes          |
| date-fns   | `millisecondsToHours`            | imported constant                    | yes          |
| date-fns   | `quartersToYears`                | imported constant                    | yes          |
| PixiJS     | `getUrlExtension`                | `split`, `pop`                       | yes          |
| PixiJS     | `copySearchParams`               | `split`                              | no           |
| PixiJS     | `glFormatToGPUFormat`            | lookup in an object, `throw`         | yes          |
| PixiJS     | `floatEqual`                     | none                                 | yes          |
| PixiJS     | `migrateFragmentFromV7toV8`      | `replaceAll`                         | no           |
| PixiJS     | `isRenderingToScreen`            | class instance                       | yes          |
| PixiJS     | `isIntegerFormat`                | none                                 | yes          |
| PixiJS     | `parseSVGFloatAttribute`         | DOM element                          | no           |
| PixiJS     | `isNewline`                      | `typeof`, module-level `Set`         | yes          |
| PixiJS     | `collapseSpaces`                 | none                                 | yes          |
| Hono       | `mergePath`                      | loop without an invariant            | yes          |
| Hono       | `checkUserAgentEquals`           | global `navigator`                   | yes          |
| Hono       | `dirname`                        | `split`                              | yes          |
| Hono       | `isUntrustedObject`              | `unknown` parameter                  | yes          |
| Hono       | `isStylesheetLinkWithPrecedence` | object parameter                     | yes          |
| Hono       | `detectFromCookie`               | object parameter                     | yes          |
| Hono       | `bufferToString`                 | `ArrayBuffer`, `instanceof`          | yes          |
| Hono       | `isMiddleware`                   | `Function` parameter                 | yes          |
| Hono       | `isIPv4MappedIPv6`               | `bigint` shift                       | yes          |
| Hono       | `tryDecodeURI`                   | function passed as a value           | yes          |
| es-toolkit | `bigIntRangeLength`              | `Number(bigint)`                     | no           |
| es-toolkit | `isIterateeCall`                 | `unknown` parameter                  | yes          |
| es-toolkit | `mean`                           | `any` elements                       | yes          |
| es-toolkit | `isNaN`                          | `any` parameter                      | no           |
| es-toolkit | `padEnd`                         | optional parameter                   | yes          |
| es-toolkit | `toInteger`                      | `any` parameter                      | no           |
| es-toolkit | `isBlob`                         | `unknown` parameter                  | no           |
| es-toolkit | `isSet`                          | `unknown` parameter                  | no           |
| es-toolkit | `bgYellowBright`                 | helper uses `replaceAll`             | no           |
| es-toolkit | `yellow`                         | helper uses `replaceAll`             | no           |
| Recharts   | `extractCssEasing`               | function in a union                  | yes          |
| Recharts   | `selectChartLayout`              | object parameter                     | yes          |
| Recharts   | `hasEntryFillObjects`            | `unknown` elements                   | yes          |
| Recharts   | `combineMaxStrokeWidthOfStack`   | array of objects                     | yes          |
| Recharts   | `selectBarGap`                   | object parameter                     | yes          |
| Recharts   | `selectDefaultTooltipEventType`  | object parameter                     | yes          |
| Recharts   | `isCategoricalAxis`              | none                                 | yes          |
| Recharts   | `isNotNil`                       | generic function                     | yes          |
| Recharts   | `isWellFormedNumberDomain`       | `unknown` parameter                  | yes          |
| Recharts   | `isNonEmptyArray`                | generic function                     | yes          |

## Messages that did not help

Some messages did not say what was wrong:

- `Expected a generic step with one opaque context` means that generic functions are unsupported.
- `Import must resolve to a supplied function declaration` means that an imported constant cannot be used.
- `Ambiguous relative import. Use the exact implementation path` also appears when only the file extension is missing.
- `Unsupported top-level statement. Expected a named synchronous function, named import or const` is the message for a type alias.
- `Date is unsupported` appears for `Date | number`, but a `Date` parameter alone is supported.
- `Expected bigint, number, boolean or string` does not name the type it found when that is `unknown` or `any`.

## Limits of this study

- The sample is small, and it depends on a judgement about which contracts are useful.
- Contracts were not improved after the first check. With other contracts, more effort or small code changes, some functions would verify.
- The causes in each function were found by checking it alone and reading it. A function can have more than one.
