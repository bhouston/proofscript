# @rattlescript/core

Use the [RattleScript verifier](https://bhouston.github.io/rattlescript/docs/api) from Node.js. The library includes the contract helpers, compiler and standard contract packs. It runs Z3 locally and has no CLI dependency.

```js
import { compile, verify } from '@rattlescript/core';

const report = await verify(['discount.js']);
console.log(report.verified, report.diagnostics);

const { outputs, diagnostics } = await compile(['discount.rts']);
for (const output of outputs) console.log(output.javascript, output.declarations);
```

Both functions accept file paths. Compilation returns output in memory and emits nothing when verification fails. See the [verification assumptions](https://bhouston.github.io/rattlescript/docs/verification).
