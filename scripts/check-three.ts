import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verify, type Report } from '../src/verify.js';

// Z3's WebAssembly heap is bounded and can retain memory across files.
// Each batch gets a fresh solver process. No batch may silently disappear.
if (process.argv[2] === '--batch') {
  const report = await verify(process.argv.slice(3), { isolated: true, numericMode: 'float64' });
  process.stdout.write(JSON.stringify(report));
} else {
  checkAll();
}

function checkAll() {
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
  const report: Report = { verified: [], diagnostics: [] };
  const size = 3;
  for (let i = 0; i < files.length; i += size) {
    const batch = files.slice(i, i + size);
    console.log('Checking ' + batch.map((f) => relative(root, f)).join(', '));
    const output = execFileSync(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(import.meta.url), '--batch', ...batch],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
    const result: Report = JSON.parse(output);
    report.verified.push(...result.verified);
    report.diagnostics.push(...result.diagnostics);
  }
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
}
