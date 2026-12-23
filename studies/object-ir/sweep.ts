// Checks every method of a file that has a postcondition, and prints one line
// for each with its verdict and solver resources.
//   pnpm exec tsx studies/object-ir/sweep.ts file.js current|scalars|selects|arrays
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { solve } from '../../packages/core/src/engine.js';
import type { Encoding } from '../../packages/core/src/ir.js';
import { lowerMethod } from '../../packages/core/src/method-lowering.js';
import { Unsupported } from '../../packages/core/src/unsupported.js';
import { verify, type QueryTiming } from '../../packages/core/src/verify.js';

const file = resolve(process.argv[2]!);
const path = process.argv[3]!;
const print = (name: string, verdict: string, queries: QueryTiming[] = []) => {
  const resources = queries.filter((q) => q.strategy !== 'simplify').map((q) => q.resources);
  console.log(JSON.stringify({ name, verdict, resources: resources.reduce((a, b) => a + b, 0) }));
};

if (path === 'current') {
  const queries: QueryTiming[] = [];
  const { diagnostics } = await verify([file], {
    isolated: true,
    numericMode: 'float64',
    onQuery: (q) => queries.push(q),
  });
  for (const [name, list] of Map.groupBy(queries, (q) => q.functionName))
    print(name.replaceAll('$', '.'), diagnostics.length ? 'see diagnostics' : 'verified', list);
  if (diagnostics.length) console.error(diagnostics);
} else {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  for (const cls of source.statements.filter(ts.isClassDeclaration))
    for (const member of cls.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      if (!ts.getJSDocTags(member).some((tag) => tag.tagName.text === 'ensures')) continue;
      const name = cls.name!.text + '.' + member.name.getText();
      const queries: QueryTiming[] = [];
      try {
        const functions = lowerMethod(source, name, path as Encoding);
        const { diagnostics } = await solve(functions, { isolated: true, onQuery: (q) => queries.push(q) });
        print(name, diagnostics[0]?.message ?? 'verified', queries);
      } catch (error) {
        if (!(error instanceof Unsupported)) throw error;
        print(name, 'unsupported: ' + error.message);
      }
    }
}
process.exit(0);
