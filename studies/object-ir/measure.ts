// Compares the solver work of the current method checker with the prototype in
// packages/core/src/method-lowering.ts, on methods of the Three.js fork.
//   pnpm exec tsx studies/object-ir/measure.ts [method...]
// Each measurement has its own process, because earlier terms change the count.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { solve } from '../../packages/core/src/engine.js';
import { lowerMethod } from '../../packages/core/src/method-lowering.js';
import { Unsupported } from '../../packages/core/src/unsupported.js';
import { verify, type QueryTiming } from '../../packages/core/src/verify.js';

// A second entry replaces text in the method, to give it an aliasing bug.
const cases: [name: string, edit?: [from: string, to: string]][] = [
  ['Vector3.add'],
  ['Vector3.addVectors'],
  ['Vector3.lerp'],
  ['Vector3.cross'],
  ['Vector3.crossVectors'],
  ['Vector3.applyMatrix4'],
  ['Box3.expandByPoint'],
  ['Box3.union'],
  ['Box3.translate'],
  ['Box3.set'],
  ['Box3.isEmpty'],
  ['Line3.applyMatrix4'],
  ['Triangle.getMidpoint'],
  ['Box3.intersectsBox'],
  ['Sphere.copy'],
  ['Sphere.translate'],
  ['Sphere.applyMatrix4'],
  ['Vector3.crossVectors', ['this.y = az * bx', 'this.y = a.z * b.x']],
  ['Vector3.crossVectors', ['this.y = az * bx - ax * bz', 'this.y = az * b.x - ax * bz']],
  ['Box3.translate', ['this.max.set( this.max.x + x, this.max.y + y, this.max.z + z )', 'this.max.add( offset )']],
  ['Box3.union', ['Math.max( this.max.x, x )', 'Math.max( this.max.x, box.max.x )']],
];
const paths = ['current', 'scalars', 'selects', 'arrays'] as const;
type Path = (typeof paths)[number];

/** The file with the contracts of one method only. */
function only(text: string, target: string, edit?: [string, string]) {
  const [owner, name] = target.split('.');
  const source = ts.createSourceFile('file.js', text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const chars = text.split('');
  for (const cls of source.statements.filter(ts.isClassDeclaration))
    for (const member of cls.members)
      if (cls.name?.text !== owner || member.name?.getText() !== name)
        for (const tag of ts.getJSDocTags(member))
          if (/^(?:requires|ensures|snapshot|reads|writes|preserves)$/.test(tag.tagName.text))
            chars[tag.getStart()] = ' ';
  const result = chars.join('');
  if (!edit) return result;
  const at = result.indexOf(edit[0], result.indexOf('\n\t' + name + '('));
  if (at < 0) throw new Error('Expected ' + edit[0]);
  return result.slice(0, at) + edit[1] + result.slice(at + edit[0].length);
}

async function measure(index: number, path: Path) {
  const [name, edit] = cases[index]!;
  const folder = mkdtempSync(join(tmpdir(), 'object-ir-'));
  try {
    cpSync(fileURLToPath(new URL('../../submodules/three.js/src', import.meta.url)), folder, { recursive: true });
    const file = join(folder, 'math', name.split('.')[0] + '.js');
    const text = only(readFileSync(file, 'utf8'), name, edit);
    writeFileSync(file, text);
    const queries: QueryTiming[] = [];
    const onQuery = (q: QueryTiming) => queries.push(q);
    const start = performance.now();
    const { verified, diagnostics } =
      path === 'current'
        ? await verify([file], { isolated: true, numericMode: 'float64', onQuery })
        : await solve(
            lowerMethod(ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS), name, path),
            { isolated: true, onQuery },
          );
    const work = queries.filter((q) => q.strategy !== 'simplify');
    return {
      verdict: verified.length ? 'verified' : diagnostics[0]!.message,
      queries: work.length,
      resources: work.reduce((sum, q) => sum + q.resources, 0),
      worst: Math.max(...work.map((q) => q.resources)),
      solverMs: Math.round(work.reduce((sum, q) => sum + q.elapsedMs, 0)),
      totalMs: Math.round(performance.now() - start),
      unknown: work.filter((q) => q.outcome === 'unknown').length,
    };
  } catch (error) {
    if (error instanceof Unsupported) return { verdict: 'unsupported: ' + error.message };
    throw error;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const [mode, index, path] = process.argv.slice(2);
if (mode === '--one') {
  console.log(JSON.stringify(await measure(Number(index), path as Path)));
  process.exit(0);
}
const names = process.argv.slice(2);
for (const [i, [name, edit]] of cases.entries()) {
  if (names.length && !names.includes(name)) continue;
  for (const current of paths) {
    const args = ['--import', 'tsx', fileURLToPath(import.meta.url), '--one', String(i), current];
    const line = execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    console.log(JSON.stringify({ name: name + (edit ? ' (wrong)' : ''), path: current, ...JSON.parse(line) }));
  }
}
