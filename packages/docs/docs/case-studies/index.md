---
title: Case studies
---

# Case studies

Five uses of RattleScript, from a small constructed example to a large existing codebase. Each one says what was checked, what failed and what was left unproved.

| Study                                            | Code                                                                                    | Result                                                                                                         |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [Checkout](checkout.md)                          | Five small functions written for this site                                              | Five planted bugs that a few ordinary tests miss, each with a counterexample and a verified fix                |
| [Three.js](threejs.md)                           | An annotated fork of a real library                                                     | Wrong results when a method writes into its own input, and 515 of 3,909 eligible declarations (13.2%) verified |
| [Five open-source projects](open-source.md)      | 50 small functions in date-fns, PixiJS, Hono, es-toolkit and Recharts, checked in place | None verified in its original file, 4 verified in a file of their own                                          |
| [A fixed library sample](#a-fixed-sample)        | Twelve functions from d3-ease, simple-statistics and lodash-es                          | Four verified, seven used unsupported constructs, no new upstream bugs                                         |
| [RattleScript itself](#checking-its-own-helpers) | Arithmetic and validation helpers in this project                                       | 31 of 434 declarations verified                                                                                |

Start with the checkout example to see how contracts work. Read the Three.js study to see how they behave on code that was never written for a verifier.

## A fixed sample

To avoid picking only code that works, we chose twelve functions from three npm packages before looking at their implementations and froze the verifier version. The function bodies are unchanged copies of the published source.

| Package                 | Selected | Verified | Unsupported | No contract possible |
| ----------------------- | -------: | -------: | ----------: | -------------------: |
| d3-ease 3.0.1           |        4 |        2 |           2 |                    0 |
| simple-statistics 7.8.8 |        4 |        0 |           4 |                    0 |
| lodash-es 4.17.21       |        4 |        2 |           1 |                    1 |
| Total                   |       12 |        4 |           7 |                    1 |

The four that verified are `quadIn`, `quadOut`, `identity` and `eq`. Their contracts are modest: the easing functions are checked at the start, midpoint and end, and the other two only for boolean inputs.

The most common blocker was array parameters in `float64` mode, the mode the study fixed in advance. Others were `typeof`, `null` and an assignment used as a value. **The study found no new bugs in these packages.** We also planted one bug in each verified function, and the solver found all four.

Twelve functions are too few to estimate how much of a package RattleScript can handle. The [full report](https://github.com/bhouston/rattlescript/blob/main/studies/libraries/README.md) has the protocol, every blocker and the commands to rerun it.

## Checking its own helpers

CI runs RattleScript on some of its own production code: interval arithmetic, range checks, time budgets and `float32` rounding. It verifies 26 of 411 declarations in the core package and 5 of 23 in the CLI.

Those 31 proofs contain 150 separate goals. For 63 of them, a second checker confirmed a linear arithmetic certificate, so they do not rest on the solver's answer alone. A further 9 only needed one valid input, which was replayed independently. The other 78 rely on the solver.

This does not verify RattleScript. The parser, the translation to solver queries, the compiler and the rest of the certificate checker are still trusted. [How verification works](../verification.md#how-rattlescript-checks-its-own-arithmetic) explains the self-check. Run it from a checkout with `pnpm check:core`.
