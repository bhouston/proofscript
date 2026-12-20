import { deepStrictEqual, ok } from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { verifyWithEvidence, type Options } from '@rattlescript/core';

const certificatePolicy: Options = { approvedContracts: [], requireCertificates: true };
const modules: Record<string, Options> = {
  'cli/src/verified-exploration.js': { numericMode: 'mixed', contracts: ['es'], approvedContracts: ['es'] },
  'core/src/verified-clock.js': { numericMode: 'mixed', contracts: ['node', 'es'], approvedContracts: ['node', 'es'] },
  'core/src/verified-arithmetic.js': certificatePolicy,
  'core/src/verified-certificates.js': certificatePolicy,
  'core/src/verified-es.js': { numericMode: 'float64', contracts: ['es'], approvedContracts: ['es'] },
  'core/src/verified-rounding.js': { numericMode: 'mixed', contracts: ['es'], approvedContracts: ['es'] },
  'core/src/verified-ranges.js': certificatePolicy,
};

// Count concrete named declarations and methods, including accessors. Exclude
// nested functions, constructors, callbacks, signatures and declaration files.
const inventory: Record<string, number> = {};
const proofs: {
  key: string;
  name: string;
  clauses: string[];
  requires: string[];
  mode: string;
  trusted: string[];
  queries: number;
  certified: boolean;
}[] = [];
for (const pkg of ['core', 'cli']) {
  let declarations = 0;
  for (const path of readdirSync('packages/' + pkg + '/src', { recursive: true, encoding: 'utf8' }).toSorted()) {
    if (!/\.[jt]s$/.test(path) || path.endsWith('.d.ts')) continue;
    const key = pkg + '/src/' + path.replaceAll('\\', '/');
    const file = 'packages/' + key;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const signatures = new Map<string, string[]>();
    for (const node of source.statements) {
      if (ts.isFunctionDeclaration(node) && node.body && node.name) {
        declarations++;
        signatures.set(
          node.name.text,
          ts
            .getJSDocTags(node)
            .filter((tag) => tag.tagName.text === 'requires')
            .map((tag) => ts.getTextOfJSDocComment(tag.comment)?.trim() ?? ''),
        );
      }
      if (ts.isClassDeclaration(node))
        for (const member of node.members) {
          if (
            (ts.isMethodDeclaration(member) ||
              ts.isGetAccessorDeclaration(member) ||
              ts.isSetAccessorDeclaration(member)) &&
            member.body
          )
            declarations++;
        }
    }
    if (!/(^|\/)verified-/.test(path)) continue;
    const options = modules[key];
    ok(options, 'Missing self-check policy for ' + key);
    // Binary64 rounding and subtraction can exceed the interactive budget on CI.
    const report = await verifyWithEvidence([file], { queryTimeoutMs: 60000, ...options });
    deepStrictEqual(report.diagnostics, []);
    deepStrictEqual(report.evidence.map((e) => e.name).toSorted(), [...signatures.keys()].toSorted());
    for (const { name, goals, trusted, numericMode } of report.evidence) {
      const clauses = [
        ...new Set(goals.flatMap((g) => (g.clause && g.result === 'unsat' ? [g.clause] : []))),
      ].toSorted();
      ok(clauses.length, 'Missing named guarantees for ' + name);
      if (options.requireCertificates) deepStrictEqual(trusted, []);
      proofs.push({
        key,
        name,
        clauses,
        requires: signatures.get(name)!,
        mode: numericMode,
        trusted: trusted.map((t) => t.name).toSorted(),
        queries: goals.length,
        certified: !!options.requireCertificates,
      });
    }
  }
  inventory[pkg] = declarations;
}
const snapshot = proofs.map(({ key, name, clauses, requires, mode, trusted, certified }) => ({
  key,
  name,
  clauses,
  requires,
  mode,
  trusted,
  certified,
}));
const baseline = 'scripts/self-coverage.json';
if (process.argv.includes('--update')) writeFileSync(baseline, JSON.stringify(snapshot, null, 2) + '\n');
deepStrictEqual(snapshot, JSON.parse(readFileSync(baseline, 'utf8')));
const summary = [
  '### RattleScript self-verification',
  ...Object.entries(inventory).map(
    ([pkg, total]) =>
      '- ' +
      pkg +
      ' verified ' +
      proofs.filter((p) => p.key.startsWith(pkg + '/')).length +
      ' of ' +
      total +
      ' declarations',
  ),
  '',
  '| Package | Function | Mode | Requires | Named guarantees | Queries | Certificate required | Trusted declarations |',
  '|---|---|---|---|---|---|---|---|',
  ...proofs.map((p) =>
    [
      '',
      p.key.split('/')[0],
      p.name,
      p.mode,
      p.requires.length,
      p.clauses.length,
      p.queries,
      p.certified ? 'yes' : 'no',
      p.trusted.join(', ') || 'none',
      '',
    ].join(' | '),
  ),
  '',
].join('\n');
console.log(summary);
mkdirSync('coverage/self', { recursive: true });
writeFileSync('coverage/self/report.json', JSON.stringify({ inventory, proofs }, null, 2));
writeFileSync('coverage/self/summary.md', summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
