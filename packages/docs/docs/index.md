---
slug: /
---

# Get started

RattleScript brings the power of [Anthropic’s Rattle](https://github.com/anthropics/rattle) to JavaScript and TypeScript by letting you state and verify contracts alongside your code.

A precondition describes what the caller must provide. A postcondition describes what the implementation must guarantee for every permitted input.

Use the Node.js version in `.nvmrc` (26) and pnpm 12.16.1 from a [RattleScript checkout](https://github.com/bhouston/rattlescript). The published packages run on Node.js 22.12 or later.

```sh
pnpm install --frozen-lockfile
pnpm build
```

## Check JavaScript and TypeScript with JSDoc

```sh
pnpm rts check examples/discount.js examples/change.ts
```

[The JSDoc guide](jsdoc.md) shows how to add `@requires` and `@ensures` to JavaScript and TypeScript. The function runs exactly as written.

## Check and build RattleScript

```sh
pnpm rts check examples/native/discount.rts
pnpm rts build examples/native/discount.rts
```

[The RattleScript guide](rts.md) shows how to write the same contracts as language clauses and add assertions and loop invariants. Open `build/discount.js` and `build/discount.d.ts` to see what ships.

## Read the result

Both checks should print `✓ discount` and report zero diagnostics. For a failing case, try `pnpm rts check examples/failing/broken.rts` and [inspect the counterexample](diagnostics.md).

RattleScript is experimental. Read [what is checked](verification.md) before relying on a result, especially for external callers, arrays and floating-point arithmetic.
