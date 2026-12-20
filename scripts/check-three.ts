import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { verify } from '../src/verify.js';

const root = 'submodules/three.js/src/math';
const files: string[] = [];
const expected: string[] = [];
let total = 0;
for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' }).toSorted()) {
  if (!path.endsWith('.js')) continue;
  const file = join(root, path);
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  if (/@(?:requires|ensures|decreases)\b/.test(text)) files.push(file);
  for (const statement of source.statements) {
    const owner = ts.isClassDeclaration(statement) ? statement : undefined;
    for (const node of owner?.members ?? [statement]) {
      if (!(ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) || !node.body) continue;
      total++;
      if (ts.getJSDocTags(node).some((tag) => tag.tagName.text === 'ensures')) {
        const prefix = owner ? owner.name?.text + '.' : '';
        expected.push(prefix + node.name?.getText());
      }
    }
  }
}
if (!expected.length) throw new Error('No postconditions found. Check out the annotated Three.js branch.');
const report = await verify(files, { isolated: true, numericMode: 'float64' });
for (const name of report.verified) console.log('✓ ' + name);
for (const d of report.diagnostics) {
  console.error(`${relative(process.cwd(), d.file)}:${d.line}:${d.column}  ${d.message}`);
  if (d.counterexample) console.error(d.abstract ? 'Abstract model' : 'Counterexample', d.counterexample);
}
const count = report.verified.length;
console.log(
  `${count}/${total} functions and methods verified (${((100 * count) / total).toFixed(1)}%), ${report.diagnostics.length} diagnostics`,
);
if (report.diagnostics.length) process.exitCode = 1;
else if (JSON.stringify(report.verified.toSorted()) !== JSON.stringify(expected.toSorted()))
  throw new Error('Verified declarations differ from the declarations with @ensures tags.');
